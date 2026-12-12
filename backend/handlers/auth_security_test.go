package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"flatnasgo-backend/config"
	"flatnasgo-backend/middleware"
	"flatnasgo-backend/models"
	"flatnasgo-backend/ws"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"github.com/gorilla/websocket"
	"golang.org/x/crypto/bcrypt"
)

func setupAuthIntegrationEnv(t *testing.T) (*gin.Engine, *ws.WSManager, string) {
	t.Helper()
	gin.SetMode(gin.TestMode)

	oldDataDir := config.DataDir
	oldUsersDir := config.UsersDir
	oldAuthFile := config.AuthFile
	oldSysFile := config.SystemConfigFile
	oldDefaultFile := config.DefaultFile
	oldConfigVersionsDir := config.ConfigVersionsDir
	oldSecretKey := config.SecretKey
	oldSysCache := sysConfigCache
	oldSysMod := sysConfigCacheMod
	oldDataCache := getDataCache
	oldBroadcaster := ws.GetBroadcaster()

	base := t.TempDir()
	dataDir := filepath.Join(base, "data")
	usersDir := filepath.Join(dataDir, "users")
	configVersionsDir := filepath.Join(dataDir, "config_versions")
	_ = os.MkdirAll(usersDir, 0755)
	_ = os.MkdirAll(configVersionsDir, 0755)

	config.DataDir = dataDir
	config.UsersDir = usersDir
	config.AuthFile = filepath.Join(dataDir, "auth.json")
	config.SystemConfigFile = filepath.Join(dataDir, "system.json")
	config.DefaultFile = filepath.Join(dataDir, "default.json")
	config.ConfigVersionsDir = configVersionsDir
	config.SecretKey = []byte("integration-test-secret-0123456789")
	sysConfigCache = models.SystemConfig{}
	sysConfigCacheMod = time.Time{}
	getDataCache = map[string]getDataCacheEntry{}

	t.Cleanup(func() {
		config.DataDir = oldDataDir
		config.UsersDir = oldUsersDir
		config.AuthFile = oldAuthFile
		config.SystemConfigFile = oldSysFile
		config.DefaultFile = oldDefaultFile
		config.ConfigVersionsDir = oldConfigVersionsDir
		config.SecretKey = oldSecretKey
		sysConfigCache = oldSysCache
		sysConfigCacheMod = oldSysMod
		getDataCache = oldDataCache
		ws.SetBroadcaster(oldBroadcaster)
	})

	_ = os.WriteFile(config.SystemConfigFile, []byte(`{"authMode":"single","enableDocker":false}`), 0644)
	_ = os.WriteFile(config.DefaultFile, []byte(`{"groups":[],"widgets":[],"appConfig":{},"rssFeeds":[],"rssCategories":[]}`), 0644)
	legacyHash, _ := bcrypt.GenerateFromPassword([]byte("admin"), 10)
	_ = os.WriteFile(filepath.Join(dataDir, "data.json"), []byte(`{"username":"admin","password":"`+string(legacyHash)+`","groups":[{"id":"g1","title":"Private","isPublic":false,"items":[]}],"widgets":[],"version":1}`), 0644)

	if err := config.MigrateLegacyAuthCredentials(); err != nil {
		t.Fatalf("migrate auth credentials: %v", err)
	}

	wsMgr := ws.NewManager()
	ws.SetBroadcaster(&ws.WSBroadcaster{Manager: wsMgr})

	r := gin.New()
	r.GET("/ws", ws.WSHandler(wsMgr))
	api := r.Group("/api")
	api.POST("/login", Login)
	api.GET("/data", middleware.OptionalAuthMiddleware(), GetData)
	auth := api.Group("/")
	auth.Use(middleware.AuthMiddleware())
	auth.POST("/save", SaveData)
	auth.POST("/data/import", ImportData)
	auth.POST("/change-password", ChangePassword)
	auth.POST("/reset", ResetData)
	auth.POST("/system-config", UpdateSystemConfig)

	return r, wsMgr, dataDir
}

func performLogin(t *testing.T, r *gin.Engine, username, password string) (int, string) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"username": username, "password": password})
	req := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	var resp map[string]interface{}
	_ = json.Unmarshal(w.Body.Bytes(), &resp)
	tok, _ := resp["token"].(string)
	return w.Code, tok
}

func dialAndAuthWS(t *testing.T, wsURL, token string) (*websocket.Conn, bool) {
	t.Helper()
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("ws dial failed: %v", err)
	}
	authMsg, _ := json.Marshal(map[string]interface{}{
		"type":    "auth",
		"payload": map[string]string{"token": token},
	})
	if err := conn.WriteMessage(websocket.TextMessage, authMsg); err != nil {
		_ = conn.Close()
		return nil, false
	}
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, raw, err := conn.ReadMessage()
	if err != nil {
		_ = conn.Close()
		return nil, false
	}
	var ack map[string]interface{}
	_ = json.Unmarshal(raw, &ack)
	if ack["type"] != "auth_success" {
		_ = conn.Close()
		return nil, false
	}
	return conn, true
}

func TestPasswordChangeRevokesOldJWTAndKicksOldWS(t *testing.T) {
	r, _, _ := setupAuthIntegrationEnv(t)

	srv := httptest.NewServer(r)
	defer srv.Close()
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"

	// 1. Login to get current token (tokenVersion=0) AND synthesize legacy token without tokenVersion
	code, oldToken := performLogin(t, r, "admin", "admin")
	if code != http.StatusOK || oldToken == "" {
		t.Fatalf("expected initial login ok, got %d", code)
	}

	legacyNoTV := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"username": "admin",
		"exp":      time.Now().Add(time.Hour).Unix(),
	})
	legacyToken, _ := legacyNoTV.SignedString([]byte(config.GetSecretKeyString()))

	// Legacy token works before password change
	reqLegacy := httptest.NewRequest(http.MethodGet, "/api/data", nil)
	reqLegacy.Header.Set("Authorization", "Bearer "+legacyToken)
	wLegacy := httptest.NewRecorder()
	r.ServeHTTP(wLegacy, reqLegacy)
	var dataBefore map[string]interface{}
	_ = json.Unmarshal(wLegacy.Body.Bytes(), &dataBefore)
	if groups, _ := dataBefore["groups"].([]interface{}); len(groups) != 1 {
		t.Fatalf("expected legacy token to see private group before password change, got %+v", dataBefore["groups"])
	}

	// Open WS with old token
	oldWSConn, ok := dialAndAuthWS(t, wsURL, oldToken)
	if !ok {
		t.Fatalf("expected old WS connection to authenticate")
	}
	defer oldWSConn.Close()

	// 2. Change password via /api/change-password
	cpBody, _ := json.Marshal(map[string]string{"password": "new-password-2026"})
	cpReq := httptest.NewRequest(http.MethodPost, "/api/change-password", bytes.NewReader(cpBody))
	cpReq.Header.Set("Authorization", "Bearer "+oldToken)
	cpReq.Header.Set("Content-Type", "application/json")
	cpW := httptest.NewRecorder()
	r.ServeHTTP(cpW, cpReq)
	if cpW.Code != http.StatusOK {
		t.Fatalf("expected 200 on change-password, got %d (%s)", cpW.Code, cpW.Body.String())
	}
	var cpResp struct {
		Success      bool   `json:"success"`
		Token        string `json:"token"`
		TokenVersion int64  `json:"tokenVersion"`
	}
	_ = json.Unmarshal(cpW.Body.Bytes(), &cpResp)
	if !cpResp.Success || cpResp.Token == "" || cpResp.TokenVersion != 1 {
		t.Fatalf("unexpected change-password response: %+v", cpResp)
	}

	// 3. Old WS connection must be disconnected by server
	_ = oldWSConn.SetReadDeadline(time.Now().Add(2 * time.Second))
	for {
		_, _, err := oldWSConn.ReadMessage()
		if err != nil {
			break
		}
	}

	// 4. Old JWT and legacy JWT must fail protected HTTP routes (401) AND WS handshake
	for _, revokedTok := range []string{oldToken, legacyToken} {
		chkReq := httptest.NewRequest(http.MethodPost, "/api/change-password", strings.NewReader(`{"password":"hacked"}`))
		chkReq.Header.Set("Authorization", "Bearer "+revokedTok)
		chkReq.Header.Set("Content-Type", "application/json")
		chkW := httptest.NewRecorder()
		r.ServeHTTP(chkW, chkReq)
		if chkW.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 for revoked token, got %d", chkW.Code)
		}

		// OptionalAuthMiddleware must treat revoked token as guest
		dataReq := httptest.NewRequest(http.MethodGet, "/api/data", nil)
		dataReq.Header.Set("Authorization", "Bearer "+revokedTok)
		dataW := httptest.NewRecorder()
		r.ServeHTTP(dataW, dataReq)
		var guestData map[string]interface{}
		_ = json.Unmarshal(dataW.Body.Bytes(), &guestData)
		if groups, _ := guestData["groups"].([]interface{}); len(groups) != 0 {
			t.Fatalf("expected revoked token on /api/data to be filtered as guest, got %+v", guestData["groups"])
		}

		if badConn, ok := dialAndAuthWS(t, wsURL, revokedTok); ok {
			_ = badConn.Close()
			t.Fatalf("expected revoked token to fail WS handshake")
		}
	}

	// 5. Newly returned JWT must succeed for HTTP & WS
	saveBody := []byte(`{"groups":[],"widgets":[],"appConfig":{},"rssFeeds":[],"rssCategories":[],"version":1}`)
	saveReq := httptest.NewRequest(http.MethodPost, "/api/save", bytes.NewReader(saveBody))
	saveReq.Header.Set("Authorization", "Bearer "+cpResp.Token)
	saveReq.Header.Set("Content-Type", "application/json")
	saveW := httptest.NewRecorder()
	r.ServeHTTP(saveW, saveReq)
	if saveW.Code != http.StatusOK {
		t.Fatalf("expected new token to save cleanly, got %d (%s)", saveW.Code, saveW.Body.String())
	}

	newWSConn, ok := dialAndAuthWS(t, wsURL, cpResp.Token)
	if !ok {
		t.Fatalf("expected new token to authenticate WS")
	}
	_ = newWSConn.Close()
}

func TestAuthModeSwitchPreservesUnifiedPasswordAndImportDoesNotTouchCredentials(t *testing.T) {
	r, _, dataDir := setupAuthIntegrationEnv(t)

	// Place a stale users/admin.json on disk with an old password; unified store must ignore it
	staleHash, _ := bcrypt.GenerateFromPassword([]byte("stale-old"), 10)
	_ = os.WriteFile(filepath.Join(config.UsersDir, "admin.json"), []byte(`{"username":"admin","password":"`+string(staleHash)+`","groups":[]}`), 0644)

	code, tok := performLogin(t, r, "admin", "admin")
	if code != http.StatusOK {
		t.Fatalf("login failed: %d", code)
	}

	// Change password via /api/save compatibility path -> returns new token & sets password="unified-pw"
	savePwdReq := httptest.NewRequest(http.MethodPost, "/api/save", strings.NewReader(`{"groups":[],"widgets":[],"appConfig":{},"rssFeeds":[],"rssCategories":[],"version":1,"password":"unified-pw"}`))
	savePwdReq.Header.Set("Authorization", "Bearer "+tok)
	savePwdReq.Header.Set("Content-Type", "application/json")
	savePwdW := httptest.NewRecorder()
	r.ServeHTTP(savePwdW, savePwdReq)
	if savePwdW.Code != http.StatusOK {
		t.Fatalf("save with password failed: %d (%s)", savePwdW.Code, savePwdW.Body.String())
	}
	var savePwdResp map[string]interface{}
	_ = json.Unmarshal(savePwdW.Body.Bytes(), &savePwdResp)
	tok, _ = savePwdResp["token"].(string)
	if tok == "" {
		t.Fatalf("expected /api/save with password to return new token")
	}

	// Verify data.json contains no password field
	rawData, _ := os.ReadFile(filepath.Join(dataDir, "data.json"))
	if strings.Contains(string(rawData), `"password"`) {
		t.Fatalf("data.json must not contain password field after save")
	}

	// Switch single -> multi -> single and confirm password stays "unified-pw" throughout
	for _, mode := range []string{"multi", "single"} {
		sysReq := httptest.NewRequest(http.MethodPost, "/api/system-config", strings.NewReader(`{"authMode":"`+mode+`"}`))
		sysReq.Header.Set("Authorization", "Bearer "+tok)
		sysReq.Header.Set("Content-Type", "application/json")
		sysW := httptest.NewRecorder()
		r.ServeHTTP(sysW, sysReq)
		if sysW.Code != http.StatusOK {
			t.Fatalf("switch to %s failed: %d (%s)", mode, sysW.Code, sysW.Body.String())
		}

		if c, _ := performLogin(t, r, "admin", "unified-pw"); c != http.StatusOK {
			t.Fatalf("expected unified-pw to login in %s mode, got %d", mode, c)
		}
		if c, _ := performLogin(t, r, "admin", "stale-old"); c != http.StatusUnauthorized {
			t.Fatalf("expected stale-old to be rejected in %s mode, got %d", mode, c)
		}
	}

	// ImportData (without password) and ResetData must NOT alter unified-pw or tokenVersion
	impReq := httptest.NewRequest(http.MethodPost, "/api/data/import", strings.NewReader(`{"groups":[{"id":"imp","title":"Imported","isPublic":true,"items":[]}],"widgets":[],"appConfig":{},"rssFeeds":[],"rssCategories":[]}`))
	impReq.Header.Set("Authorization", "Bearer "+tok)
	impReq.Header.Set("Content-Type", "application/json")
	impW := httptest.NewRecorder()
	r.ServeHTTP(impW, impReq)
	if impW.Code != http.StatusOK {
		t.Fatalf("import failed: %d (%s)", impW.Code, impW.Body.String())
	}

	rstReq := httptest.NewRequest(http.MethodPost, "/api/reset", nil)
	rstReq.Header.Set("Authorization", "Bearer "+tok)
	rstW := httptest.NewRecorder()
	r.ServeHTTP(rstW, rstReq)
	if rstW.Code != http.StatusOK {
		t.Fatalf("reset failed: %d (%s)", rstW.Code, rstW.Body.String())
	}

	if c, _ := performLogin(t, r, "admin", "unified-pw"); c != http.StatusOK {
		t.Fatalf("expected password preserved after import/reset, got %d", c)
	}
	rawReset, _ := os.ReadFile(filepath.Join(dataDir, "data.json"))
	if strings.Contains(string(rawReset), `"password"`) {
		t.Fatalf("data.json must remain free of password field after reset")
	}
}
