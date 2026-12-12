package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"flatnasgo-backend/config"
	"flatnasgo-backend/models"

	"github.com/gin-gonic/gin"
)

func TestGetDataGuestFiltersNonPublicGroupsCardsAndWidgets(t *testing.T) {
	gin.SetMode(gin.TestMode)

	tempDir := t.TempDir()
	dataDir := filepath.Join(tempDir, "data")
	usersDir := filepath.Join(dataDir, "users")
	if err := os.MkdirAll(usersDir, 0755); err != nil {
		t.Fatalf("mkdir users dir: %v", err)
	}

	systemFile := filepath.Join(dataDir, "system.json")
	dataFile := filepath.Join(dataDir, "data.json")
	if err := os.WriteFile(systemFile, []byte(`{"authMode":"single"}`), 0644); err != nil {
		t.Fatalf("write system config: %v", err)
	}

	payload := `{
		"groups": [
			{
				"id": "__canvas__",
				"title": "自由画布",
				"isFreeCanvas": true,
				"items": [
					{"id": "c-pub", "title": "CanvasPub", "isPublic": true},
					{"id": "c-priv", "title": "CanvasPriv", "isPublic": false}
				]
			},
			{
				"id": "g-pub",
				"title": "公开分组",
				"isPublic": true,
				"items": [
					{"id": "g1-pub", "title": "G1Pub", "isPublic": true},
					{"id": "g1-priv", "title": "G1Priv", "isPublic": false}
				]
			},
			{
				"id": "g-priv",
				"title": "私密分组",
				"isPublic": false,
				"items": [
					{"id": "g2-pub-item", "title": "G2PubItem", "isPublic": true}
				]
			}
		],
		"widgets": [
			{"id": "w-canvas-pub", "type": "clock", "enable": true, "isPublic": true},
			{"id": "w-gpub-pub", "type": "weather", "enable": true, "isPublic": true, "groupId": "g-pub"},
			{"id": "w-gpriv-pub", "type": "memo", "enable": true, "isPublic": true, "groupId": "g-priv"},
			{"id": "w-gpub-priv", "type": "todo", "enable": true, "isPublic": false, "groupId": "g-pub"}
		],
		"version": 1
	}`
	if err := os.WriteFile(dataFile, []byte(payload), 0644); err != nil {
		t.Fatalf("write data file: %v", err)
	}

	oldDataDir := config.DataDir
	oldUsersDir := config.UsersDir
	oldSystemConfigFile := config.SystemConfigFile
	oldSysConfigCache := sysConfigCache
	oldSysConfigCacheMod := sysConfigCacheMod
	oldGetDataCache := getDataCache
	config.DataDir = dataDir
	config.UsersDir = usersDir
	config.SystemConfigFile = systemFile
	sysConfigCache = models.SystemConfig{}
	sysConfigCacheMod = time.Time{}
	getDataCache = map[string]getDataCacheEntry{}
	t.Cleanup(func() {
		config.DataDir = oldDataDir
		config.UsersDir = oldUsersDir
		config.SystemConfigFile = oldSystemConfigFile
		sysConfigCache = oldSysConfigCache
		sysConfigCacheMod = oldSysConfigCacheMod
		getDataCache = oldGetDataCache
	})

	router := gin.New()
	router.GET("/api/data", GetData)
	router.GET("/api/sync/manifest", GetSyncManifest)

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/data", nil)
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	var resp struct {
		Groups []struct {
			ID    string `json:"id"`
			Items []struct {
				ID string `json:"id"`
			} `json:"items"`
		} `json:"groups"`
		Widgets []struct {
			ID string `json:"id"`
		} `json:"widgets"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}

	if len(resp.Groups) != 2 {
		t.Fatalf("expected 2 visible groups (__canvas__ and g-pub), got %d: %+v", len(resp.Groups), resp.Groups)
	}
	if resp.Groups[0].ID != "__canvas__" || len(resp.Groups[0].Items) != 1 || resp.Groups[0].Items[0].ID != "c-pub" {
		t.Fatalf("unexpected __canvas__ items: %+v", resp.Groups[0])
	}
	if resp.Groups[1].ID != "g-pub" || len(resp.Groups[1].Items) != 1 || resp.Groups[1].Items[0].ID != "g1-pub" {
		t.Fatalf("unexpected g-pub items: %+v", resp.Groups[1])
	}

	if len(resp.Widgets) != 2 {
		t.Fatalf("expected 2 visible widgets (excluding non-public group widget), got %d: %+v", len(resp.Widgets), resp.Widgets)
	}
	if resp.Widgets[0].ID != "w-canvas-pub" || resp.Widgets[1].ID != "w-gpub-pub" {
		t.Fatalf("unexpected widgets: %+v", resp.Widgets)
	}

	mRec := httptest.NewRecorder()
	mReq := httptest.NewRequest(http.MethodGet, "/api/sync/manifest", nil)
	router.ServeHTTP(mRec, mReq)
	if mRec.Code != http.StatusOK {
		t.Fatalf("expected manifest 200, got %d", mRec.Code)
	}
	var mResp struct {
		Widgets map[string]int64 `json:"widgets"`
	}
	if err := json.Unmarshal(mRec.Body.Bytes(), &mResp); err != nil {
		t.Fatalf("unmarshal manifest: %v", err)
	}
	if _, exists := mResp.Widgets["w-gpriv-pub"]; exists {
		t.Fatalf("expected widget in non-public group to be excluded from guest manifest")
	}
	if _, exists := mResp.Widgets["w-gpub-pub"]; !exists {
		t.Fatalf("expected public widget in public group to remain in guest manifest")
	}
}

func TestGetDataGuestScrubsSensitiveFieldsAndExclusiveLinks(t *testing.T) {
	gin.SetMode(gin.TestMode)

	tempDir := t.TempDir()
	dataDir := filepath.Join(tempDir, "data")
	usersDir := filepath.Join(dataDir, "users")
	if err := os.MkdirAll(usersDir, 0755); err != nil {
		t.Fatalf("mkdir users dir: %v", err)
	}

	systemFile := filepath.Join(dataDir, "system.json")
	dataFile := filepath.Join(dataDir, "data.json")
	if err := os.WriteFile(systemFile, []byte(`{"authMode":"single","enableDocker":true,"dockerHost":"tcp://10.0.0.5:2375"}`), 0644); err != nil {
		t.Fatalf("write system config: %v", err)
	}

	payload := `{
		"groups": [],
		"exclusiveLinks": [{"id":"ex-1","name":"secret-user","url":"http://127.0.0.1/secret"}],
		"appConfig": {
			"customTitle": "MyNAS",
			"amapKey": "secret-amap-key",
			"qweatherPrivateKey": "secret-qw-priv",
			"qweatherKeyId": "qw-kid",
			"qweatherProjectId": "qw-pid",
			"marketplaceListUrl": "http://192.168.1.99:8080/market",
			"backupUrls": ["http://192.168.1.2"],
			"internalDomains": ["nas.local"],
			"networkRules": "lan-only",
			"customJs": "alert(1)",
			"customJsList": [{"id":"1","name":"js","content":"alert(1)","enable":true}],
			"customJsDisclaimerAgreed": true
		},
		"widgets": [
			{
				"id": "w-css",
				"type": "custom-css",
				"enable": true,
				"isPublic": true,
				"data": {"html": "<div>ok</div>", "js": "alert(2)", "apiKey": "w-key"}
			}
		],
		"version": 1
	}`
	if err := os.WriteFile(dataFile, []byte(payload), 0644); err != nil {
		t.Fatalf("write data file: %v", err)
	}

	oldDataDir := config.DataDir
	oldUsersDir := config.UsersDir
	oldSystemConfigFile := config.SystemConfigFile
	oldSysConfigCache := sysConfigCache
	oldSysConfigCacheMod := sysConfigCacheMod
	oldGetDataCache := getDataCache
	config.DataDir = dataDir
	config.UsersDir = usersDir
	config.SystemConfigFile = systemFile
	sysConfigCache = models.SystemConfig{}
	sysConfigCacheMod = time.Time{}
	getDataCache = map[string]getDataCacheEntry{}
	t.Cleanup(func() {
		config.DataDir = oldDataDir
		config.UsersDir = oldUsersDir
		config.SystemConfigFile = oldSystemConfigFile
		sysConfigCache = oldSysConfigCache
		sysConfigCacheMod = oldSysConfigCacheMod
		getDataCache = oldGetDataCache
	})

	router := gin.New()
	router.GET("/api/data", GetData)

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/data", nil)
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	var resp map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}

	if _, exists := resp["exclusiveLinks"]; exists {
		t.Fatalf("expected exclusiveLinks to be stripped for guests")
	}

	appCfg, _ := resp["appConfig"].(map[string]interface{})
	if appCfg["customTitle"] != "MyNAS" {
		t.Fatalf("expected non-sensitive customTitle to remain, got %v", appCfg["customTitle"])
	}
	for _, hiddenKey := range []string{
		"amapKey", "qweatherPrivateKey", "qweatherKeyId", "qweatherProjectId",
		"marketplaceListUrl", "backupUrls", "internalDomains", "networkRules",
		"customJs", "customJsList", "customJsDisclaimerAgreed",
	} {
		if _, exists := appCfg[hiddenKey]; exists {
			t.Fatalf("expected %s to be scrubbed from guest appConfig", hiddenKey)
		}
	}

	sysCfg, _ := resp["systemConfig"].(map[string]interface{})
	if dHost, _ := sysCfg["dockerHost"].(string); dHost != "" {
		t.Fatalf("expected dockerHost to be cleared for guests, got %q", dHost)
	}

	widgets, _ := resp["widgets"].([]interface{})
	if len(widgets) != 1 {
		t.Fatalf("expected 1 public widget, got %d", len(widgets))
	}
	wMap, _ := widgets[0].(map[string]interface{})
	wData, _ := wMap["data"].(map[string]interface{})
	if _, exists := wData["js"]; exists {
		t.Fatalf("expected widget js to be scrubbed for guests")
	}
	if _, exists := wData["apiKey"]; exists {
		t.Fatalf("expected widget apiKey to be scrubbed for guests")
	}
}

func TestImportDataNormalizesLegacyGroupVisibilityAppConfigAndWidgetSizes(t *testing.T) {
	gin.SetMode(gin.TestMode)

	tempDir := t.TempDir()
	dataDir := filepath.Join(tempDir, "data")
	usersDir := filepath.Join(dataDir, "users")
	if err := os.MkdirAll(usersDir, 0755); err != nil {
		t.Fatalf("mkdir users dir: %v", err)
	}

	systemFile := filepath.Join(dataDir, "system.json")
	dataFile := filepath.Join(dataDir, "data.json")
	if err := os.WriteFile(systemFile, []byte(`{"authMode":"single"}`), 0644); err != nil {
		t.Fatalf("write system config: %v", err)
	}

	existingPayload := `{
		"groups": [],
		"appConfig": {
			"customTitle": "OldTitle",
			"backgroundOpacity": 0.9,
			"mobileBackgroundOpacity": 0.85,
			"whitelistLatencyMode": true
		},
		"exclusiveLinks": [{"id":"ex-1","name":"keepme","url":"http://127.0.0.1/a"}],
		"version": 10
	}`
	if err := os.WriteFile(dataFile, []byte(existingPayload), 0644); err != nil {
		t.Fatalf("write existing data file: %v", err)
	}

	oldDataDir := config.DataDir
	oldUsersDir := config.UsersDir
	oldSystemConfigFile := config.SystemConfigFile
	oldSysConfigCache := sysConfigCache
	oldSysConfigCacheMod := sysConfigCacheMod
	oldGetDataCache := getDataCache
	config.DataDir = dataDir
	config.UsersDir = usersDir
	config.SystemConfigFile = systemFile
	sysConfigCache = models.SystemConfig{}
	sysConfigCacheMod = time.Time{}
	getDataCache = map[string]getDataCacheEntry{}
	t.Cleanup(func() {
		config.DataDir = oldDataDir
		config.UsersDir = oldUsersDir
		config.SystemConfigFile = oldSystemConfigFile
		sysConfigCache = oldSysConfigCache
		sysConfigCacheMod = oldSysConfigCacheMod
		getDataCache = oldGetDataCache
	})

	// Legacy backup payload: group missing isPublic, explicit false group, partial appConfig, widget missing w/h, top-level items
	importPayload := `{
		"items": [{"id":"c1","title":"PublicCard","isPublic":true}],
		"groups": [
			{"id":"g-legacy","title":"常用","items":[{"id":"c1","title":"PublicCard","isPublic":true},{"id":"c2","title":"PrivCard","isPublic":false}]},
			{"id":"g-hidden","title":"Chips","isPublic":false,"items":[{"id":"c3","title":"Hidden","isPublic":true}]}
		],
		"widgets": [
			{"id":"w5","type":"search","enable":true,"isPublic":true,"colSpan":2,"rowSpan":1}
		],
		"appConfig": {
			"customTitle": "RestoredBackup"
		}
	}`

	router := gin.New()
	router.POST("/api/data/import", func(c *gin.Context) {
		c.Set("username", "admin")
		ImportData(c)
	})
	router.GET("/api/data", GetData)

	impRec := httptest.NewRecorder()
	impReq := httptest.NewRequest(http.MethodPost, "/api/data/import", bytes.NewBufferString(importPayload))
	impReq.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(impRec, impReq)
	if impRec.Code != http.StatusOK {
		t.Fatalf("expected import 200, got %d: %s", impRec.Code, impRec.Body.String())
	}

	// Verify guest view sees g-legacy with c1, while g-hidden remains hidden
	guestRec := httptest.NewRecorder()
	guestReq := httptest.NewRequest(http.MethodGet, "/api/data", nil)
	router.ServeHTTP(guestRec, guestReq)
	if guestRec.Code != http.StatusOK {
		t.Fatalf("expected guest GET 200, got %d", guestRec.Code)
	}

	var guestResp map[string]interface{}
	if err := json.Unmarshal(guestRec.Body.Bytes(), &guestResp); err != nil {
		t.Fatalf("unmarshal guest response: %v", err)
	}
	if _, hasLegacyItems := guestResp["items"]; hasLegacyItems {
		t.Fatalf("expected legacy top-level items to be cleaned up")
	}

	guestGroups, _ := guestResp["groups"].([]interface{})
	if len(guestGroups) != 1 {
		t.Fatalf("expected 1 visible legacy group for guest, got %d (%v)", len(guestGroups), guestGroups)
	}
	g0, _ := guestGroups[0].(map[string]interface{})
	if g0["id"] != "g-legacy" || g0["isPublic"] != true {
		t.Fatalf("unexpected normalized legacy group: %+v", g0)
	}
	g0Items, _ := g0["items"].([]interface{})
	if len(g0Items) != 1 || g0Items[0].(map[string]interface{})["id"] != "c1" {
		t.Fatalf("expected only c1 in guest g-legacy, got %+v", g0Items)
	}

	// Verify newer appConfig keys were preserved and widget w/h were backfilled
	appCfg, _ := guestResp["appConfig"].(map[string]interface{})
	if appCfg["customTitle"] != "RestoredBackup" {
		t.Fatalf("expected imported customTitle, got %v", appCfg["customTitle"])
	}
	if appCfg["backgroundOpacity"] != 0.9 || appCfg["whitelistLatencyMode"] != true {
		t.Fatalf("expected newer appConfig keys to be preserved on import, got %+v", appCfg)
	}
	widgets, _ := guestResp["widgets"].([]interface{})
	if len(widgets) != 1 {
		t.Fatalf("expected 1 public widget, got %d", len(widgets))
	}
	w0, _ := widgets[0].(map[string]interface{})
	if w0["w"] != float64(2) || w0["h"] != float64(1) {
		t.Fatalf("expected widget w=2, h=1 backfilled on import, got %+v", w0)
	}
}
