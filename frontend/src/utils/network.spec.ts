import { describe, it, expect } from "vitest";
import {
  classifyNetworkTarget,
  computeEffectiveNetworkMode,
  detectNetworkByLatency,
  getNetworkConfig,
  isInternalNetwork,
} from "./network";

describe("network rules: ip:", () => {
  it("matches ip prefix with trailing dot", () => {
    expect(classifyNetworkTarget("11.22.33.44", "ip:11.22.", "")).toBe("lan");
    expect(isInternalNetwork("11.22.33.44", "", "ip:11.22.")).toBe(true);
  });

  it("matches ip prefix without trailing dot", () => {
    expect(classifyNetworkTarget("11.22.33.44", "ip:11.22", "")).toBe("lan");
    expect(classifyNetworkTarget("11.22.33.44", "ip:11.22.33", "")).toBe("lan");
  });

  it("matches full ipv4 exactly (does not behave like prefix)", () => {
    expect(classifyNetworkTarget("11.22.33.44", "ip:11.22.33.44", "")).toBe("lan");
    expect(classifyNetworkTarget("11.22.33.45", "ip:11.22.33.44", "")).toBe("wan");
  });

  it("does not match domains", () => {
    expect(classifyNetworkTarget("example.com", "ip:11.22.", "")).toBe("wan");
  });
});

describe("network detection: CF/CDN veto, whitelist, non-CDN proxy safeguard & 0ms latency", () => {
  it("treats 0ms as valid LAN latency and negative/null as unknown", () => {
    expect(detectNetworkByLatency(0, 200)).toBe("lan");
    expect(detectNetworkByLatency(200, 200)).toBe("lan");
    expect(detectNetworkByLatency(201, 200)).toBe("wan");
    expect(detectNetworkByLatency(-1, 200)).toBe("unknown");
    expect(detectNetworkByLatency(null, 200)).toBe("unknown");
  });

  it("forces WAN in auto mode whenever viaCdn is true, overriding private IP, low latency, and whitelist", () => {
    const res = computeEffectiveNetworkMode("nas.cf-domain.top", "172.17.0.1", "remoteAddr", 0, {
      internalDomains: "nas.cf-domain.top",
      whitelistLatencyMode: true,
      forceNetworkMode: "auto",
      latencyThresholdMs: 200,
      viaCdn: true,
    });
    expect(res.isLan).toBe(false);
    expect(res.reason).toBe("cdn_proxy_detected");
  });

  it("returns WAN by default when domain matches whitelist without whitelistLatencyMode", () => {
    const res = computeEffectiveNetworkMode("nas.example.top", "192.168.1.20", "header", 5, {
      internalDomains: "example.top",
      whitelistLatencyMode: false,
      forceNetworkMode: "auto",
      latencyThresholdMs: 200,
      viaCdn: false,
    });
    expect(res.isLan).toBe(false);
    expect(res.reason).toBe("whitelist_wan_default");
  });

  it("uses measured latency (including 0ms) when whitelistLatencyMode is enabled", () => {
    const fast = computeEffectiveNetworkMode("nas.example.top", "", "", 0, {
      internalDomains: "*.example.top",
      whitelistLatencyMode: true,
      forceNetworkMode: "auto",
      latencyThresholdMs: 200,
      viaCdn: false,
    });
    expect(fast.isLan).toBe(true);
    expect(fast.reason).toBe("whitelist_latency_ok");

    const slow = computeEffectiveNetworkMode("nas.example.top", "192.168.1.20", "header", 260, {
      internalDomains: "example.top",
      whitelistLatencyMode: true,
      forceNetworkMode: "auto",
      latencyThresholdMs: 200,
      viaCdn: false,
    });
    expect(slow.isLan).toBe(false);
    expect(slow.reason).toBe("whitelist_latency_high");

    const unmeasured = computeEffectiveNetworkMode("nas.example.top", "192.168.1.20", "header", -1, {
      internalDomains: "example.top",
      whitelistLatencyMode: true,
      forceNetworkMode: "auto",
      latencyThresholdMs: 200,
      viaCdn: false,
    });
    expect(unmeasured.isLan).toBe(false);
    expect(unmeasured.reason).toBe("whitelist_latency_unknown");
  });

  it("does not misclassify WAN reverse-proxy private router IP as LAN when latency is high or unmeasured", () => {
    const unverifiedHigh = computeEffectiveNetworkMode("wan-proxy.example.org", "192.168.1.1", "header", 240, {
      internalDomains: "",
      forceNetworkMode: "auto",
      latencyThresholdMs: 200,
      viaCdn: false,
    });
    expect(unverifiedHigh.isLan).toBe(false);
    expect(unverifiedHigh.reason).toBe("client_ip_unverified_latency");

    const unverifiedUnknown = computeEffectiveNetworkMode("wan-proxy.example.org", "192.168.1.1", "header", -1, {
      internalDomains: "",
      forceNetworkMode: "auto",
      latencyThresholdMs: 200,
      viaCdn: false,
    });
    expect(unverifiedUnknown.isLan).toBe(false);
    expect(unverifiedUnknown.reason).toBe("client_ip_unverified_latency");

    const verifiedLocal = computeEffectiveNetworkMode("split-dns.example.org", "192.168.1.50", "remoteAddr", 0, {
      internalDomains: "",
      forceNetworkMode: "auto",
      latencyThresholdMs: 200,
      viaCdn: false,
    });
    expect(verifiedLocal.isLan).toBe(true);
    expect(verifiedLocal.reason).toBe("client_ip_verified");
  });

  it("blocks Docker bridge SNAT IP (172.17.0.1 / 172.16-31 remoteAddr) from falsely marking E3 WAN as LAN even at low RTT", () => {
    const dockerBridgeDirect = computeEffectiveNetworkMode("ddns.example.org", "172.17.0.1", "remoteAddr", 35, {
      internalDomains: "",
      forceNetworkMode: "auto",
      latencyThresholdMs: 200,
      viaCdn: false,
    });
    expect(dockerBridgeDirect.isLan).toBe(false);
    expect(dockerBridgeDirect.reason).toBe("docker_bridge_ip_untrusted");

    const dockerBridgeHeaderLeak = computeEffectiveNetworkMode("ddns.example.org", "172.17.0.2", "header", 20, {
      internalDomains: "",
      forceNetworkMode: "auto",
      latencyThresholdMs: 200,
      viaCdn: false,
    });
    expect(dockerBridgeHeaderLeak.isLan).toBe(false);
    expect(dockerBridgeHeaderLeak.reason).toBe("docker_bridge_ip_untrusted");

    // Explicit networkRules overrides if user actually runs an office LAN on 172.20.x.x
    const explicitOfficeLan = computeEffectiveNetworkMode("intranet.corp", "172.20.5.10", "remoteAddr", 5, {
      internalDomains: "",
      networkRules: "ip:172.20.",
      forceNetworkMode: "auto",
      latencyThresholdMs: 200,
      viaCdn: false,
    });
    expect(explicitOfficeLan.isLan).toBe(true);
    expect(explicitOfficeLan.reason).toBe("client_ip_verified");
  });

  it("preserves forceNetworkMode='latency' and whitelistLatencyMode in getNetworkConfig", () => {
    const cfg = getNetworkConfig(
      {
        internalDomains: "nas.example.com",
        whitelistLatencyMode: true,
        latencyThresholdMs: 120,
      },
      "latency",
    );
    expect(cfg.forceNetworkMode).toBe("latency");
    expect(cfg.whitelistLatencyMode).toBe(true);
    expect(cfg.latencyThresholdMs).toBe(120);

    expect(computeEffectiveNetworkMode("any.host", "", "", 0, { ...cfg, viaCdn: true }).isLan).toBe(true);
    expect(computeEffectiveNetworkMode("any.host", "", "", 150, cfg).isLan).toBe(false);
    expect(computeEffectiveNetworkMode("any.host", "", "", -1, cfg).isLan).toBe(false);
  });
});
