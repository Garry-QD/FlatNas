package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"flatnasgo-backend/config"

	"github.com/gin-gonic/gin"
)

func makeTinyPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: uint8((x * 37) % 255), G: uint8((y * 53) % 255), B: 180, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png encode: %v", err)
	}
	return buf.Bytes()
}

func makeOversizedPNG(t *testing.T, minBytes int) []byte {
	t.Helper()
	w, h := 440, 440
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	state := uint32(0x12345678)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			// Xorshift32 pseudo-random noise so PNG stays between 512KB and 2MB
			state ^= state << 13
			state ^= state >> 17
			state ^= state << 5
			img.Set(x, y, color.RGBA{
				R: uint8(state),
				G: uint8(state >> 8),
				B: uint8(state >> 16),
				A: 255,
			})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png encode: %v", err)
	}
	if buf.Len() <= minBytes || buf.Len() >= discoverMaxIconBytes {
		t.Fatalf("expected PNG in (%d, %d) bytes, got %d", minBytes, discoverMaxIconBytes, buf.Len())
	}
	return buf.Bytes()
}

func TestIsBlockedIconIP(t *testing.T) {
	oldHook := allowLoopbackForIconTests
	allowLoopbackForIconTests = false
	defer func() { allowLoopbackForIconTests = oldHook }()

	allowed := []string{
		"192.168.1.10",
		"10.0.0.5",
		"172.16.8.9",
		"172.31.255.254",
		"100.64.0.1",
		"100.127.255.254",
		"1.1.1.1",
		"8.8.8.8",
	}
	for _, raw := range allowed {
		ip := net.ParseIP(raw)
		if isBlockedIconIP(ip) {
			t.Fatalf("expected %s to be allowed", raw)
		}
	}

	blocked := []string{
		"127.0.0.1",
		"127.0.1.1",
		"::1",
		"0.0.0.0",
		"0.1.2.3",
		"169.254.169.254",
		"169.254.10.20",
		"100.100.100.200",
		"224.0.0.1",
		"255.255.255.255",
		"fe80::1",
		"fd00:ec2::254",
	}
	for _, raw := range blocked {
		ip := net.ParseIP(raw)
		if !isBlockedIconIP(ip) {
			t.Fatalf("expected %s to be blocked", raw)
		}
	}
}

func TestDiscoverIconsBlocksUnsafeTargetsAndSchemes(t *testing.T) {
	gin.SetMode(gin.TestMode)
	oldHook := allowLoopbackForIconTests
	allowLoopbackForIconTests = false
	defer func() { allowLoopbackForIconTests = oldHook }()

	r := gin.New()
	r.POST("/api/discover-icons", DiscoverIcons)

	cases := []string{
		"http://169.254.169.254/latest/meta-data/",
		"http://100.100.100.200/latest/meta-data/",
		"http://127.0.0.1:8080/",
		"http://localhost:8080/",
		"http://[::1]:8080/",
		"http://[fd00:ec2::254]/",
		"file:///etc/passwd",
		"ftp://example.com/icon.png",
	}

	for _, target := range cases {
		body, _ := json.Marshal(map[string]string{"url": target})
		req := httptest.NewRequest(http.MethodPost, "/api/discover-icons", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusForbidden && w.Code != http.StatusBadRequest {
			t.Fatalf("expected 403/400 for %s, got %d (%s)", target, w.Code, w.Body.String())
		}
	}
}

func TestDiscoverIconsHTMLManifestSVGResizeAndReadOnly(t *testing.T) {
	gin.SetMode(gin.TestMode)
	oldIconDir := config.IconCacheDir
	tempCacheDir := t.TempDir()
	config.IconCacheDir = tempCacheDir
	defer func() { config.IconCacheDir = oldIconDir }()

	oldHook := allowLoopbackForIconTests
	allowLoopbackForIconTests = true
	defer func() { allowLoopbackForIconTests = oldHook }()

	smallPNG := makeTinyPNG(t, 48, 48)
	bigPNG := makeOversizedPNG(t, discoverPreviewInlineLimit+2048)

	var srv *httptest.Server
	srv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(`<!doctype html>
<html>
<head>
  <title>  My Self-Hosted NAS  </title>
  <meta name="application-name" content="FlatNAS Test">
  <link rel="shortcut icon" href="/assets/custom-brand.png">
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><circle cx='8' cy='8' r='6'/></svg>">
  <link rel="icon" type="image/svg+xml" href="/unsafe.svg">
  <link rel="manifest" href="/sub/manifest.webmanifest">
  <meta property="og:image" content="/big-cover.png">
</head>
<body>hello</body>
</html>`))
		case "/assets/custom-brand.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(smallPNG)
		case "/unsafe.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write([]byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`))
		case "/sub/manifest.webmanifest":
			w.Header().Set("Content-Type", "application/manifest+json")
			_, _ = w.Write([]byte(`{"name":"Manifest App","icons":[{"src":"icons/app-192.png","sizes":"192x192","type":"image/png"}]}`))
		case "/sub/icons/app-192.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(smallPNG)
		case "/big-cover.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(bigPNG)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	// Also verify internal domain resolving to private/loopback works with self-signed TLS
	oldLookup := iconLookupIPAddr
	iconLookupIPAddr = func(ctx context.Context, host string) ([]net.IPAddr, error) {
		if host == "nas.lan.test" {
			return []net.IPAddr{{IP: net.ParseIP("127.0.0.1")}}, nil
		}
		return net.DefaultResolver.LookupIPAddr(ctx, host)
	}
	defer func() { iconLookupIPAddr = oldLookup }()

	r := gin.New()
	r.POST("/api/discover-icons", DiscoverIcons)

	targetURL := strings.Replace(srv.URL, "127.0.0.1", "nas.lan.test", 1)
	body, _ := json.Marshal(map[string]string{"url": targetURL})
	req := httptest.NewRequest(http.MethodPost, "/api/discover-icons", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var resp discoverIconsResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if !resp.Success || resp.Title != "My Self-Hosted NAS" || resp.SiteName != "FlatNAS Test" {
		t.Fatalf("unexpected metadata: %+v", resp)
	}

	hasManifestRel := false
	hasInlineSVG := false
	hasResizedWebP := false
	for _, icon := range resp.Icons {
		if !strings.HasPrefix(icon.PreviewDataURL, "data:image/") {
			t.Fatalf("expected previewDataUrl, got %q", icon.PreviewDataURL)
		}
		if strings.Contains(icon.SourceURL, "/unsafe.svg") {
			t.Fatalf("unsafe SVG must be filtered out")
		}
		if strings.HasSuffix(icon.SourceURL, "/sub/icons/app-192.png") {
			hasManifestRel = true
		}
		if icon.MimeType == "image/svg+xml" {
			hasInlineSVG = true
		}
		if strings.HasSuffix(icon.SourceURL, "/big-cover.png") && icon.MimeType == "image/webp" {
			hasResizedWebP = true
		}
	}
	if !hasManifestRel || !hasInlineSVG || !hasResizedWebP {
		t.Fatalf("expected manifest relative(%v), inline SVG(%v), resized WebP(%v); got %+v", hasManifestRel, hasInlineSVG, hasResizedWebP, resp.Icons)
	}

	// Strictly read-only: IconCacheDir must remain completely empty!
	entries, err := os.ReadDir(tempCacheDir)
	if err != nil {
		t.Fatalf("readdir: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("discover-icons must not write files to IconCacheDir, found %d", len(entries))
	}
}

func TestDiscoverIconsFallbackOn401AndEmpty200AndRedirectSafety(t *testing.T) {
	gin.SetMode(gin.TestMode)
	oldHook := allowLoopbackForIconTests
	allowLoopbackForIconTests = true
	defer func() { allowLoopbackForIconTests = oldHook }()

	smallPNG := makeTinyPNG(t, 32, 32)
	icoBytes := []byte{0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10, 0x00, 0x00, 0x01, 0x00, 0x20, 0x00, 0x04, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/auth-wall":
			w.WriteHeader(http.StatusUnauthorized)
		case "/plain-200":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(`<html><head><title>Plain App</title></head><body>no link tags</body></html>`))
		case "/redirect-meta":
			http.Redirect(w, r, "http://169.254.169.254/latest/meta-data/", http.StatusFound)
		case "/redir-1":
			http.Redirect(w, r, "/redir-2", http.StatusFound)
		case "/redir-2":
			http.Redirect(w, r, "/redir-3", http.StatusFound)
		case "/redir-3":
			http.Redirect(w, r, "/redir-4", http.StatusFound)
		case "/redir-4":
			w.WriteHeader(http.StatusOK)
		case "/apple-touch-icon.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(smallPNG)
		case "/favicon.ico":
			w.Header().Set("Content-Type", "image/x-icon")
			_, _ = w.Write(icoBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	r := gin.New()
	r.POST("/api/discover-icons", DiscoverIcons)

	// 1. 401 still probes fallback paths
	for _, path := range []string{"/auth-wall", "/plain-200"} {
		body, _ := json.Marshal(map[string]string{"url": srv.URL + path})
		req := httptest.NewRequest(http.MethodPost, "/api/discover-icons", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("%s expected 200, got %d: %s", path, w.Code, w.Body.String())
		}
		var resp discoverIconsResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal %s: %v", path, err)
		}
		if len(resp.Icons) < 2 {
			t.Fatalf("%s expected fallback icons (apple-touch-icon + favicon.ico), got %d", path, len(resp.Icons))
		}
	}

	// 2. Redirect to 169.254.169.254 must be blocked
	bodyMeta, _ := json.Marshal(map[string]string{"url": srv.URL + "/redirect-meta"})
	reqMeta := httptest.NewRequest(http.MethodPost, "/api/discover-icons", bytes.NewReader(bodyMeta))
	reqMeta.Header.Set("Content-Type", "application/json")
	wMeta := httptest.NewRecorder()
	r.ServeHTTP(wMeta, reqMeta)
	if wMeta.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for redirect to metadata IP, got %d (%s)", wMeta.Code, wMeta.Body.String())
	}

	// 3. Verify 3-redirect cap blocks /redir-1 -> /redir-2 -> /redir-3 -> /redir-4 cleanly (404/fallback no icons or blocked)
	bodyRedir, _ := json.Marshal(map[string]string{"url": srv.URL + "/redir-1"})
	reqRedir := httptest.NewRequest(http.MethodPost, "/api/discover-icons", bytes.NewReader(bodyRedir))
	reqRedir.Header.Set("Content-Type", "application/json")
	wRedir := httptest.NewRecorder()
	r.ServeHTTP(wRedir, reqRedir)
	var redirResp discoverIconsResponse
	_ = json.Unmarshal(wRedir.Body.Bytes(), &redirResp)
	if strings.HasSuffix(filepath.Base(redirResp.FinalURL), "redir-4") {
		t.Fatalf("should not have followed 4th redirect to %s", redirResp.FinalURL)
	}
}
