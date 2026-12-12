package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestDetectCDNProxy(t *testing.T) {
	cdnHeaders := []string{
		"CF-Ray",
		"CF-Connecting-IP",
		"True-Client-IP",
		"Ali-CDN-Real-IP",
		"EO-Connecting-IP",
		"X-Amz-Cf-Id",
	}

	for _, hdr := range cdnHeaders {
		req := httptest.NewRequest(http.MethodGet, "/api/ip", nil)
		req.Header.Set(hdr, "test-value")
		viaCdn, found := detectCDNProxy(req)
		if !viaCdn || found != hdr {
			t.Fatalf("expected detectCDNProxy to detect %s, got viaCdn=%v found=%q", hdr, viaCdn, found)
		}
	}

	plainReq := httptest.NewRequest(http.MethodGet, "/api/ip", nil)
	plainReq.Header.Set("X-Real-IP", "172.17.0.1")
	viaCdn, found := detectCDNProxy(plainReq)
	if viaCdn || found != "" {
		t.Fatalf("expected plain X-Real-IP not to trigger viaCdn, got viaCdn=%v found=%q", viaCdn, found)
	}
}

func TestRTTHeadersAndViaCdn(t *testing.T) {
	gin.SetMode(gin.TestMode)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/rtt", nil)
	c.Request.Header.Set("CF-Ray", "12345-LAX")
	RTT(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d", w.Code)
	}
	if got := w.Header().Get("Cache-Control"); got != "no-store, no-cache, must-revalidate" {
		t.Fatalf("expected Cache-Control=no-store, no-cache, must-revalidate, got %q", got)
	}
	if got := w.Header().Get("Pragma"); got != "no-cache" {
		t.Fatalf("expected Pragma=no-cache, got %q", got)
	}
	var payload map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatalf("unmarshal RTT response: %v", err)
	}
	if payload["viaCdn"] != true {
		t.Fatalf("expected viaCdn=true, got %#v", payload["viaCdn"])
	}
}

func TestGetIPCdnSignalAndNoStore(t *testing.T) {
	gin.SetMode(gin.TestMode)

	globalIPCache.Mutex.Lock()
	oldIP := globalIPCache.IP
	oldUpdated := globalIPCache.Updated
	globalIPCache.IP = "203.0.113.10"
	globalIPCache.Updated = time.Now()
	globalIPCache.Mutex.Unlock()
	defer func() {
		globalIPCache.Mutex.Lock()
		globalIPCache.IP = oldIP
		globalIPCache.Updated = oldUpdated
		globalIPCache.Mutex.Unlock()
	}()

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/ip", nil)
	c.Request.Header.Set("Ali-CDN-Real-IP", "198.51.100.7")
	c.Request.Header.Set("X-Real-IP", "172.17.0.1")
	GetIP(c)

	if got := w.Header().Get("Cache-Control"); got != "no-store, no-cache, must-revalidate" {
		t.Fatalf("expected Cache-Control=no-store, no-cache, must-revalidate on /api/ip, got %q", got)
	}
	var payload map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatalf("unmarshal GetIP response: %v", err)
	}
	if payload["viaCdn"] != true {
		t.Fatalf("expected viaCdn=true, got %#v", payload["viaCdn"])
	}
	if payload["cdnHeader"] != "Ali-CDN-Real-IP" {
		t.Fatalf("expected cdnHeader=Ali-CDN-Real-IP, got %#v", payload["cdnHeader"])
	}
}
