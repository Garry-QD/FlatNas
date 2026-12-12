package handlers

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

const (
	luckyImportTimeout      = 15 * time.Second
	luckyIconProbeTimeout   = 2500 * time.Millisecond
	luckyMaxResponseBytes   = 4 * 1024 * 1024
	luckyRSAChunkUTF8Bytes  = 120
)

type LuckyImportRequest struct {
	BaseURL    string `json:"baseUrl"`
	AuthMode   string `json:"authMode"` // "password" | "openToken"
	Account    string `json:"account"`
	Password   string `json:"password"`
	TwoFA      string `json:"twoFA"`
	OpenToken  string `json:"openToken"`
	ProbeIcons *bool  `json:"probeIcons"`
}

type LuckyWebServiceItem struct {
	RuleKey        string   `json:"ruleKey"`
	RuleName       string   `json:"ruleName"`
	SubKey         string   `json:"subKey"`
	Title          string   `json:"title"`
	WebServiceType string   `json:"webServiceType"`
	Enabled        bool     `json:"enabled"`
	RuleEnabled    bool     `json:"ruleEnabled"`
	ListenPort     int      `json:"listenPort"`
	EnableTLS      bool     `json:"enableTLS"`
	URL            string   `json:"url"`
	LanURL         string   `json:"lanUrl"`
	Domains        []string `json:"domains,omitempty"`
	Locations      []string `json:"locations,omitempty"`
	IconPreview    string   `json:"iconPreview,omitempty"`
}

type luckyChallengeResp struct {
	Ret         int    `json:"ret"`
	Msg         string `json:"msg"`
	ChallengeID string `json:"challengeId"`
	Nonce       string `json:"nonce"`
	PublicKey   string `json:"publicKey"`
}

type luckyLoginResp struct {
	Ret     int    `json:"ret"`
	Msg     string `json:"msg"`
	Need2FA bool   `json:"need2FA"`
	Token   string `json:"token"`
}

type luckyProxySubRule struct {
	Key            string   `json:"Key"`
	WebServiceType string   `json:"WebServiceType"`
	Enable         bool     `json:"Enable"`
	Remark         string   `json:"Remark"`
	Domains        []string `json:"Domains"`
	Locations      []string `json:"Locations"`
}

type luckyMainRule struct {
	RuleKey      string              `json:"RuleKey"`
	RuleName     string              `json:"RuleName"`
	ListenPort   int                 `json:"ListenPort"`
	EnableTLS    bool                `json:"EnableTLS"`
	Enable       bool                `json:"Enable"`
	DefaultProxy *luckyProxySubRule  `json:"DefaultProxy"`
	ProxyList    []luckyProxySubRule `json:"ProxyList"`
}

type luckyRulesResp struct {
	Ret      int             `json:"ret"`
	Msg      string          `json:"msg"`
	RuleList []luckyMainRule `json:"ruleList"`
}

func normalizeLuckyBaseURL(raw string) (*url.URL, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, fmt.Errorf("请输入 Lucky 面板地址")
	}
	if !strings.Contains(trimmed, "://") {
		trimmed = "http://" + trimmed
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" {
		return nil, fmt.Errorf("Lucky 面板地址格式无效")
	}
	parsed.Fragment = ""
	parsed.RawQuery = ""
	parsed.Path = strings.TrimRight(parsed.Path, "/")
	return parsed, nil
}

func encryptLuckyChallengePayload(publicKeyPEM, account, password, twoFA, challengeID, nonce string) (string, error) {
	block, _ := pem.Decode([]byte(publicKeyPEM))
	if block == nil {
		return "", fmt.Errorf("Lucky 登录公钥格式无效")
	}
	pubAny, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return "", fmt.Errorf("解析 Lucky 登录公钥失败: %w", err)
	}
	pub, ok := pubAny.(*rsa.PublicKey)
	if !ok {
		return "", fmt.Errorf("Lucky 公钥不是有效的 RSA 公钥")
	}

	payloadBytes, err := json.Marshal(map[string]string{
		"account":     account,
		"password":    password,
		"twoFA":       twoFA,
		"challengeId": challengeID,
		"nonce":       nonce,
	})
	if err != nil {
		return "", err
	}

	var encParts []string
	var cur strings.Builder
	for _, r := range string(payloadBytes) {
		runeStr := string(r)
		if cur.Len()+len(runeStr) > luckyRSAChunkUTF8Bytes && cur.Len() > 0 {
			enc, err := rsa.EncryptPKCS1v15(rand.Reader, pub, []byte(cur.String()))
			if err != nil {
				return "", fmt.Errorf("加密 Lucky 登录信息失败: %w", err)
			}
			encParts = append(encParts, base64.StdEncoding.EncodeToString(enc))
			cur.Reset()
		}
		cur.WriteString(runeStr)
	}
	if cur.Len() > 0 {
		enc, err := rsa.EncryptPKCS1v15(rand.Reader, pub, []byte(cur.String()))
		if err != nil {
			return "", fmt.Errorf("加密 Lucky 登录信息失败: %w", err)
		}
		encParts = append(encParts, base64.StdEncoding.EncodeToString(enc))
	}
	return strings.Join(encParts, "."), nil
}

func buildLuckyExternalURL(domain string, listenPort int, enableTLS bool) string {
	clean := strings.TrimSpace(domain)
	if clean == "" {
		return ""
	}
	// Strip wildcard prefix if user configured wildcard subdomain rule
	clean = strings.TrimPrefix(clean, "*.")
	if strings.Contains(clean, "://") {
		return clean
	}
	scheme := "http"
	if enableTLS {
		scheme = "https"
	}
	if listenPort <= 0 || (scheme == "http" && listenPort == 80) || (scheme == "https" && listenPort == 443) {
		return fmt.Sprintf("%s://%s", scheme, clean)
	}
	return fmt.Sprintf("%s://%s:%d", scheme, clean, listenPort)
}

func doLuckyJSONRequest(ctx context.Context, client *http.Client, method, targetURL string, bodyBytes []byte, headers map[string]string) ([]byte, int, error) {
	var bodyReader io.Reader
	if len(bodyBytes) > 0 {
		bodyReader = bytes.NewReader(bodyBytes)
	}
	req, err := http.NewRequestWithContext(ctx, method, targetURL, bodyReader)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("User-Agent", defaultIconUserAgent)
	if len(bodyBytes) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()

	data, err := io.ReadAll(io.LimitReader(resp.Body, luckyMaxResponseBytes+1))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	if int64(len(data)) > luckyMaxResponseBytes {
		return nil, resp.StatusCode, fmt.Errorf("Lucky 返回数据过大")
	}
	return data, resp.StatusCode, nil
}

func fetchLuckyRulesViaClient(ctx context.Context, client *http.Client, baseURL string, req LuckyImportRequest) ([]luckyMainRule, *iconError) {
	authMode := strings.ToLower(strings.TrimSpace(req.AuthMode))
	if authMode == "" {
		if strings.TrimSpace(req.OpenToken) != "" && strings.TrimSpace(req.Password) == "" {
			authMode = "opentoken"
		} else {
			authMode = "password"
		}
	}

	ruleHeaders := map[string]string{}
	if authMode == "opentoken" {
		tok := strings.TrimSpace(req.OpenToken)
		if tok == "" {
			return nil, &iconError{Status: http.StatusBadRequest, Code: "missing_open_token", Message: "请填写 Lucky OpenToken"}
		}
		ruleHeaders["openToken"] = tok
	} else {
		account := strings.TrimSpace(req.Account)
		if account == "" || req.Password == "" {
			return nil, &iconError{Status: http.StatusBadRequest, Code: "missing_credentials", Message: "请填写 Lucky 账号和密码"}
		}

		sb := make([]byte, 32)
		if _, err := rand.Read(sb); err != nil {
			return nil, &iconError{Status: http.StatusInternalServerError, Code: "session_gen_failed", Message: "生成登录会话失败", Err: err}
		}
		loginSession := hex.EncodeToString(sb)

		chBytes, chStatus, err := doLuckyJSONRequest(ctx, client, http.MethodGet, baseURL+"/api/login/challenge", nil, map[string]string{
			"Lucky-Login-Session": loginSession,
		})
		if err != nil {
			return nil, &iconError{Status: http.StatusBadGateway, Code: "lucky_unreachable", Message: "无法连接 Lucky 服务，请检查地址与端口是否正确", Err: err}
		}
		if chStatus == http.StatusNotFound {
			return nil, &iconError{Status: http.StatusBadRequest, Code: "lucky_path_invalid", Message: "未找到 Lucky 登录接口，请确认地址中包含正确的安全入口路径"}
		}

		var ch luckyChallengeResp
		if err := json.Unmarshal(chBytes, &ch); err != nil || ch.Ret != 0 || ch.ChallengeID == "" {
			msg := strings.TrimSpace(ch.Msg)
			if msg == "" {
				msg = "获取 Lucky 登录挑战失败，请检查面板地址或安全入口路径"
			}
			return nil, &iconError{Status: http.StatusBadGateway, Code: "lucky_challenge_failed", Message: msg, Err: err}
		}

		cipherText, err := encryptLuckyChallengePayload(ch.PublicKey, account, req.Password, strings.TrimSpace(req.TwoFA), ch.ChallengeID, ch.Nonce)
		if err != nil {
			return nil, &iconError{Status: http.StatusBadGateway, Code: "lucky_encrypt_failed", Message: err.Error(), Err: err}
		}

		loginBody, _ := json.Marshal(map[string]string{
			"challengeId": ch.ChallengeID,
			"cipherText":  cipherText,
		})
		loginBytes, _, err := doLuckyJSONRequest(ctx, client, http.MethodPost, baseURL+"/api/login", loginBody, map[string]string{
			"Lucky-Login-Session": loginSession,
		})
		if err != nil {
			return nil, &iconError{Status: http.StatusBadGateway, Code: "lucky_login_failed", Message: "Lucky 登录请求失败", Err: err}
		}

		var lr luckyLoginResp
		if err := json.Unmarshal(loginBytes, &lr); err != nil {
			return nil, &iconError{Status: http.StatusBadGateway, Code: "lucky_login_invalid", Message: "解析 Lucky 登录响应失败", Err: err}
		}
		if lr.Ret != 0 || strings.TrimSpace(lr.Token) == "" {
			msg := strings.TrimSpace(lr.Msg)
			if lr.Need2FA && strings.TrimSpace(req.TwoFA) == "" {
				msg = "该 Lucky 账号开启了两步验证，请填写 2FA 验证码"
			} else if msg == "" {
				msg = "Lucky 登录失败，请检查账号、密码或安全入口"
			}
			return nil, &iconError{Status: http.StatusUnauthorized, Code: "lucky_auth_failed", Message: msg}
		}
		ruleHeaders["Lucky-Admin-Token"] = lr.Token
	}

	rulesBytes, rulesStatus, err := doLuckyJSONRequest(ctx, client, http.MethodGet, baseURL+"/api/webservice/rules", nil, ruleHeaders)
	if err != nil {
		return nil, &iconError{Status: http.StatusBadGateway, Code: "lucky_rules_fetch_failed", Message: "拉取 Lucky Web 服务规则失败", Err: err}
	}
	if rulesStatus == http.StatusUnauthorized || rulesStatus == http.StatusForbidden {
		return nil, &iconError{Status: http.StatusUnauthorized, Code: "lucky_auth_rejected", Message: "Lucky 鉴权失效或无权访问 Web 服务规则"}
	}

	var parsed luckyRulesResp
	if err := json.Unmarshal(rulesBytes, &parsed); err != nil {
		return nil, &iconError{Status: http.StatusBadGateway, Code: "lucky_rules_parse_failed", Message: "解析 Lucky Web 服务规则失败", Err: err}
	}
	if parsed.Ret != 0 {
		msg := strings.TrimSpace(parsed.Msg)
		if msg == "" {
			msg = "Lucky 返回规则列表错误"
		}
		return nil, &iconError{Status: http.StatusBadGateway, Code: "lucky_rules_error", Message: msg}
	}
	return parsed.RuleList, nil
}

func extractLuckyWebServiceItems(rules []luckyMainRule) []LuckyWebServiceItem {
	items := make([]LuckyWebServiceItem, 0)
	appendSub := func(rule luckyMainRule, sub luckyProxySubRule) {
		var extURL string
		for _, d := range sub.Domains {
			if candidate := buildLuckyExternalURL(d, rule.ListenPort, rule.EnableTLS); candidate != "" {
				extURL = candidate
				break
			}
		}
		var lanURL string
		for _, loc := range sub.Locations {
			trimmed := strings.TrimSpace(loc)
			if strings.HasPrefix(strings.ToLower(trimmed), "http://") || strings.HasPrefix(strings.ToLower(trimmed), "https://") {
				lanURL = trimmed
				break
			}
		}
		// Skip empty placeholder rules with neither external domain nor backend location
		if extURL == "" && lanURL == "" {
			return
		}
		title := strings.TrimSpace(sub.Remark)
		if title == "" && len(sub.Domains) > 0 {
			title = strings.TrimSpace(sub.Domains[0])
		}
		if title == "" {
			title = strings.TrimSpace(rule.RuleName)
		}
		if title == "" {
			title = fmt.Sprintf("Lucky :%d", rule.ListenPort)
		}
		items = append(items, LuckyWebServiceItem{
			RuleKey:        rule.RuleKey,
			RuleName:       rule.RuleName,
			SubKey:         sub.Key,
			Title:          title,
			WebServiceType: sub.WebServiceType,
			Enabled:        sub.Enable,
			RuleEnabled:    rule.Enable,
			ListenPort:     rule.ListenPort,
			EnableTLS:      rule.EnableTLS,
			URL:            extURL,
			LanURL:         lanURL,
			Domains:        sub.Domains,
			Locations:      sub.Locations,
		})
	}

	for _, rule := range rules {
		for _, sub := range rule.ProxyList {
			appendSub(rule, sub)
		}
		if rule.DefaultProxy != nil && rule.DefaultProxy.Enable {
			appendSub(rule, *rule.DefaultProxy)
		}
	}
	return items
}

func probeLuckyItemIcons(ctx context.Context, client *http.Client, items []LuckyWebServiceItem) {
	if len(items) == 0 {
		return
	}
	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)

	for i := range items {
		target := strings.TrimSpace(items[i].LanURL)
		if target == "" {
			target = strings.TrimSpace(items[i].URL)
		}
		if target == "" {
			continue
		}
		wg.Add(1)
		go func(idx int, targetURL string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}

			probeCtx, cancel := context.WithTimeout(ctx, luckyIconProbeTimeout)
			defer cancel()

			parsedTarget, _, iconErr := validateIconTargetURL(probeCtx, targetURL)
			if iconErr != nil {
				return
			}

			pageBody, pageCT, pageStatus, finalURLStr, fetchErr := doIconGET(
				probeCtx,
				client,
				parsedTarget.String(),
				discoverMaxHTMLBytes,
				"text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
			)

			finalParsed := parsedTarget
			if finalURLStr != "" {
				if fp, err := url.Parse(finalURLStr); err == nil {
					finalParsed = fp
				}
			}

			var candidates []rawDiscoveredCandidate
			if fetchErr == nil && pageStatus >= 200 && pageStatus < 400 && looksLikeHTML(pageCT, pageBody) {
				meta := parseHTMLIconMetadata(pageBody, finalParsed)
				candidates = meta.Candidates
				if items[idx].Title == "" && meta.Title != "" {
					items[idx].Title = meta.Title
				}
			}
			originBase := &url.URL{Scheme: finalParsed.Scheme, Host: finalParsed.Host}
			candidates = dedupeRawCandidates(append(candidates, buildOriginFallbackCandidates(originBase)...))

			// Try top 3 candidates quickly to get the best previewable icon
			maxTry := 3
			if len(candidates) < maxTry {
				maxTry = len(candidates)
			}
			for _, cand := range candidates[:maxTry] {
				if built, ok := buildSinglePreviewCandidate(probeCtx, client, cand); ok && built.PreviewDataURL != "" {
					items[idx].IconPreview = built.PreviewDataURL
					break
				}
			}
		}(i, target)
	}
	wg.Wait()
}

// FetchLuckyWebServices authenticates with a Lucky instance and lists its configured Web service rules.
func FetchLuckyWebServices(c *gin.Context) {
	var req LuckyImportRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		respondIconError(c, &iconError{
			Status:  http.StatusBadRequest,
			Code:    "invalid_payload",
			Message: "请求参数无效",
			Err:     err,
		})
		return
	}

	parsedBase, err := normalizeLuckyBaseURL(req.BaseURL)
	if err != nil {
		respondIconError(c, &iconError{
			Status:  http.StatusBadRequest,
			Code:    "invalid_url",
			Message: err.Error(),
			Err:     err,
		})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), luckyImportTimeout)
	defer cancel()

	if _, _, iconErr := validateAndResolveIconHost(ctx, parsedBase.Hostname()); iconErr != nil {
		respondIconError(c, iconErr)
		return
	}

	client := newSafeIconHTTPClient(luckyImportTimeout, 3)
	rules, fetchErr := fetchLuckyRulesViaClient(ctx, client, parsedBase.String(), req)
	if fetchErr != nil {
		respondIconError(c, fetchErr)
		return
	}

	items := extractLuckyWebServiceItems(rules)
	shouldProbeIcons := true
	if req.ProbeIcons != nil {
		shouldProbeIcons = *req.ProbeIcons
	}
	if shouldProbeIcons && len(items) > 0 {
		probeLuckyItemIcons(ctx, client, items)
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"baseUrl": parsedBase.String(),
		"count":   len(items),
		"items":   items,
	})
}
