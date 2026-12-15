package main

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"flatnasgo-backend/config"
	"flatnasgo-backend/handlers"
	"flatnasgo-backend/middleware"

	"github.com/gin-gonic/gin"
)

func TestUploadedMediaVisibility(t *testing.T) {
	t.Run("legacy-docker", func(t *testing.T) { checkMediaMounts(t, false) })
	t.Run("custom-mounts", func(t *testing.T) { checkMediaMounts(t, true) })
}

func checkMediaMounts(t *testing.T, custom bool) {
	root := filepath.Join(t.TempDir(), "app")
	t.Setenv("BASE_DIR", root)
	dirs := make(map[string]string)
	for folder, key := range map[string]string{
		"PC": "FLATNAS_PC_DIR", "APP": "FLATNAS_APP_DIR", "music": "FLATNAS_MUSIC_DIR",
	} {
		dirs[folder] = filepath.Join(root, "server", folder)
		if custom {
			dirs[folder] = filepath.Join(root, "custom media", folder)
			t.Setenv(key, dirs[folder])
		} else {
			t.Setenv(key, "")
		}
	}
	config.Init()
	r := gin.New()
	api := r.Group("/api")
	registerMediaRoutes(api, api.Group("/", middleware.AuthMiddleware()))

	testUser := func(name string) string {
		t.Helper()
		cred, err := config.UpsertUserCredential(name, "test-only", false)
		if err != nil {
			t.Fatal(err)
		}
		token, err := handlers.IssueUserToken(name, cred.TokenVersion)
		if err != nil {
			t.Fatal(err)
		}
		return "Bearer " + token
	}
	owner, other := testUser("alice"), testUser("bob")

	for _, tc := range []struct{ path, list, folder, ext string }{
		{"/api/backgrounds", "/api/backgrounds", "PC", ".svg"},
		{"/api/mobile_backgrounds", "/api/mobile_backgrounds", "APP", ".svg"},
		{"/api/music", "/api/music-list", "music", ".wav"},
	} {
		t.Run(tc.folder, func(t *testing.T) {
			dir := dirs[tc.folder]
			shared := "shared" + tc.ext
			if err := os.WriteFile(filepath.Join(dir, shared), []byte("old"), 0644); err != nil {
				t.Fatal(err)
			}
			var body bytes.Buffer
			form := multipart.NewWriter(&body)
			filename := "upload" + tc.ext
			file, err := form.CreateFormFile("files", filename)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := file.Write([]byte("new")); err != nil {
				t.Fatal(err)
			}
			if err := form.Close(); err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, tc.path+"/upload", &body)
			req.Header.Set("Content-Type", form.FormDataContentType())
			req.Header.Set("Authorization", owner)
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			var upload struct {
				Success bool
				Files   []struct{ Filename string }
			}
			if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &upload) != nil || !upload.Success {
				t.Fatalf("upload failed: %d %s", w.Code, w.Body)
			}
			if tc.folder != "music" {
				if len(upload.Files) != 1 {
					t.Fatal("missing uploaded wallpaper name")
				}
				filename = upload.Files[0].Filename
			}
			if data, err := os.ReadFile(filepath.Join(dir, filename)); err != nil || string(data) != "new" {
				t.Fatalf("missing upload in mount %s: %v", dir, err)
			}
			// Re-open the same mounts, as on a container restart.
			config.Init()
			for label, auth := range map[string]string{"owner": owner, "other": other, "guest": ""} {
				req := httptest.NewRequest(http.MethodGet, tc.list, nil)
				if auth != "" {
					req.Header.Set("Authorization", auth)
				}
				w := httptest.NewRecorder()
				r.ServeHTTP(w, req)
				var names []string
				if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &names) != nil ||
					!slices.Contains(names, shared) || slices.Contains(names, filename) != (label == "owner") {
					t.Errorf("%s: unexpected list: %d %s", label, w.Code, w.Body)
				}
			}
		})
	}
}
