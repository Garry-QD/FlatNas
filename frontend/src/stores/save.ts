import { ref, watch } from "vue";
import { defineStore } from "pinia";
import pako from "pako";
import * as offlineQueue from "@/utils/offlineQueue";
import {
  stripWidgetUiState,
  stripForceNetworkMode,
  normalizeVersion,
  buildServerLayoutMap,
  buildServerLayoutSignature,
} from "@/utils/storeHelpers";
import { useAuthStore } from "./auth";
import { useWidgetsStore } from "./widgets";
import { useGroupsStore } from "./groups";
import { useConfigStore } from "./config";
import { useCacheStore } from "./cache";
import { useNetworkStore } from "./network";

export const useSaveStore = defineStore("save", () => {
  const auth = useAuthStore();
  const widgetsStore = useWidgetsStore();
  const groupsStore = useGroupsStore();
  const configStore = useConfigStore();
  const cacheStore = useCacheStore();
  const networkStore = useNetworkStore();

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

  const saveCustomScripts = async () => {
    try {
      if (!auth.isLogged) return;
      const res = await fetch("/api/custom-scripts", { method: "POST", headers: cacheStore.getHeaders(), body: JSON.stringify({ css: configStore.appConfig.customCssList || [], js: configStore.appConfig.customJsList || [] }) });
      if (!res.ok) console.error("Failed to save custom scripts");
    } catch (e) { console.error("Error saving custom scripts", e); }
  };

  const jsonEqual = (left: unknown, right: unknown) =>
    JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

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
    fetchData: () => Promise<void>,
    navVersion?: { value: number },
  ): Promise<SaveResult> => {
    clearScheduledSave();
    if (conflictResolving.value && !force) { hasPendingSave.value = true; return "no_change"; }

    const doSave = async (): Promise<SaveResult> => {
      if (conflictState.value.show && !force) { hasPendingSave.value = false; return "conflict"; }
      if (configStore.isPageUnloading) return "no_change";
      if (cacheStore.isCacheWriteGuardActive()) { cacheStore.deferredSaveRequested = true; return "no_change"; }
      if (isSaving.value) { hasPendingSave.value = true; return "no_change"; }

      isSaving.value = true;
      hasPendingSave.value = false;
      let sentPassword = false;

      try {
        if (!auth.isLogged) return "unauthorized";
        if (force && conflictState.value.show) {
          dataVersion.value = normalizeVersion(conflictState.value.serverVersion);
        }

        const body = buildCurrentStateBody(dataVersion.value, rssFeeds, rssCategories);
        const hasPassword = typeof auth.password === "string" && auth.password.length > 0;
        if (hasPassword) {
          body.password = auth.password;
          sentPassword = true;
        }
        const snapshotJson = buildSnapshotForMemory(body);
        if (!hasPassword && snapshotJson === lastSavedJson) return "no_change";

        cacheStore.saveToCache(body);
        const res = await sendSaveRequest(body);

        if (res.ok) {
          conflictState.value.show = false;
          hasUnsavedChanges.value = false;
          const result = await res.json().catch(() => null);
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
          widgetsStore.updateLastSavedLayout();
          if (result && typeof (result as { token?: string }).token === "string" && (result as { token?: string }).token) {
            auth.setToken((result as { token: string }).token);
          }
          saveCustomScripts();
          return "saved";
        }

        if (res.status === 409) {
          const result = await res.json().catch(() => null);
          const serverVer = (result as { currentVersion?: number } | null)?.currentVersion;
          if (typeof serverVer !== "undefined") {
            const v = normalizeVersion(serverVer);
            if (conflictState.value.show) return "conflict";
            // Smart conflict check: skip popup if only widget data changed
            try {
              const rd = await (await fetch("/api/data", { headers: cacheStore.getHeaders() })).json();
              const rSig = buildServerLayoutSignature(buildServerLayoutMap(rd.widgets || []));
              const lSig = buildServerLayoutSignature(buildServerLayoutMap(widgetsStore.widgets));
              const rCfg = stripForceNetworkMode((rd.appConfig || {}) as Record<string, unknown>);
              const lCfg = stripForceNetworkMode(configStore.appConfig as unknown as Record<string, unknown>);
              const rssFeedsMatch = jsonEqual(rd.rssFeeds || [], rssFeeds.value);
              const rssCategoriesMatch = jsonEqual(rd.rssCategories || [], rssCategories.value);
              if (
                rSig === lSig &&
                jsonEqual(rd.groups || [], groupsStore.groups) &&
                jsonEqual(rCfg, lCfg) &&
                rssFeedsMatch &&
                rssCategoriesMatch
              ) {
                dataVersion.value = v;
                await fetchData();
                hasUnsavedChanges.value = false;
                hasPendingSave.value = false;
                widgetsStore.updateLastSavedLayout();
                lastSavedJson = buildSnapshotForMemory(
                  buildCurrentStateBody(dataVersion.value, rssFeeds, rssCategories),
                );
                return "saved";
              }
            } catch (e) { console.warn("Smart conflict check failed", e); }
            // Per-widget LWW 合并：仅当非冲突字段也未在本地修改时静默合并
            try {
              const rd = await (await fetch("/api/data", { headers: cacheStore.getHeaders() })).json();
              const serverWidgets = (rd.widgets || []) as any[];
              const localWidgets = widgetsStore.widgets as any[];
              const serverMap = new Map(serverWidgets.map((w: any) => [w.id, w]));
              const localMap = new Map(localWidgets.map((w: any) => [w.id, w]));

              let lastSaved: Record<string, any> | null = null;
              let hasLastSaved = false;
              try {
                if (lastSavedJson) {
                  lastSaved = JSON.parse(lastSavedJson) as Record<string, any>;
                  hasLastSaved = Boolean(lastSaved && typeof lastSaved === "object");
                }
              } catch {
                lastSaved = null;
                hasLastSaved = false;
              }
              const lastSavedWidgets = Array.isArray(lastSaved?.widgets) ? (lastSaved.widgets as any[]) : [];
              const lastSavedWidgetMap = new Map(lastSavedWidgets.map((w: any) => [w.id, w]));

              const widgetStructureSig = (w: any) =>
                stableStringify({
                  type: w?.type,
                  enable: w?.enable,
                  isPublic: w?.isPublic,
                  groupId: w?.groupId,
                  x: w?.x,
                  y: w?.y,
                  w: w?.w,
                  h: w?.h,
                  colSpan: w?.colSpan,
                  rowSpan: w?.rowSpan,
                  layouts: w?.layouts,
                  hideOnMobile: w?.hideOnMobile,
                });

              let canAutoMerge = true;
              const mergedWidgets = [...localWidgets];

              // Check top-level non-widget fields before merging so local edits aren't overwritten silently
              let mergedGroups = body.groups;
              if (!jsonEqual(rd.groups || [], body.groups || [])) {
                if (hasLastSaved && jsonEqual(lastSaved?.groups || [], body.groups || [])) {
                  mergedGroups = rd.groups || [];
                } else {
                  canAutoMerge = false;
                }
              }

              let mergedAppConfig = body.appConfig as Record<string, unknown>;
              const serverAppConfig = stripForceNetworkMode((rd.appConfig || {}) as Record<string, unknown>);
              const localAppConfig = (body.appConfig || {}) as Record<string, unknown>;
              if (canAutoMerge && !jsonEqual(serverAppConfig, localAppConfig)) {
                const lastSavedAppConfig = stripForceNetworkMode((lastSaved?.appConfig || {}) as Record<string, unknown>);
                if (hasLastSaved && jsonEqual(lastSavedAppConfig, localAppConfig)) {
                  mergedAppConfig = { ...localAppConfig, ...serverAppConfig };
                } else {
                  canAutoMerge = false;
                }
              }

              let mergedRssFeeds = body.rssFeeds;
              if (canAutoMerge && !jsonEqual(rd.rssFeeds || [], body.rssFeeds || [])) {
                if (hasLastSaved && jsonEqual(lastSaved?.rssFeeds || [], body.rssFeeds || [])) {
                  mergedRssFeeds = rd.rssFeeds || [];
                } else {
                  canAutoMerge = false;
                }
              }

              let mergedRssCategories = body.rssCategories;
              if (canAutoMerge && !jsonEqual(rd.rssCategories || [], body.rssCategories || [])) {
                if (hasLastSaved && jsonEqual(lastSaved?.rssCategories || [], body.rssCategories || [])) {
                  mergedRssCategories = rd.rssCategories || [];
                } else {
                  canAutoMerge = false;
                }
              }

              if (canAutoMerge) {
                for (const [id, sw] of serverMap) {
                  const lw = localMap.get(id);
                  if (!lw) {
                    mergedWidgets.push(sw);
                    continue;
                  }
                  const dataDiffers = stableStringify(sw.data) !== stableStringify(lw.data);
                  const structDiffers = widgetStructureSig(sw) !== widgetStructureSig(lw);
                  if (dataDiffers || structDiffers) {
                    const lastSavedW = lastSavedWidgetMap.get(id);
                    const localDataModified =
                      !hasLastSaved ||
                      !lastSavedW ||
                      (dataDiffers && stableStringify(lastSavedW.data) !== stableStringify(lw.data));
                    const localStructModified =
                      !hasLastSaved ||
                      !lastSavedW ||
                      (structDiffers && widgetStructureSig(lastSavedW) !== widgetStructureSig(lw));
                    if (localDataModified || localStructModified) {
                      canAutoMerge = false;
                      break;
                    }
                    const idx = mergedWidgets.findIndex((w: any) => w.id === id);
                    if (idx >= 0) mergedWidgets[idx] = sw;
                  }
                }
              }

              // 检查服务端删除的 widget（本地有但服务端没有）
              if (canAutoMerge) {
                for (const [id, lw] of localMap) {
                  if (!serverMap.has(id)) {
                    const lastSavedW = lastSavedWidgetMap.get(id);
                    const localModified =
                      !hasLastSaved ||
                      !lastSavedW ||
                      stableStringify(lastSavedW.data) !== stableStringify(lw.data) ||
                      widgetStructureSig(lastSavedW) !== widgetStructureSig(lw);
                    if (localModified) {
                      canAutoMerge = false;
                      break;
                    }
                    const idx = mergedWidgets.findIndex((w: any) => w.id === id);
                    if (idx >= 0) mergedWidgets.splice(idx, 1);
                  }
                }
              }

              if (canAutoMerge) {
                const mergedBody: Record<string, unknown> = {
                  ...body,
                  widgets: mergedWidgets.map((w: any) => stripWidgetUiState(w)),
                  groups: mergedGroups,
                  appConfig: mergedAppConfig,
                  rssFeeds: mergedRssFeeds,
                  rssCategories: mergedRssCategories,
                  version: v,
                };
                const mr = await sendSaveRequest(mergedBody);
                if (mr.status === 401) {
                  auth.token = ""; auth.username = "";
                  localStorage.removeItem("flat-nas-token"); localStorage.removeItem("flat-nas-username");
                  return "unauthorized";
                }
                if (mr.ok) {
                  conflictState.value.show = false;
                  hasUnsavedChanges.value = false;
                  hasPendingSave.value = false;
                  const mrd = await mr.json().catch(() => null);
                  dataVersion.value = mrd && typeof (mrd as { version?: number }).version !== "undefined" ? normalizeVersion((mrd as { version?: number }).version) : v + 1;
                  if (navVersion && mrd && typeof (mrd as { navVersion?: number }).navVersion !== "undefined") {
                    navVersion.value = normalizeVersion((mrd as { navVersion?: number }).navVersion);
                  }
                  if (mrd && typeof (mrd as { token?: string }).token === "string" && (mrd as { token?: string }).token) {
                    auth.setToken((mrd as { token: string }).token);
                  }
                  await fetchData();
                  lastSavedJson = buildSnapshotForMemory(mergedBody, dataVersion.value);
                  widgetsStore.updateLastSavedLayout();
                  return "saved";
                }
              }
            } catch (e) { console.warn("LWW merge failed", e); }
            // 禁止在未合并通过时直接用服务端版本号强覆盖，交由下方冲突检测处理
            // Show popup only if structure changed
            const cur = buildServerLayoutSignature(buildServerLayoutMap(widgetsStore.widgets));
            const lChg = cur !== widgetsStore.lastSavedLayoutSignature;
            let gUnch = false;
            let rssFeedsUnch = false;
            let rssCategoriesUnch = false;
            try {
              const lb = JSON.parse(lastSavedJson) as {
                groups?: unknown;
                rssFeeds?: unknown;
                rssCategories?: unknown;
              } | null;
              if (lb) {
                gUnch = jsonEqual(groupsStore.groups, lb.groups || []);
                rssFeedsUnch = jsonEqual(rssFeeds.value, lb.rssFeeds || []);
                rssCategoriesUnch = jsonEqual(rssCategories.value, lb.rssCategories || []);
              }
            } catch { }
            if (!lChg && gUnch && rssFeedsUnch && rssCategoriesUnch) {
              dataVersion.value = v;
              await fetchData();
              hasUnsavedChanges.value = false;
              hasPendingSave.value = false;
              widgetsStore.updateLastSavedLayout();
              lastSavedJson = buildSnapshotForMemory(
                buildCurrentStateBody(dataVersion.value, rssFeeds, rssCategories),
              );
              return "saved";
            }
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
        hasUnsavedChanges.value = true;
        throw e;
      } finally {
        if (sentPassword) auth.password = "";
        isSaving.value = false;
        if (hasPendingSave.value) doSave();
      }
    };

    if (immediate) return doSave();
    return new Promise((resolve, reject) => {
      pendingSaveResolve = resolve;
      saveTimer.value = setTimeout(() => {
        saveTimer.value = null;
        const done = pendingSaveResolve;
        pendingSaveResolve = null;
        doSave()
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
    conflictState.value.show = false;
    conflictResolving.value = true;
    try {
      if (action === "remote") await fetchData();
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
    markDirty,
    saveData,
    resolveConflict,
    checkVersionAfterActivation,
    confirmSyncFromServer,
    dismissSyncConfirm,
    resolveOfflineQueueConflict,
    triggerOfflineQueueReplay,
    discardOfflineQueue,
    saveCustomScripts,
  };
});
