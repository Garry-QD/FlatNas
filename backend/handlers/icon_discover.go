package handlers

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"golang.org/x/net/html"
)

const (
	discoverTotalTimeout        = 5 * time.Second
	discoverMaxRedirects        = 3
	discoverMaxHTMLBytes        = 512 * 1024
	discoverMaxIconBytes        = 2 * 1024 * 1024
	discoverPreviewInlineLimit  = 512 * 1024
	discoverPreviewMaxDimension = 256
	discoverMaxCandidatesToFetch = 8
)

type discoverIconsRequest struct {
	URL string `json:"url"`
}

type discoveredIconCandidate struct {
	SourceURL      string `json:"sourceUrl"`
	PreviewDataURL string `json:"previewDataUrl,omitempty"`
	Source         string `json:"source"`
	Rel            string `json:"rel,omitempty"`
	Sizes          string `json:"sizes,omitempty"`
	MimeType       string `json:"mimeType,omitempty"`
	Score          int    `json:"score"`
}

type discoverIconsResponse struct {
	Success    bool                      `json:"success"`
	FinalURL   string                    `json:"finalUrl"`
	IsPrivate  bool                      `json:"isPrivate"`
	Title      string                    `json:"title,omitempty"`
	SiteName   string                    `json:"siteName,omitempty"`
	PageStatus int                       `json:"pageStatus"`
	Icons      []discoveredIconCandidate `json:"icons"`
}

type rawDiscoveredCandidate struct {
	URL    string
	Source string
	Rel    string
	Sizes  string
	Type   string
	Score  int
}

type parsedHTMLMetadata struct {
	Title       string
	SiteName    string
	ManifestURL string
	Candidates  []rawDiscoveredCandidate
}

type webManifestDoc struct {
	Name      string `json:"name"`
	ShortName string `json:"short_name"`
	Icons     []struct {
		Src   string `json:"src"`
		Sizes string `json:"sizes"`
		Type  string `json:"type"`
	} `json:"icons"`
}

// DiscoverIcons fetches target webpage metadata and discovers real icon candidates (auth-required, read-only).
func DiscoverIcons(c *gin.Context) {
	var req discoverIconsRequest
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.URL) == "" {
		respondIconError(c, &iconError{
			Status:  http.StatusBadRequest,
			Code:    "invalid_payload",
			Message: "url is required",
			Err:     err,
		})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), discoverTotalTimeout)
	defer cancel()

	parsedTarget, isPrivate, iconErr := validateIconTargetURL(ctx, req.URL)
	if iconErr != nil {
		respondIconError(c, iconErr)
		return
	}

	client := newSafeIconHTTPClient(discoverTotalTimeout, discoverMaxRedirects)
	pageBody, pageCT, pageStatus, finalURLStr, fetchErr := doIconGET(
		ctx,
		client,
		parsedTarget.String(),
		discoverMaxHTMLBytes,
		"text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
	)
	if fetchErr != nil && (fetchErr.Code == "blocked_host" || fetchErr.Code == "invalid_url") {
		respondIconError(c, fetchErr)
		return
	}

	if finalURLStr == "" {
		finalURLStr = parsedTarget.String()
	}
	finalParsed, parseErr := url.Parse(finalURLStr)
	if parseErr != nil {
		finalParsed = parsedTarget
	} else if _, priv, _ := validateIconTargetURL(ctx, finalParsed.String()); priv {
		isPrivate = true
	}

	var meta parsedHTMLMetadata
	if fetchErr == nil && pageStatus >= 200 && pageStatus < 400 && looksLikeHTML(pageCT, pageBody) {
		meta = parseHTMLIconMetadata(pageBody, finalParsed)
		if meta.ManifestURL != "" && ctx.Err() == nil {
			mBody, _, mStatus, mFinalURL, mErr := doIconGET(
				ctx,
				client,
				meta.ManifestURL,
				discoverMaxHTMLBytes,
				"application/manifest+json,application/json;q=0.9,*/*;q=0.8",
			)
			if mErr == nil && mStatus == http.StatusOK && len(mBody) > 0 {
				mBase, err := url.Parse(mFinalURL)
				if err != nil {
					mBase, _ = url.Parse(meta.ManifestURL)
				}
				parseManifestCandidates(mBody, mBase, &meta)
			}
		}
	}

	originBase := &url.URL{Scheme: finalParsed.Scheme, Host: finalParsed.Host}
	fallbackCandidates := buildOriginFallbackCandidates(originBase)

	rawCandidates := dedupeRawCandidates(meta.Candidates)
	if pageStatus == http.StatusUnauthorized || pageStatus == http.StatusForbidden || len(rawCandidates) == 0 {
		rawCandidates = dedupeRawCandidates(append(rawCandidates, fallbackCandidates...))
	}

	results := fetchAndBuildPreviewCandidates(ctx, client, rawCandidates, discoverMaxCandidatesToFetch)

	// If HTML candidates existed but all failed to fetch valid images, still try origin fallbacks.
	if len(results) == 0 && len(meta.Candidates) > 0 && ctx.Err() == nil {
		seenURLs := make(map[string]struct{}, len(rawCandidates))
		for _, cand := range rawCandidates {
			seenURLs[cand.URL] = struct{}{}
		}
		extraFallbacks := make([]rawDiscoveredCandidate, 0, len(fallbackCandidates))
		for _, fb := range fallbackCandidates {
			if _, ok := seenURLs[fb.URL]; !ok {
				extraFallbacks = append(extraFallbacks, fb)
			}
		}
		if len(extraFallbacks) > 0 {
			results = fetchAndBuildPreviewCandidates(ctx, client, extraFallbacks, len(extraFallbacks))
		}
	}

	c.JSON(http.StatusOK, discoverIconsResponse{
		Success:    true,
		FinalURL:   finalParsed.String(),
		IsPrivate:  isPrivate,
		Title:      meta.Title,
		SiteName:   meta.SiteName,
		PageStatus: pageStatus,
		Icons:      results,
	})
}

func looksLikeHTML(contentType string, body []byte) bool {
	ct := strings.ToLower(strings.TrimSpace(contentType))
	if strings.Contains(ct, "text/html") || strings.Contains(ct, "application/xhtml+xml") {
		return true
	}
	if ct != "" && !strings.Contains(ct, "text/plain") {
		return false
	}
	trimmed := strings.ToLower(strings.TrimSpace(string(body)))
	return strings.HasPrefix(trimmed, "<!doctype html") || strings.Contains(trimmed, "<html") || strings.Contains(trimmed, "<head")
}

func parseHTMLIconMetadata(body []byte, pageURL *url.URL) parsedHTMLMetadata {
	meta := parsedHTMLMetadata{}
	baseURL := pageURL

	tokenizer := html.NewTokenizer(bytes.NewReader(body))
	inTitle := false
	var titleBuf strings.Builder
	var ogSiteName, appName string

	for {
		tt := tokenizer.Next()
		switch tt {
		case html.ErrorToken:
			meta.Title = collapseSpaces(titleBuf.String())
			if appName != "" {
				meta.SiteName = appName
			} else {
				meta.SiteName = ogSiteName
			}
			return meta

		case html.StartTagToken, html.SelfClosingTagToken:
			tok := tokenizer.Token()
			tag := strings.ToLower(tok.Data)

			switch tag {
			case "title":
				if tt == html.StartTagToken && titleBuf.Len() == 0 {
					inTitle = true
				}
			case "base":
				if href := getHTMLAttr(tok, "href"); href != "" && pageURL != nil {
					if resolved := resolveDiscoveryURL(pageURL, href); resolved != "" {
						if parsedBase, err := url.Parse(resolved); err == nil {
							baseURL = parsedBase
						}
					}
				}
			case "meta":
				nameAttr := strings.ToLower(getHTMLAttr(tok, "name"))
				propAttr := strings.ToLower(getHTMLAttr(tok, "property"))
				contentAttr := strings.TrimSpace(getHTMLAttr(tok, "content"))
				if contentAttr == "" {
					continue
				}
				switch {
				case nameAttr == "application-name" && appName == "":
					appName = collapseSpaces(contentAttr)
				case propAttr == "og:site_name" && ogSiteName == "":
					ogSiteName = collapseSpaces(contentAttr)
				case propAttr == "og:image":
					if resolved := resolveDiscoveryURL(baseURL, contentAttr); resolved != "" {
						meta.Candidates = append(meta.Candidates, rawDiscoveredCandidate{
							URL:    resolved,
							Source: "og:image",
							Rel:    "og:image",
							Score:  70,
						})
					}
				case nameAttr == "msapplication-tileimage":
					if resolved := resolveDiscoveryURL(baseURL, contentAttr); resolved != "" {
						meta.Candidates = append(meta.Candidates, rawDiscoveredCandidate{
							URL:    resolved,
							Source: "link",
							Rel:    "msapplication-TileImage",
							Score:  82,
						})
					}
				}
			case "link":
				relRaw := strings.ToLower(getHTMLAttr(tok, "rel"))
				href := strings.TrimSpace(getHTMLAttr(tok, "href"))
				if relRaw == "" || href == "" {
					continue
				}
				relTokens := strings.Fields(relRaw)
				sizesAttr := strings.TrimSpace(getHTMLAttr(tok, "sizes"))
				typeAttr := strings.ToLower(strings.TrimSpace(getHTMLAttr(tok, "type")))

				if hasRelToken(relTokens, "manifest") && meta.ManifestURL == "" {
					if resolved := resolveDiscoveryURL(baseURL, href); resolved != "" && !strings.HasPrefix(resolved, "data:") {
						meta.ManifestURL = resolved
					}
					continue
				}

				matchedRel := matchIconRelToken(relTokens)
				if matchedRel == "" {
					continue
				}
				resolved := resolveDiscoveryURL(baseURL, href)
				if resolved == "" {
					continue
				}
				meta.Candidates = append(meta.Candidates, rawDiscoveredCandidate{
					URL:    resolved,
					Source: "link",
					Rel:    matchedRel,
					Sizes:  sizesAttr,
					Type:   typeAttr,
					Score:  scoreDiscoveredCandidate("link", matchedRel, sizesAttr, typeAttr, resolved),
				})
			}

		case html.TextToken:
			if inTitle {
				titleBuf.WriteString(tokenizer.Token().Data)
			}

		case html.EndTagToken:
			if strings.EqualFold(tokenizer.Token().Data, "title") {
				inTitle = false
			}
		}
	}
}

func parseManifestCandidates(body []byte, manifestBase *url.URL, meta *parsedHTMLMetadata) {
	var doc webManifestDoc
	if err := json.Unmarshal(body, &doc); err != nil {
		return
	}
	if meta.SiteName == "" {
		if s := collapseSpaces(doc.ShortName); s != "" {
			meta.SiteName = s
		} else if s := collapseSpaces(doc.Name); s != "" {
			meta.SiteName = s
		}
	}
	for _, icon := range doc.Icons {
		src := strings.TrimSpace(icon.Src)
		if src == "" {
			continue
		}
		resolved := resolveDiscoveryURL(manifestBase, src)
		if resolved == "" {
			continue
		}
		meta.Candidates = append(meta.Candidates, rawDiscoveredCandidate{
			URL:    resolved,
			Source: "manifest",
			Rel:    "manifest",
			Sizes:  strings.TrimSpace(icon.Sizes),
			Type:   strings.ToLower(strings.TrimSpace(icon.Type)),
			Score:  scoreDiscoveredCandidate("manifest", "manifest", icon.Sizes, icon.Type, resolved),
		})
	}
}

func buildOriginFallbackCandidates(origin *url.URL) []rawDiscoveredCandidate {
	if origin == nil || origin.Scheme == "" || origin.Host == "" {
		return nil
	}
	paths := []struct {
		path  string
		score int
	}{
		{"/favicon.svg", 65},
		{"/apple-touch-icon.png", 60},
		{"/favicon.ico", 50},
	}
	out := make([]rawDiscoveredCandidate, 0, len(paths))
	for _, item := range paths {
		out = append(out, rawDiscoveredCandidate{
			URL:    resolveDiscoveryURL(origin, item.path),
			Source: "fallback",
			Rel:    "fallback",
			Score:  item.score,
		})
	}
	return out
}

func getHTMLAttr(tok html.Token, name string) string {
	for _, attr := range tok.Attr {
		if strings.EqualFold(attr.Key, name) {
			return attr.Val
		}
	}
	return ""
}

func hasRelToken(tokens []string, target string) bool {
	for _, tok := range tokens {
		if tok == target {
			return true
		}
	}
	return false
}

func matchIconRelToken(tokens []string) string {
	switch {
	case hasRelToken(tokens, "apple-touch-icon"):
		return "apple-touch-icon"
	case hasRelToken(tokens, "apple-touch-icon-precomposed"):
		return "apple-touch-icon-precomposed"
	case hasRelToken(tokens, "icon"):
		if hasRelToken(tokens, "shortcut") {
			return "shortcut icon"
		}
		return "icon"
	case hasRelToken(tokens, "mask-icon"):
		return "mask-icon"
	default:
		return ""
	}
}

func resolveDiscoveryURL(base *url.URL, raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if strings.HasPrefix(strings.ToLower(trimmed), "data:") {
		return trimmed
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	if parsed.IsAbs() {
		if parsed.Scheme != "http" && parsed.Scheme != "https" {
			return ""
		}
		return parsed.String()
	}
	if base == nil {
		return ""
	}
	resolved := base.ResolveReference(parsed)
	if resolved.Scheme != "http" && resolved.Scheme != "https" {
		return ""
	}
	return resolved.String()
}

func collapseSpaces(s string) string {
	return strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
}

func parseMaxIconDimension(sizes string) int {
	maxDim := 0
	for _, part := range strings.Fields(strings.ToLower(sizes)) {
		if part == "any" {
			return 512
		}
		pieces := strings.Split(part, "x")
		if len(pieces) != 2 {
			continue
		}
		w, err1 := strconv.Atoi(pieces[0])
		h, err2 := strconv.Atoi(pieces[1])
		if err1 == nil && err2 == nil {
			if w > maxDim {
				maxDim = w
			}
			if h > maxDim {
				maxDim = h
			}
		}
	}
	return maxDim
}

func scoreDiscoveredCandidate(source, rel, sizes, mimeType, rawURL string) int {
	score := 90
	switch source {
	case "link":
		score = 120
	case "manifest":
		score = 115
	case "og:image":
		score = 70
	case "fallback":
		score = 55
	}
	if strings.Contains(rel, "apple-touch-icon") {
		score += 15
	} else if rel == "mask-icon" {
		score -= 10
	}
	lowerURL := strings.ToLower(rawURL)
	if strings.Contains(mimeType, "svg") || strings.HasSuffix(strings.Split(lowerURL, "?")[0], ".svg") || strings.HasPrefix(lowerURL, "data:image/svg+xml") {
		score += 25
	}
	dim := parseMaxIconDimension(sizes)
	switch {
	case dim >= 180:
		score += 20
	case dim >= 96:
		score += 14
	case dim >= 48:
		score += 8
	case dim > 0 && dim < 24:
		score -= 10
	}
	return score
}

func dedupeRawCandidates(items []rawDiscoveredCandidate) []rawDiscoveredCandidate {
	byURL := make(map[string]rawDiscoveredCandidate, len(items))
	for _, item := range items {
		if item.URL == "" {
			continue
		}
		if existing, ok := byURL[item.URL]; !ok || item.Score > existing.Score {
			byURL[item.URL] = item
		}
	}
	deduped := make([]rawDiscoveredCandidate, 0, len(byURL))
	for _, item := range byURL {
		deduped = append(deduped, item)
	}
	sort.SliceStable(deduped, func(i, j int) bool {
		return deduped[i].Score > deduped[j].Score
	})
	return deduped
}

func fetchAndBuildPreviewCandidates(ctx context.Context, client *http.Client, candidates []rawDiscoveredCandidate, limit int) []discoveredIconCandidate {
	if len(candidates) == 0 || limit <= 0 {
		return nil
	}
	if len(candidates) > limit {
		candidates = candidates[:limit]
	}

	type indexedResult struct {
		ok   bool
		item discoveredIconCandidate
	}
	results := make([]indexedResult, len(candidates))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 4)

	for i, cand := range candidates {
		wg.Add(1)
		go func(idx int, c rawDiscoveredCandidate) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			built, ok := buildSinglePreviewCandidate(ctx, client, c)
			if ok {
				results[idx] = indexedResult{ok: true, item: built}
			}
		}(i, cand)
	}
	wg.Wait()

	out := make([]discoveredIconCandidate, 0, len(candidates))
	seenPreviews := make(map[string]struct{})
	for _, r := range results {
		if !r.ok {
			continue
		}
		if _, dup := seenPreviews[r.item.PreviewDataURL]; dup {
			continue
		}
		seenPreviews[r.item.PreviewDataURL] = struct{}{}
		out = append(out, r.item)
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Score > out[j].Score
	})
	return out
}

func buildSinglePreviewCandidate(ctx context.Context, client *http.Client, cand rawDiscoveredCandidate) (discoveredIconCandidate, bool) {
	var (
		content     []byte
		contentType string
	)

	if strings.HasPrefix(strings.ToLower(cand.URL), "data:") {
		decoded, ct, err := decodeAnyIconDataURL(cand.URL)
		if err != nil || len(decoded) == 0 {
			return discoveredIconCandidate{}, false
		}
		content = decoded
		contentType = ct
	} else {
		body, ct, statusCode, _, err := doIconGET(
			ctx,
			client,
			cand.URL,
			discoverMaxIconBytes,
			"image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
		)
		if err != nil || statusCode != http.StatusOK || len(body) == 0 {
			return discoveredIconCandidate{}, false
		}
		content = body
		contentType = ct
	}

	ext := resolveImageExtension(contentType, content)
	if ext == "" {
		return discoveredIconCandidate{}, false
	}

	if ext == ".svg" {
		if err := validateSafeSVG(content); err != nil {
			return discoveredIconCandidate{}, false
		}
		contentType = "image/svg+xml"
	} else {
		if len(content) > discoverPreviewInlineLimit {
			resized, resizedType, resizedExt, ok, err := resizeRasterToWebPPreview(content, contentType, ext, discoverPreviewMaxDimension)
			if err != nil || !ok || len(resized) > discoverPreviewInlineLimit {
				return discoveredIconCandidate{}, false
			}
			content = resized
			contentType = resizedType
			ext = resizedExt
		}
		if normalized := mimeTypeFromExt(ext); normalized != "" {
			contentType = normalized
		}
	}

	if contentType == "" {
		contentType = "application/octet-stream"
	}

	previewDataURL := "data:" + contentType + ";base64," + base64.StdEncoding.EncodeToString(content)
	return discoveredIconCandidate{
		SourceURL:      cand.URL,
		PreviewDataURL: previewDataURL,
		Source:         cand.Source,
		Rel:            cand.Rel,
		Sizes:          cand.Sizes,
		MimeType:       contentType,
		Score:          cand.Score,
	}, true
}

// decodeAnyIconDataURL decodes both base64 and non-base64 (e.g. utf8/url-encoded SVG) data URLs.
func decodeAnyIconDataURL(raw string) ([]byte, string, *iconError) {
	if !strings.HasPrefix(strings.ToLower(raw), "data:") {
		return nil, "", &iconError{Status: http.StatusBadRequest, Code: "invalid_data_url", Message: "Invalid dataUrl"}
	}
	comma := strings.Index(raw, ",")
	if comma <= 5 {
		return nil, "", &iconError{Status: http.StatusBadRequest, Code: "invalid_data_url", Message: "Invalid dataUrl"}
	}
	meta := raw[5:comma]
	dataPart := raw[comma+1:]
	if strings.Contains(strings.ToLower(meta), ";base64") {
		return decodeIconDataURL(raw)
	}
	baseType := strings.TrimSpace(strings.Split(meta, ";")[0])
	if baseType != "image/svg+xml" {
		return nil, "", &iconError{Status: http.StatusBadRequest, Code: "data_url_not_base64", Message: "Non-SVG dataUrl must be base64 encoded"}
	}
	decodedStr, err := url.PathUnescape(dataPart)
	if err != nil {
		decodedStr = dataPart
	}
	decoded := []byte(decodedStr)
	if len(decoded) > discoverMaxIconBytes {
		return nil, "", &iconError{Status: http.StatusRequestEntityTooLarge, Code: "icon_too_large", Message: "Icon exceeds size limit"}
	}
	return decoded, baseType, nil
}
