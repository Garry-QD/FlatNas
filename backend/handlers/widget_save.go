package handlers

import (
	"encoding/json"
	"flatnasgo-backend/config"
	"flatnasgo-backend/utils"
	"flatnasgo-backend/ws"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/gin-gonic/gin"
)

// SaveSingleWidget handles PUT /api/widgets/:id - saves a single widget's data
// without rewriting the entire user data file.
func SaveSingleWidget(c *gin.Context) {
	username := c.GetString("username")
	if username == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
		return
	}

	widgetID := c.Param("id")
	if widgetID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Widget ID is required"})
		return
	}

	var payload map[string]interface{}
	if err := c.ShouldBindJSON(&payload); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid JSON"})
		return
	}

	sysConfig := getCachedSystemConfig()
	userFile := filepath.Join(config.UsersDir, username+".json")
	if username == "admin" && sysConfig.AuthMode == "single" {
		userFile = filepath.Join(config.DataDir, "data.json")
	}

	userLock := getUserDataLock(userFile)
	userLock.Lock()
	defer userLock.Unlock()

	var userData map[string]interface{}
	if err := utils.ReadJSON(userFile, &userData); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "User data not found"})
		return
	}

	// Version check: global dataVersion + optional per-widget widgetVersion
	existingVersion := normalizeVersion(userData["version"])
	clientVersion := int64(0)
	if v, ok := payload["version"]; ok {
		clientVersion = normalizeVersion(v)
	}
	if clientVersion != existingVersion {
		c.JSON(http.StatusConflict, gin.H{"error": "Version conflict", "currentVersion": existingVersion})
		return
	}

	widgets, ok := userData["widgets"].([]interface{})
	if !ok {
		c.JSON(http.StatusNotFound, gin.H{"error": "Widgets not found"})
		return
	}

	found := false
	navChanged := false
	navVer := normalizeVersion(userData["navVersion"])
	if navVer == 0 {
		navVer = existingVersion
	}
	var newWidgetVersion int64
	oldWeatherCity := ""
	newWeatherCity := ""
	isWeatherWidget := false
	for i, w := range widgets {
		widgetMap, ok := w.(map[string]interface{})
		if !ok {
			continue
		}
		wID, _ := widgetMap["id"].(string)
		if wID != widgetID {
			continue
		}
		found = true
		wType, _ := widgetMap["type"].(string)
		isWeatherWidget = wType == "weather" || wType == "clockweather" || wType == "clock"
		if isWeatherWidget {
			oldWeatherCity = extractWeatherWidgetCity(widgetMap["data"])
		}

		// Widget-level optimistic lock (optional)
		if clientWidgetVer, ok := payload["widgetVersion"]; ok {
			serverWidgetVer := normalizeVersion(widgetMap["widgetVersion"])
			if clientWidgetVerN := normalizeVersion(clientWidgetVer); clientWidgetVerN != serverWidgetVer {
				c.JSON(http.StatusConflict, gin.H{
					"error":          "Widget version conflict",
					"currentVersion": existingVersion,
					"widgetVersion":  serverWidgetVer,
				})
				return
			}
		}

		// Clients often include enable even on content-only saves.
		changed := false
		for _, key := range []string{"data", "alias", "enable", "x", "y", "w", "h"} {
			next, supplied := payload[key]
			if !supplied {
				continue
			}
			before, _ := json.Marshal(widgetMap[key])
			after, _ := json.Marshal(next)
			if string(before) == string(after) {
				continue
			}
			changed = true
			navChanged = navChanged || key != "data"
			if key == "alias" {
				if s, ok := next.(string); ok && strings.TrimSpace(s) == "" {
					delete(widgetMap, key)
					continue
				}
			}
			widgetMap[key] = next
		}
		newWidgetVersion = normalizeVersion(widgetMap["widgetVersion"])
		if !changed {
			c.JSON(http.StatusOK, gin.H{"success": true, "version": existingVersion, "navVersion": navVer, "widgetVersion": newWidgetVersion, "unchanged": true})
			return
		}
		if isWeatherWidget {
			newWeatherCity = extractWeatherWidgetCity(widgetMap["data"])
		}
		newWidgetVersion++
		widgetMap["widgetVersion"] = newWidgetVersion
		widgets[i] = widgetMap
		break
	}

	if !found {
		c.JSON(http.StatusNotFound, gin.H{"error": "Widget not found"})
		return
	}

	// Increment global version; only bump navVersion if layout/enable changed
	newVersion := existingVersion + 1
	userData["version"] = newVersion
	if navChanged || navVer == 0 {
		navVer++
	}
	userData["navVersion"] = navVer

	// Write back to file with lock
	if err := utils.WriteJSON(userFile, userData); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save widget"})
		return
	}
	invalidateGetDataCache(userFile)

	if isWeatherWidget {
		sharedWeatherPoller.TriggerPollForNewCities([]string{oldWeatherCity}, []string{newWeatherCity})
	}

	// One versioned notification for every widget type. Peers fetch the
	// persisted content once, even if several writes arrive together.
	if b := ws.GetBroadcaster(); b != nil {
		ws.BroadcastDataUpdated(b.Manager, username, newVersion, []string{widgetID}, nil, navChanged)
	}

	resp := gin.H{
		"success":    true,
		"version":    newVersion,
		"navVersion": normalizeVersion(userData["navVersion"]),
	}
	if newWidgetVersion > 0 {
		resp["widgetVersion"] = newWidgetVersion
	}
	c.JSON(http.StatusOK, resp)
}

func extractWeatherWidgetCity(raw interface{}) string {
	data, ok := raw.(map[string]interface{})
	if !ok {
		return ""
	}
	city, _ := data["city"].(string)
	return strings.TrimSpace(city)
}
