package handlers

import (
	"context"
	"crypto/tls"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

type ScanPortsRequest struct {
	Host      string `json:"host"`
	Mode      string `json:"mode"` // "common" | "range" | "full"
	StartPort int    `json:"startPort"`
	EndPort   int    `json:"endPort"`
	Ports     []int  `json:"ports"`
	TimeoutMs int    `json:"timeoutMs"`
}

type PortScanResult struct {
	Port        int    `json:"port"`
	Protocol    string `json:"protocol"`
	URL         string `json:"url,omitempty"`
	StatusCode  int    `json:"statusCode,omitempty"`
	Title       string `json:"title,omitempty"`
	ServiceName string `json:"serviceName"`
	IconURL     string `json:"iconUrl,omitempty"`
	IsWeb       bool   `json:"isWeb"`
	LatencyMs   int64  `json:"latencyMs"`
}

var (
	htmlTitleRe = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	htmlLinkRe  = regexp.MustCompile(`(?is)<link\b[^>]*>`)
	htmlRelRe   = regexp.MustCompile(`(?is)\brel\s*=\s*["']?([^"'\s>]+)`)
	htmlHrefRe  = regexp.MustCompile(`(?is)\bhref\s*=\s*["']([^"']+)["']`)
)

// commonNasAndWebPorts covers common NAS management, Docker, media, download, and homelab services.
var commonNasAndWebPorts = []int{
	21, 22, 80, 81, 88, 139, 443, 445, 548, 873,
	1880, 2049, 2283, 3000, 3001, 3002, 3003, 3004, 3005, 3306,
	3389, 4000, 4040, 4533, 5000, 5001, 5005, 5055, 5080, 5230,
	5244, 5380, 5432, 5555, 5666, 5667, 5900, 6080, 6379, 6767,
	6800, 6880, 7000, 7070, 7500, 7878, 8000, 8001, 8006, 8008,
	8080, 8081, 8082, 8083, 8085, 8086, 8088, 8090, 8096, 8112,
	8123, 8200, 8282, 8384, 8443, 8686, 8880, 8888, 8920, 8989,
	9000, 9001, 9080, 9090, 9091, 9100, 9443, 9696, 9999, 10000,
	13378, 16601, 19999, 23000, 27017, 32400, 51821,
}

var wellKnownPortServices = map[int]string{
	21:    "FTP",
	22:    "SSH",
	80:    "HTTP Web",
	81:    "Nginx Proxy Manager",
	139:   "NetBIOS / SMB",
	443:   "HTTPS Web",
	445:   "SMB 文件共享",
	548:   "AFP",
	873:   "Rsync",
	1880:  "Node-RED",
	2049:  "NFS",
	2283:  "Immich 相册",
	3000:  "Web 服务",
	3306:  "MySQL",
	3389:  "RDP 远程桌面",
	4533:  "Navidrome 音乐",
	5000:  "NAS 管理 (DSM)",
	5001:  "NAS 管理 (HTTPS)",
	5055:  "Overseerr",
	5230:  "Memos",
	5244:  "AList 网盘",
	5380:  "Technitium DNS",
	5432:  "PostgreSQL",
	5666:  "飞牛 fnOS",
	5667:  "飞牛 fnOS (HTTPS)",
	5900:  "VNC",
	6080:  "noVNC",
	6379:  "Redis",
	6767:  "Bazarr",
	6800:  "Aria2 RPC",
	7500:  "FRP 面板",
	7878:  "Radarr",
	8006:  "Proxmox VE",
	8080:  "Web / qBittorrent",
	8083:  "Calibre-Web",
	8085:  "qBittorrent",
	8096:  "Jellyfin / Emby",
	8112:  "Deluge",
	8123:  "Home Assistant",
	8200:  "Duplicati",
	8384:  "Syncthing",
	8443:  "HTTPS 服务",
	8686:  "Lidarr",
	8920:  "Jellyfin / Emby (HTTPS)",
	8989:  "Sonarr",
	9000:  "Portainer",
	9090:  "Cockpit / Prometheus",
	9091:  "Transmission",
	9100:  "Node Exporter",
	9443:  "Portainer / 绿联 (HTTPS)",
	9696:  "Prowlarr",
	9999:  "绿联云 UGOS",
	10000: "Webmin",
	13378: "Audiobookshelf",
	16601: "Lucky",
	19999: "Netdata",
	23000: "FlatNas",
	27017: "MongoDB",
	32400: "Plex",
	51821: "WireGuard Easy",
}

var nonWebRawPorts = map[int]bool{
	21: true, 22: true, 23: true, 25: true, 110: true, 139: true, 143: true,
	445: true, 548: true, 873: true, 1433: true, 2049: true, 3306: true,
	3389: true, 5432: true, 5900: true, 6379: true, 27017: true,
}

var httpsPreferredPorts = map[int]bool{
	443: true, 5001: true, 5667: true, 8006: true, 8443: true, 8920: true, 9443: true,
}

func normalizeScanHost(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("请输入有效的 IP 地址或主机名")
	}
	if strings.Contains(trimmed, "://") {
		parsed, err := url.Parse(trimmed)
		if err != nil || parsed.Hostname() == "" {
			return "", fmt.Errorf("主机地址格式无效")
		}
		trimmed = parsed.Hostname()
	} else {
		if idx := strings.Index(trimmed, "/"); idx != -1 {
			trimmed = trimmed[:idx]
		}
		if host, _, err := net.SplitHostPort(trimmed); err == nil && host != "" {
			trimmed = host
		}
	}
	trimmed = strings.Trim(strings.TrimSpace(trimmed), "[]")
	if trimmed == "" || strings.ContainsAny(trimmed, " \t\r\n/\\?#@") {
		return "", fmt.Errorf("主机地址格式无效")
	}
	return trimmed, nil
}

func resolveScanPorts(req ScanPortsRequest) ([]int, error) {
	if len(req.Ports) > 0 {
		seen := make(map[int]bool, len(req.Ports))
		ports := make([]int, 0, len(req.Ports))
		for _, p := range req.Ports {
			if p < 1 || p > 65535 {
				continue
			}
			if !seen[p] {
				seen[p] = true
				ports = append(ports, p)
			}
		}
		if len(ports) == 0 {
			return nil, fmt.Errorf("端口列表为空或超出范围 (1-65535)")
		}
		sort.Ints(ports)
		return ports, nil
	}

	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode == "" {
		mode = "common"
	}

	switch mode {
	case "common":
		ports := append([]int(nil), commonNasAndWebPorts...)
		sort.Ints(ports)
		return ports, nil
	case "range":
		start := req.StartPort
		end := req.EndPort
		if start < 1 || end > 65535 || start > end {
			return nil, fmt.Errorf("端口范围无效，请填写 1~65535 且起始端口不大于结束端口")
		}
		ports := make([]int, 0, end-start+1)
		for p := start; p <= end; p++ {
			ports = append(ports, p)
		}
		return ports, nil
	case "full":
		ports := make([]int, 0, 65535)
		for p := 1; p <= 65535; p++ {
			ports = append(ports, p)
		}
		return ports, nil
	default:
		return nil, fmt.Errorf("不支持的扫描模式: %s", mode)
	}
}

func extractHTMLTitleAndIcon(body string, baseURL string) (string, string) {
	title := ""
	if match := htmlTitleRe.FindStringSubmatch(body); len(match) > 1 {
		rawTitle := html.UnescapeString(match[1])
		rawTitle = strings.Join(strings.Fields(strings.TrimSpace(rawTitle)), " ")
		if len(rawTitle) > 120 {
			rawTitle = rawTitle[:120]
		}
		title = rawTitle
	}

	iconURL := ""
	baseParsed, baseErr := url.Parse(baseURL)
	if baseErr == nil {
		links := htmlLinkRe.FindAllString(body, -1)
		for _, tag := range links {
			relMatch := htmlRelRe.FindStringSubmatch(tag)
			if len(relMatch) < 2 {
				continue
			}
			rel := strings.ToLower(relMatch[1])
			if rel != "icon" && rel != "shortcut" && rel != "apple-touch-icon" && !strings.Contains(tag, "icon") {
				continue
			}
			hrefMatch := htmlHrefRe.FindStringSubmatch(tag)
			if len(hrefMatch) < 2 {
				continue
			}
			href := strings.TrimSpace(html.UnescapeString(hrefMatch[1]))
			if href == "" || strings.HasPrefix(strings.ToLower(href), "data:") {
				continue
			}
			if ref, err := url.Parse(href); err == nil {
				iconURL = baseParsed.ResolveReference(ref).String()
				break
			}
		}
	}

	return title, iconURL
}

func probeWebService(ctx context.Context, host string, port int) (protocol string, targetURL string, statusCode int, title string, iconURL string, ok bool) {
	if nonWebRawPorts[port] {
		return "", "", 0, "", "", false
	}

	schemes := []string{"http", "https"}
	if httpsPreferredPorts[port] {
		schemes = []string{"https", "http"}
	}

	client := &http.Client{
		Timeout: 900 * time.Millisecond,
		Transport: &http.Transport{
			TLSClientConfig:   &tls.Config{InsecureSkipVerify: true},
			DisableKeepAlives: true,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 2 {
				return http.ErrUseLastResponse
			}
			return nil
		},
	}

	hostPort := net.JoinHostPort(host, strconv.Itoa(port))
	for _, scheme := range schemes {
		probeURL := fmt.Sprintf("%s://%s/", scheme, hostPort)
		reqCtx, cancel := context.WithTimeout(ctx, 900*time.Millisecond)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, probeURL, nil)
		if err != nil {
			cancel()
			continue
		}
		req.Header.Set("User-Agent", "FlatNas-PortScanner/1.0")
		resp, err := client.Do(req)
		if err != nil {
			cancel()
			continue
		}

		bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		resp.Body.Close()
		cancel()

		finalURL := probeURL
		if resp.Request != nil && resp.Request.URL != nil {
			finalURL = resp.Request.URL.String()
		}

		// Plain HTTP sent to HTTPS port often replies 400 "Client sent an HTTP request to an HTTPS server"
		bodyStr := string(bodyBytes)
		if scheme == "http" && resp.StatusCode == http.StatusBadRequest && strings.Contains(strings.ToLower(bodyStr), "https") {
			continue
		}

		parsedTitle, parsedIcon := extractHTMLTitleAndIcon(bodyStr, finalURL)
		finalScheme := scheme
		if u, err := url.Parse(finalURL); err == nil && u.Scheme != "" {
			finalScheme = u.Scheme
		}
		cleanBaseURL := fmt.Sprintf("%s://%s", finalScheme, hostPort)
		return finalScheme, cleanBaseURL, resp.StatusCode, parsedTitle, parsedIcon, true
	}

	return "", "", 0, "", "", false
}

func resolveServiceName(port int, title string, isWeb bool) string {
	if title != "" {
		return title
	}
	if known, ok := wellKnownPortServices[port]; ok {
		return known
	}
	if isWeb {
		return fmt.Sprintf("Web 服务 (%d)", port)
	}
	return fmt.Sprintf("TCP 服务 (%d)", port)
}

func scanHostPorts(ctx context.Context, host string, ports []int, dialTimeout time.Duration) []PortScanResult {
	total := len(ports)
	if total == 0 {
		return nil
	}

	workers := 128
	if total > 1000 {
		workers = 300
	}
	if total < workers {
		workers = total
	}

	jobs := make(chan int, total)
	for _, p := range ports {
		jobs <- p
	}
	close(jobs)

	var (
		mu      sync.Mutex
		results []PortScanResult
		wg      sync.WaitGroup
	)

	dialer := net.Dialer{Timeout: dialTimeout}

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for port := range jobs {
				if ctx.Err() != nil {
					return
				}
				addr := net.JoinHostPort(host, strconv.Itoa(port))
				start := time.Now()
				conn, err := dialer.DialContext(ctx, "tcp", addr)
				if err != nil {
					continue
				}
				latency := time.Since(start).Milliseconds()
				_ = conn.Close()

				res := PortScanResult{
					Port:      port,
					Protocol:  "tcp",
					LatencyMs: latency,
				}
				if proto, targetURL, statusCode, title, iconURL, isWeb := probeWebService(ctx, host, port); isWeb {
					res.IsWeb = true
					res.Protocol = proto
					res.URL = targetURL
					res.StatusCode = statusCode
					res.Title = title
					res.IconURL = iconURL
				}
				res.ServiceName = resolveServiceName(port, res.Title, res.IsWeb)

				mu.Lock()
				results = append(results, res)
				mu.Unlock()
			}
		}()
	}

	wg.Wait()

	sort.Slice(results, func(i, j int) bool {
		if results[i].IsWeb != results[j].IsWeb {
			return results[i].IsWeb
		}
		return results[i].Port < results[j].Port
	})

	return results
}

func ScanPorts(c *gin.Context) {
	var req ScanPortsRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "请求参数格式错误"})
		return
	}

	host, err := normalizeScanHost(req.Host)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": err.Error()})
		return
	}

	ports, err := resolveScanPorts(req)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": err.Error()})
		return
	}

	if net.ParseIP(host) == nil {
		lookupCtx, lookupCancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
		addrs, lookupErr := net.DefaultResolver.LookupHost(lookupCtx, host)
		lookupCancel()
		if lookupErr != nil || len(addrs) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": fmt.Sprintf("无法解析主机地址: %s", host)})
			return
		}
	}

	timeoutMs := req.TimeoutMs
	if timeoutMs <= 0 {
		if len(ports) > 5000 {
			timeoutMs = 200
		} else {
			timeoutMs = 280
		}
	}
	if timeoutMs < 120 {
		timeoutMs = 120
	}
	if timeoutMs > 2000 {
		timeoutMs = 2000
	}

	overallTimeout := 20 * time.Second
	if len(ports) > 5000 {
		overallTimeout = 45 * time.Second
	}
	scanCtx, cancel := context.WithTimeout(c.Request.Context(), overallTimeout)
	defer cancel()

	start := time.Now()
	results := scanHostPorts(scanCtx, host, ports, time.Duration(timeoutMs)*time.Millisecond)
	if results == nil {
		results = []PortScanResult{}
	}

	c.JSON(http.StatusOK, gin.H{
		"success":      true,
		"host":         host,
		"scannedCount": len(ports),
		"openCount":    len(results),
		"elapsedMs":    time.Since(start).Milliseconds(),
		"timedOut":     scanCtx.Err() == context.DeadlineExceeded,
		"ports":        results,
	})
}
