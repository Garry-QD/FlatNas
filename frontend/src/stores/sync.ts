import { ref, computed, watch, nextTick, toRef } from "vue";
import { defineStore } from "pinia";
import { useWebSocket } from "@vueuse/core";
import { normalizeVersion } from "@/utils/storeHelpers";
import type { AppConfig, LuckyStunData, NavGroup, RssCategory, RssFeed, SyncManifest, WidgetConfig, WidgetLease } from "@/types";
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
  const socketReady = ref(false);
  let failedHandshakes = 0;
  const wsUrl = computed(() => {
    if (typeof window === "undefined") return "";
    // In dev mode, connect directly to backend WS port to avoid Vite proxy issues
    if (import.meta.env.DEV && ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname) && location.protocol === "http:") {
      const backend = import.meta.env.VITE_BACKEND || "http://127.0.0.1:3000";
      const url = new URL(backend);
      const wsProtocol = url.protocol === "https:" ? "wss:" : "ws:";
      const port = url.port || (url.protocol === "https:" ? "443" : "80");
      return `${wsProtocol}//${url.hostname}:${port}/ws`;
    }
    return toWsUrl("/ws");
  });

  const { status, data: wsRawData, send: wsSendRaw, open: wsOpen, close: wsClose } = useWebSocket(
    () => wsUrl.value,
    {
      autoReconnect: {
        retries: Infinity,
        delay: (attempt: number) => {
          // Some relays accept the upgrade and immediately close it. VueUse
          // resets its retry count on open, so also count failed handshakes.
          attempt = Math.max(attempt, failedHandshakes);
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
      // network_heartbeat already keeps the backend's read deadline alive.
      // The backend sends its own ping and does not answer a second client ping.
      onMessage: (_, event) => {
        networkStore.markFresh();
        handleMessage(event.data);
      },
      onConnected: () => networkStore.markFresh(),
      onDisconnected: () => {
        if (!socketReady.value) failedHandshakes++;
        socketReady.value = false;
        networkStore.markStale();
        if (auth.isLogged) startHttpPolling();
      },
    },
  );

  let reopenTimer: ReturnType<typeof setTimeout> | undefined;
  const forceWsReconnect = () => {
    if (!auth.isLogged || !wsUrl.value || reopenTimer) return;
    networkStore.markStale();
    wsClose();
    reopenTimer = setTimeout(() => {
      reopenTimer = undefined;
      if (auth.isLogged && status.value === "CLOSED") wsOpen();
    }, 1000);
  };

  const wsSend = (message: Record<string, unknown>) => {
    if (status.value === "OPEN") wsSendRaw(JSON.stringify(message));
  };

  const isConnected = computed(() => status.value === "OPEN" && socketReady.value);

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
  const rssFeeds = ref<RssFeed[]>([]);
  const rssCategories = ref<RssCategory[]>([]);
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
  let visibilityVersionCheckBound = false;
  let isInitializing = false;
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
  const detectResponseRole = (data: Record<string, unknown>): "auth" | "guest" => {
    if (data.username && data.version !== undefined) return "auth";
    if (Array.isArray(data.widgets) && data.widgets.length > 0) {
      if (data.widgets.every(w => w?.isPublic === true)) return "guest";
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
    if (!isHttpPollingDesired.value || isConnected.value || !auth.isLogged) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      pauseHttpPollingTimer();
      return;
    }
    if (httpPollTimer) return;
    isHttpPollingActive = true;
    const interval = configStore.forceNetworkMode === "latency" ? 25000 : 12000;
    httpPollTimer = setInterval(async () => {
      if (!isHttpPollingDesired.value || isConnected.value || !auth.isLogged) {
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
    }, interval);
  };

  const startHttpPolling = () => {
    if (isConnected.value || !auth.isLogged) return;
    isHttpPollingDesired.value = true;
    ensureHttpPollingTimer();
  };

  // ---- handleDataUpdate ----
  const handleDataUpdate = (data: Record<string, unknown>, discardLocal = false) => {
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
        groupsStore.groups = (data.groups as NavGroup[]).map((g) =>
          g && typeof g === "object" && !isFreeCanvasGroup(g) && typeof g.isPublic !== "boolean"
            ? { ...g, isPublic: true }
            : g,
        );
      } else {
        groupsStore.groups = [];
      }

      const normalizedWidgets = widgetsStore.normalizeIncomingWidgets(data.widgets as WidgetConfig[] | undefined, auth.isLogged);
      widgetsStore.applyServerWidgets(normalizedWidgets, auth.isLogged, !discardLocal && widgetsStore.layoutEditInProgress);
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
      if (typeof configStore.appConfig.stickyHeader !== "boolean") configStore.appConfig.stickyHeader = true;
      if (typeof configStore.appConfig.widgetAreaCols !== "number") {
        configStore.appConfig.widgetAreaCols = typeof configStore.appConfig.widgetAreaSize === "number" ? configStore.appConfig.widgetAreaSize : 4;
      }
      if (typeof configStore.appConfig.widgetAreaRows !== "number") {
        configStore.appConfig.widgetAreaRows = typeof configStore.appConfig.widgetAreaSize === "number" ? configStore.appConfig.widgetAreaSize : 4;
      }
      if (Array.isArray(data.rssFeeds)) rssFeeds.value = data.rssFeeds;
      if (Array.isArray(data.rssCategories)) rssCategories.value = data.rssCategories;

      // Update dual state tree role tracking
      activeStateRole = responseRole;

      saveStore.recordSnapshot(dataVersion.value, rssFeeds.value, rssCategories.value);
      const config = configStore.appConfig;
      void networkStore.fetchCustomScripts().then(() => {
        if (config === configStore.appConfig && !blocked.value) {
          saveStore.recordSnapshot(dataVersion.value, rssFeeds.value, rssCategories.value);
        }
      });
      widgetsStore.updateLastSavedLayout();
      cacheStore.saveToCache(buildCacheSnapshot(data));
      saveStore.hasUnsavedChanges = false;
    } finally {
      void nextTick().then(() => {
        applyingServerDepth = Math.max(0, applyingServerDepth - 1);
      });
    }
  };

  // All automatic paths (WS, other tabs, visibility and HTTP) share one queue.
  const widgetWrites = ref(0);
  const blocked = computed(() => saveStore.hasUnsavedChanges || saveStore.isSaving ||
    saveStore.saveTimer !== null || widgetWrites.value > 0 || saveStore.conflictState.show ||
    configStore.isServerSyncLocked || widgetsStore.layoutEditInProgress ||
    (cacheStore.hasServerSnapshot && widgetsStore.layoutDirty));
  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  let needsCheck = false;
  const flushPending = () => {
    if (pendingServerVersion.value <= dataVersion.value) pendingServerVersion.value = 0;
    if ((!needsCheck && !pendingServerVersion.value) || !auth.isLogged || isInitializing ||
        blocked.value || document.visibilityState === "hidden" || syncTimer ||
        activeManifestSyncPromise || cacheStore.isFetchingData) return;
    syncTimer = setTimeout(() => {
      syncTimer = undefined;
      if (blocked.value || !auth.isLogged || document.visibilityState === "hidden") return;
      if (needsCheck || pendingServerVersion.value > dataVersion.value) void syncWithManifest({ allowCacheReuse: true });
    }, configStore.forceNetworkMode === "latency" ? 500 : 150);
  };
  const scheduleSync = (version?: number) => {
    if (version) pendingServerVersion.value = Math.max(version, pendingServerVersion.value);
    else needsCheck = true;
    flushPending();
  };

  const fetchAndProcessData = async (discardLocal = false): Promise<void> => {
    if (cacheStore.isFetchingData && discardLocal) throw new Error("刷新中，请稍后重试");
    if (cacheStore.isFetchingData || (blocked.value && !discardLocal)) {
      needsCheck = true;
      return;
    }
    cacheStore.isFetchingData = true;
    const token = auth.token;
    try {
      const res = await fetch("/api/data", {
        headers: networkStore.getHeaders(), cache: "no-store", signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) throw new Error(`Data fetch failed: ${res.status}`);
      const data = await res.json();
      if (token !== auth.token) return;
      if (!discardLocal && blocked.value) { needsCheck = true; return; }
      if (cacheStore.hasServerSnapshot && auth.isLogged && activeStateRole === "auth" &&
          normalizeVersion(data.version) < dataVersion.value) return;
      handleDataUpdate(data, discardLocal);
      cacheStore.markServerSnapshotReady();
    } catch (e) {
      console.warn("Fetch data failed", e);
      if (discardLocal) throw e;
    } finally {
      cacheStore.isFetchingData = false;
      if (!activeManifestSyncPromise) flushPending();
    }
  };

  // Compare versions first. Validate the entire response before committing a new
  // version so a partial batch or a slow response never acknowledges missing data.
  const syncWithManifest = async (options?: { allowCacheReuse?: boolean }): Promise<boolean> => {
    if (activeManifestSyncPromise) return activeManifestSyncPromise;
    if (blocked.value || cacheStore.isFetchingData) { needsCheck = true; return true; }
    needsCheck = false;
    const token = auth.token;
    const targetAtStart = pendingServerVersion.value;
    const startedAtVersion = dataVersion.value;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), configStore.forceNetworkMode === "latency" ? 45000 : 15000);
    const request = { signal: controller.signal, cache: "no-store" as const, headers: networkStore.getHeaders() };
    const canApply = () => {
      if (token !== auth.token) return false;
      if (blocked.value || startedAtVersion !== dataVersion.value) { needsCheck = true; return false; }
      return true;
    };
    activeManifestSyncPromise = (async () => {
      try {
        lastManifestSyncAt = Date.now();
        const res = await fetch("/api/sync/manifest", request);
        if (!res.ok) return false;
        const manifest = await res.json() as SyncManifest;
        if (!manifest?.success || !canApply()) return false;
        const version = normalizeVersion(manifest.version);
        if (version < startedAtVersion) return false;
        widgetLeases.value = { ...manifest.leases };
        const nav = normalizeVersion(manifest.navVersion || version);
        const local = new Map(widgetsStore.widgets.map(w => [w.id, w]));
        const entries = Object.entries(manifest.widgets || {});
        if ((!options?.allowCacheReuse && !cacheStore.hasServerSnapshot) || !nav || nav !== navVersion.value ||
            entries.some(([id]) => !local.has(id))) {
          await fetchAndProcessData();
          return cacheStore.hasServerSnapshot && dataVersion.value >= version;
        }
        const changed: string[] = [];
        const memos: string[] = [];
        for (const [id, remote] of entries) {
          if (normalizeVersion(remote) <= (widgetVersions.value[id] ?? 0)) continue;
          if (local.get(id)?.type === "memo") memos.push(id);
          else changed.push(id);
        }
        if (!auth.isLogged && (changed.length || memos.length)) {
          await fetchAndProcessData();
          return cacheStore.hasServerSnapshot;
        }
        const updates = new Map<string, { data: unknown; alias?: string; version: number }>();
        if (changed.length) {
          const batch = await fetch("/api/widgets/batch", {
            ...request, method: "POST", body: JSON.stringify({ ids: changed }),
          });
          const result = batch.ok && await batch.json();
          if (!result?.success || !Array.isArray(result.widgets)) throw new Error("Invalid widget batch");
          for (const w of result.widgets) {
            const rev = normalizeVersion(w.widgetVersion);
            if (rev >= normalizeVersion(manifest.widgets?.[w.id])) {
              const alias = typeof w.alias === "string" && w.alias.trim() ? w.alias : undefined;
              updates.set(w.id, { data: w.data, alias, version: rev });
            }
          }
          if (changed.some(id => !updates.has(id))) throw new Error("Incomplete widget batch");
        }
        for (const id of memos) {
          const response = await fetch(`/api/memo/${encodeURIComponent(id)}`, request);
          const memo = response.ok && await response.json();
          const rev = normalizeVersion(memo?.data?.server_ts ?? memo?.data?.serverTs);
          if (!memo?.success || rev < normalizeVersion(manifest.widgets?.[id])) throw new Error("Incomplete memo");
          updates.set(id, { data: memo.data, version: rev });
        }
        if (!canApply()) return false;
        if (updates.size || version !== startedAtVersion || !cacheStore.hasServerSnapshot) {
          await runWithServerDataApply(() => {
            for (const [id, update] of updates) {
              const widget = local.get(id);
              if (!widget || update.version <= (widgetVersions.value[id] ?? 0)) continue;
              widget.data = update.data;
              if (widget.type !== "memo") {
                widget.widgetVersion = update.version;
                widget.alias = update.alias;
              }
              widgetVersions.value[id] = update.version;
            }
            dataVersion.value = version;
            saveStore.recordSnapshot(version, rssFeeds.value, rssCategories.value);
            cacheStore.saveToCache(buildCacheSnapshot({}));
            widgetsStore.updateLastSavedLayout();
            cacheStore.markServerSnapshotReady();
          });
        }
        return true;
      } catch (e) {
        console.warn("[Manifest] Synchronization failed", e);
        if (!controller.signal.aborted && canApply() && pendingServerVersion.value > startedAtVersion) {
          await fetchAndProcessData();
        }
        return false;
      } finally {
        clearTimeout(timeout);
        activeManifestSyncPromise = null;
        // Only retry immediately if a new notification arrived during this request.
        if (needsCheck || pendingServerVersion.value > targetAtStart) flushPending();
        else if (pendingServerVersion.value <= dataVersion.value) pendingServerVersion.value = 0;
      }
    })();
    return activeManifestSyncPromise;
  };

  // ---- WebSocket connect watch ----
  let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  watch(status, (newStatus) => {
    clearTimeout(handshakeTimer);
    if (newStatus === "CLOSED") {
      networkStore.stopNetworkHeartbeat();
      stopVersionCheck();
      return;
    }
    if (!auth.isLogged) { wsClose(); return; }
    handshakeTimer = setTimeout(() => {
      if (!isConnected.value && auth.isLogged) {
        startHttpPolling();
        forceWsReconnect();
      }
    }, configStore.forceNetworkMode === "latency" ? 30000 : 10000);
    if (newStatus === "OPEN") wsSend({ type: "auth", payload: { token: auth.token } });
  });

  const onSocketReady = async () => {
    clearTimeout(handshakeTimer);
    if (socketReady.value) return;
    socketReady.value = true;
    failedHandshakes = 0;
    stopHttpPolling();
    networkStore.startNetworkHeartbeat(wsSend);
    startVersionCheck();
    if (isInitializing || !initCompleted.value) return;
    scheduleSync();
    const oldMode = configStore.systemConfig.authMode;
    await networkStore.fetchSystemConfig();
    if (configStore.systemConfig.authMode !== oldMode) {
      setTimeout(async () => {
        await networkStore.fetchSystemConfig();
        if (configStore.systemConfig.authMode !== oldMode) { if (auth.isLogged) doLogout(); else init(); }
      }, 500);
    }
  };

  // Process every frame, including consecutive identical heartbeat messages.
  function handleMessage(rawMsg: string) {
    if (!rawMsg || !auth.isLogged) return;
    let msg: { type?: string; payload?: Record<string, unknown> };
    try { msg = JSON.parse(rawMsg); } catch { return; }
    if (!msg?.type) return;
    switch (msg.type) {
      case "auth_success": void onSocketReady(); break;
      case "memo_updated": {
        const p = msg.payload || {};
        if (p.username !== auth.username || typeof p.widgetId !== "string") break;
        const content = p.content as Record<string, unknown> | undefined;
        const ts = normalizeVersion(content?.server_ts ?? content?.serverTs);
        const id = p.widgetId;
        if (!ts || ts <= (widgetVersions.value[id] ?? 0)) break;
        const w = widgetsStore.widgets.find(x => x.id === id && x.type === "memo");
        if (w) {
          widgetVersions.value[id] = ts;
          w.data = content;
        }
        break;
      }
      case "todo_updated": case "bookmarks_updated":
        // Older servers can send unversioned events. Read the persisted revision.
        if (msg.payload?.username === auth.username) scheduleSync();
        break;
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
        if (sv > dataVersion.value) scheduleSync(sv);
        break;
      }
      case "network_heartbeat": networkStore.lastNetworkHeartbeatAt = Date.now(); networkStore.isNetworkSyncActive = true; break;
      case "lucky:stun": luckyStunData.value = (msg.payload || {}) as LuckyStunData; break;
    }
  }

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
          if (msg.username === auth.username && sv > dataVersion.value) scheduleSync(sv);
          break;
        }
        case "logout": {
          if (auth.isLogged) doLogout();
          break;
        }
      }
    };
    window.addEventListener("pagehide", event => { if (!event.persisted) bc?.close(); });
  };

  const broadcastSaved = (version: number) => {
    bc?.postMessage({ type: "saved", version, username: auth.username });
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
    if (typeof window !== "undefined" && auth.isLogged && status.value === "CLOSED") wsOpen();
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
      flushPending();
      if (typeof document !== "undefined" && !visibilityVersionCheckBound) {
        visibilityVersionCheckBound = true;

        const onWakeUp = () => {
          if (!auth.isLogged) return;
          if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
          if (Date.now() - lastManifestSyncAt >= 1500 || pendingServerVersion.value) scheduleSync();
          if (status.value === "CLOSED") wsOpen();
        };

        // 前台页才保留低频 manifest 轮询，切后台立刻停轮询
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "hidden") {
            pauseHttpPollingTimer();
          } else {
            if (isHttpPollingDesired.value && !isConnected.value) {
              ensureHttpPollingTimer();
            }
            onWakeUp();
          }
        });

        window.addEventListener("focus", () => onWakeUp());
        window.addEventListener("online", () => onWakeUp());
        window.addEventListener("pageshow", (e) => {
          if ((e as PageTransitionEvent).persisted) onWakeUp();
        });
      }
    }
  };

  // ---- Logout ----
  const doLogout = async () => {
    // Explicitly close WS to stop reconnect storms
    wsClose();
    networkStore.stopNetworkHeartbeat();
    stopHttpPolling();
    clearTimeout(syncTimer);
    syncTimer = undefined;
    pendingServerVersion.value = 0;
    needsCheck = false;
    stopVersionCheck();
    bc?.postMessage({ type: "logout" });
    auth.token = "";
    auth.username = "";
    dataVersion.value = 0;
    navVersion.value = 0;
    widgetVersions.value = {};
    widgetLeases.value = {};
    localStorage.removeItem("flat-nas-token");
    localStorage.removeItem("flat-nas-username");
    localStorage.removeItem("flat-nas-data-cache");
    await init();
  };

  // Serialize component writes so rapid edits use the previous acknowledgement.
  let writeTail = Promise.resolve();
  const saveSingleWidget = (id: string, payload: Record<string, unknown>) => {
    const submitted = JSON.parse(JSON.stringify(payload));
    const token = auth.token;
    widgetWrites.value++;
    const result = writeTail.then(async () => {
      if (!token || token !== auth.token || saveStore.conflictState.show) return false;
      const base = dataVersion.value;
      let missed = false;
      const patch = saveStore.widgetPatch(id, submitted);
      const ok = await widgetsStore.saveSingleWidget(id, patch, networkStore.getHeaders, dataVersion, navVersion, version => {
        saveStore.conflictState = { show: true, serverVersion: version, clientVersion: base };
      }, () => { missed = true; });
      if (auth.token !== token) return false;
      if (!ok) { saveStore.markDirty(); return false; }
      const w = widgetsStore.widgets.find(item => item.id === id);
      if (typeof w?.widgetVersion === "number") {
        patch.widgetVersion = w.widgetVersion;
        widgetVersions.value[id] = w.widgetVersion;
      }
      saveStore.acknowledgeWidget(id, patch, dataVersion.value, rssFeeds.value, rssCategories.value);
      if (missed) scheduleSync();
      else if (dataVersion.value > base) {
        if (!saveStore.hasUnsavedChanges) cacheStore.saveToCache(buildCacheSnapshot({}));
        broadcastSaved(dataVersion.value);
      }
      return true;
    }).finally(() => { widgetWrites.value--; });
    writeTail = result.then(() => {}, () => {});
    return result;
  };

  const saveData = async (immediate = false, force = false, configPatch?: Partial<AppConfig>) => {
    if (widgetWrites.value) await writeTail;
    const result = await saveStore.saveData(immediate, force, dataVersion, rssFeeds, rssCategories, fetchAndProcessData, navVersion, configPatch);
    if (result === "saved") {
      syncWidgetVersionsFromWidgets(widgetsStore.widgets);
      broadcastSaved(dataVersion.value);
    }
    return result;
  };

  const resolveConflict = (action: "remote" | "local") =>
    saveStore.resolveConflict(action, () => fetchAndProcessData(true), saveData);

  const confirmSyncFromServer = () => saveStore.confirmSyncFromServer(fetchAndProcessData);
  const dismissSyncConfirm = () => saveStore.dismissSyncConfirm();
  const discardOfflineQueue = () => saveStore.discardOfflineQueue(fetchAndProcessData);
  const resolveOfflineQueueConflict = (action: "force_save" | "discard") =>
    saveStore.resolveOfflineQueueConflict(action, fetchAndProcessData, dataVersion);

  // ---- Init event bindings ----
  if (typeof window !== "undefined") {
    networkStore.initEventBindings(
      wsOpen,
      () => status.value,
      () => saveStore.triggerOfflineQueueReplay(fetchVersionOnly, dataVersion, networkStore.getHeaders),
    );
  }

  // ---- Watches ----
  watch(() => configStore.forceNetworkMode, (mode, prev) => {
    if (!mode || mode === prev) return;
    const ok = ["auto", "lan", "wan", "latency"].includes(mode);
    if (!ok) return;
    if (isConnected.value) networkStore.startNetworkHeartbeat(wsSend);
    if (isHttpPollingDesired.value) { pauseHttpPollingTimer(); ensureHttpPollingTimer(); }
  });

  // Gate WS lifecycle on auth state changes to prevent guest reconnect storms
  watch(() => auth.isLogged, (logged) => {
    if (logged) {
      if (typeof window !== "undefined" && status.value === "CLOSED") wsOpen();
      stopHttpPolling();
      fetchAndProcessData();
    } else {
      // Guest mode: stop WS, polling, and ping checks to avoid reconnect storms
      wsClose();
      stopHttpPolling();
      networkStore.stopNetworkHeartbeat();
    }
  });
  const markDirtyIfActive = () => {
    if (!isInitializing && !isApplyingServerData() && cacheStore.hasServerSnapshot) {
      saveStore.markDirty();
    }
  };
  // Runtime component data (clock, weather, progress, memo) is not a user edit.
  // Widget/config editors explicitly mark changes, and RSS edits use these refs.
  watch(rssFeeds, markDirtyIfActive, { deep: true });
  watch(rssCategories, markDirtyIfActive, { deep: true });
  watch(blocked, busy => { if (!busy) flushPending(); });
  watch(() => networkStore.isNetworkSyncActive, active => {
    if (!active && isConnected.value) forceWsReconnect();
  });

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
    isSaving: toRef(saveStore, "isSaving"),
    hasPendingSave: computed(() => saveStore.hasPendingSave || saveStore.saveTimer !== null),
    hasUnsavedChanges: toRef(saveStore, "hasUnsavedChanges"),
    markDirty: saveStore.markDirty, saveData, saveSingleWidget, resolveConflict,
    conflictState: toRef(saveStore, "conflictState"),
    isServerSnapshotReady: toRef(cacheStore, "isServerSnapshotReady"), isClientReady: computed(() => cacheStore.isClientReady || initCompleted.value),
    cacheLoadedAt: cacheStore.cacheLoadedAt, hasServerSnapshot: cacheStore.hasServerSnapshot,
    offlineQueueCount: saveStore.offlineQueueCount, offlineQueueConflictState: saveStore.offlineQueueConflictState,
    resolveOfflineQueueConflict, discardOfflineQueue,
    init, fetchData: fetchAndProcessData, fetchVersionOnly,
    doLogout,
    syncConfirmModal: saveStore.syncConfirmModal, confirmSyncFromServer, dismissSyncConfirm,
    lastPingAt: toRef(networkStore, "lastPingAt"), isNetworkSyncActive: toRef(networkStore, "isNetworkSyncActive"),
    startNetworkHeartbeat: () => networkStore.startNetworkHeartbeat(wsSend), stopNetworkHeartbeat: networkStore.stopNetworkHeartbeat,
    detectWeatherNetworkStatus: networkStore.detectWeatherNetworkStatus,
    registerDashboardPulse: networkStore.registerDashboardPulse, unregisterDashboardPulse: networkStore.unregisterDashboardPulse,
    startDashboardPulse: networkStore.startDashboardPulse, stopDashboardPulse: networkStore.stopDashboardPulse,
    lockServerSync: configStore.lockServerSync, unlockServerSync: configStore.unlockServerSync, isServerSyncLocked: toRef(configStore, "isServerSyncLocked"),
    wallpaperListPc: toRef(networkStore, "wallpaperListPc"),
    wallpaperListMobile: toRef(networkStore, "wallpaperListMobile"),
    fetchWallpaperLists: networkStore.fetchWallpaperLists,
    globalDrag: networkStore.globalDrag, initGlobalDrag: networkStore.initGlobalDrag,
    fetchSystemConfig: networkStore.fetchSystemConfig, fetchLuckyStunData: networkStore.fetchLuckyStunData,
    layoutDirty: toRef(widgetsStore, "layoutDirty"), layoutEditInProgress: toRef(widgetsStore, "layoutEditInProgress"),
    lastSavedLayoutSignature: widgetsStore.lastSavedLayoutSignature,
    undoLayout: () => widgetsStore.undoLayout(saveData),
    isHttpPollingActive: isHttpPollingActiveRef,
  };
});
