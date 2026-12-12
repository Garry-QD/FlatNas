/**
 * Offline Save Queue (Widget-level only)
 *
 * Full-package snapshot queuing/replaying is disabled to prevent stale
 * full configs from overwriting newer multi-device changes.
 * Only fine-grained widget saves / drafts are tracked here.
 */

export type SaveType = "full" | "widget";

interface PendingSave {
  id: string;
  timestamp: number;
  baseVersion: number;
  data: Record<string, unknown>;
  type: SaveType;
  widgetId?: string;
  widgetVersion?: number;
  retries: number;
}

const DB_NAME = "FlatNasOfflineQueue";
const STORE_NAME = "pendingSaves";
const EXPIRY_MS = 60 * 60 * 1000; // 1 hour (prevent days-old stale snapshots from replaying)

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Full-package offline enqueue is intentionally disabled.
 */
export async function enqueue(_data: Record<string, unknown>, _baseVersion: number): Promise<void> {
  return Promise.resolve();
}

/**
 * Enqueue a fine-grained widget save
 */
export async function enqueueWidget(
  widgetId: string,
  data: Record<string, unknown>,
  baseVersion: number,
  widgetVersion?: number,
): Promise<void> {
  // Remove existing queued saves for same widget to avoid duplicates
  await removeByWidget(widgetId);

  return enqueueItem({
    id: `widget_${widgetId}_${Date.now()}`,
    timestamp: Date.now(),
    baseVersion,
    data,
    type: "widget",
    widgetId,
    widgetVersion,
    retries: 0,
  });
}

async function enqueueItem(item: PendingSave): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  const store = tx.objectStore(STORE_NAME);

  // Clean expired items
  const allReq = store.getAll();
  allReq.onsuccess = () => {
    const items: PendingSave[] = allReq.result || [];
    const now = Date.now();
    items.forEach((i) => {
      if (now - i.timestamp > EXPIRY_MS) {
        store.delete(i.id);
      }
    });
  };

  store.put(item);

  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Remove all queued saves for a specific widget
 */
async function removeByWidget(widgetId: string): Promise<void> {
  const items = await getAll();
  for (const item of items) {
    if (item.type === "widget" && item.widgetId === widgetId) {
      await remove(item.id);
    }
  }
}

export async function getAll(): Promise<PendingSave[]> {
  const db = await openDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  const store = tx.objectStore(STORE_NAME);
  return new Promise((resolve, reject) => {
    const req = store.getAll();
    req.onsuccess = () => {
      const now = Date.now();
      const rawItems: PendingSave[] = req.result || [];
      const items: PendingSave[] = [];
      for (const item of rawItems) {
        // Purge expired items and legacy full-snapshot entries immediately
        if (now - item.timestamp > EXPIRY_MS || item.type !== "widget") {
          store.delete(item.id);
          continue;
        }
        items.push(item);
      }
      items.sort((a, b) => a.timestamp - b.timestamp);
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function remove(id: string): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  const store = tx.objectStore(STORE_NAME);
  store.delete(id);
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clear(): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  const store = tx.objectStore(STORE_NAME);
  store.clear();
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function size(): Promise<number> {
  const items = await getAll();
  return items.length;
}

/**
 * Replay queue items in order.
 * Checks server version before each item to detect version conflicts.
 * If serverVersion > item.baseVersion, calls onVersionConflict and stops.
 *
 * Distinguishes:
 * - Recoverable errors (network timeout) - will retry
 * - Non-recoverable errors (data format) - will abort and notify
 */
export async function replay(
  fetchVersion: () => Promise<number>,
  _onSave: (data: Record<string, unknown>) => Promise<boolean>,
  onSaveWidget: (widgetId: string, data: Record<string, unknown>, widgetVersion?: number) => Promise<boolean>,
  onVersionConflict: (pendingItem: PendingSave, serverVersion: number) => void,
  onNonRecoverableError: (item: PendingSave, error: unknown) => void,
): Promise<void> {
  const items = await getAll();
  if (items.length === 0) return;

  console.log(`[OfflineQueue] Replaying ${items.length} widget-level pending saves`);

  const REPLAY_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes

  for (const item of items) {
    const age = Date.now() - item.timestamp;
    if (age > REPLAY_EXPIRY_MS || item.type !== "widget" || !item.widgetId) {
      await remove(item.id);
      continue;
    }

    const serverVersion = await fetchVersion();

    if (serverVersion > item.baseVersion) {
      console.warn(
        `[OfflineQueue] Version conflict: server v${serverVersion} > item base v${item.baseVersion}`,
      );
      onVersionConflict(item, serverVersion);
      return;
    }

    let success: boolean;
    try {
      success = await onSaveWidget(item.widgetId, item.data, item.widgetVersion);
    } catch (e) {
      // Non-recoverable error (data format issue, etc.)
      console.error(`[OfflineQueue] Non-recoverable error for item ${item.id}:`, e);
      onNonRecoverableError(item, e);
      return;
    }

    if (!success) {
      console.warn("[OfflineQueue] Save failed, stopping replay");
      return;
    }

    await remove(item.id);
  }

  console.log("[OfflineQueue] All pending saves replayed successfully");
}
