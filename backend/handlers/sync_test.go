package handlers

import (
	"encoding/json"
	"flatnasgo-backend/config"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestSyncVersions(t *testing.T) {
	original := config.UsersDir
	config.UsersDir = t.TempDir()
	t.Cleanup(func() { config.UsersDir = original })
	path := filepath.Join(config.UsersDir, "sync-test.json")
	initial := `{"username":"sync-test","version":9,"navVersion":4,"groups":[],"widgets":[{"id":"a","type":"todo","enable":true,"data":[],"widgetVersion":2}]}`
	if err := os.WriteFile(path, []byte(initial), 0600); err != nil {
		t.Fatal(err)
	}
	save := func(handler gin.HandlerFunc, body string, status int, version, nav int) {
		t.Helper()
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Set("username", "sync-test")
		c.Params = gin.Params{{Key: "id", Value: "a"}}
		c.Request = httptest.NewRequest(http.MethodPut, "/", strings.NewReader(body))
		handler(c)
		var result struct{ Version, NavVersion int }
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || rec.Code != status || version != result.Version || nav != result.NavVersion {
			t.Fatalf("unexpected status %d or versions: %s", rec.Code, rec.Body.String())
		}
	}
	save(SaveSingleWidget, `{"version":9,"widgetVersion":2,"data":[],"enable":true}`, 200, 9, 4)
	save(SaveSingleWidget, `{"version":9,"widgetVersion":2,"data":["A"],"enable":true}`, 200, 10, 4)
	save(SaveSingleWidget, `{"version":10,"widgetVersion":2,"data":["B"]}`, 409, 0, 0)
	save(SaveSingleWidget, `{"version":10,"widgetVersion":3,"enable":false}`, 200, 11, 5)
	save(SaveData, `{"version":11,"widgets":[{"id":"a","type":"todo","enable":false,"data":["C"]}]}`, 200, 12, 5)
	save(SaveData, `{"version":12,"widgets":[{"id":"a","type":"todo","enable":false,"data":["C"]}]}`, 200, 12, 5)
	save(SaveData, `{"version":12,"appConfig":{"customTitle":"test"}}`, 200, 13, 6)
	save(SaveData, `{"version":13,"widgets":[{"id":"a","type":"todo","enable":false,"x":1,"data":["C"]}]}`, 200, 14, 7)
	save(SaveData, `{"version":14,"rssFeeds":["test"]}`, 200, 15, 8)
}

// Model three clients submitting edits based on the same snapshot. Exactly
// one wins. A stale retry must not overwrite it by advancing only version.
func TestConcurrentWidgetSaves(t *testing.T) {
	original := config.UsersDir
	config.UsersDir = t.TempDir()
	t.Cleanup(func() { config.UsersDir = original })
	path := filepath.Join(config.UsersDir, "sync-devices.json")
	initial := `{"version":9,"navVersion":4,"widgets":[{"id":"a","type":"todo","data":[],"widgetVersion":2}]}`
	if err := os.WriteFile(path, []byte(initial), 0600); err != nil {
		t.Fatal(err)
	}
	request := func(body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Set("username", "sync-devices")
		c.Params = gin.Params{{Key: "id", Value: "a"}}
		c.Request = httptest.NewRequest(http.MethodPut, "/", strings.NewReader(body))
		SaveSingleWidget(c)
		return rec
	}
	type reply struct {
		client   string
		response *httptest.ResponseRecorder
	}
	start := make(chan struct{})
	replies := make(chan reply, 3)
	for _, client := range []string{"desktop", "tablet", "phone"} {
		go func() {
			<-start
			replies <- reply{client, request(`{"version":9,"widgetVersion":2,"data":["` + client + `"]}`)}
		}()
	}
	close(start)
	var winner string
	for range 3 {
		r := <-replies
		switch r.response.Code {
		case http.StatusOK:
			if winner != "" {
				t.Errorf("multiple saves accepted: %s and %s", winner, r.client)
			}
			winner = r.client
		case http.StatusConflict:
			var conflict struct{ CurrentVersion int }
			if json.Unmarshal(r.response.Body.Bytes(), &conflict) != nil || conflict.CurrentVersion != 10 {
				t.Errorf("missing conflict revision: %s", r.response.Body)
			}
		default:
			t.Errorf("unexpected status %d", r.response.Code)
		}
	}
	if retry := request(`{"version":10,"widgetVersion":2,"data":["stale"]}`); retry.Code != http.StatusConflict {
		t.Errorf("stale retry returned %d", retry.Code)
	}
	var final struct {
		Version, NavVersion int
		Widgets             []struct {
			WidgetVersion int
			Data          []string
		}
	}
	raw, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(raw, &final) != nil || winner == "" || final.Version != 10 || final.NavVersion != 4 ||
		len(final.Widgets) != 1 || final.Widgets[0].WidgetVersion != 3 ||
		len(final.Widgets[0].Data) != 1 || final.Widgets[0].Data[0] != winner {
		t.Fatalf("unexpected persisted state for %q: %s (%v)", winner, raw, err)
	}
}
