package handlers

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"flatnasgo-backend/config"
	"github.com/gin-gonic/gin"
)

type amapTestTransport func(*http.Request) string

func (f amapTestTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(f(req))), Header: make(http.Header)}, nil
}

func isolateAmapCache(t *testing.T) {
	amapRawMutex.Lock()
	original := amapRawCache
	amapRawCache = make(map[[32]byte]cachedAmapResponse)
	amapRawMutex.Unlock()
	t.Cleanup(func() {
		amapRawMutex.Lock()
		amapRawCache = original
		amapRawMutex.Unlock()
	})
}

func TestAmbientWeatherMissingKey(t *testing.T) {
	original := config.UsersDir
	config.UsersDir = t.TempDir()
	t.Cleanup(func() { config.UsersDir = original })
	if err := os.WriteFile(filepath.Join(config.UsersDir, "weather-test.json"), []byte(`{"appConfig":{}}`), 0600); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Set("username", "weather-test")
	c.Request = httptest.NewRequest(http.MethodGet, "/api/amap/weather?location=ip", nil)
	GetAmapWeather(c)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "AMAP_NOT_CONFIGURED") {
		t.Fatalf("unexpected response: %d %s", rec.Code, rec.Body)
	}
}

func TestAmapLocation(t *testing.T) {
	isolateAmapCache(t)
	for _, addr := range []string{"", "invalid", "127.0.0.1", "192.168.1.1", "100.64.2.1", "2001:db8::1"} {
		if got := amapLocationIP(addr); got != "" {
			t.Errorf("expected egress for %q, got %q", addr, got)
		}
	}
	if amapLocationIP("::ffff:8.8.8.8") != "8.8.8.8" {
		t.Fatal("missing client IPv4")
	}
	calls := 0
	client := &http.Client{Transport: amapTestTransport(func(req *http.Request) string {
		calls++
		if req.URL.Path != "/v3/ip" {
			t.Error(req.URL.Path)
		}
		q := req.URL.Query()
		switch q.Get("ip") {
		case "8.8.8.8":
			return `{"status":"1","adcode":"330100"}`
		case "":
			if q.Has("ip") {
				t.Error("should omit IP")
			}
			return `{"status":"1","adcode":"320100"}`
		default:
			return `{"status":"1","adcode":[]}`
		}
	})}
	for i := 0; i < 2; i++ {
		for ip, want := range map[string]string{"8.8.8.8": "330100", "": "320100", "1.1.1.1": ""} {
			got, err := amapAdcode(client, "test", ip)
			if got != want || (err != nil) != (want == "") {
				t.Errorf("%q got %q, %v", ip, got, err)
			}
		}
	}
	if calls != 4 {
		t.Errorf("want 2 cached locations and 2 failed lookups, got %d", calls)
	}
}

func TestAmapWeatherCache(t *testing.T) {
	isolateAmapCache(t)
	var calls atomic.Int32
	client := &http.Client{Transport: amapTestTransport(func(req *http.Request) string {
		if calls.Add(1) == 1 {
			return `{"status":"0"}`
		}
		if req.URL.Query().Get("extensions") == "all" {
			return `{"status":"1","forecasts":[{}]}`
		}
		return `{"status":"1","lives":[{"weather":"大雨"}]}`
	})}
	get := func(key, city, ext string) cachedAmapResponse {
		item, err := amapWeatherResponse(client, key, city, ext)
		if err != nil {
			t.Error(err)
		}
		return item
	}
	if !get("test", "330100", "base").Expires.IsZero() {
		t.Fatal("cached Amap error")
	}
	var wg sync.WaitGroup
	for i := 0; i < 24; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			item := get("test", "330100", "base")
			if ttl := time.Until(item.Expires); ttl > time.Hour || ttl < 59*time.Minute {
				t.Errorf("live TTL %v", ttl)
			}
		}()
	}
	wg.Wait()
	if calls.Load() != 2 {
		t.Fatalf("concurrent cache misses: %d", calls.Load())
	}
	amapRawMutex.Lock()
	for k, item := range amapRawCache {
		item.Expires = time.Now().Add(-time.Second)
		amapRawCache[k] = item
	}
	amapRawMutex.Unlock()
	get("test", "330100", "base")
	get("test", "320100", "base")
	get("another", "330100", "base")
	if ttl := time.Until(get("test", "330100", "all").Expires); ttl > 2*time.Hour || ttl < 119*time.Minute {
		t.Errorf("forecast TTL %v", ttl)
	}
	if calls.Load() != 6 {
		t.Fatalf("incorrect expiry or cache isolation: %d", calls.Load())
	}
}
