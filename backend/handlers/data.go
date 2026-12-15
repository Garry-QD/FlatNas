package handlers

import (
	"crypto/sha256"
	"encoding/json"
	"flatnasgo-backend/config"
	"flatnasgo-backend/models"
	"flatnasgo-backend/utils"
	"flatnasgo-backend/ws"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

type getDataCacheEntry struct {
	dataMod    time.Time
	sysMod     time.Time
	response   map[string]interface{}
	accessTime time.Time
}

var getDataCache = map[string]getDataCacheEntry{}
var getDataCacheMu sync.RWMutex
var memoLastModMu sync.RWMutex
var memoLastModByUserFile = map[string]time.Time{}
var memoSaveIdempotencyCache = map[string]memoSaveIdempotencyEntry{}
var memoSaveIdempotencyMu sync.Mutex

func invalidateGetDataCache(userFile string) {
	getDataCacheMu.Lock()
	delete(getDataCache, userFile+"|auth")
	delete(getDataCache, userFile+"|guest")
	getDataCacheMu.Unlock()
}

func getMemoLastMod(userFile string) time.Time {
	memoLastModMu.RLock()
	defer memoLastModMu.RUnlock()
	return memoLastModByUserFile[userFile]
}

func bumpMemoLastMod(userFile string) {
	memoLastModMu.Lock()
	now := time.Now()
	if prev := memoLastModByUserFile[userFile]; !now.After(prev) {
		now = prev.Add(time.Nanosecond)
	}
	memoLastModByUserFile[userFile] = now
	memoLastModMu.Unlock()
}

func setNoStoreHeaders(c *gin.Context) {
	c.Header("Cache-Control", "no-store, no-cache, must-revalidate")
	c.Header("Pragma", "no-cache")
	c.Header("Vary", "Authorization")
}

var userDataLocks sync.Map // map[string]*sync.Mutex (key: userFile)
var memoLocks sync.Map     // map[string]*sync.Mutex (key: memoFile)

func getUserDataLock(userFile string) *sync.Mutex {
	lock, _ := userDataLocks.LoadOrStore(userFile, &sync.Mutex{})
	return lock.(*sync.Mutex)
}

func getMemoLock(memoFile string) *sync.Mutex {
	lock, _ := memoLocks.LoadOrStore(memoFile, &sync.Mutex{})
	return lock.(*sync.Mutex)
}

const maxCacheEntries = 20

func getDataCacheEvictIfNeeded() {
	for len(getDataCache) > maxCacheEntries {
		oldestKey := ""
		oldestTime := time.Now()
		for k, v := range getDataCache {
			if v.accessTime.Before(oldestTime) {
				oldestKey = k
				oldestTime = v.accessTime
			}
		}
		if oldestKey != "" {
			delete(getDataCache, oldestKey)
		}
	}
}

const memoSaveIdempotencyTTL = 10 * time.Minute

var (
	sysConfigCache    models.SystemConfig
	sysConfigCacheMu  sync.RWMutex
	sysConfigCacheMod time.Time
)

func getCachedSystemConfig() models.SystemConfig {
	info, err := os.Stat(config.SystemConfigFile)
	if err != nil {
		return loadSystemConfigFromDisk()
	}
	sysConfigCacheMu.RLock()
	if sysConfigCacheMod.Equal(info.ModTime()) {
		cached := sysConfigCache
		sysConfigCacheMu.RUnlock()
		return cached
	}
	sysConfigCacheMu.RUnlock()
	return loadSystemConfigFromDisk()
}

func loadSystemConfigFromDisk() models.SystemConfig {
	var cfg models.SystemConfig
	if err := utils.ReadJSON(config.SystemConfigFile, &cfg); err != nil {
		return cfg
	}
	info, err := os.Stat(config.SystemConfigFile)
	if err == nil {
		sysConfigCacheMu.Lock()
		sysConfigCache = cfg
		sysConfigCacheMod = info.ModTime()
		sysConfigCacheMu.Unlock()
	}
	return cfg
}

type MemoFileData struct {
	Content  string `json:"content"`
	ServerTS int64  `json:"server_ts"`
	Mode     string `json:"mode,omitempty"`
}

type SaveMemoPayload struct {
	Content         string  `json:"content"`
	ServerTS        *int64  `json:"server_ts"`
	Mode            *string `json:"mode"`
	ClientRequestID *string `json:"client_request_id,omitempty"`
}

type memoSaveIdempotencyEntry struct {
	Status    int
	Body      gin.H
	CreatedAt time.Time
}

func normalizeMemoRequestID(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if len(s) > 128 {
		s = s[:128]
	}
	var b strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == ':' || r == '.' {
			b.WriteRune(r)
		}
	}
	return strings.TrimSpace(b.String())
}

func memoSaveIdempotencyGet(cacheKey string) (memoSaveIdempotencyEntry, bool) {
	if cacheKey == "" {
		return memoSaveIdempotencyEntry{}, false
	}
	now := time.Now()
	memoSaveIdempotencyMu.Lock()
	defer memoSaveIdempotencyMu.Unlock()
	for k, v := range memoSaveIdempotencyCache {
		if now.Sub(v.CreatedAt) > memoSaveIdempotencyTTL {
			delete(memoSaveIdempotencyCache, k)
		}
	}
	entry, ok := memoSaveIdempotencyCache[cacheKey]
	if !ok {
		return memoSaveIdempotencyEntry{}, false
	}
	return memoSaveIdempotencyEntry{
		Status:    entry.Status,
		Body:      cloneGinH(entry.Body),
		CreatedAt: entry.CreatedAt,
	}, true
}

func memoSaveIdempotencySet(cacheKey string, status int, body gin.H) {
	if cacheKey == "" {
		return
	}
	now := time.Now()
	memoSaveIdempotencyMu.Lock()
	defer memoSaveIdempotencyMu.Unlock()
	for k, v := range memoSaveIdempotencyCache {
		if now.Sub(v.CreatedAt) > memoSaveIdempotencyTTL {
			delete(memoSaveIdempotencyCache, k)
		}
	}
	memoSaveIdempotencyCache[cacheKey] = memoSaveIdempotencyEntry{
		Status:    status,
		Body:      cloneGinH(body),
		CreatedAt: now,
	}
}

func cloneGinH(src gin.H) gin.H {
	out := gin.H{}
	for k, v := range src {
		out[k] = v
	}
	return out
}

func normalizeVersion(v interface{}) int64 {
	switch t := v.(type) {
	case float64:
		return int64(t)
	case int:
		return int64(t)
	case int64:
		return t
	case string:
		if n, err := strconv.ParseInt(t, 10, 64); err == nil {
			return n
		}
	}
	return 0
}

func removeSensitiveFields(value interface{}, keys map[string]struct{}) {
	switch v := value.(type) {
	case map[string]interface{}:
		for k, item := range v {
			if _, ok := keys[k]; ok {
				delete(v, k)
				continue
			}
			removeSensitiveFields(item, keys)
		}
	case []interface{}:
		for _, item := range v {
			removeSensitiveFields(item, keys)
		}
	}
}

func normalizeEmbeddedAssetString(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if !strings.HasPrefix(trimmed, "data:image/") {
		return raw, false
	}
	path, _, err := cacheIconDataURLValue(trimmed)
	if err != nil {
		log.Printf("[data-normalize] failed to cache embedded image: code=%s", err.Code)
		return raw, false
	}
	return path, true
}

func normalizeEmbeddedAssetRefs(value interface{}) bool {
	changed := false
	switch v := value.(type) {
	case map[string]interface{}:
		for key, item := range v {
			switch typed := item.(type) {
			case string:
				if key != "icon" && key != "backgroundImage" {
					continue
				}
				if next, ok := normalizeEmbeddedAssetString(typed); ok {
					v[key] = next
					changed = true
				}
			case map[string]interface{}, []interface{}:
				if normalizeEmbeddedAssetRefs(typed) {
					changed = true
				}
			}
		}
	case []interface{}:
		for _, item := range v {
			switch typed := item.(type) {
			case map[string]interface{}, []interface{}:
				if normalizeEmbeddedAssetRefs(typed) {
					changed = true
				}
			}
		}
	}
	return changed
}

func latestModTime(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

func buildGetDataETag(username, userFile string, isGuest bool, dataMod, sysMod time.Time, dataSize int64) string {
	payload := fmt.Sprintf(
		"%s|%s|%t|%d|%d|%d",
		username,
		userFile,
		isGuest,
		dataMod.UnixNano(),
		sysMod.UnixNano(),
		dataSize,
	)
	sum := sha256.Sum256([]byte(payload))
	return fmt.Sprintf("\"%x\"", sum[:])
}

func normalizeETagToken(raw string) string {
	token := strings.TrimSpace(raw)
	token = strings.TrimPrefix(token, "W/")
	return token
}

func requestHasMatchingETag(c *gin.Context, etag string) bool {
	if etag == "" {
		return false
	}
	raw := strings.TrimSpace(c.GetHeader("If-None-Match"))
	if raw == "" {
		return false
	}
	if raw == "*" {
		return true
	}
	want := normalizeETagToken(etag)
	for _, candidate := range strings.Split(raw, ",") {
		if normalizeETagToken(candidate) == want {
			return true
		}
	}
	return false
}

func setGetDataCacheHeaders(c *gin.Context, etag string, dataMod, sysMod time.Time) {
	c.Header("Cache-Control", "no-store, no-cache, must-revalidate")
	c.Header("Pragma", "no-cache")
	c.Header("Vary", "Authorization")
	if etag != "" {
		c.Header("ETag", etag)
	}
	if latest := latestModTime(dataMod, sysMod); !latest.IsZero() {
		c.Header("Last-Modified", latest.UTC().Format(http.TimeFormat))
	}
}

func normalizeLegacyGroupDefaults(data map[string]interface{}) {
	groups, ok := data["groups"].([]interface{})
	if !ok {
		return
	}
	for i, g := range groups {
		groupMap, ok := g.(map[string]interface{})
		if !ok {
			continue
		}
		if isFreeCanvas, ok := groupMap["isFreeCanvas"].(bool); ok && isFreeCanvas {
			continue
		}
		if groupID, _ := groupMap["id"].(string); groupID == "__canvas__" {
			continue
		}
		if _, ok := groupMap["isPublic"].(bool); !ok {
			groupMap["isPublic"] = true
			groups[i] = groupMap
		}
	}
}

func collectNonPublicGroupIDs(userData map[string]interface{}) map[string]bool {
	nonPublic := map[string]bool{}
	groups, ok := userData["groups"].([]interface{})
	if !ok {
		return nonPublic
	}
	for _, g := range groups {
		groupMap, ok := g.(map[string]interface{})
		if !ok {
			continue
		}
		groupId, _ := groupMap["id"].(string)
		if groupId == "" || groupId == "__canvas__" {
			continue
		}
		if isFreeCanvas, ok := groupMap["isFreeCanvas"].(bool); ok && isFreeCanvas {
			continue
		}
		if isPublic, ok := groupMap["isPublic"].(bool); ok && !isPublic {
			nonPublic[groupId] = true
		}
	}
	return nonPublic
}

func GetData(c *gin.Context) {
	start := time.Now()
	username := c.GetString("username")
	isGuest := false
	if username == "" {
		username = "admin"
		isGuest = true
	}

	sysConfig := getCachedSystemConfig()
	sysInfo, sysStatErr := os.Stat(config.SystemConfigFile)
	sysMod := time.Time{}
	if sysStatErr == nil {
		sysMod = sysInfo.ModTime()
	}

	userFile := filepath.Join(config.UsersDir, username+".json")
	if username == "admin" && sysConfig.AuthMode == "single" {
		userFile = filepath.Join(config.DataDir, "data.json")
	}

	userStatStart := time.Now()
	userInfo, userStatErr := os.Stat(userFile)
	userStatMs := time.Since(userStatStart).Milliseconds()
	dataMod := time.Time{}
	dataSize := int64(0)
	if userStatErr == nil {
		dataMod = latestModTime(userInfo.ModTime(), getMemoLastMod(userFile))
		dataSize = userInfo.Size()
	}
	etag := ""
	if userStatErr == nil {
		etag = buildGetDataETag(username, userFile, isGuest, dataMod, sysMod, dataSize)
	}
	setGetDataCacheHeaders(c, etag, dataMod, sysMod)

	cacheKey := userFile
	if isGuest {
		cacheKey += "|guest"
	} else {
		cacheKey += "|auth"
	}
	if userStatErr == nil && !sysMod.IsZero() {
		getDataCacheMu.RLock()
		entry, ok := getDataCache[cacheKey]
		getDataCacheMu.RUnlock()
		if ok && entry.dataMod.Equal(dataMod) && entry.sysMod.Equal(sysMod) {
			getDataCacheMu.Lock()
			entry.accessTime = time.Now()
			getDataCache[cacheKey] = entry
			getDataCacheMu.Unlock()
			totalMs := time.Since(start).Milliseconds()
			log.Printf("GetData cache hit user=%s guest=%v userStatMs=%d totalMs=%d", username, isGuest, userStatMs, totalMs)
			c.JSON(http.StatusOK, entry.response)
			return
		}
	}

	// Use map[string]interface{} to preserve all fields
	var userData map[string]interface{}
	userReadStart := time.Now()
	userLock := getUserDataLock(userFile)
	userLock.Lock()
	if err := utils.ReadJSON(userFile, &userData); err != nil {
		userLock.Unlock()
		c.JSON(http.StatusNotFound, gin.H{"error": "User data not found"})
		return
	}
	userReadMs := time.Since(userReadStart).Milliseconds()
	if normalizeEmbeddedAssetRefs(userData) {
		if err := utils.WriteJSON(userFile, userData); err != nil {
			log.Printf("GetData normalize write failed user=%s file=%s err=%v", username, userFile, err)
		} else {
			if refreshedInfo, statErr := os.Stat(userFile); statErr == nil {
				dataMod = latestModTime(refreshedInfo.ModTime(), getMemoLastMod(userFile))
				dataSize = refreshedInfo.Size()
				etag = buildGetDataETag(username, userFile, isGuest, dataMod, sysMod, dataSize)
				setGetDataCacheHeaders(c, etag, dataMod, sysMod)
			}
		}
	}
	userLock.Unlock()

	// Remove password from response and normalize legacy group defaults
	delete(userData, "password")
	normalizeLegacyGroupDefaults(userData)

	filterStart := time.Now()
	if isGuest {
		nonPublicGroupIds := collectNonPublicGroupIDs(userData)
		publicWidgetGroupIds := map[string]bool{}
		if widgets, ok := userData["widgets"].([]interface{}); ok {
			var filteredWidgets []interface{}
			for _, w := range widgets {
				if widgetMap, ok := w.(map[string]interface{}); ok {
					if isPublic, ok := widgetMap["isPublic"].(bool); ok && isPublic {
						gid, _ := widgetMap["groupId"].(string)
						if gid != "" && nonPublicGroupIds[gid] {
							continue
						}
						filteredWidgets = append(filteredWidgets, widgetMap)
						if gid != "" {
							publicWidgetGroupIds[gid] = true
						}
					}
				}
			}
			userData["widgets"] = filteredWidgets
		}

		// Filter public groups and public items manually in the map structure.
		// Non-public named groups are hidden completely from guests; public named groups
		// keep only public items (or remain visible if they have public widgets or preset flag).
		if groups, ok := userData["groups"].([]interface{}); ok {
			var filteredGroups []interface{}
			for _, g := range groups {
				if groupMap, ok := g.(map[string]interface{}); ok {
					groupId, _ := groupMap["id"].(string)
					if nonPublicGroupIds[groupId] {
						continue
					}
					var publicItems []interface{}
					if items, ok := groupMap["items"].([]interface{}); ok {
						for _, item := range items {
							if itemMap, ok := item.(map[string]interface{}); ok {
								if isPublic, ok := itemMap["isPublic"].(bool); ok && isPublic {
									publicItems = append(publicItems, itemMap)
								}
							}
						}
					}
					isPreset, _ := groupMap["preset"].(bool)
					if len(publicItems) > 0 || publicWidgetGroupIds[groupId] || isPreset {
						if publicItems == nil {
							publicItems = []interface{}{}
						}
						groupMap["items"] = publicItems
						filteredGroups = append(filteredGroups, groupMap)
					}
				}
			}
			userData["groups"] = filteredGroups
		}

		delete(userData, "exclusiveLinks")

		sensitiveKeys := map[string]struct{}{
			"lanUrl":                   {},
			"backupLanUrls":            {},
			"lanHost":                  {},
			"backupUrls":               {},
			"internalDomains":          {},
			"networkRules":             {},
			"networkPresets":           {},
			"dockerHost":               {},
			"amapKey":                  {},
			"qweatherKeyId":            {},
			"qweatherPrivateKey":       {},
			"qweatherProjectId":        {},
			"marketplaceListUrl":       {},
			"customJs":                 {},
			"customJsList":             {},
			"customJsDisclaimerAgreed": {},
			"apiKey":                   {},
			"privateKey":               {},
			"keyId":                    {},
			"projectId":                {},
			"secret":                   {},
			"token":                    {},
			"password":                 {},
			"js":                       {},
			"server_ts":                {},
		}
		removeSensitiveFields(userData, sensitiveKeys)
	}
	filterMs := time.Since(filterStart).Milliseconds()

	// Inject system config (scrub DockerHost for guests)
	if isGuest {
		sysConfig.DockerHost = ""
	}
	userData["systemConfig"] = sysConfig
	// Single-user mode must always present as admin, even if old data files carry stale usernames.
	if sysConfig.AuthMode == "single" && username == "admin" {
		userData["username"] = "admin"
	} else if _, ok := userData["username"]; !ok {
		// Inject username if missing (for consistency)
		userData["username"] = username
	}
	if _, ok := userData["version"]; !ok {
		userData["version"] = int64(0)
	}
	if _, ok := userData["navVersion"]; !ok {
		userData["navVersion"] = normalizeVersion(userData["version"])
	}

	// Align memo widget data with memo files to avoid rollback on full refresh
	if widgets, ok := userData["widgets"].([]interface{}); ok {
		for _, w := range widgets {
			widgetMap, ok := w.(map[string]interface{})
			if !ok {
				continue
			}
			wType, _ := widgetMap["type"].(string)
			if wType != "memo" {
				continue
			}
			widgetID, _ := widgetMap["id"].(string)
			if widgetID == "" {
				continue
			}
			memoFile := memoFilePath(username, widgetID)
			mLock := getMemoLock(memoFile)
			mLock.Lock()
			data, err := ensureMemoFile(userFile, memoFile, widgetID, widgetMap["data"], userData)
			mLock.Unlock()
			if err != nil {
				continue
			}
			if isGuest {
				guestMemo := map[string]interface{}{
					"content": data.Content,
				}
				if data.Mode != "" {
					guestMemo["mode"] = data.Mode
				}
				widgetMap["data"] = guestMemo
			} else {
				widgetMap["data"] = data
			}
		}
	}

	if userStatErr == nil && !sysMod.IsZero() {
		getDataCacheMu.Lock()
		getDataCacheEvictIfNeeded()
		getDataCache[cacheKey] = getDataCacheEntry{
			dataMod:    dataMod,
			sysMod:     sysMod,
			response:   userData,
			accessTime: time.Now(),
		}
		getDataCacheMu.Unlock()
	}
	totalMs := time.Since(start).Milliseconds()
	log.Printf("GetData cache miss user=%s guest=%v userStatMs=%d userReadMs=%d filterMs=%d totalMs=%d", username, isGuest, userStatMs, userReadMs, filterMs, totalMs)

	c.JSON(http.StatusOK, userData)
}

// GetVersion 返回当前用户数据的版本号，用于前端激活时轻量检查是否需同步
func GetVersion(c *gin.Context) {
	setNoStoreHeaders(c)
	username := c.GetString("username")
	if username == "" {
		username = "admin"
	}
	sysConfig := getCachedSystemConfig()
	userFile := filepath.Join(config.UsersDir, username+".json")
	if username == "admin" && sysConfig.AuthMode == "single" {
		userFile = filepath.Join(config.DataDir, "data.json")
	}

	// 先校验磁盘文件 ModTime，再查内存缓存，防止写盘后读到过期版本号
	if info, err := os.Stat(userFile); err == nil {
		diskMod := latestModTime(info.ModTime(), getMemoLastMod(userFile))
		getDataCacheMu.RLock()
		entry, ok := getDataCache[userFile+"|auth"]
		getDataCacheMu.RUnlock()
		if ok && entry.dataMod.Equal(diskMod) {
			if v, exists := entry.response["version"]; exists {
				c.JSON(http.StatusOK, gin.H{"version": normalizeVersion(v)})
				return
			}
		}
	}

	// 缓存未命中或已过期，从磁盘读取最新版本
	var userData map[string]interface{}
	if err := utils.ReadJSON(userFile, &userData); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "User data not found"})
		return
	}
	v := normalizeVersion(userData["version"])
	c.JSON(http.StatusOK, gin.H{"version": v})
}

// GetSyncManifest 返回轻量级版本清单 { navVersion, version, widgets: { [id]: version }, leases }
// 前端上线、重连或轮询时先比对清单，版本一致直接复用本地缓存，实现 0 正文传输。
func GetSyncManifest(c *gin.Context) {
	setNoStoreHeaders(c)
	username := c.GetString("username")
	isGuest := false
	if username == "" {
		username = "admin"
		isGuest = true
	}

	sysConfig := getCachedSystemConfig()
	userFile := filepath.Join(config.UsersDir, username+".json")
	if username == "admin" && sysConfig.AuthMode == "single" {
		userFile = filepath.Join(config.DataDir, "data.json")
	}

	var userData map[string]interface{}
	userLock := getUserDataLock(userFile)
	userLock.Lock()
	err := utils.ReadJSON(userFile, &userData)
	userLock.Unlock()
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "User data not found"})
		return
	}

	version := normalizeVersion(userData["version"])
	navVersion := normalizeVersion(userData["navVersion"])
	if navVersion == 0 {
		navVersion = version
	}

	widgetVersions := make(map[string]int64)
	var nonPublicGroupIds map[string]bool
	if isGuest {
		nonPublicGroupIds = collectNonPublicGroupIDs(userData)
	}
	if widgets, ok := userData["widgets"].([]interface{}); ok {
		for _, w := range widgets {
			wm, ok := w.(map[string]interface{})
			if !ok {
				continue
			}
			if isGuest {
				if isPub, ok := wm["isPublic"].(bool); !ok || !isPub {
					continue
				}
				if gid, _ := wm["groupId"].(string); gid != "" && nonPublicGroupIds[gid] {
					continue
				}
			}
			wID, _ := wm["id"].(string)
			if wID == "" {
				continue
			}
			wType, _ := wm["type"].(string)
			if wType == "memo" {
				memoFile := memoFilePath(username, wID)
				mLock := getMemoLock(memoFile)
				mLock.Lock()
				memoData, mErr := ensureMemoFile(userFile, memoFile, wID, wm["data"], userData)
				mLock.Unlock()
				if mErr == nil {
					widgetVersions[wID] = memoData.ServerTS
					continue
				}
			}
			widgetVersions[wID] = normalizeVersion(wm["widgetVersion"])
		}
	}

	resp := gin.H{
		"success":    true,
		"version":    version,
		"navVersion": navVersion,
		"widgets":    widgetVersions,
		"serverTime": time.Now().UnixMilli(),
	}
	if !isGuest {
		resp["leases"] = sharedLeaseManager.GetAllForUser(username)
	}
	c.JSON(http.StatusOK, resp)
}

func GetWidget(c *gin.Context) {
	setNoStoreHeaders(c)
	username := c.GetString("username")
	if username == "" {
		username = "admin"
	}

	sysConfig := getCachedSystemConfig()

	userFile := filepath.Join(config.UsersDir, username+".json")
	if username == "admin" && sysConfig.AuthMode == "single" {
		userFile = filepath.Join(config.DataDir, "data.json")
	}

	var userData map[string]interface{}
	if err := utils.ReadJSON(userFile, &userData); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "User data not found"})
		return
	}

	widgets, ok := userData["widgets"].([]interface{})
	if !ok {
		c.JSON(http.StatusNotFound, gin.H{"error": "Widgets not found"})
		return
	}

	id := c.Param("id")
	for _, w := range widgets {
		if widgetMap, ok := w.(map[string]interface{}); ok {
			if wId, ok := widgetMap["id"].(string); ok && wId == id {
				data, _ := widgetMap["data"]
				c.JSON(http.StatusOK, gin.H{"success": true, "data": data})
				return
			}
		}
	}

	c.JSON(http.StatusNotFound, gin.H{"error": "Widget not found"})
}

// GetWidgetsBatch 批量查询 widget（POST /api/widgets/batch）
func GetWidgetsBatch(c *gin.Context) {
	setNoStoreHeaders(c)
	username := c.GetString("username")
	if username == "" {
		username = "admin"
	}

	sysConfig := getCachedSystemConfig()
	userFile := filepath.Join(config.UsersDir, username+".json")
	if username == "admin" && sysConfig.AuthMode == "single" {
		userFile = filepath.Join(config.DataDir, "data.json")
	}

	var userData map[string]interface{}
	if err := utils.ReadJSON(userFile, &userData); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "User data not found"})
		return
	}

	var req struct {
		IDs []string `json:"ids"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || len(req.IDs) == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "ids required"})
		return
	}

	widgets, ok := userData["widgets"].([]interface{})
	if !ok {
		c.JSON(http.StatusOK, gin.H{"success": true, "widgets": []interface{}{}})
		return
	}

	idSet := make(map[string]bool, len(req.IDs))
	for _, id := range req.IDs {
		idSet[id] = true
	}

	result := make([]interface{}, 0)
	for _, w := range widgets {
		if wm, ok := w.(map[string]interface{}); ok {
			if wId, ok := wm["id"].(string); ok && idSet[wId] {
				result = append(result, w)
			}
		}
	}

	c.JSON(http.StatusOK, gin.H{"success": true, "widgets": result})
}

func sanitizeMemoID(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteRune('_')
		}
	}
	s := strings.Trim(b.String(), "_")
	if s == "" {
		return "memo"
	}
	return s
}

func memoFilePath(username, widgetID string) string {
	safeUser := sanitizeMemoID(username)
	safeWidget := sanitizeMemoID(widgetID)
	return filepath.Join(config.DataDir, "memo_"+safeUser+"_"+safeWidget+".json")
}

func extractMemoContentFromWidgetData(data interface{}) string {
	if text, ok := data.(string); ok {
		return text
	}
	obj, ok := data.(map[string]interface{})
	if !ok {
		return ""
	}
	if content, ok := obj["content"].(string); ok {
		return content
	}
	if rich, ok := obj["rich"].(string); ok {
		return rich
	}
	if simple, ok := obj["simple"].(string); ok {
		return simple
	}
	return ""
}

func loadMemoFallbackContent(userFile, widgetID string) string {
	var userData map[string]interface{}
	if err := utils.ReadJSON(userFile, &userData); err != nil {
		return ""
	}
	return extractMemoFromUserData(userData, widgetID)
}

// extractMemoFromUserData 从已解析的 data.json 中查找 memo 内容，避免对每个 memo 重复读盘解析整份配置。
func extractMemoFromUserData(userData map[string]interface{}, widgetID string) string {
	if userData == nil || widgetID == "" {
		return ""
	}
	widgets, ok := userData["widgets"].([]interface{})
	if !ok {
		return ""
	}
	for _, w := range widgets {
		widgetMap, ok := w.(map[string]interface{})
		if !ok {
			continue
		}
		wID, ok := widgetMap["id"].(string)
		if !ok || wID != widgetID {
			continue
		}
		return extractMemoContentFromWidgetData(widgetMap["data"])
	}
	return ""
}

func ensureMemoFile(userFile, memoFile, widgetID string, preloadedData interface{}, userData map[string]interface{}) (MemoFileData, error) {
	var data MemoFileData
	if err := utils.ReadJSON(memoFile, &data); err == nil {
		if data.Mode != "simple" && data.Mode != "rich" {
			if strings.Contains(data.Content, "<") && strings.Contains(data.Content, ">") {
				data.Mode = "rich"
			} else {
				data.Mode = "simple"
			}
		}
		return data, nil
	}
	if _, err := os.Stat(memoFile); err == nil {
		return data, nil
	} else if !os.IsNotExist(err) {
		return data, err
	}
	content := ""
	if preloadedData != nil {
		content = extractMemoContentFromWidgetData(preloadedData)
	}
	if content == "" && userData != nil {
		content = extractMemoFromUserData(userData, widgetID)
	}
	if content == "" {
		content = loadMemoFallbackContent(userFile, widgetID)
	}
	serverTS := int64(0)
	if content != "" {
		serverTS = time.Now().UnixMilli()
	}
	initial := MemoFileData{
		Content:  content,
		ServerTS: serverTS,
		Mode: func() string {
			if strings.Contains(content, "<") && strings.Contains(content, ">") {
				return "rich"
			}
			return "simple"
		}(),
	}
	if err := utils.WriteJSON(memoFile, initial); err != nil {
		return MemoFileData{}, err
	}
	return initial, nil
}

func GetMemo(c *gin.Context) {
	setNoStoreHeaders(c)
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

	sysConfig := getCachedSystemConfig()
	userFile := filepath.Join(config.UsersDir, username+".json")
	if username == "admin" && sysConfig.AuthMode == "single" {
		userFile = filepath.Join(config.DataDir, "data.json")
	}
	memoFile := memoFilePath(username, widgetID)

	mLock := getMemoLock(memoFile)
	mLock.Lock()
	defer mLock.Unlock()
	data, err := ensureMemoFile(userFile, memoFile, widgetID, nil, nil)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to read memo"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": data})
}

func SaveMemo(c *gin.Context) {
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

	var payload SaveMemoPayload
	if err := c.ShouldBindJSON(&payload); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid JSON"})
		return
	}

	requestID := normalizeMemoRequestID(c.GetHeader("X-Idempotency-Key"))
	if requestID == "" && payload.ClientRequestID != nil {
		requestID = normalizeMemoRequestID(*payload.ClientRequestID)
	}
	idempotencyKey := ""
	if requestID != "" {
		idempotencyKey = username + "|" + widgetID + "|" + requestID
		if cached, ok := memoSaveIdempotencyGet(idempotencyKey); ok {
			c.JSON(cached.Status, cached.Body)
			return
		}
	}

	if payload.ServerTS == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "server_ts is required"})
		return
	}
	if payload.Mode != nil && *payload.Mode != "simple" && *payload.Mode != "rich" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "mode must be simple or rich"})
		return
	}

	sysConfig := getCachedSystemConfig()
	userFile := filepath.Join(config.UsersDir, username+".json")
	if username == "admin" && sysConfig.AuthMode == "single" {
		userFile = filepath.Join(config.DataDir, "data.json")
	}
	memoFile := memoFilePath(username, widgetID)

	mLock := getMemoLock(memoFile)
	mLock.Lock()
	defer mLock.Unlock()

	current, err := ensureMemoFile(userFile, memoFile, widgetID, nil, nil)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to read memo"})
		return
	}
	if *payload.ServerTS != current.ServerTS {
		body := gin.H{
			"error": "Version conflict",
			"data":  current,
		}
		memoSaveIdempotencySet(idempotencyKey, http.StatusConflict, body)
		c.JSON(http.StatusConflict, body)
		return
	}

	nextTS := time.Now().UnixMilli()
	if nextTS <= current.ServerTS {
		nextTS = current.ServerTS + 1
	}
	nextMode := current.Mode
	if payload.Mode != nil {
		nextMode = *payload.Mode
	}
	if nextMode != "simple" && nextMode != "rich" {
		if strings.Contains(payload.Content, "<") && strings.Contains(payload.Content, ">") {
			nextMode = "rich"
		} else {
			nextMode = "simple"
		}
	}
	if payload.Content == current.Content && nextMode == current.Mode {
		body := gin.H{"success": true, "data": current, "unchanged": true}
		memoSaveIdempotencySet(idempotencyKey, http.StatusOK, body)
		c.JSON(http.StatusOK, body)
		return
	}
	next := MemoFileData{
		Content:  payload.Content,
		ServerTS: nextTS,
		Mode:     nextMode,
	}
	if err := utils.WriteJSON(memoFile, next); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save memo"})
		return
	}
	bumpMemoLastMod(userFile)
	invalidateGetDataCache(userFile)

	if b := ws.GetBroadcaster(); b != nil {
		ws.BroadcastMemoUpdated(b.Manager, username, widgetID, next)
	}

	body := gin.H{"success": true, "data": next}
	memoSaveIdempotencySet(idempotencyKey, http.StatusOK, body)
	c.JSON(http.StatusOK, body)
}

// computeWidgetDiff 比对新旧 widgets，返回变化的 ID、删除的 ID 和结构是否变化
// Only widget bodies can be reconstructed from the batch endpoint. Keep order,
// layout, settings, feeds and every other persisted field in the navigation version.
func navigationSnapshot(data map[string]interface{}) string {
	snapshot := make(map[string]interface{}, len(data))
	for key, value := range data {
		switch key {
		case "version", "navVersion":
			continue
		case "widgets":
			if list, ok := value.([]interface{}); ok {
				layout := make([]interface{}, 0, len(list))
				for _, item := range list {
					if widget, ok := item.(map[string]interface{}); ok {
						fields := make(map[string]interface{})
						for k, v := range widget {
							if k != "widgetVersion" && k != "data" {
								fields[k] = v
							}
						}
						item = fields
					}
					layout = append(layout, item)
				}
				value = layout
			}
		}
		snapshot[key] = value
	}
	encoded, _ := json.Marshal(snapshot)
	return string(encoded)
}

func computeWidgetDiff(oldData, newData map[string]interface{}) (changed []string, deleted []string, structureChanged bool) {
	extractWidgets := func(data map[string]interface{}) map[string]interface{} {
		result := make(map[string]interface{})
		if ws, ok := data["widgets"].([]interface{}); ok {
			for _, w := range ws {
				if wm, ok := w.(map[string]interface{}); ok {
					if id, ok := wm["id"].(string); ok {
						result[id] = w
					}
				}
			}
		}
		return result
	}

	oldWidgets := extractWidgets(oldData)
	newWidgets := extractWidgets(newData)

	// 找出变化和新增的 widget
	for id, nw := range newWidgets {
		ow, exists := oldWidgets[id]
		if !exists {
			changed = append(changed, id)
			continue
		}
		oldJSON, _ := json.Marshal(ow)
		newJSON, _ := json.Marshal(nw)
		if string(oldJSON) != string(newJSON) {
			changed = append(changed, id)
		}
	}

	// 找出删除的 widget
	for id := range oldWidgets {
		if _, exists := newWidgets[id]; !exists {
			deleted = append(deleted, id)
		}
	}

	structureChanged = navigationSnapshot(oldData) != navigationSnapshot(newData)
	return changed, deleted, structureChanged
}

func SaveData(c *gin.Context) {
	saveDataInternal(c, false)
}

func saveDataInternal(c *gin.Context, isImport bool) {
	start := time.Now() // 记录开始时间，监控慢请求
	username := c.GetString("username")
	if username == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
		return
	}

	// 1. Bind to map to capture EVERYTHING sent by frontend
	var payload map[string]interface{}
	if err := c.ShouldBindJSON(&payload); err != nil {
		log.Printf("SaveData 解析 JSON 失败 user=%s err=%v elapsed=%dms", username, err, time.Since(start).Milliseconds())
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

	// 2. Read existing data to map to preserve EVERYTHING in file
	var existingData map[string]interface{}
	utils.ReadJSON(userFile, &existingData)
	if existingData == nil {
		existingData = make(map[string]interface{})
	}
	existingVersion := normalizeVersion(existingData["version"])
	existingNavVersion := normalizeVersion(existingData["navVersion"])
	if existingNavVersion == 0 {
		existingNavVersion = existingVersion
	}
	clientVersion := int64(0)
	hasClientVersion := false
	if v, ok := payload["version"]; ok {
		clientVersion = normalizeVersion(v)
		hasClientVersion = true
	}
	if hasClientVersion && clientVersion != existingVersion {
		c.JSON(http.StatusConflict, gin.H{"error": "Version conflict", "currentVersion": existingVersion})
		return
	}
	newVersion := existingVersion + 1
	newNavVersion := existingNavVersion
	payload["version"] = newVersion
	payload["navVersion"] = newNavVersion

	// 保留各组件已有 widgetVersion，并对变更组件递增；memo 独立存储，避免大配置保存覆盖备忘录数据
	updatedVersions := make(map[string]int64)
	existingWidgetMap := make(map[string]map[string]interface{})
	if existingWidgets, ok := existingData["widgets"].([]interface{}); ok {
		for _, ew := range existingWidgets {
			if ewm, ok := ew.(map[string]interface{}); ok {
				if eid, _ := ewm["id"].(string); eid != "" {
					existingWidgetMap[eid] = ewm
				}
			}
		}
	}
	if incomingWidgets, ok := payload["widgets"].([]interface{}); ok {
		for i, iw := range incomingWidgets {
			iwm, ok := iw.(map[string]interface{})
			if !ok {
				continue
			}
			wid, _ := iwm["id"].(string)
			wType, _ := iwm["type"].(string)
			oldWm := existingWidgetMap[wid]
			if wType == "memo" {
				// 备忘录正文由 memo_{user}_{id}.json 独立管理，SaveData 不回写旧正文
				if oldWm != nil {
					if oldData, exists := oldWm["data"]; exists {
						iwm["data"] = oldData
					} else {
						delete(iwm, "data")
					}
				} else {
					delete(iwm, "data")
				}
			}
			if oldWm != nil {
				oldWVer := normalizeVersion(oldWm["widgetVersion"])
				oldDataBytes, _ := json.Marshal(oldWm["data"])
				newDataBytes, _ := json.Marshal(iwm["data"])
				if wType != "memo" && string(oldDataBytes) != string(newDataBytes) {
					iwm["widgetVersion"] = oldWVer + 1
					updatedVersions[wid] = oldWVer + 1
				} else if _, exists := oldWm["widgetVersion"]; exists {
					iwm["widgetVersion"] = oldWVer
				} else {
					delete(iwm, "widgetVersion")
				}
			} else {
				delete(iwm, "widgetVersion")
				updatedVersions[wid] = 0
			}
			incomingWidgets[i] = iwm
		}
	}

	// 3. Handle Password Change via unified credential store (decoupled from data.json)
	var newToken string
	if pwd, ok := payload["password"].(string); ok && pwd != "" {
		issuedToken, _, err := ApplyUserPasswordChange(username, pwd)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update password"})
			return
		}
		newToken = issuedToken
	}
	delete(payload, "password")
	delete(existingData, "password")

	// 4. Merge other fields?
	// Actually, payload contains the full state of groups, widgets, appConfig etc.
	// So we can just use payload as the new state, but we should preserve top-level keys
	// that might be missing in payload but present in existingData (if any).
	// Frontend sends: groups, widgets, appConfig, rssFeeds, rssCategories.
	// If there are other top-level keys in existingData (like "created_at"?), we might want to keep them.
	for k, v := range existingData {
		if _, exists := payload[k]; !exists {
			payload[k] = v
		}
	}

	if isImport {
		if existingCfg, ok := existingData["appConfig"].(map[string]interface{}); ok {
			if incomingCfg, ok := payload["appConfig"].(map[string]interface{}); ok {
				for k, v := range existingCfg {
					if _, exists := incomingCfg[k]; !exists {
						incomingCfg[k] = v
					}
				}
			}
		}
		if incomingWidgets, ok := payload["widgets"].([]interface{}); ok {
			for i, iw := range incomingWidgets {
				iwm, ok := iw.(map[string]interface{})
				if !ok {
					continue
				}
				wVal, hasW := iwm["w"].(float64)
				hVal, hasH := iwm["h"].(float64)
				colSpan, _ := iwm["colSpan"].(float64)
				rowSpan, _ := iwm["rowSpan"].(float64)
				if !hasW || wVal <= 0 {
					if colSpan > 0 {
						iwm["w"] = colSpan
					} else {
						iwm["w"] = float64(1)
					}
				}
				if !hasH || hVal <= 0 {
					if rowSpan > 0 {
						iwm["h"] = rowSpan
					} else {
						iwm["h"] = float64(1)
					}
				}
				if colSpan <= 0 {
					iwm["colSpan"] = iwm["w"]
				}
				if rowSpan <= 0 {
					iwm["rowSpan"] = iwm["h"]
				}
				incomingWidgets[i] = iwm
			}
		}
	}

	normalizeLegacyGroupDefaults(payload)

	// Clean up legacy "items" field if "groups" is present in payload
	// This prevents the issue where deleting all groups causes legacy items to reappear as a "Default Group"
	if _, hasGroups := payload["groups"]; hasGroups {
		delete(payload, "items")
	}

	// Single-user mode always persists as admin to avoid stale imported usernames leaking back.
	if username == "admin" && sysConfig.AuthMode == "single" {
		payload["username"] = "admin"
	} else if _, ok := payload["username"]; !ok {
		// Ensure username is set
		payload["username"] = username
	}
	normalizeEmbeddedAssetRefs(payload)

	changedWidgets, deletedWidgets, structureChanged := computeWidgetDiff(existingData, payload)
	if !structureChanged && len(changedWidgets) == 0 && newToken == "" && !isImport {
		c.JSON(http.StatusOK, gin.H{"success": true, "version": existingVersion, "navVersion": existingNavVersion, "unchanged": true})
		return
	}
	if structureChanged || newNavVersion == 0 {
		newNavVersion++
		payload["navVersion"] = newNavVersion
	}

	if err := utils.WriteJSON(userFile, payload); err != nil {
		log.Printf("SaveData 写入文件失败 user=%s file=%s err=%v elapsed=%dms", username, userFile, err, time.Since(start).Milliseconds())
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save data"})
		return
	}
	invalidateGetDataCache(userFile)

	// Trigger weather poll for new cities
	oldCities := GetCitiesFromPayload(existingData)
	newCities := GetCitiesFromPayload(payload)
	sharedWeatherPoller.TriggerPollForNewCities(oldCities, newCities)

	elapsed := time.Since(start).Milliseconds()
	// 慢请求告警（超过 5 秒）
	if elapsed > 5000 {
		log.Printf("SaveData 慢请求告警 user=%s elapsed=%dms version=%d", username, elapsed, newVersion)
	} else {
		log.Printf("SaveData 成功 user=%s elapsed=%dms version=%d", username, elapsed, newVersion)
	}

	if b := ws.GetBroadcaster(); b != nil {
		ws.BroadcastDataUpdated(b.Manager, username, newVersion, changedWidgets, deletedWidgets, structureChanged)
	}

	resp := gin.H{"success": true, "version": newVersion, "navVersion": newNavVersion, "widgetVersions": updatedVersions}
	if newToken != "" {
		resp["token"] = newToken
	}
	c.JSON(http.StatusOK, resp)
}

// ImportData handles importing JSON configuration
func ImportData(c *gin.Context) {
	// Re-use SaveData logic while preserving newer appConfig keys & normalizing legacy fields
	saveDataInternal(c, true)
}

func SaveDefault(c *gin.Context) {
	username := c.GetString("username")
	// Only allow authenticated users (and maybe check for admin if needed, but for now just auth)
	if username == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
		return
	}

	sysConfig := getCachedSystemConfig()

	// Identify current user's file
	userFile := filepath.Join(config.UsersDir, username+".json")
	if username == "admin" && sysConfig.AuthMode == "single" {
		userFile = filepath.Join(config.DataDir, "data.json")
	}

	// Read current data
	var userData map[string]interface{}
	if err := utils.ReadJSON(userFile, &userData); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "User data not found"})
		return
	}

	// Remove sensitive/user-specific data before saving as default
	delete(userData, "password")
	delete(userData, "username")
	delete(userData, "created_at")

	// Save to default.json
	if err := utils.WriteJSON(config.DefaultFile, userData); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save default template"})
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true})
}

func ResetData(c *gin.Context) {
	username := c.GetString("username")
	if username == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
		return
	}

	// Load default data
	var defaultData map[string]interface{}
	if err := utils.ReadJSON(config.DefaultFile, &defaultData); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "Default template not found"})
		return
	}

	// Determine user file
	sysConfig := getCachedSystemConfig()

	userFile := filepath.Join(config.UsersDir, username+".json")
	if username == "admin" && sysConfig.AuthMode == "single" {
		userFile = filepath.Join(config.DataDir, "data.json")
	}

	userLock := getUserDataLock(userFile)
	userLock.Lock()
	defer userLock.Unlock()

	// Read current data to preserve password/username
	var currentData map[string]interface{}
	utils.ReadJSON(userFile, &currentData)

	// Merge: Use default data, keep username only (credentials live in auth.json)
	delete(defaultData, "password")
	if currentData != nil {
		if sysConfig.AuthMode == "single" && username == "admin" {
			defaultData["username"] = "admin"
		} else if usr, ok := currentData["username"]; ok {
			defaultData["username"] = usr
		}
	} else {
		if sysConfig.AuthMode == "single" && username == "admin" {
			defaultData["username"] = "admin"
		} else {
			defaultData["username"] = username
		}
	}

	if err := utils.WriteJSON(userFile, defaultData); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to reset data"})
		return
	}
	invalidateGetDataCache(userFile)

	c.JSON(http.StatusOK, gin.H{"success": true})
}

func GetSystemConfig(c *gin.Context) {
	sysConfig := getCachedSystemConfig()
	c.JSON(http.StatusOK, sysConfig)
}

func UpdateSystemConfig(c *gin.Context) {
	username := c.GetString("username")
	if username != "admin" {
		c.JSON(http.StatusForbidden, gin.H{"error": "Forbidden"})
		return
	}

	var payload map[string]interface{}
	if err := c.ShouldBindJSON(&payload); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid JSON"})
		return
	}

	sysConfig := getCachedSystemConfig()
	oldAuthMode := sysConfig.AuthMode

	if v, ok := payload["authMode"].(string); ok {
		if v != "single" && v != "multi" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid authMode"})
			return
		}
		sysConfig.AuthMode = v
	}

	if v, ok := payload["enableDocker"].(bool); ok {
		sysConfig.EnableDocker = v
	}
	if v, ok := payload["dockerHost"].(string); ok {
		sysConfig.DockerHost = v
	}

	if sysConfig.AuthMode != oldAuthMode {
		if err := migrateAuthModeData(oldAuthMode, sysConfig.AuthMode); err != nil {
			log.Printf("UpdateSystemConfig: data migration failed: %v", err)
		}
	}

	if err := utils.WriteJSON(config.SystemConfigFile, sysConfig); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update system config"})
		return
	}

	InitDocker()

	c.JSON(http.StatusOK, sysConfig)
}

func stripPasswordBytes(raw []byte) []byte {
	var doc map[string]interface{}
	if err := json.Unmarshal(raw, &doc); err != nil || doc == nil {
		return raw
	}
	if _, exists := doc["password"]; !exists {
		return raw
	}
	delete(doc, "password")
	cleaned, err := json.Marshal(doc)
	if err != nil {
		return raw
	}
	return cleaned
}

func migrateAuthModeData(from, to string) error {
	dataFile := filepath.Join(config.DataDir, "data.json")
	adminUserFile := filepath.Join(config.UsersDir, "admin.json")

	if from == "single" && to == "multi" {
		if _, err := os.Stat(dataFile); err != nil {
			return nil
		}
		if _, err := os.Stat(adminUserFile); err == nil {
			return nil
		}
		src, err := os.ReadFile(dataFile)
		if err != nil {
			return err
		}
		return os.WriteFile(adminUserFile, stripPasswordBytes(src), 0644)
	}

	if from == "multi" && to == "single" {
		if _, err := os.Stat(adminUserFile); err != nil {
			return nil
		}
		src, err := os.ReadFile(adminUserFile)
		if err != nil {
			return err
		}
		return os.WriteFile(dataFile, stripPasswordBytes(src), 0644)
	}

	return nil
}

func StartDataWarmup() {
	go func() {
		dataFile := filepath.Join(config.DataDir, "data.json")
		if _, err := os.Stat(dataFile); err != nil {
			if os.IsNotExist(err) {
				time.Sleep(5 * time.Second)
			} else {
				return
			}
		}

		var payload map[string]interface{}
		if err := utils.ReadJSON(dataFile, &payload); err != nil {
			return
		}

		rssUrls := extractRssUrls(payload)
		if len(rssUrls) > 0 {
			WarmRssCache(rssUrls)
		}

		weatherPayloads := extractWeatherPayloads(payload)
		if len(weatherPayloads) > 0 {
			WarmWeatherCache(weatherPayloads)
		}
	}()
}

func extractRssUrls(payload map[string]interface{}) []string {
	feeds, ok := payload["rssFeeds"].([]interface{})
	if !ok {
		return nil
	}
	urls := make([]string, 0)
	seen := make(map[string]struct{})
	for _, feed := range feeds {
		fm, ok := feed.(map[string]interface{})
		if !ok {
			continue
		}
		enabled, _ := fm["enable"].(bool)
		if !enabled {
			continue
		}
		url, _ := fm["url"].(string)
		url = strings.TrimSpace(url)
		if url == "" {
			continue
		}
		if _, exists := seen[url]; exists {
			continue
		}
		seen[url] = struct{}{}
		urls = append(urls, url)
	}
	return urls
}

type weatherKey struct {
	city       string
	source     string
	key        string
	projectId  string
	keyId      string
	privateKey string
}

func extractWeatherPayloads(payload map[string]interface{}) []WeatherPayload {
	appConfig, _ := payload["appConfig"].(map[string]interface{})
	source, _ := appConfig["weatherSource"].(string)
	key, _ := appConfig["amapKey"].(string)
	projectId, _ := appConfig["qweatherProjectId"].(string)
	keyId, _ := appConfig["qweatherKeyId"].(string)
	privateKey, _ := appConfig["qweatherPrivateKey"].(string)

	widgets, ok := payload["widgets"].([]interface{})
	if !ok {
		return nil
	}
	payloads := make([]WeatherPayload, 0)
	seen := make(map[weatherKey]struct{})
	for _, widget := range widgets {
		wm, ok := widget.(map[string]interface{})
		if !ok {
			continue
		}
		enabled, _ := wm["enable"].(bool)
		if !enabled {
			continue
		}
		wType, _ := wm["type"].(string)
		if wType != "weather" && wType != "clockweather" {
			continue
		}
		data, _ := wm["data"].(map[string]interface{})
		city, _ := data["city"].(string)
		city = strings.TrimSpace(city)
		if city == "" {
			continue
		}
		keyObj := weatherKey{
			city:       city,
			source:     source,
			key:        key,
			projectId:  projectId,
			keyId:      keyId,
			privateKey: privateKey,
		}
		if _, exists := seen[keyObj]; exists {
			continue
		}
		seen[keyObj] = struct{}{}
		payloads = append(payloads, WeatherPayload{
			City:       city,
			Source:     source,
			Key:        key,
			ProjectId:  projectId,
			KeyId:      keyId,
			PrivateKey: privateKey,
		})
	}
	return payloads
}
