import { ref, computed, watch, nextTick } from "vue";
import { defineStore } from "pinia";
import { useWebSocket } from "@vueuse/core";
import { normalizeVersion } from "@/utils/storeHelpers";
import type { LuckyStunData, SyncManifest, WidgetLease } from "@/types";
import { useAuthStore } from "./auth";
import { useWidgetsStore } from "./widgets";
import { useGroupsStore } from "./groups";
import { useConfigStore } from "./config";
import { useCacheStore } from "./cache";
import { useSaveStore } from "./save";
import { useNetworkStore } from "./network";
import { toWsUrl } from "@/utils/runtimeUrls";
import { isFreeCanvasGroup, migrateDivCardsToCanvas } from "@/utils/canvasMigration";

export const useSyncStore = defineStore("sync", () => {
  const auth = useAuthStore();
  const widgetsStore = useWidgetsStore();
  const groupsStore = useGroupsStore();
  const configStore = useConfigStore();
  const cacheStore = useCacheStore();
  const saveStore = useSaveStore();
  const networkStore = useNetworkStore();

  // ---- WebSocket ----
  const lastWsUrl = ref("");
  const wsUrl = computed(() => {
    if (typeof window === "undefined") return "";
    // In dev mode, connect directly to backend WS port to avoid Vite proxy issues
    if (import.meta.env.DEV) {
      const backend = import.meta.env.VITE_BACKEND || "http://127.0.0.1:3000";
      const url = new URL(backend);
      const wsProtocol = url.protocol === "https:" ? "wss:" : "ws:";
      const port = url.port || (url.protocol === "https:" ? "443" : "80");
      return `${wsProtocol}//${url.hostname}:${port}/ws`;
    }
    return toWsUrl("/ws");
  });

  const trackWsUrlChange = (url: string) => {
    if (url && url !== lastWsUrl.value) {
      lastWsUrl.value = url;
    }
  };

  const { status, data: wsRawData, send: wsSendRaw, open: wsOpen, close: wsClose } = useWebSocket(
    () => wsUrl.value,
    {
      autoReconnect: {
        retries: Infinity,
        delay: (attempt: number) => {
          if (attempt <= 3) return 500 * (attempt + 1);
          const base = Math.min(1000 * Math.pow(2, Math.min(attempt, 15)), 30000);
          const jitter = base * 0.2 * (Math.random() * 2 - 1);
          return base + jitter;
        },
        onFailed: () => {
          console.warn("[WS] Auto-reconnect exhausted, marking network as stale");
          networkStore.markStale();
        },
      },
      immediate: false,
      heartbeat: {
        message: JSON.stringify({ type: "ping" }),
        interval: 15000,
        pongTimeout: 8000,
      },
      onConnected: (ws) => {
        if (ws?.url) trackWsUrlChange(ws.url);
        wsContinuousFailures = 0;
        rapidDisconnectCount = 0;
        networkStore.markFresh();
      },
      onDisconnected: () => {
        wsContinuousFailures++;
        // Rapid failure detection: if 3+ disconnects within 5s, WS is likely blocked by proxy
        const now = Date.now();
        if (now - lastDisconnectTime < 5000) {
          rapidDisconnectCount++;
          if (rapidDisconnectCount >= 3 && auth.isLogged && !isHttpPollingActive) {
            console.warn("[WS] Rapid failures detected (proxy env?), starting HTTP polling immediately");
            startHttpPolling();
          }
        } else {
          rapidDisconnectCount = 1;
        }
        lastDisconnectTime = now;
        if (wsContinuousFailures > 6) {
          console.warn(`[WS] ${wsContinuousFailures} consecutive disconnections, scheduling manifest sync`);
          setTimeout(() => syncWithManifest({ allowCacheReuse: true }), 0);
        }
      },
    },
  );

  // Rapid failure detection for proxy environments where WS upgrade is unsupported
  let rapidDisconnectCount = 0;
  let lastDisconnectTime = 0;

  let wsHealthCheckTimer: ReturnType<typeof setInterval> | null = null;

  const startWsHealthCheck = () => {
    if (wsHealthCheckTimer) return;
    wsHealthCheckTimer = setInterval(() => {
      if (!auth.isLogged || status.value !== "OPEN") return;
      if (networkStore.isStale(30000)) {
        const elapsed = Date.now() - networkStore.lastPingAt;
        console.warn(`[WS] Health check: pong stale for ${elapsed}ms, forcing reconnect`);
        forceWsReconnect();
      }
    }, 10000);
  };

  const stopWsHealthCheck = () => {
    if (wsHealthCheckTimer) {
      clearInterval(wsHealthCheckTimer);
      wsHealthCheckTimer = null;
    }
  };

  const forceWsReconnect = () => {
    if (!auth.isLogged) return;
    const currentUrl = wsUrl.value;
    if (!currentUrl) return;
    console.log(`[WS] Force reconnect: currentUrl=${currentUrl}`);
    lastWsUrl.value = currentUrl;
    stopWsHealthCheck();
    networkStore.markStale();
    wsClose();
    setTimeout(() => {
      if (auth.isLogged) {
        wsOpen();
        startWsHealthCheck();
      }
    }, 2000);
  };

  const getWsNetworkSignature = (): { url: string; hostname: string; isDev: boolean } => {
    const current = wsUrl.value;
    try {
      const parsed = new URL(current);
      return { url: current, hostname: parsed.hostname, isDev: import.meta.env.DEV };
    } catch {
      return { url: current, hostname: "", isDev: import.meta.env.DEV };
    }
  };

  const wsSend = (message: Record<string, unknown>) => {
    if (status.value === "OPEN") wsSendRaw(JSON.stringify(message));
  };

  const isConnected = computed(() => status.value === "OPEN");

  // ---- Device identity & manifest/lease state ----
  const initClientId = (): string => {
    try {
      if (typeof sessionStorage !== "undefined") {
        const existing = sessionStorage.getItem("flatnas-client-id");
        if (existing) return existing;
        const created = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        sessionStorage.setItem("flatnas-client-id", created);
        return created;
      }
    } catch { /* ignore */ }
    return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  };

  const detectDeviceLabel = (): string => {
    if (typeof navigator === "undefined") return "当前设备";
    const ua = navigator.userAgent || "";
    if (/iPhone|iPad|iPod/i.test(ua)) return "iPhone / iPad";
    if (/Android/i.test(ua)) return "Android 设备";
    if (/Windows/i.test(ua)) return "Windows 浏览器";
    if (/Macintosh|Mac OS/i.test(ua)) return "macOS 浏览器";
    if (/Linux/i.test(ua)) return "Linux 浏览器";
    return "Web 浏览器";
  };

  const clientId = ref(initClientId());
  const deviceLabel = ref(detectDeviceLabel());
  const dataVersion = ref(0);
  const navVersion = ref(0);
  const widgetVersions = ref<Record<string, number>>({});
  const widgetLeases = ref<Record<string, WidgetLease>>({});
  const pendingServerVersion = ref(0);
  const rssFeeds = ref([]);
  const rssCategories = ref([]);
  const luckyStunData = ref<LuckyStunData | null>(null);

  const setWidgetLease = (widgetId: string, lease: WidgetLease | null) => {
    if (!widgetId) return;
    if (lease) {
      widgetLeases.value = { ...widgetLeases.value, [widgetId]: lease };
    } else if (widgetId in widgetLeases.value) {
      const next = { ...widgetLeases.value };
      delete next[widgetId];
      widgetLeases.value = next;
    }
  };

  // ---- State flags ----
  let wsMessageHandlerBound = false;
  let visibilityVersionCheckBound = false;
  let isInitializing = false;
  let isFirstConnect = true;
  let wsWasConnectedBefore = false;
  let wsContinuousFailures = 0;
  let applyingServerDepth = 0;
  const isApplyingServerData = () => applyingServerDepth > 0;
  const runWithServerDataApply = async (fn: () => void | Promise<void>) => {
    applyingServerDepth++;
    try {
      await fn();
    } finally {
      await nextTick();
      applyingServerDepth = Math.max(0, applyingServerDepth - 1);
    }
  };
  const initCompleted = ref(false);
  const WS_FALLBACK_THRESHOLD = 5;
  let isHttpPollingActive = false;
  const isHttpPollingDesired = ref(false);
  const isHttpPollingActiveRef = computed(() => isHttpPollingActive || isHttpPollingDesired.value);
  let httpPollTimer: ReturnType<typeof setInterval> | null = null;
  let activePollAbortController: AbortController | null = null;
  let activeManifestSyncPromise: Promise<boolean> | null = null;
  let lastManifestSyncAt = 0;

  // ---- Guest/Auth dual state tree isolation ----
  // Tracks the source role of the current active layout state
  let activeStateRole: "auth" | "guest" | "unknown" = "unknown";
  // True if the current active layout contains non-public widgets/groups
  let hasNonPublicLayout = false;

  const detectHasNonPublicLayout = (): boolean => {
    const widgets = widgetsStore.widgets;
    const hasNonPublicWidget = widgets.some((w: any) => w.isPublic !== true);
    const groups = groupsStore.groups;
    const hasNonPublicGroup = (groups || []).some((g: any) => g.isPublic !== true);
    return hasNonPublicWidget || hasNonPublicGroup;
  };

  const detectResponseRole = (data: Record<string, unknown>): "auth" | "guest" => {
    if (data.username && data.version !== undefined) return "auth";
    if (Array.isArray(data.widgets)) {
      const allPublic = (data.widgets as any[]).every((w: any) => w.isPublic === true);
      if (allPublic && (data.widgets as any[]).length > 0) return "guest";
    }
    return "auth";
  };

  const syncUsernameFromServer = (data: Record<string, unknown>, responseRole: "auth" | "guest") => {
    if (!auth.isLogged || responseRole !== "auth") return;
    const incomingSystemConfig = data.systemConfig as Record<string, unknown> | undefined;
    const authMode = incomingSystemConfig?.authMode === "single" || configStore.systemConfig.authMode === "single"
      ? "single"
      : "multi";
    const nextUsername = authMode === "single"
      ? "admin"
      : typeof data.username === "string"
        ? data.username.trim()
        : "";
    if (!nextUsername || nextUsername === auth.username) return;
    auth.username = nextUsername;
    localStorage.setItem("flat-nas-username", nextUsername);
  };

  // ---- HTTP Polling ----
  const fetchVersionOnly = async (): Promise<number> => {
    if (!auth.isLogged) return dataVersion.value;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      activePollAbortController = controller;
      const res = await fetch("/api/version", { method: "GET", headers: networkStore.getHeaders(), cache: "no-store", signal: controller.signal });
      clearTimeout(timeout);
      if (res.ok) { const data = await res.json(); return normalizeVersion(data?.version); }
    } catch { /* ignore */ }
    return dataVersion.value;
  };

  const pauseHttpPollingTimer = () => {
    isHttpPollingActive = false;
    if (httpPollTimer) { clearInterval(httpPollTimer); httpPollTimer = null; }
    if (activePollAbortController) { activePollAbortController.abort(); activePollAbortController = null; }
  };

  const stopHttpPolling = () => {
    if (!isHttpPollingDesired.value && !isHttpPollingActive) return;
    isHttpPollingDesired.value = false;
    pauseHttpPollingTimer();
    console.log("[HTTP polling] Stopped");
  };

  const buildCacheSnapshot = (data: Record<string, unknown>) => ({
    ...data,
    groups: groupsStore.groups,
    widgets: widgetsStore.widgets,
    appConfig: configStore.appConfig,
    rssFeeds: rssFeeds.value,
    rssCategories: rssCategories.value,
    systemConfig: data.systemConfig ?? configStore.systemConfig,
    username: typeof data.username === "string" ? data.username : auth.username,
    version: typeof data.version !== "undefined" ? data.version : dataVersion.value,
    navVersion: typeof data.navVersion !== "undefined" ? data.navVersion : navVersion.value,
  });

  const syncWidgetVersionsFromWidgets = (list: unknown[]) => {
    const next: Record<string, number> = {};
    for (const raw of list) {
      const w = raw as Record<string, unknown>;
      const id = typeof w?.id === "string" ? w.id : "";
      if (!id) continue;
      if (w.type === "memo") {
        const d = (w.data || {}) as Record<string, unknown>;
        next[id] = normalizeVersion(d.server_ts ?? d.serverTs ?? 0);
      } else {
        next[id] = normalizeVersion(w.widgetVersion);
      }
    }
    widgetVersions.value = next;
  };

  const ensureHttpPollingTimer = () => {
    if (!isHttpPollingDesired.value || status.value === "OPEN" || !auth.isLogged) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      pauseHttpPollingTimer();
      return;
    }
    if (httpPollTimer) return;
    isHttpPollingActive = true;
    console.log("[HTTP polling] Foreground manifest poll active (12s interval)");
    httpPollTimer = setInterval(async () => {
      if (!isHttpPollingDesired.value || status.value === "OPEN" || !auth.isLogged) {
        stopHttpPolling();
        return;
      }
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        pauseHttpPollingTimer();
        return;
      }
      try {
        await syncWithManifest({ allowCacheReuse: true });
      } catch (e) { console.warn("[HTTP polling] Manifest poll failed:", e); }
    }, 12000);
  };

  const startHttpPolling = () => {
    if (status.value === "OPEN" || !auth.isLogged) return;
    isHttpPollingDesired.value = true;
    ensureHttpPollingTimer();
  };

  // ---- handleDataUpdate ----
  const handleDataUpdate = (data: Record<string, unknown>) => {
    applyingServerDepth++;
    try {
      // Route by role: guest responses must never overwrite auth state layout
      const responseRole = detectResponseRole(data);
      const shouldApply = responseRole === "auth"
        ? auth.isLogged
        : true; // guest data can always update guest state

      if (!shouldApply && responseRole === "guest" && activeStateRole === "auth") {
        console.warn("[DualState] Dropping guest data while auth state is active");
        return;
      }

      if (data.systemConfig) {
        configStore.systemConfig = {
          ...configStore.systemConfig,
          ...(data.systemConfig as typeof configStore.systemConfig),
        };
      }
      syncUsernameFromServer(data, responseRole);
      if (typeof data.version !== "undefined") dataVersion.value = normalizeVersion(data.version);
      if (typeof data.navVersion !== "undefined") {
        navVersion.value = normalizeVersion(data.navVersion);
      } else if (typeof data.version !== "undefined") {
        navVersion.value = normalizeVersion(data.version);
      }

      if (Array.isArray(data.groups)) {
        groupsStore.groups = (data.groups as any[]).map((g) =>
          g && typeof g === "object" && !isFreeCanvasGroup(g) && typeof g.isPublic !== "boolean"
            ? { ...g, isPublic: true }
            : g,
        );
      } else {
        groupsStore.groups = [];
      }

      const normalizedWidgets = widgetsStore.normalizeIncomingWidgets(data.widgets as any, auth.isLogged);
      widgetsStore.applyServerWidgets(normalizedWidgets, auth.isLogged, widgetsStore.layoutEditInProgress);
      migrateDivCardsToCanvas(widgetsStore.widgets, groupsStore.groups);
      syncWidgetVersionsFromWidgets(widgetsStore.widgets);

      if (data.appConfig) {
        const incomingConfig = data.appConfig as Record<string, unknown>;
        const mergedConfig = { ...configStore.appConfig, ...incomingConfig } as Record<string, unknown>;
        delete (mergedConfig as Record<string, unknown>).forceNetworkMode;
        configStore.appConfig = mergedConfig as typeof configStore.appConfig;
      }
      // Migrations
      const ac = configStore.appConfig;
      if (ac.customCss && !ac.customCssList?.length) ac.customCssList = [{ id: "default-css", name: "默认自定义 CSS", content: ac.customCss, enable: true }];
      if (!ac.customCssList) ac.customCssList = [];
      if (ac.customJs && !ac.customJsList?.length) ac.customJsList = [{ id: "default-js", name: "默认自定义 JS", content: ac.customJs, enable: true }];
      if (!ac.customJsList) ac.customJsList = [];
      const stripTransientWallpaperParams = (value: unknown) => {
        if (typeof value !== "string" || !value) return value;
        if (value.startsWith("blob:") || value.startsWith("data:")) return value;
        try {
          const parsed = new URL(value, window.location.origin);
          parsed.searchParams.delete("t");
          parsed.searchParams.delete("v");
          if (/^https?:\/\//.test(value)) {
            return `${parsed.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
          }
          return `${parsed.pathname}${parsed.search}${parsed.hash}`;
        } catch {
          return value.replace(/([?&])(t|v)=\d+/g, "$1").replace(/[?&]$/, "");
        }
      };
      configStore.appConfig.background = (stripTransientWallpaperParams(
        configStore.appConfig.background,
      ) as string) || "/default-wallpaper.svg";
      if (configStore.appConfig.mobileBackground) {
        configStore.appConfig.mobileBackground = stripTransientWallpaperParams(
          configStore.appConfig.mobileBackground,
        ) as string;
      }
      if (!configStore.appConfig.searchEngines?.length) {
        configStore.appConfig.searchEngines = [
          { id: "google", key: "google", label: "Google", urlTemplate: "https://www.google.com/search?q={q}" },
          { id: "bing", key: "bing", label: "Bing", urlTemplate: "https://cn.bing.com/search?q={q}" },
          { id: "baidu", key: "baidu", label: "百度", urlTemplate: "https://www.baidu.com/s?wd={q}" },
        ];
      }
      if (!configStore.appConfig.defaultSearchEngine) configStore.appConfig.defaultSearchEngine = "google";
      if (typeof configStore.appConfig.rememberLastEngine !== "boolean") configStore.appConfig.rememberLastEngine = true;
      if (typeof configStore.appConfig.widgetAreaCols !== "number") {
        configStore.appConfig.widgetAreaCols = typeof configStore.appConfig.widgetAreaSize === "number" ? configStore.appConfig.widgetAreaSize : 4;
      }
      if (typeof configStore.appConfig.widgetAreaRows !== "number") {
        configStore.appConfig.widgetAreaRows = typeof configStore.appConfig.widgetAreaSize === "number" ? configStore.appConfig.widgetAreaSize : 4;
      }
      if (data.rssFeeds) rssFeeds.value = data.rssFeeds as any;
      if (data.rssCategories) rssCategories.value = data.rssCategories as any;

      // Update dual state tree role tracking
      activeStateRole = responseRole;
      hasNonPublicLayout = detectHasNonPublicLayout();

      networkStore.fetchCustomScripts();
      widgetsStore.updateLastSavedLayout();
      cacheStore.saveToCache(buildCacheSnapshot(data));
      saveStore.hasUnsavedChanges = false;
    } finally {
      void nextTick().then(() => {
        applyingServerDepth = Math.max(0, applyingServerDepth - 1);
      });
    }
  };

  // ---- fetchAndProcessData ----
  const fetchAndProcessData = async () => {
    if (cacheStore.isFetchingData) return;
    cacheStore.isFetchingData = true;
    try {
      const headers: Record<string, string> = {};
      if (auth.token) headers["Authorization"] = `Bearer ${auth.token}`;
      const res = await fetch(`/api/data`, { headers, cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (configStore.isServerSyncLocked && saveStore.hasUnsavedChanges) return;
      if (saveStore.saveTimer !== null || saveStore.isSaving) return;
      if (widgetsStore.layoutDirty) {
        if (!confirm("检测到云端数据更新，但您当前有未保存的布局修改。\n是否放弃本地修改并使用云端版本覆盖？")) return;
      }
      handleDataUpdate(data);
      widgetsStore.updateLastSavedLayout();
      if (!cacheStore.hasServerSnapshot) {
        cacheStore.markServerSnapshotReady();
      }
    } catch (e) { console.error("Fetch data failed", e); }
    finally { cacheStore.isFetchingData = false; }
  };

  // ---- 增量合并：批量拉取变化的 widget ----
  const fetchAndMergeWidgets = async (changedIds: string[], deletedIds: string[], targetVersion?: number) => {
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (auth.token) headers["Authorization"] = `Bearer ${auth.token}`;
      const res = await fetch("/api/widgets/batch", {
        method: "POST",
        headers,
        cache: "no-store",
        body: JSON.stringify({ ids: changedIds }),
      });
      if (!res.ok) throw new Error(`Batch fetch failed: ${res.status}`);
      const result = await res.json() as { success?: boolean; widgets?: any[] };
      if (!result.success || !Array.isArray(result.widgets)) throw new Error("Invalid batch response");

      await runWithServerDataApply(() => {
        for (const sw of result.widgets!) {
          const idx = widgetsStore.widgets.findIndex((x: any) => x.id === sw.id);
          if (idx >= 0) {
            widgetsStore.widgets[idx] = { ...widgetsStore.widgets[idx], ...sw };
          } else {
            widgetsStore.widgets.push(sw);
          }
          if (sw.type === "memo") {
            const d = (sw.data || {}) as Record<string, unknown>;
            widgetVersions.value[sw.id] = normalizeVersion(d.server_ts ?? d.serverTs ?? 0);
          } else {
            widgetVersions.value[sw.id] = normalizeVersion(sw.widgetVersion);
          }
        }
        // 删除已移除的 widget
        if (deletedIds.length > 0) {
          const delSet = new Set(deletedIds);
          widgetsStore.widgets = widgetsStore.widgets.filter((w: any) => !delSet.has(w.id));
          for (const delId of deletedIds) {
            delete widgetVersions.value[delId];
          }
        }
        if (typeof targetVersion === "number" && targetVersion > dataVersion.value) {
          dataVersion.value = targetVersion;
        }
      });
      cacheStore.saveToCache(buildCacheSnapshot({}));
    } catch (e) {
      // 增量失败，降级全量
      console.warn("[DeltaPush] Incremental failed, fallback to full sync", e);
      await fetchAndProcessData();
    }
  };

  // ---- 按需拉取单个 Memo ----
  const fetchSingleMemo = async (widgetId: string): Promise<boolean> => {
    if (!auth.isLogged) return false;
    try {
      const headers: Record<string, string> = {};
      if (auth.token) headers["Authorization"] = `Bearer ${auth.token}`;
      const res = await fetch(`/api/memo/${encodeURIComponent(widgetId)}`, {
        method: "GET",
        headers,
        cache: "no-store",
      });
      if (!res.ok) return false;
      const json = (await res.json()) as { success?: boolean; data?: Record<string, unknown> };
      if (!json?.success || !json.data) return false;
      const remoteTs = normalizeVersion(json.data.server_ts ?? json.data.serverTs ?? 0);
      await runWithServerDataApply(() => {
        const w = widgetsStore.widgets.find((x: any) => x.id === widgetId);
        if (w) {
          w.data = json.data;
        }
        widgetVersions.value[widgetId] = remoteTs;
      });
      cacheStore.saveToCache(buildCacheSnapshot({}));
      return true;
    } catch {
      return false;
    }
  };

  // ---- 轻量版本清单同步：navVersion 一致直接 0 正文传输复用缓存，仅拉取落后组件 ----
  const syncWithManifest = async (options?: { allowCacheReuse?: boolean }): Promise<boolean> => {
    if (activeManifestSyncPromise) return activeManifestSyncPromise;
    activeManifestSyncPromise = (async () => {
      try {
        lastManifestSyncAt = Date.now();
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        activePollAbortController = controller;
        const headers: Record<string, string> = {};
        if (auth.token) headers["Authorization"] = `Bearer ${auth.token}`;
        const res = await fetch("/api/sync/manifest", {
          method: "GET",
          headers,
          cache: "no-store",
          signal: controller.signal,
        }).finally(() => {
          clearTimeout(timeout);
          if (activePollAbortController === controller) activePollAbortController = null;
        });
        if (!res.ok) return false;
        const manifest = (await res.json()) as SyncManifest;
        if (!manifest?.success) return false;

        widgetLeases.value = manifest.leases ? { ...manifest.leases } : {};

        if (configStore.isServerSyncLocked && saveStore.hasUnsavedChanges) return true;
        if (saveStore.saveTimer !== null || saveStore.isSaving) return true;

        const remoteNavVer = normalizeVersion(manifest.navVersion || manifest.version);
        const remoteVer = normalizeVersion(manifest.version);
        const canReuseCache =
          (Boolean(options?.allowCacheReuse) || cacheStore.hasServerSnapshot) &&
          navVersion.value > 0 &&
          remoteNavVer === navVersion.value &&
          (widgetsStore.widgets.length > 0 || groupsStore.groups.length > 0);

        if (!canReuseCache) {
          if (saveStore.hasUnsavedChanges) {
            if (remoteVer > pendingServerVersion.value) pendingServerVersion.value = remoteVer;
            return true;
          }
          await fetchAndProcessData();
          return true;
        }

        // 导航骨架版本一致：0 /api/data 正文传输，直接激活本地缓存快照
        if (!cacheStore.hasServerSnapshot) {
          widgetsStore.updateLastSavedLayout();
          cacheStore.markServerSnapshotReady();
        }
        if (remoteVer > dataVersion.value) {
          dataVersion.value = remoteVer;
        }

        // 比对各组件版本，按需仅拉取落后组件
        const manifestWidgets = manifest.widgets || {};
        const laggingWidgetIds: string[] = [];
        const laggingMemoIds: string[] = [];
        const localMap = new Map(widgetsStore.widgets.map((w: any) => [w.id, w]));

        for (const [id, remoteWVer] of Object.entries(manifestWidgets)) {
          const localW = localMap.get(id) as Record<string, unknown> | undefined;
          const localKnownVer = widgetVersions.value[id] ?? 0;
          if (!localW) {
            laggingWidgetIds.push(id);
            continue;
          }
          if (localW.type === "memo") {
            const memoData = (localW.data || {}) as Record<string, unknown>;
            const localMemoTs = Math.max(
              localKnownVer,
              normalizeVersion(memoData.server_ts ?? memoData.serverTs ?? 0),
            );
            if (normalizeVersion(remoteWVer) > localMemoTs) {
              laggingMemoIds.push(id);
            }
          } else {
            const localVer = Math.max(localKnownVer, normalizeVersion(localW.widgetVersion));
            if (normalizeVersion(remoteWVer) > localVer) {
              laggingWidgetIds.push(id);
            }
          }
        }

        if (laggingWidgetIds.length === 0 && laggingMemoIds.length === 0) {
          return true;
        }

        if (!auth.isLogged) {
          // 访客模式没有 /api/widgets/batch 与 /api/memo/:id 权限，按需拉公开全量
          await fetchAndProcessData();
          return true;
        }

        if (laggingWidgetIds.length > 0) {
          await fetchAndMergeWidgets(laggingWidgetIds, [], remoteVer);
        }
        for (const memoId of laggingMemoIds) {
          await fetchSingleMemo(memoId);
        }
        return true;
      } catch (e) {
        console.warn("[Manifest] syncWithManifest failed:", e);
        return false;
      } finally {
        activeManifestSyncPromise = null;
      }
    })();
    return activeManifestSyncPromise;
  };

  // ---- WebSocket connect watch ----
  watch(status, async (newStatus) => {
    if (newStatus === "OPEN") {
      console.log("WS connected");
      stopHttpPolling();
      wsContinuousFailures = 0;
      const isReconnect = wsWasConnectedBefore;
      if (!isReconnect) isFirstConnect = false;
      wsWasConnectedBefore = true;
      if (auth.isLogged && auth.token) wsSend({ type: "auth", payload: { token: auth.token } });
      networkStore.startNetworkHeartbeat(wsSend);
      startWsHealthCheck();
      startVersionCheck();
      if (isFirstConnect) return;
      try {
        await syncWithManifest({ allowCacheReuse: true });
        if (saveStore.hasUnsavedChanges) { saveStore.hasPendingSave = true; setTimeout(() => saveData(), 2000); }
      } catch (e) { console.warn("[WS reconnect] Failed to sync manifest:", e); }
      const oldMode = configStore.systemConfig.authMode;
      await networkStore.fetchSystemConfig();
      if (configStore.systemConfig.authMode !== oldMode) {
        setTimeout(async () => {
          await networkStore.fetchSystemConfig();
          if (configStore.systemConfig.authMode !== oldMode) { if (auth.isLogged) doLogout(); else init(); }
        }, 500);
      }
    } else if (newStatus === "CLOSED") {
      if (newStatus === "CLOSED") { console.log("WS disconnected"); wsContinuousFailures++; }
      networkStore.stopNetworkHeartbeat();
      stopVersionCheck();
      // Only trigger HTTP polling fallback when authenticated; guests use HTTP-only mode
      if (auth.isLogged && wsContinuousFailures >= WS_FALLBACK_THRESHOLD && !isHttpPollingActive) startHttpPolling();
    }
  });

  // ---- WebSocket message watch ----
  watch(wsRawData, (rawMsg) => {
    if (!rawMsg || !wsMessageHandlerBound) return;
    let msg: { type?: string; payload?: Record<string, unknown> };
    try { msg = JSON.parse(rawMsg); } catch { return; }
    if (!msg?.type) return;
    switch (msg.type) {
      case "auth_success": break;
      case "memo_updated": case "todo_updated": case "bookmarks_updated": {
        const p = msg.payload || {};
        if (p.username !== auth.username && !(auth.username === "admin" && p.username === "admin")) return;
        if (p.widgetId && typeof p.widgetId === "string") {
          const wid = p.widgetId;
          if (msg.type === "memo_updated" && p.content && typeof p.content === "object") {
            const memoContent = p.content as Record<string, unknown>;
            const remoteTs = normalizeVersion(memoContent.server_ts ?? memoContent.serverTs ?? 0);
            if (remoteTs > 0) widgetVersions.value[wid] = remoteTs;
          } else if (typeof p.widgetVersion !== "undefined") {
            widgetVersions.value[wid] = normalizeVersion(p.widgetVersion);
          }
          const w = widgetsStore.widgets.find((x) => x.id === wid);
          if (w) {
            void runWithServerDataApply(() => {
              w.data = p.content;
            });
          }
        }
        break;
      }
      case "widget_lease_updated": {
        const p = (msg.payload || {}) as { username?: string; widgetId?: string; lease?: WidgetLease | null };
        if (p.username && p.username !== auth.username && !(auth.username === "admin" && p.username === "admin")) return;
        if (p.widgetId) {
          setWidgetLease(p.widgetId, p.lease ?? null);
        }
        break;
      }
      case "data_updated": {
        const p = msg.payload || {};
        if (p.username !== auth.username && !(auth.username === "admin" && p.username === "admin")) return;
        const sv = typeof p.version !== "undefined" ? normalizeVersion(p.version) : 0;
        if (sv <= dataVersion.value) break;
        if (saveStore.hasUnsavedChanges || saveStore.saveTimer !== null || saveStore.isSaving) {
          if (sv > pendingServerVersion.value) pendingServerVersion.value = sv; return;
        }

        const structureChanged = p.structureChanged === true;
        const changedWidgets = (p.changedWidgets || []) as string[];
        const deletedWidgets = (p.deletedWidgets || []) as string[];

        if (!structureChanged && changedWidgets.length > 0 && changedWidgets.length <= 5) {
          // 增量路径：批量拉取变化的 widget（成功后才更新 dataVersion）
          fetchAndMergeWidgets(changedWidgets, deletedWidgets, sv);
        } else {
          // 全量路径（含向后兼容：老后端无 changedWidgets 字段时走此分支）
          fetchAndProcessData();
        }
        break;
      }
      case "network_heartbeat": networkStore.lastNetworkHeartbeatAt = Date.now(); networkStore.isNetworkSyncActive = true; break;
      case "lucky:stun": luckyStunData.value = (msg.payload || {}) as LuckyStunData; break;
      case "ping": networkStore.lastPingAt = Date.now(); break;
    }
  });

  // ---- BroadcastChannel: 同浏览器多 Tab 即时同步 ----
  let bc: BroadcastChannel | null = null;
  let bcInited = false;

  const initBroadcastChannel = () => {
    if (bcInited || typeof BroadcastChannel === "undefined") return;
    bcInited = true;
    bc = new BroadcastChannel("flatnas-sync");
    bc.onmessage = (event) => {
      const msg = event.data;
      if (!msg?.type) return;
      switch (msg.type) {
        case "saved": {
          const sv = normalizeVersion(msg.version);
          if (sv > dataVersion.value && !isApplyingServerData()) {
            console.log(`[BC] Tab saved v${sv}, syncing manifest...`);
            // jitter 防止多 Tab 同时请求（惊群效应）
            setTimeout(() => syncWithManifest({ allowCacheReuse: true }), Math.random() * 500);
          }
          break;
        }
        case "logout": {
          if (auth.isLogged) doLogout();
          break;
        }
      }
    };
    window.addEventListener("beforeunload", () => { bc?.close(); });
  };

  const broadcastSaved = (version: number) => {
    bc?.postMessage({ type: "saved", version });
  };

  // ---- 心跳版本校验（WS 在线时的安全网） ----
  let versionCheckTimer: ReturnType<typeof setInterval> | null = null;
  const VERSION_CHECK_INTERVAL = 60000; // 60s

  const startVersionCheck = () => {
    if (versionCheckTimer) return;
    versionCheckTimer = setInterval(async () => {
      if (status.value !== "OPEN" || !auth.isLogged) return;
      if (document.visibilityState === "hidden") return;
      if (saveStore.isSaving || isApplyingServerData()) return;
      try {
        await syncWithManifest({ allowCacheReuse: true });
      } catch { /* ignore */ }
    }, VERSION_CHECK_INTERVAL);
  };

  const stopVersionCheck = () => {
    if (versionCheckTimer) { clearInterval(versionCheckTimer); versionCheckTimer = null; }
  };

  // ---- init ----
  const init = async () => {
    if (isInitializing) return;
    isInitializing = true;
    initCompleted.value = false;
    initBroadcastChannel();
    // Only open WS when authenticated; avoid meaningless guest reconnect loops
    if (typeof window !== "undefined" && auth.isLogged && status.value !== "OPEN") wsOpen();
    cacheStore.hasServerSnapshot = false;
    cacheStore.cacheLoadedAt = null;
    cacheStore.deferredSaveRequested = false;

    const cacheLoaded = cacheStore.loadFromCache(rssFeeds, rssCategories, dataVersion, navVersion);
    if (cacheLoaded) {
      cacheStore.cacheLoadedAt = Date.now();
      syncWidgetVersionsFromWidgets(widgetsStore.widgets);
    }

    try {
      let serverSnapshotLoaded = false;
      let lastError: unknown = null;
      const loadSnap = async () => {
        if (cacheLoaded && navVersion.value > 0) {
          const ok = await syncWithManifest({ allowCacheReuse: true });
          if (ok) return;
        }
        await cacheStore.loadServerSnapshot(handleDataUpdate, widgetsStore.updateLastSavedLayout, saveStore.markDirty);
      };
      for (let attempt = 0; attempt < 3; attempt++) {
        try { await loadSnap(); serverSnapshotLoaded = true; setTimeout(() => { configStore.checkUpdate(); networkStore.fetchLuckyStunData(); }, 2000); break; }
        catch (e) { lastError = e; }
        if (attempt < 2) await new Promise((r) => setTimeout(r, 1000));
      }
      if (!serverSnapshotLoaded) {
        if (lastError) console.error("Init failed", lastError);
        cacheStore.loadFromCache(rssFeeds, rssCategories, dataVersion, navVersion);
        syncWidgetVersionsFromWidgets(widgetsStore.widgets);
        if (cacheStore.cacheLoadedAt === null) cacheStore.cacheLoadedAt = Date.now();
        if (!cacheStore.serverSnapshotRetryTimer) {
          cacheStore.serverSnapshotRetryTimer = setTimeout(async () => {
            cacheStore.serverSnapshotRetryTimer = null;
            if (cacheStore.hasServerSnapshot) return;
            try { await loadSnap(); setTimeout(() => { configStore.checkUpdate(); networkStore.fetchLuckyStunData(); }, 2000); }
            catch (e) { console.error("Init retry failed", e); }
          }, 3000);
        }
      }
    } finally {
      isInitializing = false;
      initCompleted.value = true;
      if (!wsMessageHandlerBound) {
        wsMessageHandlerBound = true;
        if (typeof document !== "undefined" && !visibilityVersionCheckBound) {
          visibilityVersionCheckBound = true;

          const onWakeUp = (delayMs = 300) => {
            if (!auth.isLogged) return;
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            if (Date.now() - lastManifestSyncAt < 1500) return;
            setTimeout(async () => {
              if (!auth.isLogged) return;
              if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
              try {
                await syncWithManifest({ allowCacheReuse: true });
              } catch { /* ignore */ }
              if (isHttpPollingDesired.value && status.value !== "OPEN") {
                ensureHttpPollingTimer();
              }
              // WS 断了就重连
              if (status.value !== "OPEN" && status.value !== "CONNECTING") {
                console.log("[WakeUp] WS not connected, reopening...");
                wsOpen();
              }
            }, delayMs);
          };

          // 前台页才保留低频 manifest 轮询，切后台立刻停轮询
          document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "hidden") {
              pauseHttpPollingTimer();
            } else {
              if (isHttpPollingDesired.value && status.value !== "OPEN") {
                ensureHttpPollingTimer();
              }
              onWakeUp(300);
            }
          });

          window.addEventListener("focus", () => onWakeUp(150));
          window.addEventListener("online", () => onWakeUp(250));
          window.addEventListener("pageshow", (e) => {
            if ((e as PageTransitionEvent).persisted) onWakeUp(300);
          });
        }
      }
    }
  };

  // ---- Logout ----
  const doLogout = async () => {
    // Explicitly close WS to stop reconnect storms
    if (status.value === "OPEN") wsClose();
    networkStore.stopNetworkHeartbeat();
    stopHttpPolling();
    stopPingCheck();
    stopVersionCheck();
    bc?.postMessage({ type: "logout" });
    auth.token = "";
    auth.username = "";
    navVersion.value = 0;
    widgetVersions.value = {};
    widgetLeases.value = {};
    localStorage.removeItem("flat-nas-token");
    localStorage.removeItem("flat-nas-username");
    localStorage.removeItem("flat-nas-data-cache");
    await init();
  };

  // ---- saveData wrapper ----
  const saveData = async (immediate = false, force = false) => {
    const result = await saveStore.saveData(immediate, force, dataVersion, rssFeeds, rssCategories, fetchAndProcessData, navVersion);
    if (result === "saved") {
      broadcastSaved(dataVersion.value);
      if (pendingServerVersion.value > 0 && pendingServerVersion.value > dataVersion.value) {
        const psv = pendingServerVersion.value;
        pendingServerVersion.value = 0;
        dataVersion.value = psv;
        await syncWithManifest({ allowCacheReuse: true });
      }
    }
    return result;
  };

  const resolveConflict = (action: "remote" | "local") =>
    saveStore.resolveConflict(action, fetchAndProcessData, saveData);

  const confirmSyncFromServer = () => saveStore.confirmSyncFromServer(fetchAndProcessData);
  const dismissSyncConfirm = () => saveStore.dismissSyncConfirm();
  const discardOfflineQueue = () => saveStore.discardOfflineQueue(fetchAndProcessData);
  const resolveOfflineQueueConflict = (action: "force_save" | "discard") =>
    saveStore.resolveOfflineQueueConflict(action, fetchAndProcessData, dataVersion);

  // ---- Init event bindings ----
  if (typeof window !== "undefined") {
    networkStore.initEventBindings(
      wsOpen,
      wsClose,
      () => status.value,
      () => saveStore.triggerOfflineQueueReplay(fetchVersionOnly, dataVersion, networkStore.getHeaders),
    );
  }

  // ---- Ping Timeout Detection ----
  const WS_PING_TIMEOUT_MS = 25000;
  let pingCheckTimer: ReturnType<typeof setInterval> | null = null;
  const startPingCheck = () => {
    if (pingCheckTimer) clearInterval(pingCheckTimer);
    pingCheckTimer = setInterval(() => {
      if (status.value !== "OPEN") return;
      const elapsed = Date.now() - networkStore.lastPingAt;
      if (networkStore.lastPingAt > 0 && elapsed > WS_PING_TIMEOUT_MS) {
        console.warn(`[Ping timeout] No server ping for ${elapsed}ms, reconnecting...`);
        wsContinuousFailures++;
        wsClose();
      }
    }, 5000);
  };
  const stopPingCheck = () => { if (pingCheckTimer) clearInterval(pingCheckTimer); pingCheckTimer = null; };

  // ---- Watches ----
  watch(() => configStore.forceNetworkMode, (mode, prev) => {
    if (!mode || mode === prev) return;
    const ok = ["auto", "lan", "wan", "latency"].includes(mode);
    if (!ok) return;
    if (isConnected.value) { networkStore.stopNetworkHeartbeat(); networkStore.startNetworkHeartbeat(wsSend); }
  });

  // Gate WS lifecycle on auth state changes to prevent guest reconnect storms
  watch(() => auth.isLogged, (logged) => {
    if (logged) {
      if (typeof window !== "undefined" && status.value !== "OPEN") wsOpen();
      stopHttpPolling();
      fetchAndProcessData();
    } else {
      // Guest mode: stop WS, polling, and ping checks to avoid reconnect storms
      if (status.value === "OPEN") wsClose();
      stopHttpPolling();
      stopPingCheck();
    }
  });
  const markDirtyIfActive = () => {
    if (!isInitializing && !isApplyingServerData() && cacheStore.hasServerSnapshot) {
      saveStore.markDirty();
    }
  };
  watch(configStore.appConfig, markDirtyIfActive, { deep: true });
  watch(widgetsStore.widgets, markDirtyIfActive, { deep: true });
  watch(rssFeeds, markDirtyIfActive, { deep: true });
  watch(rssCategories, markDirtyIfActive, { deep: true });
  watch(() => saveStore.hasUnsavedChanges, (dirty, wasDirty) => {
    if (wasDirty && !dirty && pendingServerVersion.value > 0 && pendingServerVersion.value > dataVersion.value && !saveStore.isSaving) {
      const psv = pendingServerVersion.value;
      pendingServerVersion.value = 0;
      dataVersion.value = psv;
      fetchAndProcessData();
    }
  });
  watch(status, (newStatus) => { if (newStatus === "OPEN") { networkStore.lastPingAt = Date.now(); startPingCheck(); } else { stopPingCheck(); stopWsHealthCheck(); } });

  watch(wsUrl, (newUrl, oldUrl) => {
    if (!newUrl || !oldUrl || newUrl === oldUrl) return;
    if (!auth.isLogged) return;
    const wasConnected = status.value === "OPEN";
    console.log(`[WS] URL changed: ${oldUrl} -> ${newUrl}, wasConnected=${wasConnected}`);
    if (wasConnected) {
      forceWsReconnect();
    }
  });

  return {
    status, wsRawData, wsSend, wsSendRaw, wsOpen, isConnected, forceWsReconnect,
    dataVersion, navVersion, widgetVersions, widgetLeases, clientId, deviceLabel, setWidgetLease, syncWithManifest,
    pendingServerVersion, rssFeeds, rssCategories, luckyStunData,
    isSaving: saveStore.isSaving, hasPendingSave: saveStore.hasPendingSave, hasUnsavedChanges: saveStore.hasUnsavedChanges,
    markDirty: saveStore.markDirty, saveData, resolveConflict,
    conflictState: saveStore.conflictState,
    isServerSnapshotReady: cacheStore.isServerSnapshotReady, isClientReady: computed(() => cacheStore.isClientReady || initCompleted.value),
    cacheLoadedAt: cacheStore.cacheLoadedAt, hasServerSnapshot: cacheStore.hasServerSnapshot,
    offlineQueueCount: saveStore.offlineQueueCount, offlineQueueConflictState: saveStore.offlineQueueConflictState,
    resolveOfflineQueueConflict, discardOfflineQueue,
    init, fetchData: fetchAndProcessData, fetchVersionOnly,
    doLogout,
    syncConfirmModal: saveStore.syncConfirmModal, confirmSyncFromServer, dismissSyncConfirm,
    lastPingAt: networkStore.lastPingAt, isNetworkSyncActive: networkStore.isNetworkSyncActive,
    startNetworkHeartbeat: () => networkStore.startNetworkHeartbeat(wsSend), stopNetworkHeartbeat: networkStore.stopNetworkHeartbeat,
    detectWeatherNetworkStatus: networkStore.detectWeatherNetworkStatus,
    registerDashboardPulse: networkStore.registerDashboardPulse, unregisterDashboardPulse: networkStore.unregisterDashboardPulse,
    startDashboardPulse: networkStore.startDashboardPulse, stopDashboardPulse: networkStore.stopDashboardPulse,
    lockServerSync: configStore.lockServerSync, unlockServerSync: configStore.unlockServerSync, isServerSyncLocked: configStore.isServerSyncLocked,
    wallpaperListPc: networkStore.wallpaperListPc, wallpaperListMobile: networkStore.wallpaperListMobile,
    fetchWallpaperLists: networkStore.fetchWallpaperLists,
    globalDrag: networkStore.globalDrag, initGlobalDrag: networkStore.initGlobalDrag,
    fetchSystemConfig: networkStore.fetchSystemConfig, fetchLuckyStunData: networkStore.fetchLuckyStunData,
    layoutDirty: widgetsStore.layoutDirty, layoutEditInProgress: widgetsStore.layoutEditInProgress,
    lastSavedLayoutSignature: widgetsStore.lastSavedLayoutSignature,
    undoLayout: () => widgetsStore.undoLayout(saveData),
    isHttpPollingActive: isHttpPollingActiveRef,
  };
});
