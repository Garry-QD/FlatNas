package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"flatnasgo-backend/config"
	"flatnasgo-backend/middleware"

	"github.com/gin-gonic/gin"
)

func TestCacheNormalizedIconContentSkipsRewriteOnHitAndSupportsICO(t *testing.T) {
	oldDir := config.IconCacheDir
	tempDir := t.TempDir()
	config.IconCacheDir = tempDir
	defer func() { config.IconCacheDir = oldDir }()

	icoBytes := []byte{0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10, 0x00, 0x00, 0x01, 0x00, 0x20, 0x00, 0x04, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00}
	path1, hit1, err := cacheNormalizedIconContent(icoBytes, "image/x-icon")
	if err != nil {
		t.Fatalf("first ico cache failed: %v", err)
	}
	if hit1 || !strings.HasSuffix(path1, ".ico") {
		t.Fatalf("expected cache miss and .ico passthrough, got path=%s hit=%v", path1, hit1)
	}

	targetFile := filepath.Join(tempDir, filepath.Base(path1))
	oldMtime := time.Now().Add(-2 * time.Hour)
	if chErr := os.Chtimes(targetFile, oldMtime, oldMtime); chErr != nil {
		t.Fatalf("chtimes: %v", chErr)
	}

	path2, hit2, err2 := cacheNormalizedIconContent(icoBytes, "image/x-icon")
	if err2 != nil {
		t.Fatalf("second ico cache failed: %v", err2)
	}
	if !hit2 || path2 != path1 {
		t.Fatalf("expected cache hit on second call, got path=%s hit=%v", path2, hit2)
	}

	info, statErr := os.Stat(targetFile)
	if statErr != nil {
		t.Fatalf("stat: %v", statErr)
	}
	if !info.ModTime().Equal(oldMtime) {
		t.Fatalf("expected os.WriteFile to be skipped on cacheHit, ModTime changed from %v to %v", oldMtime, info.ModTime())
	}
}

func TestCacheIconURLMemoryCacheAndStatSelfHeal(t *testing.T) {
	gin.SetMode(gin.TestMode)
	oldDir := config.IconCacheDir
	tempDir := t.TempDir()
	config.IconCacheDir = tempDir
	defer func() { config.IconCacheDir = oldDir }()

	iconURLCacheMu.Lock()
	iconURLCache = make(map[string]iconURLCacheEntry)
	iconURLCacheMu.Unlock()

	oldHook := allowLoopbackForIconTests
	allowLoopbackForIconTests = true
	defer func() { allowLoopbackForIconTests = oldHook }()

	var upstreamHits int32
	smallPNG := makeTinyPNG(t, 24, 24)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&upstreamHits, 1)
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(smallPNG)
	}))
	defer srv.Close()

	r := gin.New()
	r.POST("/api/icon-cache", CacheIcon)

	iconURL := srv.URL + "/logo.png"
	callCache := func() string {
		payload, _ := json.Marshal(map[string]string{"url": iconURL})
		req := httptest.NewRequest(http.MethodPost, "/api/icon-cache", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
		}
		var resp map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &resp)
		return resp["path"].(string)
	}

	path1 := callCache()
	path2 := callCache()
	if path1 != path2 {
		t.Fatalf("paths differ: %s vs %s", path1, path2)
	}
	if atomic.LoadInt32(&upstreamHits) != 1 {
		t.Fatalf("expected second request to hit URL memory cache without upstream fetch, hits=%d", upstreamHits)
	}

	// Delete file from disk -> os.Stat check must evict URL cache and re-fetch upstream
	_ = os.Remove(filepath.Join(tempDir, filepath.Base(path1)))
	path3 := callCache()
	if path3 != path1 || atomic.LoadInt32(&upstreamHits) != 2 {
		t.Fatalf("expected re-fetch after disk deletion, hits=%d path=%s", upstreamHits, path3)
	}
}

func TestProtectedIconEndpointsRequireAuth(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	authGroup := r.Group("/api")
	authGroup.Use(middleware.AuthMiddleware())
	authGroup.POST("/discover-icons", DiscoverIcons)
	authGroup.POST("/icon-cache", CacheIcon)
	authGroup.POST("/icon-cache/gc", CleanUnusedIconCache)

	for _, ep := range []string{"/api/discover-icons", "/api/icon-cache", "/api/icon-cache/gc"} {
		req := httptest.NewRequest(http.MethodPost, ep, bytes.NewBufferString(`{}`))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 unauthenticated for %s, got %d", ep, w.Code)
		}
	}
}

func TestCleanUnusedIconCacheAdminDryRunAnd24hProtection(t *testing.T) {
	gin.SetMode(gin.TestMode)

	oldIconDir := config.IconCacheDir
	oldUsersDir := config.UsersDir
	oldDataDir := config.DataDir
	oldDefaultFile := config.DefaultFile
	defer func() {
		config.IconCacheDir = oldIconDir
		config.UsersDir = oldUsersDir
		config.DataDir = oldDataDir
		config.DefaultFile = oldDefaultFile
	}()

	baseTemp := t.TempDir()
	config.DataDir = filepath.Join(baseTemp, "data")
	config.UsersDir = filepath.Join(config.DataDir, "users")
	config.IconCacheDir = filepath.Join(config.DataDir, "icon-cache")
	config.DefaultFile = filepath.Join(config.DataDir, "default.json")
	_ = os.MkdirAll(config.UsersDir, 0755)
	_ = os.MkdirAll(config.IconCacheDir, 0755)

	// Referenced in normal user json (including escaped JSON \/icon-cache\/) and default.json
	_ = os.WriteFile(filepath.Join(config.UsersDir, "alice.json"), []byte(`{"groups":[{"items":[{"icon":"\/icon-cache\/ref_escaped.webp"}]}]}`), 0644)
	_ = os.WriteFile(filepath.Join(config.DataDir, "data.json"), []byte(`{"appConfig":{"background":"/icon-cache/ref_plain.png"}}`), 0644)
	_ = os.WriteFile(config.DefaultFile, []byte(`{}`), 0644)

	writeCacheFile := func(name string, content string, age time.Duration) string {
		p := filepath.Join(config.IconCacheDir, name)
		_ = os.WriteFile(p, []byte(content), 0644)
		mt := time.Now().Add(-age)
		_ = os.Chtimes(p, mt, mt)
		return p
	}

	refEscaped := writeCacheFile("ref_escaped.webp", "12345", 72*time.Hour)
	refPlain := writeCacheFile("ref_plain.png", "12345", 72*time.Hour)
	recentOrphan := writeCacheFile("recent_orphan.webp", "123456", 2*time.Hour)
	staleOrphan := writeCacheFile("stale_orphan.webp", "1234567890", 48*time.Hour)

	storeIconURLCache("https://stale.example.com/icon.png", "/icon-cache/stale_orphan.webp", "image/webp", 10)

	r := gin.New()
	r.POST("/api/icon-cache/gc", func(c *gin.Context) {
		if u := c.GetHeader("X-Test-User"); u != "" {
			c.Set("username", u)
		}
		CleanUnusedIconCache(c)
	})

	// 1. Non-admin forbidden
	reqNonAdmin := httptest.NewRequest(http.MethodPost, "/api/icon-cache/gc", bytes.NewBufferString(`{"dryRun":true}`))
	reqNonAdmin.Header.Set("X-Test-User", "alice")
	wNonAdmin := httptest.NewRecorder()
	r.ServeHTTP(wNonAdmin, reqNonAdmin)
	if wNonAdmin.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-admin, got %d", wNonAdmin.Code)
	}

	// 2. DryRun reports 1 deletable & 1 protected recent without deleting files
	reqDry := httptest.NewRequest(http.MethodPost, "/api/icon-cache/gc", bytes.NewBufferString(`{"dryRun":true}`))
	reqDry.Header.Set("X-Test-User", "admin")
	reqDry.Header.Set("Content-Type", "application/json")
	wDry := httptest.NewRecorder()
	r.ServeHTTP(wDry, reqDry)
	if wDry.Code != http.StatusOK {
		t.Fatalf("expected 200 dryRun, got %d: %s", wDry.Code, wDry.Body.String())
	}
	var dryResp iconGCResponse
	_ = json.Unmarshal(wDry.Body.Bytes(), &dryResp)
	if !dryResp.DryRun || dryResp.DeletedCount != 1 || dryResp.SkippedRecentCount != 1 || dryResp.FreedBytes != 10 {
		t.Fatalf("unexpected dryRun response: %+v", dryResp)
	}
	if _, err := os.Stat(staleOrphan); err != nil {
		t.Fatalf("dryRun must not delete staleOrphan: %v", err)
	}

	// 3. Actual GC removes only staleOrphan, protects recentOrphan & referenced files, and cleans URL cache
	reqRun := httptest.NewRequest(http.MethodPost, "/api/icon-cache/gc", bytes.NewBufferString(`{"dryRun":false}`))
	reqRun.Header.Set("X-Test-User", "admin")
	reqRun.Header.Set("Content-Type", "application/json")
	wRun := httptest.NewRecorder()
	r.ServeHTTP(wRun, reqRun)
	if wRun.Code != http.StatusOK {
		t.Fatalf("expected 200 actual gc, got %d: %s", wRun.Code, wRun.Body.String())
	}
	var runResp iconGCResponse
	_ = json.Unmarshal(wRun.Body.Bytes(), &runResp)
	if runResp.DryRun || runResp.DeletedCount != 1 || runResp.SkippedRecentCount != 1 || runResp.FreedBytes != 10 {
		t.Fatalf("unexpected actual gc response: %+v", runResp)
	}

	if _, err := os.Stat(staleOrphan); !os.IsNotExist(err) {
		t.Fatalf("expected staleOrphan to be deleted")
	}
	for _, kept := range []string{refEscaped, refPlain, recentOrphan} {
		if _, err := os.Stat(kept); err != nil {
			t.Fatalf("expected %s to be preserved: %v", kept, err)
		}
	}
	if _, ok := lookupIconURLCache("https://stale.example.com/icon.png"); ok {
		t.Fatalf("expected deleted path to be evicted from iconURLCache")
	}
}
