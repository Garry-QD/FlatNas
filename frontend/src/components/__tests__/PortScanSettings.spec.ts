// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import PortScanSettings from "../PortScanSettings.vue";
import { useMainStore } from "@/stores/main";

if (typeof globalThis.localStorage === "undefined" || typeof globalThis.localStorage.getItem !== "function") {
  const storeMap = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => storeMap.set(k, String(v)),
      removeItem: (k: string) => storeMap.delete(k),
      clear: () => storeMap.clear(),
    },
    configurable: true,
  });
}

describe("PortScanSettings", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
  });

  it("scans a target IP and adds web ports to a dedicated group per address without duplicates", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        host: "192.168.1.88",
        scannedCount: 87,
        openCount: 3,
        elapsedMs: 120,
        ports: [
          {
            port: 5666,
            protocol: "http",
            url: "http://192.168.1.88:5666",
            statusCode: 200,
            title: "飞牛 fnOS",
            serviceName: "飞牛 fnOS",
            iconUrl: "http://192.168.1.88:5666/favicon.ico",
            isWeb: true,
            latencyMs: 2,
          },
          {
            port: 8096,
            protocol: "http",
            url: "http://192.168.1.88:8096",
            statusCode: 200,
            title: "Jellyfin",
            serviceName: "Jellyfin",
            isWeb: true,
            latencyMs: 3,
          },
          {
            port: 22,
            protocol: "tcp",
            serviceName: "SSH",
            isWeb: false,
            latencyMs: 1,
          },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const store = useMainStore();
    const wrapper = mount(PortScanSettings);

    const inputs = wrapper.findAll('input[type="text"]');
    await inputs[0]!.setValue("192.168.1.88");
    await inputs[1]!.setValue("飞牛 NAS");

    await wrapper.find('[data-testid="start-port-scan-btn"]').trigger("click");
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/network/scan-ports",
      expect.objectContaining({ method: "POST" }),
    );
    expect(wrapper.text()).toContain(":5666");
    expect(wrapper.text()).toContain(":8096");
    expect(wrapper.text()).toContain(":22");

    // Pre-selected should only include the 2 web ports
    const bulkBtn = wrapper.find('[data-testid="bulk-add-scanned-ports-btn"]');
    expect(bulkBtn.text()).toContain("飞牛 NAS");
    expect(bulkBtn.text()).toContain("(2)");

    await bulkBtn.trigger("click");

    const dedicatedGroup = store.groups.find((g) => g.title === "飞牛 NAS");
    expect(dedicatedGroup).toBeTruthy();
    expect(dedicatedGroup?.items).toHaveLength(2);
    expect(dedicatedGroup?.items[0]?.title).toBe("飞牛 fnOS");
    expect(dedicatedGroup?.items[0]?.lanUrl).toBe("http://192.168.1.88:5666");
    expect(dedicatedGroup?.items[1]?.title).toBe("Jellyfin");

    // Re-scanning or clicking bulk add again should not duplicate cards
    expect(wrapper.find('[data-testid="bulk-add-scanned-ports-btn"]').attributes("disabled")).toBeDefined();
    expect(wrapper.text()).toContain("已添加");
  });

  it("imports Lucky web services with dual external/internal URLs and icon preview without persisting credentials", async () => {
    localStorage.clear();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        baseUrl: "http://192.168.100.3:16601/shazili848",
        count: 2,
        items: [
          {
            ruleKey: "rk-1",
            ruleName: "home.example.com",
            subKey: "sub-1",
            title: "飞牛",
            webServiceType: "reverseproxy",
            enabled: true,
            ruleEnabled: true,
            listenPort: 16666,
            enableTLS: true,
            url: "https://fn.example.com:16666",
            lanUrl: "http://192.168.100.177:5666",
            domains: ["fn.example.com"],
            locations: ["http://192.168.100.177:5666"],
            iconPreview: "data:image/png;base64,AAAA",
          },
          {
            ruleKey: "rk-1",
            ruleName: "home.example.com",
            subKey: "sub-2",
            title: "未启用服务",
            webServiceType: "reverseproxy",
            enabled: false,
            ruleEnabled: true,
            listenPort: 16666,
            enableTLS: true,
            url: "https://off.example.com:16666",
            lanUrl: "http://192.168.100.177:9999",
          },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const store = useMainStore();
    vi.spyOn(store, "getHeaders").mockReturnValue({ Authorization: "Bearer test-jwt" });
    vi.spyOn(store, "saveData").mockResolvedValue(undefined as never);

    const wrapper = mount(PortScanSettings);
    await wrapper.find('[data-testid="tab-lucky-import"]').trigger("click");

    await wrapper.find('[data-testid="lucky-base-url-input"]').setValue("http://192.168.100.3:16601/shazili848/#/web");
    await wrapper.find('[data-testid="lucky-group-title-input"]').setValue("Lucky 专属区");
    await wrapper.find('[data-testid="lucky-account-input"]').setValue("shazili848");
    await wrapper.find('[data-testid="lucky-password-input"]').setValue("secret-lucky-pw");

    await wrapper.find('[data-testid="fetch-lucky-webservices-btn"]').trigger("click");
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/network/lucky-webservices",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer test-jwt",
          "Content-Type": "application/json",
        }),
      }),
    );

    expect(wrapper.text()).toContain("https://fn.example.com:16666");
    expect(wrapper.text()).toContain("http://192.168.100.177:5666");
    const previewImg = wrapper.find('img[src="data:image/png;base64,AAAA"]');
    expect(previewImg.exists()).toBe(true);

    // Only enabled rule is auto-selected; disabled rule is hidden/excluded by default
    const bulkBtn = wrapper.find('[data-testid="bulk-import-lucky-btn"]');
    expect(bulkBtn.text()).toContain("(1)");
    await bulkBtn.trigger("click");

    const group = store.groups.find((g) => g.title === "Lucky 专属区");
    expect(group).toBeTruthy();
    expect(group?.items).toHaveLength(1);
    expect(group?.items[0]?.title).toBe("飞牛");
    expect(group?.items[0]?.url).toBe("https://fn.example.com:16666");
    expect(group?.items[0]?.lanUrl).toBe("http://192.168.100.177:5666");
    expect(group?.items[0]?.icon).toBe("data:image/png;base64,AAAA");

    // Re-importing does not duplicate cards
    expect(wrapper.find('[data-testid="bulk-import-lucky-btn"]').attributes("disabled")).toBeDefined();

    // Credentials are never persisted to store or localStorage
    const storeSerialized = JSON.stringify({ groups: store.groups, systemConfig: store.systemConfig });
    expect(storeSerialized).not.toContain("secret-lucky-pw");
    expect(localStorage.getItem("luckyPassword")).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain("secret-lucky-pw");
  });
});
