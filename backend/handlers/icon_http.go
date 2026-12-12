package handlers

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/net/proxy"
)

const (
	defaultIconUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

var (
	errBlockedIconHost        = errors.New("blocked icon host")
	errTooManyIconRedir       = errors.New("too many redirects")
	allowLoopbackForIconTests = false

	cidrRFC1918_10   = mustParseCIDR("10.0.0.0/8")
	cidrRFC1918_172  = mustParseCIDR("172.16.0.0/12")
	cidrRFC1918_192  = mustParseCIDR("192.168.0.0/16")
	cidrCGNAT        = mustParseCIDR("100.64.0.0/10")
	cidrLinkLocal4   = mustParseCIDR("169.254.0.0/16")
	cidrLoopback4    = mustParseCIDR("127.0.0.0/8")
	cidrUnspecified4 = mustParseCIDR("0.0.0.0/8")
	cidrLinkLocal6   = mustParseCIDR("fe80::/10")

	ipAlibabaMeta = net.ParseIP("100.100.100.200")
	ipAWSV6Meta   = net.ParseIP("fd00:ec2::254")
)

func mustParseCIDR(raw string) *net.IPNet {
	_, netw, err := net.ParseCIDR(raw)
	if err != nil {
		panic(err)
	}
	return netw
}

func normalizeIP(ip net.IP) net.IP {
	if ip == nil {
		return nil
	}
	if ip4 := ip.To4(); ip4 != nil {
		return ip4
	}
	return ip
}

func isPrivateIconIP(ip net.IP) bool {
	ip = normalizeIP(ip)
	if ip == nil {
		return false
	}
	return cidrRFC1918_10.Contains(ip) ||
		cidrRFC1918_172.Contains(ip) ||
		cidrRFC1918_192.Contains(ip) ||
		cidrCGNAT.Contains(ip)
}

// isBlockedIconIP blocks loopback, link-local/cloud metadata, unspecified, multicast,
// and reserved ranges while explicitly permitting RFC1918 private LAN and 100.64.0.0/10 CGNAT.
func isBlockedIconIP(ip net.IP) bool {
	ip = normalizeIP(ip)
	if ip == nil {
		return true
	}
	if ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() {
		return true
	}
	if ip.IsLoopback() || cidrLoopback4.Contains(ip) {
		return !allowLoopbackForIconTests
	}
	if cidrLinkLocal4.Contains(ip) || cidrUnspecified4.Contains(ip) || cidrLinkLocal6.Contains(ip) {
		return true
	}
	if ipAlibabaMeta != nil && ip.Equal(ipAlibabaMeta) {
		return true
	}
	if ipAWSV6Meta != nil && ip.Equal(ipAWSV6Meta) {
		return true
	}
	// Note: check blocked metadata IPs (100.100.100.200, 169.254.0.0/16, etc.) BEFORE permitting CGNAT / RFC1918.
	if isPrivateIconIP(ip) {
		return false
	}
	if ip4 := ip.To4(); ip4 != nil {
		// Block 240.0.0.0/4 reserved / broadcast
		if ip4[0] >= 240 {
			return true
		}
		return false
	}
	// Global unicast IPv6 (exclude ULA fc00::/7 unless needed; block AWS/cloud ULA metadata)
	if len(ip) == net.IPv6len && (ip[0]&0xfe) == 0xfc {
		return true
	}
	return !ip.IsGlobalUnicast()
}

var iconLookupIPAddr = func(ctx context.Context, host string) ([]net.IPAddr, error) {
	return net.DefaultResolver.LookupIPAddr(ctx, host)
}

func validateAndResolveIconHost(ctx context.Context, host string) (isPrivate bool, resolvedIPs []net.IP, iconErr *iconError) {
	trimmed := strings.TrimSpace(strings.ToLower(host))
	trimmed = strings.TrimSuffix(trimmed, ".")
	if trimmed == "" || (!allowLoopbackForIconTests && (trimmed == "localhost" || strings.HasSuffix(trimmed, ".localhost"))) {
		return false, nil, &iconError{
			Status:  http.StatusForbidden,
			Code:    "blocked_host",
			Message: "Target host is not allowed",
		}
	}

	if ip := net.ParseIP(trimmed); ip != nil {
		if isBlockedIconIP(ip) {
			return false, nil, &iconError{
				Status:  http.StatusForbidden,
				Code:    "blocked_host",
				Message: "Target host is not allowed",
			}
		}
		return isPrivateIconIP(ip), []net.IP{normalizeIP(ip)}, nil
	}

	lookupCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	addrs, err := iconLookupIPAddr(lookupCtx, trimmed)
	if err != nil || len(addrs) == 0 {
		return false, nil, &iconError{
			Status:  http.StatusBadGateway,
			Code:    "dns_resolve_failed",
			Message: "Failed to resolve target host",
			Err:     err,
		}
	}

	ips := make([]net.IP, 0, len(addrs))
	for _, addr := range addrs {
		if addr.IP == nil || isBlockedIconIP(addr.IP) {
			return false, nil, &iconError{
				Status:  http.StatusForbidden,
				Code:    "blocked_host",
				Message: "Target host is not allowed",
			}
		}
		if isPrivateIconIP(addr.IP) {
			isPrivate = true
		}
		ips = append(ips, normalizeIP(addr.IP))
	}
	if strings.HasSuffix(trimmed, ".local") || strings.HasSuffix(trimmed, ".lan") || strings.HasSuffix(trimmed, ".internal") {
		// Ensure DNS resolving to private IP or LAN domain marks private
		isPrivate = isPrivate || len(ips) > 0 && isPrivateIconIP(ips[0])
	}
	return isPrivate, ips, nil
}

func validateIconTargetURL(ctx context.Context, rawURL string) (*url.URL, bool, *iconError) {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" {
		return nil, false, &iconError{
			Status:  http.StatusBadRequest,
			Code:    "invalid_url",
			Message: "Invalid URL",
			Err:     err,
		}
	}
	isPrivate, _, iconErr := validateAndResolveIconHost(ctx, parsed.Hostname())
	if iconErr != nil {
		return nil, false, iconErr
	}
	return parsed, isPrivate, nil
}

// newSafeIconHTTPClient builds an HTTP client that:
// - Validates resolved IPs in DialContext and on every redirect (preventing DNS rebinding & metadata SSRF)
// - Allows RFC1918 private LAN and 100.64.0.0/10 targets, bypassing upstream proxies for private targets
// - Enables InsecureSkipVerify for self-signed HTTPS (including internal hostnames resolving to private IPs)
func newSafeIconHTTPClient(timeout time.Duration, maxRedirects int) *http.Client {
	dialer := &net.Dialer{
		Timeout:   4 * time.Second,
		KeepAlive: 15 * time.Second,
	}

	proxyURL, _ := getProxyURL()

	directSafeDial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		_, ips, iconErr := validateAndResolveIconHost(ctx, host)
		if iconErr != nil {
			if iconErr.Code == "blocked_host" {
				return nil, fmt.Errorf("%w: %s", errBlockedIconHost, host)
			}
			return nil, iconErr
		}
		var lastErr error
		for _, ip := range ips {
			targetAddr := net.JoinHostPort(ip.String(), port)
			conn, dialErr := dialer.DialContext(ctx, network, targetAddr)
			if dialErr == nil {
				return conn, nil
			}
			lastErr = dialErr
		}
		if lastErr != nil {
			return nil, lastErr
		}
		return nil, fmt.Errorf("%w: %s", errBlockedIconHost, host)
	}

	var socksDialer proxy.Dialer
	if proxyURL != nil && (proxyURL.Scheme == "socks5" || proxyURL.Scheme == "socks5h") {
		if d, err := proxy.FromURL(proxyURL, proxy.Direct); err == nil {
			socksDialer = d
		}
	}

	transport := &http.Transport{
		MaxIdleConns:        32,
		MaxIdleConnsPerHost: 4,
		IdleConnTimeout:     30 * time.Second,
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: true, // Required for self-signed NAS/homelab HTTPS (IPs & LAN hostnames)
		},
		Proxy: func(req *http.Request) (*url.URL, error) {
			if proxyURL == nil || (proxyURL.Scheme != "http" && proxyURL.Scheme != "https") {
				return nil, nil
			}
			isPrivate, _, iconErr := validateAndResolveIconHost(req.Context(), req.URL.Hostname())
			if iconErr != nil || isPrivate {
				return nil, nil
			}
			return proxyURL, nil
		},
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, _, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			isPrivate, _, iconErr := validateAndResolveIconHost(ctx, host)
			if iconErr != nil {
				if iconErr.Code == "blocked_host" {
					return nil, fmt.Errorf("%w: %s", errBlockedIconHost, host)
				}
				return nil, iconErr
			}
			if !isPrivate && socksDialer != nil {
				return socksDialer.Dial(network, addr)
			}
			return directSafeDial(ctx, network, addr)
		},
	}

	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= maxRedirects {
				return errTooManyIconRedir
			}
			if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
				return fmt.Errorf("%w: unsupported redirect scheme %s", errBlockedIconHost, req.URL.Scheme)
			}
			if _, _, iconErr := validateAndResolveIconHost(req.Context(), req.URL.Hostname()); iconErr != nil {
				if iconErr.Code == "blocked_host" {
					return fmt.Errorf("%w: %s", errBlockedIconHost, req.URL.Hostname())
				}
				return iconErr
			}
			return nil
		},
	}
}

func doIconGET(ctx context.Context, client *http.Client, targetURL string, maxBytes int64, accept string) (body []byte, contentType string, statusCode int, finalURL string, iconErr *iconError) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, "", 0, "", &iconError{
			Status:  http.StatusBadRequest,
			Code:    "invalid_url",
			Message: "Invalid URL",
			Err:     err,
		}
	}
	req.Header.Set("User-Agent", defaultIconUserAgent)
	if accept != "" {
		req.Header.Set("Accept", accept)
	}
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")

	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, errBlockedIconHost) {
			return nil, "", 0, "", &iconError{
				Status:  http.StatusForbidden,
				Code:    "blocked_host",
				Message: "Target host is not allowed",
				Err:     err,
			}
		}
		if errors.Is(err, errTooManyIconRedir) {
			return nil, "", 0, "", &iconError{
				Status:  http.StatusBadGateway,
				Code:    "too_many_redirects",
				Message: "Too many redirects",
				Err:     err,
			}
		}
		return nil, "", 0, "", &iconError{
			Status:  http.StatusBadGateway,
			Code:    "fetch_failed",
			Message: "Failed to fetch icon",
			Err:     err,
		}
	}
	defer resp.Body.Close()

	final := targetURL
	if resp.Request != nil && resp.Request.URL != nil {
		final = resp.Request.URL.String()
	}

	data, readErr := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if readErr != nil {
		return nil, "", resp.StatusCode, final, &iconError{
			Status:  http.StatusBadGateway,
			Code:    "fetch_read_failed",
			Message: "Failed to read response body",
			Err:     readErr,
		}
	}
	if int64(len(data)) > maxBytes {
		return nil, "", resp.StatusCode, final, &iconError{
			Status:  http.StatusRequestEntityTooLarge,
			Code:    "icon_too_large",
			Message: fmt.Sprintf("Response exceeds %d bytes limit", maxBytes),
		}
	}
	return data, resp.Header.Get("Content-Type"), resp.StatusCode, final, nil
}
