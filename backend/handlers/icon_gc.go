package handlers

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"flatnasgo-backend/config"

	"github.com/gin-gonic/gin"
)

const iconCacheGCProtectionAge = 24 * time.Hour

var iconCacheRefPattern = regexp.MustCompile(`(?:/|\\/)icon-cache(?:/|\\/)([a-zA-Z0-9._-]+)`)

type iconGCRequest struct {
	DryRun bool `json:"dryRun"`
}

type iconGCResponse struct {
	Success            bool   `json:"success"`
	DryRun             bool   `json:"dryRun"`
	ScannedFiles       int    `json:"scannedFiles"`
	ReferencedCount    int    `json:"referencedCount"`
	DeletedCount       int    `json:"deletedCount"`
	SkippedRecentCount int    `json:"skippedRecentCount"`
	FreedBytes         int64  `json:"freedBytes"`
}

// CleanUnusedIconCache removes unreferenced files in IconCacheDir older than 24 hours (admin-only).
func CleanUnusedIconCache(c *gin.Context) {
	if c.GetString("username") != "admin" {
		c.JSON(http.StatusForbidden, gin.H{"error": "Permission denied"})
		return
	}

	var req iconGCRequest
	if c.Request != nil && c.Request.ContentLength > 0 {
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid JSON payload"})
			return
		}
	}

	resp, err := runIconCacheGC(req.DryRun, time.Now())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to scan icon cache"})
		return
	}
	c.JSON(http.StatusOK, resp)
}

func collectReferencedIconCacheFiles() map[string]struct{} {
	refs := make(map[string]struct{})
	scanFile := func(filePath string) {
		data, err := os.ReadFile(filePath)
		if err != nil || len(data) == 0 {
			return
		}
		matches := iconCacheRefPattern.FindAllSubmatch(data, -1)
		for _, m := range matches {
			if len(m) < 2 {
				continue
			}
			name := filepath.Base(string(m[1]))
			if name != "" && name != "." && name != ".." {
				refs[name] = struct{}{}
			}
		}
	}

	if entries, err := os.ReadDir(config.UsersDir); err == nil {
		for _, entry := range entries {
			if !entry.IsDir() && strings.HasSuffix(strings.ToLower(entry.Name()), ".json") {
				scanFile(filepath.Join(config.UsersDir, entry.Name()))
			}
		}
	}
	if config.DataDir != "" {
		scanFile(filepath.Join(config.DataDir, "data.json"))
	}
	if config.DefaultFile != "" {
		scanFile(config.DefaultFile)
	}
	return refs
}

func runIconCacheGC(dryRun bool, now time.Time) (iconGCResponse, error) {
	referenced := collectReferencedIconCacheFiles()
	entries, err := os.ReadDir(config.IconCacheDir)
	if err != nil {
		if os.IsNotExist(err) {
			return iconGCResponse{
				Success:         true,
				DryRun:          dryRun,
				ReferencedCount: len(referenced),
			}, nil
		}
		return iconGCResponse{}, err
	}

	resp := iconGCResponse{
		Success:         true,
		DryRun:          dryRun,
		ReferencedCount: len(referenced),
	}
	deletedPaths := make(map[string]struct{})

	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		info, infoErr := entry.Info()
		if infoErr != nil {
			continue
		}

		resp.ScannedFiles++
		if _, inUse := referenced[name]; inUse {
			continue
		}
		if now.Sub(info.ModTime()) < iconCacheGCProtectionAge {
			resp.SkippedRecentCount++
			continue
		}

		if !dryRun {
			target := filepath.Join(config.IconCacheDir, name)
			if removeErr := os.Remove(target); removeErr != nil {
				continue
			}
			deletedPaths["/icon-cache/"+name] = struct{}{}
		}
		resp.DeletedCount++
		resp.FreedBytes += info.Size()
	}

	if !dryRun && len(deletedPaths) > 0 {
		invalidateIconURLCacheByPaths(deletedPaths)
	}

	return resp, nil
}
