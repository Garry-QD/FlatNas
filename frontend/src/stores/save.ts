import { ref } from "vue";
import { defineStore } from "pinia";
import pako from "pako";
import * as offlineQueue from "@/utils/offlineQueue";
import {
  stripWidgetUiState,
  stripForceNetworkMode,
  normalizeVersion,
} from "@/utils/storeHelpers";
import { useAuthStore } from "./auth";
import { useWidgetsStore } from "./widgets";
import { useGroupsStore } from "./groups";
import { useConfigStore } from "./config";
import { useCacheStore } from "./cache";
import type { AppConfig } from "@/types";

export const useSaveStore = defineStore("save", () => {
  const auth = useAuthStore();
  const widgetsStore = useWidgetsStore();
  const groupsStore = useGroupsStore();
  const configStore = useConfigStore();
  const cacheStore = useCacheStore();

  type SaveResult = "saved" | "no_change" | "conflict" | "unauthorized" | "queued";
  const saveTimer = ref<ReturnType<typeof setTimeout> | null>(null);
  let pendingSaveResolve: ((result: SaveResult) => void) | null = null;
  const isSaving = ref(false);
  const hasPendingSave = ref(false);
  let lastSavedJson = "";
  const hasUnsavedChanges = ref(false);

  const conflictState = ref({ show: false, serverVersion: 0, clientVersion: 0 });
  const conflictResolving = ref(false);

  const offlineQueueCount = ref(0);
  const offlineQueueConflictState = ref<{
    show: boolean;
    item: { baseVersion: number; data: Record<string, unknown> } | null;
    serverVersion: number;
  }>({ show: false, item: null, serverVersion: 0 });

  const syncConfirmModal = ref({ show: false, serverVersion: 0 });

  const markDirty = () => {
    if (auth.isLogged) hasUnsavedChanges.value = true;
  };

  // 排序键的 JSON.stringify，避免键序不同导致伪冲突
  const stableStringify = (obj: unknown): string => {
    if (obj === null || obj === undefined) return "null";
    if (typeof obj !== "object") return JSON.stringify(obj);
    if (Array.isArray(obj)) return "[" + obj.map(stableStringify).join(",") + "]";
    const sorted = Object.keys(obj as Record<string, unknown>).sort();
    return "{" + sorted.map((k) => JSON.stringify(k) + ":" + stableStringify((obj as Record<string, unknown>)[k])).join(",") + "}";
  };

  const getSaveTimeoutMs = () => {
    if (configStore.effectiveIsLan) return 15000;
    if (configStore.forceNetworkMode === "latency") return 120000;
    return 60000;
  };

  const buildSnapshotForMemory = (
    payload: Record<string, unknown>,
    versionOverride?: number,
  ): string => {
    const copy = { ...payload };
    delete copy.password;
    if (typeof versionOverride === "number") {
      copy.version = versionOverride;
    }
    // Memo text has a separate version, lease and save endpoint.
    copy.widgets = (copy.widgets as SavedWidget[]).map(w => {
      if (w.type !== "memo") return w;
      const layout = { ...w };
      delete layout.data;
      return layout;
    });
    return JSON.stringify(copy);
  };

  const buildCurrentStateBody = (
    version: number,
    rssFeeds: { value: unknown[] },
    rssCategories: { value: unknown[] },
  ): Record<string, unknown> => ({
    groups: groupsStore.groups,
    widgets: widgetsStore.widgets.map((w) => stripWidgetUiState(w)),
    appConfig: stripForceNetworkMode(configStore.appConfig as unknown as Record<string, unknown>),
    rssFeeds: rssFeeds.value,
    rssCategories: rssCategories.value,
    version,
  });

  type SavedWidget = { id: string; type: string; data?: unknown; widgetVersion?: number };
  const recordSnapshot = (version: number, feeds: unknown[], categories: unknown[]) => {
    lastSavedJson = buildSnapshotForMemory(buildCurrentStateBody(version, { value: feeds }, { value: categories }));
  };

  // Editors often pass their current enable/layout values alongside content.
  // Don't send unchanged fields on retry over a remote layout edit.
  const widgetPatch = (id: string, submitted: Record<string, unknown>) => {
    if (!lastSavedJson) return submitted;
    const baseline = JSON.parse(lastSavedJson).widgets.find((w: SavedWidget) => w.id === id);
    if (!baseline) return submitted;
    for (const key of ["enable", "alias", "x", "y", "w", "h"]) {
      if (submitted[key] === baseline[key]) delete submitted[key];
    }
    return submitted;
  };

  // Only acknowledge the submitted fields. An edit made during the PUT, or
  // pending changes to another widget/group, must remain dirty.
  const acknowledgeWidget = (
    id: string, patch: Record<string, unknown>, version: number, feeds: unknown[], categories: unknown[],
  ) => {
    if (!lastSavedJson) return;
    const snapshot = JSON.parse(lastSavedJson);
    const w = (snapshot.widgets as SavedWidget[]).find(item => item.id === id);
    if (!w) return;
    Object.assign(w, patch);
    lastSavedJson = buildSnapshotForMemory(snapshot, version);
    const current = buildCurrentStateBody(version, { value: feeds }, { value: categories });
    hasUnsavedChanges.value = buildSnapshotForMemory(current) !== lastSavedJson;
    if (!hasUnsavedChanges.value) widgetsStore.updateLastSavedLayout();
  };

  // Rebase a layout/config save over independent widget edits only when
  // the navigation revision still matches. Never assume equal layout means equal data.
  const mergeWidgetChanges = (body: Record<string, unknown>, remote: Record<string, unknown>, nav: number) => {
    if (!lastSavedJson || !nav || remote.navVersion !== nav || !Array.isArray(remote.widgets)) return null;
    const baseline = JSON.parse(lastSavedJson);
    if (baseline.version !== body.version) return null;
    const previous = new Map((baseline.widgets as SavedWidget[]).map(w => [w.id, w]));
    const local = new Map((body.widgets as SavedWidget[]).map(w => [w.id, w]));
    const patches = new Map<string, SavedWidget>();
    for (const incoming of remote.widgets as SavedWidget[]) {
      if (incoming.type === "memo") continue;
      const base = previous.get(incoming.id);
      const submitted = local.get(incoming.id);
      if (!base || incoming.type !== base.type) return null;
      if (normalizeVersion(incoming.widgetVersion) <= normalizeVersion(base.widgetVersion)) continue;
      if (!submitted || submitted.type !== base.type) return null;
      const data = stableStringify(submitted.data);
      if (data !== stableStringify(base.data) && data !== stableStringify(incoming.data)) return null;
      patches.set(incoming.id, incoming);
    }
    return patches;
  };

  const sendSaveRequest = async (payloadObj: Record<string, unknown>): Promise<Response> => {
    const compressed = pako.gzip(JSON.stringify(payloadObj));
    const MAX_SAVE_RETRIES = 3;
    const SAVE_TIMEOUT_MS = getSaveTimeoutMs();
    let saveAttempt = 0;
    let res: Response | null = null;

    while (saveAttempt < MAX_SAVE_RETRIES) {
      saveAttempt++;
      try {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
        res = await fetch("/api/save", {
          method: "POST",
          keepalive: compressed.byteLength < 60000,
          headers: { ...cacheStore.getHeaders(), "Content-Encoding": "gzip" },
          body: compressed,
          signal: controller.signal,
        }).finally(() => window.clearTimeout(timeout));
        if (res.ok || res.status === 409 || res.status === 401) break;
        if (saveAttempt < MAX_SAVE_RETRIES) {
          const delay = Math.min(1000 * Math.pow(2, saveAttempt - 1), 5000);
          await new Promise((r) => setTimeout(r, delay));
        }
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError" && saveAttempt < MAX_SAVE_RETRIES) {
          const delay = Math.min(1000 * Math.pow(2, saveAttempt - 1), 5000);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        throw e;
      }
    }

    if (!res) throw new Error(`Save failed after ${MAX_SAVE_RETRIES} retries`);
    return res;
  };

  const clearScheduledSave = () => {
    if (saveTimer.value) {
      clearTimeout(saveTimer.value);
      saveTimer.value = null;
    }
    if (pendingSaveResolve) {
      const resolvePending = pendingSaveResolve;
      pendingSaveResolve = null;
      resolvePending("no_change");
    }
  };

  const saveData = async (
    immediate = false,
    force = false,
    dataVersion: { value: number },
    rssFeeds: { value: unknown[] },
    rssCategories: { value: unknown[] },
    _fetchData: () => Promise<void>,
    navVersion?: { value: number },
    configPatch?: Partial<AppConfig>,
  ): Promise<SaveResult> => {
    // A staged change must get its own acknowledgement. Never queue it as a
    // normal save or expose it in the local cache before the server accepts it.
    if (configPatch && (isSaving.value || conflictResolving.value)) return "no_change";
    // A failed wallpaper request must leave other pending edits scheduled.
    if (!configPatch) clearScheduledSave();
    if (conflictResolving.value && !force) { hasPendingSave.value = true; return "no_change"; }

    // Queued edits get a regular save, never a retry of a rejected patch or overwrite.
    const doSave = async (force = false, configPatch?: Partial<AppConfig>): Promise<SaveResult> => {
      if (conflictState.value.show && !force) { hasPendingSave.value = false; return "conflict"; }
      if (configStore.isPageUnloading) return "no_change";
      if (cacheStore.isCacheWriteGuardActive()) { cacheStore.deferredSaveRequested = true; return "no_change"; }
      if (isSaving.value) { hasPendingSave.value = true; return "no_change"; }

      isSaving.value = true;
      hasPendingSave.value = false;
      let sentPassword = false;

      try {
        if (!auth.isLogged) return "unauthorized";
        const baseVersion = force && conflictState.value.show
          ? normalizeVersion(conflictState.value.serverVersion) : dataVersion.value;

        // Freeze the submitted state. Edits made while awaiting the response must
        // remain distinguishable from the version acknowledged by the server.
        const body: Record<string, unknown> = JSON.parse(
          JSON.stringify(buildCurrentStateBody(baseVersion, rssFeeds, rssCategories)),
        );
        if (configPatch) Object.assign(body.appConfig as object, configPatch);
        const hasPassword = typeof auth.password === "string" && auth.password.length > 0;
        if (hasPassword) {
          body.password = auth.password;
          sentPassword = true;
        }
        const snapshotJson = buildSnapshotForMemory(body);
        if (!force && !hasPassword && snapshotJson === lastSavedJson) {
          widgetsStore.updateLastSavedLayout();
          hasUnsavedChanges.value = false;
          return "no_change";
        }

        let res = await sendSaveRequest(body);
        let merged = new Map<string, SavedWidget>();
        const submitted = body.widgets as SavedWidget[];
        const originals = new Map(submitted.map(w => [w.id, w.data]));
        if (res.status === 409 && !force && !hasPassword && lastSavedJson && navVersion?.value) {
          const latest = await fetch("/api/data", {
            headers: cacheStore.getHeaders(), cache: "no-store", signal: AbortSignal.timeout(getSaveTimeoutMs()),
          });
          if (latest.ok) {
            const remote = await latest.json();
            const patches = mergeWidgetChanges(body, remote, navVersion.value);
            if (patches && typeof remote.version === "number" && remote.version > dataVersion.value) {
              merged = patches;
              for (const w of submitted) {
                const incoming = patches.get(w.id);
                if (incoming) {
                  w.data = incoming.data;
                  w.widgetVersion = incoming.widgetVersion;
                }
              }
              body.version = remote.version;
              res = await sendSaveRequest(body);
            }
          }
        }

        if (res.ok) {
          conflictState.value.show = false;
          const result = await res.json().catch(() => null);
          if (configPatch) Object.assign(configStore.appConfig, configPatch);
          for (const w of submitted) {
            const current = widgetsStore.widgets.find(item => item.id === w.id) as SavedWidget | undefined;
            if (!current) continue;
            if (merged.has(w.id) && stableStringify(current.data) === stableStringify(originals.get(w.id))) {
              current.data = w.data;
            }
            const ver = result?.widgetVersions?.[w.id] ?? w.widgetVersion;
            if (typeof ver === "number") w.widgetVersion = current.widgetVersion = ver;
          }
          if (result && typeof (result as { version?: number }).version !== "undefined") {
            dataVersion.value = normalizeVersion((result as { version?: number }).version);
          }
          if (navVersion && result && typeof (result as { navVersion?: number }).navVersion !== "undefined") {
            navVersion.value = normalizeVersion((result as { navVersion?: number }).navVersion);
          }
          cacheStore.saveToCache({
            ...body,
            version: dataVersion.value,
            navVersion: navVersion?.value ?? dataVersion.value,
          });
          lastSavedJson = buildSnapshotForMemory(body, dataVersion.value);
          hasUnsavedChanges.value = hasPendingSave.value || saveTimer.value !== null ||
            buildSnapshotForMemory(buildCurrentStateBody(dataVersion.value, rssFeeds, rssCategories)) !== lastSavedJson;
          if (!hasUnsavedChanges.value) widgetsStore.updateLastSavedLayout();
          if (result && typeof (result as { token?: string }).token === "string" && (result as { token?: string }).token) {
            auth.setToken((result as { token: string }).token);
          }
          return "saved";
        }

        if (res.status === 409) {
          if (configPatch) return "conflict";
          const result = await res.json().catch(() => null);
          const serverVer = (result as { currentVersion?: number } | null)?.currentVersion;
          if (typeof serverVer !== "undefined") {
            const v = normalizeVersion(serverVer);
            hasUnsavedChanges.value = true;
            conflictState.value = { show: true, serverVersion: v, clientVersion: dataVersion.value };
            hasPendingSave.value = false;
          }
          return "conflict";
        }

        if (res.status === 401) {
          auth.token = ""; auth.username = "";
          localStorage.removeItem("flat-nas-token"); localStorage.removeItem("flat-nas-username");
          return "unauthorized";
        }

        throw new Error("Save failed");
      } catch (e) {
        if (configStore.isPageUnloading) return "no_change";
        console.error("Save failed (full-package offline queue disabled):", e);
        if (!configPatch) hasUnsavedChanges.value = true;
        throw e;
      } finally {
        if (sentPassword) auth.password = "";
        isSaving.value = false;
        if (hasPendingSave.value) {
          hasUnsavedChanges.value = true;
          void doSave().catch(error => console.error("Queued save failed", error));
        }
      }
    };

    if (immediate) return doSave(force, configPatch);
    return new Promise((resolve, reject) => {
      pendingSaveResolve = resolve;
      saveTimer.value = setTimeout(() => {
        saveTimer.value = null;
        const done = pendingSaveResolve;
        pendingSaveResolve = null;
        doSave(force, configPatch)
          .then((res) => (done ? done(res) : resolve(res)))
          .catch(reject);
      }, 500);
    });
  };

  const resolveConflict = async (
    action: "remote" | "local",
    fetchData: () => Promise<void>,
    saveDataFn: (immediate: boolean, force: boolean) => Promise<string>,
  ) => {
    conflictResolving.value = true;
    try {
      if (action === "remote") {
        await fetchData();
        conflictState.value.show = false;
      }
      else await saveDataFn(true, true);
    } finally {
      conflictResolving.value = false;
    }
  };

  const checkVersionAfterActivation = async (
    isLogged: boolean,
    dataVersion: number,
    fetchVersionOnly: () => Promise<number>,
  ) => {
    if (!isLogged) return;
    try {
      const serverVer = await fetchVersionOnly();
      if (serverVer > dataVersion) {
        syncConfirmModal.value = { show: true, serverVersion: serverVer };
      }
    } catch { /* ignore */ }
  };

  const confirmSyncFromServer = async (fetchData: () => Promise<void>) => {
    syncConfirmModal.value = { show: false, serverVersion: 0 };
    await fetchData();
  };

  const dismissSyncConfirm = () => {
    syncConfirmModal.value = { show: false, serverVersion: 0 };
  };

  const resolveOfflineQueueConflict = async (
    action: "force_save" | "discard",
    fetchData: () => Promise<void>,
    dataVersion?: { value: number },
  ) => {
    if (action === "discard") {
      await offlineQueue.clear();
      offlineQueueCount.value = 0;
      offlineQueueConflictState.value = { show: false, item: null, serverVersion: 0 };
      await fetchData();
      return;
    }
    const items = await offlineQueue.getAll();
    if (items.length === 0) {
      offlineQueueCount.value = 0;
      offlineQueueConflictState.value = { show: false, item: null, serverVersion: 0 };
      return;
    }

    let currentVersion = Math.max(
      dataVersion?.value ?? 0,
      offlineQueueConflictState.value.serverVersion || 0,
    );
    let anySaved = false;

    for (const item of items) {
      if (item.type !== "widget" || !item.widgetId) {
        await offlineQueue.remove(item.id);
        continue;
      }
      const body: Record<string, unknown> = {
        ...(item.data as Record<string, unknown>),
        version: currentVersion,
      };
      if (typeof item.widgetVersion === "number") {
        body.widgetVersion = item.widgetVersion;
      }
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30000);
        let res = await fetch(`/api/widgets/${encodeURIComponent(item.widgetId)}`, {
          method: "PUT",
          headers: { ...cacheStore.getHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal,
        }).finally(() => clearTimeout(timeout));

        // On explicit user force_save, retry once without widgetVersion if widgetVersion conflicted
        if (res.status === 409) {
          const conflictBody = await res.json().catch(() => null);
          const serverVer = (conflictBody as { currentVersion?: number } | null)?.currentVersion;
          if (typeof serverVer === "number") {
            currentVersion = normalizeVersion(serverVer);
          }
          const forceBody: Record<string, unknown> = {
            ...(item.data as Record<string, unknown>),
            version: currentVersion,
          };
          const retryController = new AbortController();
          const retryTimeout = setTimeout(() => retryController.abort(), 30000);
          res = await fetch(`/api/widgets/${encodeURIComponent(item.widgetId)}`, {
            method: "PUT",
            headers: { ...cacheStore.getHeaders(), "Content-Type": "application/json" },
            body: JSON.stringify(forceBody),
            signal: retryController.signal,
          }).finally(() => clearTimeout(retryTimeout));
        }

        if (res.ok) {
          const result = await res.json().catch(() => null);
          if (result && typeof (result as { version?: number }).version !== "undefined") {
            currentVersion = normalizeVersion((result as { version?: number }).version);
            if (dataVersion) dataVersion.value = currentVersion;
          }
          await offlineQueue.remove(item.id);
          anySaved = true;
        } else {
          console.error(`[OfflineQueue] Force widget save failed with status ${res.status} for ${item.widgetId}`);
          hasUnsavedChanges.value = true;
          offlineQueueCount.value = await offlineQueue.size();
          offlineQueueConflictState.value = { show: true, item, serverVersion: currentVersion };
          return;
        }
      } catch (e) {
        console.error("[OfflineQueue] Force widget save failed:", e);
        hasUnsavedChanges.value = true;
        offlineQueueCount.value = await offlineQueue.size();
        offlineQueueConflictState.value = { show: true, item, serverVersion: currentVersion };
        return;
      }
    }

    offlineQueueCount.value = await offlineQueue.size();
    offlineQueueConflictState.value = { show: false, item: null, serverVersion: 0 };
    if (anySaved) {
      hasUnsavedChanges.value = false;
      await fetchData();
    }
  };

  const triggerOfflineQueueReplay = async (
    fetchVersionOnly: () => Promise<number>,
    dataVersion: { value: number },
    getHeaders: () => Record<string, string>,
  ) => {
    const qSize = await offlineQueue.size();
    offlineQueueCount.value = qSize;
    if (qSize === 0) return;
    console.log(`[OfflineQueue] Starting widget-only replay of ${qSize} items`);
    await offlineQueue.replay(
      fetchVersionOnly,
      async () => true, // Full-package replay disabled
      async (widgetId, data, widgetVersion) => {
        try {
          const body = { ...data, version: dataVersion.value, widgetVersion };
          const c = new AbortController();
          const t = setTimeout(() => c.abort(), 5000);
          const res = await fetch(`/api/widgets/${encodeURIComponent(widgetId)}`, { method: "PUT", headers: { ...getHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(body), signal: c.signal }).finally(() => clearTimeout(t));
          if (res.ok) {
            const r = await res.json().catch(() => null);
            if (r && typeof (r as { version?: number }).version !== "undefined") dataVersion.value = normalizeVersion((r as { version?: number }).version);
            return true;
          }
          return false;
        } catch { return false; }
      },
      (pendingItem, serverVersion) => {
        offlineQueueConflictState.value = { show: true, item: pendingItem, serverVersion };
      },
      (item, error) => {
        console.error(`[OfflineQueue] Non-recoverable error for ${item.id}:`, error);
        offlineQueueConflictState.value = { show: true, item, serverVersion: 0 };
      },
    );
    offlineQueueCount.value = await offlineQueue.size();
  };

  const discardOfflineQueue = async (fetchData: () => Promise<void>) => {
    await offlineQueue.clear();
    offlineQueueCount.value = 0;
    offlineQueueConflictState.value = { show: false, item: null, serverVersion: 0 };
    await fetchData();
  };

  return {
    saveTimer,
    isSaving,
    hasPendingSave,
    hasUnsavedChanges,
    conflictState,
    conflictResolving,
    offlineQueueCount,
    offlineQueueConflictState,
    syncConfirmModal,
    markDirty, recordSnapshot, widgetPatch, acknowledgeWidget,
    saveData,
    resolveConflict,
    checkVersionAfterActivation,
    confirmSyncFromServer,
    dismissSyncConfirm,
    resolveOfflineQueueConflict,
    triggerOfflineQueueReplay,
    discardOfflineQueue,
  };
});
