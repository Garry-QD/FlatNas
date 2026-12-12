package handlers

import (
	"flatnasgo-backend/ws"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

const widgetLeaseTTL = 15 * time.Second

// WidgetLease 表示服务端维护的高频组件软租约（活跃写入锁）
type WidgetLease struct {
	WidgetID       string `json:"widgetId"`
	HolderClientID string `json:"holderClientId"`
	HolderLabel    string `json:"holderLabel"`
	AcquiredAt     int64  `json:"acquiredAt"`
	ExpiresAt      int64  `json:"expiresAt"`
}

type leaseEntry struct {
	lease   WidgetLease
	expires time.Time
}

type LeaseManager struct {
	mu     sync.Mutex
	leases map[string]leaseEntry // key: username + "|" + widgetID
}

var sharedLeaseManager = &LeaseManager{
	leases: make(map[string]leaseEntry),
}

func leaseKey(username, widgetID string) string {
	return username + "|" + widgetID
}

func (m *LeaseManager) pruneExpiredLocked(now time.Time) {
	for k, entry := range m.leases {
		if !now.Before(entry.expires) {
			delete(m.leases, k)
		}
	}
}

func (m *LeaseManager) Get(username, widgetID string) *WidgetLease {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	m.pruneExpiredLocked(now)
	entry, ok := m.leases[leaseKey(username, widgetID)]
	if !ok {
		return nil
	}
	copyLease := entry.lease
	return &copyLease
}

func (m *LeaseManager) GetAllForUser(username string) map[string]WidgetLease {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	m.pruneExpiredLocked(now)
	prefix := username + "|"
	result := make(map[string]WidgetLease)
	for k, entry := range m.leases {
		if strings.HasPrefix(k, prefix) {
			result[entry.lease.WidgetID] = entry.lease
		}
	}
	return result
}

func (m *LeaseManager) Claim(username, widgetID, clientID, label string, force bool) (WidgetLease, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	m.pruneExpiredLocked(now)
	key := leaseKey(username, widgetID)
	existing, exists := m.leases[key]
	if exists && existing.lease.HolderClientID != clientID && !force {
		return existing.lease, false
	}
	acquiredAt := now.UnixMilli()
	if exists && existing.lease.HolderClientID == clientID {
		acquiredAt = existing.lease.AcquiredAt
	}
	if strings.TrimSpace(label) == "" {
		label = "其他设备"
	}
	exp := now.Add(widgetLeaseTTL)
	next := WidgetLease{
		WidgetID:       widgetID,
		HolderClientID: clientID,
		HolderLabel:    strings.TrimSpace(label),
		AcquiredAt:     acquiredAt,
		ExpiresAt:      exp.UnixMilli(),
	}
	m.leases[key] = leaseEntry{lease: next, expires: exp}
	return next, true
}

func (m *LeaseManager) Renew(username, widgetID, clientID, label string) (WidgetLease, bool) {
	return m.Claim(username, widgetID, clientID, label, false)
}

func (m *LeaseManager) Release(username, widgetID, clientID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	m.pruneExpiredLocked(now)
	key := leaseKey(username, widgetID)
	existing, exists := m.leases[key]
	if !exists {
		return false
	}
	if existing.lease.HolderClientID != clientID {
		return false
	}
	delete(m.leases, key)
	return true
}

type leaseRequest struct {
	ClientID    string `json:"clientId"`
	DeviceLabel string `json:"deviceLabel"`
	Force       bool   `json:"force"`
}

func broadcastLeaseState(username, widgetID string, lease *WidgetLease) {
	if b := ws.GetBroadcaster(); b != nil {
		ws.BroadcastWidgetLeaseUpdated(b.Manager, username, widgetID, lease)
	}
}

func GetWidgetLease(c *gin.Context) {
	setNoStoreHeaders(c)
	username := c.GetString("username")
	if username == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
		return
	}
	widgetID := strings.TrimSpace(c.Param("id"))
	if widgetID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Widget ID is required"})
		return
	}
	lease := sharedLeaseManager.Get(username, widgetID)
	c.JSON(http.StatusOK, gin.H{"success": true, "lease": lease})
}

func ClaimWidgetLease(c *gin.Context) {
	setNoStoreHeaders(c)
	username := c.GetString("username")
	if username == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
		return
	}
	widgetID := strings.TrimSpace(c.Param("id"))
	if widgetID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Widget ID is required"})
		return
	}
	var req leaseRequest
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.ClientID) == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "clientId is required"})
		return
	}
	lease, granted := sharedLeaseManager.Claim(username, widgetID, strings.TrimSpace(req.ClientID), req.DeviceLabel, req.Force)
	if !granted {
		c.JSON(http.StatusConflict, gin.H{
			"success": false,
			"error":   "Widget lease held by another client",
			"lease":   lease,
		})
		return
	}
	broadcastLeaseState(username, widgetID, &lease)
	c.JSON(http.StatusOK, gin.H{"success": true, "lease": lease})
}

func RenewWidgetLease(c *gin.Context) {
	setNoStoreHeaders(c)
	username := c.GetString("username")
	if username == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
		return
	}
	widgetID := strings.TrimSpace(c.Param("id"))
	if widgetID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Widget ID is required"})
		return
	}
	var req leaseRequest
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.ClientID) == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "clientId is required"})
		return
	}
	lease, ok := sharedLeaseManager.Renew(username, widgetID, strings.TrimSpace(req.ClientID), req.DeviceLabel)
	if !ok {
		c.JSON(http.StatusConflict, gin.H{
			"success": false,
			"error":   "Widget lease held by another client",
			"lease":   lease,
		})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "lease": lease})
}

func ReleaseWidgetLease(c *gin.Context) {
	setNoStoreHeaders(c)
	username := c.GetString("username")
	if username == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
		return
	}
	widgetID := strings.TrimSpace(c.Param("id"))
	if widgetID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Widget ID is required"})
		return
	}
	var req leaseRequest
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.ClientID) == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "clientId is required"})
		return
	}
	released := sharedLeaseManager.Release(username, widgetID, strings.TrimSpace(req.ClientID))
	if released {
		broadcastLeaseState(username, widgetID, nil)
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "released": released})
}
