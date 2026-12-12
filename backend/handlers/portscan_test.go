package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestNormalizeScanHost(t *testing.T) {
	cases := []struct {
		in      string
		want    string
		wantErr bool
	}{
		{"192.168.1.10", "192.168.1.10", false},
		{"http://192.168.1.10:5666/", "192.168.1.10", false},
		{"https://nas.local:9443/login", "nas.local", false},
		{"192.168.1.10:8080", "192.168.1.10", false},
		{"", "", true},
		{"bad host/name", "", true},
	}

	for _, tc := range cases {
		got, err := normalizeScanHost(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("expected error for %q, got %q", tc.in, got)
			}
			continue
		}
		if err != nil {
			t.Fatalf("unexpected error for %q: %v", tc.in, err)
		}
		if got != tc.want {
			t.Fatalf("normalizeScanHost(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestScanPortsDetectsWebAndTCPPorts(t *testing.T) {
	gin.SetMode(gin.TestMode)

	// Start a local HTTP server
	webSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = fmt.Fprint(w, `<html><head><title>飞牛 fnOS 控制台</title><link rel="icon" href="/assets/logo.png"></head><body>ok</body></html>`)
	}))
	defer webSrv.Close()

	_, webPortStr, err := net.SplitHostPort(strings.TrimPrefix(webSrv.URL, "http://"))
	if err != nil {
		t.Fatalf("split web host/port: %v", err)
	}
	webPort, _ := strconv.Atoi(webPortStr)

	// Start a raw non-HTTP TCP listener
	tcpLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen tcp: %v", err)
	}
	defer tcpLn.Close()
	go func() {
		for {
			c, err := tcpLn.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	_, tcpPortStr, _ := net.SplitHostPort(tcpLn.Addr().String())
	tcpPort, _ := strconv.Atoi(tcpPortStr)

	// Closed port (listen and immediately close)
	closedLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen closed: %v", err)
	}
	_, closedPortStr, _ := net.SplitHostPort(closedLn.Addr().String())
	closedPort, _ := strconv.Atoi(closedPortStr)
	_ = closedLn.Close()

	router := gin.New()
	router.POST("/api/network/scan-ports", ScanPorts)

	bodyBytes, _ := json.Marshal(ScanPortsRequest{
		Host:      "127.0.0.1",
		Ports:     []int{webPort, tcpPort, closedPort},
		TimeoutMs: 500,
	})
	req := httptest.NewRequest(http.MethodPost, "/api/network/scan-ports", bytes.NewReader(bodyBytes))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		Success      bool             `json:"success"`
		Host         string           `json:"host"`
		ScannedCount int              `json:"scannedCount"`
		OpenCount    int              `json:"openCount"`
		Ports        []PortScanResult `json:"ports"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	if !resp.Success || resp.ScannedCount != 3 || resp.OpenCount != 2 {
		t.Fatalf("unexpected scan summary: %+v", resp)
	}

	// Web service must sort first
	first := resp.Ports[0]
	if first.Port != webPort || !first.IsWeb || first.Protocol != "http" {
		t.Fatalf("expected web port %d first, got %+v", webPort, first)
	}
	if first.Title != "飞牛 fnOS 控制台" || first.ServiceName != "飞牛 fnOS 控制台" {
		t.Fatalf("unexpected title/serviceName: %+v", first)
	}
	if first.IconURL != fmt.Sprintf("http://127.0.0.1:%d/assets/logo.png", webPort) {
		t.Fatalf("unexpected iconUrl: %q", first.IconURL)
	}

	second := resp.Ports[1]
	if second.Port != tcpPort || second.IsWeb || second.Protocol != "tcp" {
		t.Fatalf("expected raw tcp port %d second, got %+v", tcpPort, second)
	}
}
