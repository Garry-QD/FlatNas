package handlers

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestResolveTaggedImageRef(t *testing.T) {
	tests := []struct {
		input string
		want  string
		ok    bool
	}{
		{"nginx:alpine", "nginx:alpine", true},
		{"ghcr.io/linuxserver/plex:latest", "ghcr.io/linuxserver/plex:latest", true},
		{"localhost:5000/myapp", "", false},
		{"nginx@sha256:abcdef", "", false},
		{"", "", false},
	}
	for _, tc := range tests {
		got, ok := resolveTaggedImageRef(tc.input)
		if got != tc.want || ok != tc.ok {
			t.Errorf("resolveTaggedImageRef(%q) = (%q, %v), want (%q, %v)", tc.input, got, ok, tc.want, tc.ok)
		}
	}
}

func TestRequireDockerAdmin(t *testing.T) {
	gin.SetMode(gin.TestMode)

	w1 := httptest.NewRecorder()
	c1, _ := gin.CreateTestContext(w1)
	c1.Set("username", "guest")
	if requireDockerAdmin(c1) {
		t.Fatal("expected non-admin to be rejected")
	}
	if w1.Code != http.StatusForbidden {
		t.Fatalf("expected status 403, got %d", w1.Code)
	}

	w2 := httptest.NewRecorder()
	c2, _ := gin.CreateTestContext(w2)
	c2.Set("username", "admin")
	if !requireDockerAdmin(c2) {
		t.Fatal("expected admin to be allowed")
	}
}
