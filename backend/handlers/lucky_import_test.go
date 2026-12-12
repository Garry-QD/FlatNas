package handlers

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"flatnasgo-backend/middleware"

	"github.com/gin-gonic/gin"
)

func TestNormalizeLuckyBaseURL(t *testing.T) {
	cases := []struct {
		raw     string
		want    string
		wantErr bool
	}{
		{raw: "http://192.168.100.3:16601/shazili848/#/web", want: "http://192.168.100.3:16601/shazili848"},
		{raw: "https://lucky.lan:16601/safe///#/reverseproxy", want: "https://lucky.lan:16601/safe"},
		{raw: "192.168.100.3:16601/admin", want: "http://192.168.100.3:16601/admin"},
		{raw: "", wantErr: true},
		{raw: "ftp://192.168.100.3:16601", wantErr: true},
	}

	for _, tc := range cases {
		got, err := normalizeLuckyBaseURL(tc.raw)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("expected error for %q, got %v", tc.raw, got)
			}
			continue
		}
		if err != nil {
			t.Fatalf("unexpected error for %q: %v", tc.raw, err)
		}
		if got.String() != tc.want {
			t.Fatalf("normalizeLuckyBaseURL(%q) = %q, want %q", tc.raw, got.String(), tc.want)
		}
	}
}

func TestBuildLuckyExternalURL(t *testing.T) {
	cases := []struct {
		domain     string
		listenPort int
		enableTLS  bool
		want       string
	}{
		{domain: "nas.example.com", listenPort: 16666, enableTLS: true, want: "https://nas.example.com:16666"},
		{domain: "*.home.example.com", listenPort: 443, enableTLS: true, want: "https://home.example.com"},
		{domain: "fn.example.com", listenPort: 80, enableTLS: false, want: "http://fn.example.com"},
		{domain: "fn.example.com", listenPort: 8080, enableTLS: false, want: "http://fn.example.com:8080"},
		{domain: "https://already.example.com:9000", listenPort: 16666, enableTLS: true, want: "https://already.example.com:9000"},
		{domain: "", listenPort: 80, enableTLS: false, want: ""},
	}

	for _, tc := range cases {
		got := buildLuckyExternalURL(tc.domain, tc.listenPort, tc.enableTLS)
		if got != tc.want {
			t.Fatalf("buildLuckyExternalURL(%q, %d, %v) = %q, want %q", tc.domain, tc.listenPort, tc.enableTLS, got, tc.want)
		}
	}
}

func TestFetchLuckyWebServicesPasswordFlowAndIcons(t *testing.T) {
	gin.SetMode(gin.TestMode)
	oldHook := allowLoopbackForIconTests
	allowLoopbackForIconTests = true
	defer func() { allowLoopbackForIconTests = oldHook }()

	privKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate rsa key: %v", err)
	}
	pubDER, err := x509.MarshalPKIXPublicKey(&privKey.PublicKey)
	if err != nil {
		t.Fatalf("marshal pubkey: %v", err)
	}
	pubPEM := string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubDER}))

	pngBytes := makeTinyPNG(t, 32, 32)
	var backendSrv *httptest.Server
	backendSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(`<!doctype html><html><head><title>飞牛</title><link rel="icon" href="/logo.png"></head><body></body></html>`))
		case "/logo.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(pngBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer backendSrv.Close()

	var recordedLoginSession string
	const expectedAdminToken = "lucky-admin-token-xyz"
	luckySrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/safe/api/login/challenge":
			sess := r.Header.Get("Lucky-Login-Session")
			if sess == "" {
				t.Errorf("missing Lucky-Login-Session on challenge")
			}
			recordedLoginSession = sess
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret":         0,
				"challengeId": "cid-001",
				"nonce":       "nonce-001",
				"publicKey":   pubPEM,
			})
		case "/safe/api/login":
			if gotSess := r.Header.Get("Lucky-Login-Session"); gotSess == "" || gotSess != recordedLoginSession {
				t.Errorf("mismatched Lucky-Login-Session: got %q want %q", gotSess, recordedLoginSession)
			}
			var body struct {
				ChallengeID string `json:"challengeId"`
				CipherText  string `json:"cipherText"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Fatalf("decode login body: %v", err)
			}
			var plainBuf bytes.Buffer
			for _, part := range strings.Split(body.CipherText, ".") {
				encBytes, err := base64.StdEncoding.DecodeString(part)
				if err != nil {
					t.Fatalf("decode ciphertext chunk: %v", err)
				}
				dec, err := rsa.DecryptPKCS1v15(rand.Reader, privKey, encBytes)
				if err != nil {
					t.Fatalf("decrypt rsa chunk: %v", err)
				}
				plainBuf.Write(dec)
			}
			var creds map[string]string
			if err := json.Unmarshal(plainBuf.Bytes(), &creds); err != nil {
				t.Fatalf("unmarshal decrypted creds: %v", err)
			}
			if creds["account"] != "shazili848" || creds["password"] != "gaosha818" || creds["challengeId"] != "cid-001" || creds["nonce"] != "nonce-001" {
				t.Fatalf("unexpected decrypted credentials: %+v", creds)
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret":   0,
				"token": expectedAdminToken,
			})
		case "/safe/api/webservice/rules":
			if got := r.Header.Get("Lucky-Admin-Token"); got != expectedAdminToken {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret": 0,
				"ruleList": []map[string]any{
					{
						"RuleKey":    "rk-1",
						"RuleName":   "home.example.com",
						"ListenPort": 16666,
						"EnableTLS":  true,
						"Enable":     true,
						"DefaultProxy": map[string]any{
							"Key":            "def-1",
							"WebServiceType": "reverseproxy",
							"Enable":         false,
							"Remark":         "Disabled Default",
							"Domains":        []string{"def.example.com"},
							"Locations":      []string{backendSrv.URL},
						},
						"ProxyList": []map[string]any{
							{
								"Key":            "sub-1",
								"WebServiceType": "reverseproxy",
								"Enable":         true,
								"Remark":         "飞牛",
								"Domains":        []string{"*.fn.example.com"},
								"Locations":      []string{backendSrv.URL},
							},
							{
								"Key":            "sub-2",
								"WebServiceType": "reverseproxy",
								"Enable":         false,
								"Remark":         "已停用服务",
								"Domains":        []string{"off.example.com"},
								"Locations":      []string{"http://192.168.100.200:8080"},
							},
						},
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer luckySrv.Close()

	r := gin.New()
	r.POST("/api/network/lucky-webservices", FetchLuckyWebServices)

	payload, _ := json.Marshal(map[string]any{
		"baseUrl":  luckySrv.URL + "/safe/#/web",
		"authMode": "password",
		"account":  "shazili848",
		"password": "gaosha818",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/network/lucky-webservices", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		Success bool                  `json:"success"`
		BaseURL string                `json:"baseUrl"`
		Count   int                   `json:"count"`
		Items   []LuckyWebServiceItem `json:"items"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if !resp.Success || resp.Count != 2 {
		t.Fatalf("unexpected response count/success: %+v", resp)
	}
	if resp.BaseURL != luckySrv.URL+"/safe" {
		t.Fatalf("unexpected baseUrl %q", resp.BaseURL)
	}
	first := resp.Items[0]
	if first.Title != "飞牛" || first.URL != "https://fn.example.com:16666" || first.LanURL != backendSrv.URL {
		t.Fatalf("unexpected first item: %+v", first)
	}
	if !strings.HasPrefix(first.IconPreview, "data:image/") {
		t.Fatalf("expected probed icon preview data URL, got %q", first.IconPreview)
	}
	if !first.Enabled || resp.Items[1].Enabled {
		t.Fatalf("expected first enabled=true and second enabled=false")
	}
}

func TestFetchLuckyWebServicesOpenTokenAuthAndSSRF(t *testing.T) {
	gin.SetMode(gin.TestMode)

	// 1) AuthMiddleware rejects unauthenticated request with 401
	protectedRouter := gin.New()
	authGroup := protectedRouter.Group("/api")
	authGroup.Use(middleware.AuthMiddleware())
	authGroup.POST("/network/lucky-webservices", FetchLuckyWebServices)

	unauthReq := httptest.NewRequest(http.MethodPost, "/api/network/lucky-webservices", strings.NewReader(`{}`))
	unauthReq.Header.Set("Content-Type", "application/json")
	unauthW := httptest.NewRecorder()
	protectedRouter.ServeHTTP(unauthW, unauthReq)
	if unauthW.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 from AuthMiddleware, got %d", unauthW.Code)
	}

	// 2) SSRF blocks metadata IP 169.254.169.254
	oldHook := allowLoopbackForIconTests
	allowLoopbackForIconTests = false
	defer func() { allowLoopbackForIconTests = oldHook }()

	directRouter := gin.New()
	directRouter.POST("/api/network/lucky-webservices", FetchLuckyWebServices)

	ssrfPayload := `{"baseUrl":"http://169.254.169.254/latest","authMode":"openToken","openToken":"tok","probeIcons":false}`
	ssrfReq := httptest.NewRequest(http.MethodPost, "/api/network/lucky-webservices", strings.NewReader(ssrfPayload))
	ssrfReq.Header.Set("Content-Type", "application/json")
	ssrfW := httptest.NewRecorder()
	directRouter.ServeHTTP(ssrfW, ssrfReq)
	if ssrfW.Code != http.StatusForbidden {
		t.Fatalf("expected 403 blocking metadata SSRF, got %d (%s)", ssrfW.Code, ssrfW.Body.String())
	}

	// 3) OpenToken mode sends openToken header without calling login endpoints
	allowLoopbackForIconTests = true
	luckySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/webservice/rules" {
			t.Fatalf("unexpected path in openToken mode: %s", r.URL.Path)
		}
		if r.Header.Get("openToken") != "my-open-tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ret": 0,
			"ruleList": []map[string]any{
				{
					"RuleKey":    "rk-2",
					"RuleName":   "nas.lan",
					"ListenPort": 8080,
					"EnableTLS":  false,
					"Enable":     true,
					"ProxyList": []map[string]any{
						{
							"Key":            "sub-2",
							"WebServiceType": "reverseproxy",
							"Enable":         true,
							"Remark":         "Portainer",
							"Domains":        []string{"portainer.lan"},
							"Locations":      []string{"http://192.168.100.10:9000"},
						},
					},
				},
			},
		})
	}))
	defer luckySrv.Close()

	tokPayload, _ := json.Marshal(map[string]any{
		"baseUrl":    luckySrv.URL + "/#/web",
		"authMode":   "openToken",
		"openToken":  "my-open-tok",
		"probeIcons": false,
	})
	tokReq := httptest.NewRequest(http.MethodPost, "/api/network/lucky-webservices", bytes.NewReader(tokPayload))
	tokReq.Header.Set("Content-Type", "application/json")
	tokW := httptest.NewRecorder()
	directRouter.ServeHTTP(tokW, tokReq)
	if tokW.Code != http.StatusOK {
		t.Fatalf("expected 200 in openToken mode, got %d (%s)", tokW.Code, tokW.Body.String())
	}

	var resp struct {
		Count int                   `json:"count"`
		Items []LuckyWebServiceItem `json:"items"`
	}
	if err := json.Unmarshal(tokW.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal openToken response: %v", err)
	}
	if resp.Count != 1 || resp.Items[0].Title != "Portainer" || resp.Items[0].URL != "http://portainer.lan:8080" || resp.Items[0].LanURL != "http://192.168.100.10:9000" {
		t.Fatalf("unexpected openToken result: %+v", resp)
	}
}
