package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"
)

type cachedAmapResponse struct {
	Adcode      string
	Body        []byte
	Expires     time.Time
	StatusCode  int
	ContentType string
}

var (
	amapRawCache = make(map[[32]byte]cachedAmapResponse)
	amapRawMutex sync.Mutex
	amapRequests singleflight.Group
)

// Amap v3 accepts public IPv4 addresses. For a LAN client omit the IP so
// Amap locates the outgoing connection instead of a private address.
func amapLocationIP(raw string) string {
	ip := net.ParseIP(raw).To4()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || (ip[0] == 100 && ip[1]&0xc0 == 64) {
		return ""
	}
	return ip.String()
}

func amapAdcode(client *http.Client, key, ip string) (string, error) {
	params := url.Values{"key": {key}}
	if ip != "" {
		params.Set("ip", ip)
	}
	item, err := cachedAmapGet(client, "ip", params, time.Hour)
	if err != nil {
		return "", err
	}
	if item.Adcode == "" {
		return "", errors.New("no Amap location")
	}
	return item.Adcode, nil
}

func amapWeatherResponse(client *http.Client, key, city, extensions string) (cachedAmapResponse, error) {
	ttl := time.Hour
	if extensions == "all" {
		ttl = 2 * time.Hour
	}
	return cachedAmapGet(client, "weather/weatherInfo", url.Values{
		"key": {key}, "city": {city}, "extensions": {extensions},
	}, ttl)
}

// The widget and overlay share the same live response. Coalesce a cold
// start across devices, including simultaneous lookups through a relay.
func cachedAmapGet(client *http.Client, path string, params url.Values, ttl time.Duration) (cachedAmapResponse, error) {
	target := "https://restapi.amap.com/v3/" + path + "?" + params.Encode()
	id := sha256.Sum256([]byte(target))
	result, err, _ := amapRequests.Do(string(id[:]), func() (any, error) {
		amapRawMutex.Lock()
		item, ok := amapRawCache[id]
		amapRawMutex.Unlock()
		if ok && time.Now().Before(item.Expires) {
			return item, nil
		}

		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
		if err != nil {
			return nil, err
		}
		resp, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			return nil, err
		}
		item = cachedAmapResponse{Body: body, StatusCode: resp.StatusCode, ContentType: resp.Header.Get("Content-Type")}
		// Amap also reports failures with HTTP 200. Don't cache them as real weather.
		var payload struct {
			Status    string
			Adcode    string
			Lives     []struct{ Weather string }
			Forecasts []json.RawMessage
		}
		if resp.StatusCode != http.StatusOK || json.Unmarshal(body, &payload) != nil || payload.Status != "1" {
			return item, nil
		}
		if path == "ip" {
			if len(payload.Adcode) != 6 || strings.Trim(payload.Adcode, "0123456789") != "" {
				return item, nil
			}
			item.Adcode = payload.Adcode
		} else if params.Get("extensions") == "all" {
			if len(payload.Forecasts) == 0 {
				return item, nil
			}
		} else if len(payload.Lives) == 0 || strings.TrimSpace(payload.Lives[0].Weather) == "" {
			return item, nil
		}

		now := time.Now()
		item.Expires = now.Add(ttl)
		amapRawMutex.Lock()
		defer amapRawMutex.Unlock()
		if len(amapRawCache) >= 1024 {
			var oldest [32]byte
			var expiry time.Time
			for k, cached := range amapRawCache {
				if expiry.IsZero() || cached.Expires.Before(expiry) {
					oldest, expiry = k, cached.Expires
				}
			}
			delete(amapRawCache, oldest)
		}
		amapRawCache[id] = item
		return item, nil
	})
	if err != nil {
		return cachedAmapResponse{}, err
	}
	return result.(cachedAmapResponse), nil
}
