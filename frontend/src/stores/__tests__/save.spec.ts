// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import pako from "pako";
import { ref } from "vue";
import { useSaveStore } from "../save";
import { useAuthStore } from "../auth";
import { useGroupsStore } from "../groups";
import { useWidgetsStore } from "../widgets";
import { useConfigStore } from "../config";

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

vi.mock("@/utils/offlineQueue", () => ({
  getAll: vi.fn(async () => []),
  remove: vi.fn(async () => {}),
  clear: vi.fn(async () => {}),
  size: vi.fn(async () => 0),
  replay: vi.fn(async () => {}),
}));

describe("save, groups, and widgets store regressions", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("exposes reactive saveTimer during debounce and resolves superseded debounced save promises (BUG-B, BUG-G)", async () => {
    const auth = useAuthStore();
    auth.token = "valid-token";
    auth.username = "admin";
    const groupsStore = useGroupsStore();
    groupsStore.groups = [{ id: "g1", title: "常用", items: [] }];
    const saveStore = useSaveStore();

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ version: 2, navVersion: 2 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const dataVersion = ref(1);
    const rssFeeds = ref([]);
    const rssCategories = ref([]);
    const fetchData = vi.fn(async () => {});

    expect(saveStore.saveTimer).toBeNull();
    const firstPromise = saveStore.saveData(false, false, dataVersion, rssFeeds, rssCategories, fetchData);
    expect(saveStore.saveTimer).not.toBeNull();

    const secondPromise = saveStore.saveData(false, false, dataVersion, rssFeeds, rssCategories, fetchData);
    expect(saveStore.saveTimer).not.toBeNull();

    await expect(firstPromise).resolves.toBe("no_change");

    await vi.advanceTimersByTimeAsync(500);
    await expect(secondPromise).resolves.toBe("saved");
    expect(saveStore.saveTimer).toBeNull();
    expect(dataVersion.value).toBe(2);
  });

  it("refuses LWW auto-merge overwrite when local groups or appConfig were modified (BUG-C) and clears password on failure (SEC-7)", async () => {
    const auth = useAuthStore();
    auth.token = "valid-token";
    auth.username = "admin";
    const groupsStore = useGroupsStore();
    const configStore = useConfigStore();
    const saveStore = useSaveStore();

    const dataVersion = ref(1);
    const rssFeeds = ref([]);
    const rssCategories = ref([]);
    const fetchData = vi.fn(async () => {});

    // Establish initial lastSavedJson snapshot at version 1
    groupsStore.groups = [{ id: "g1", title: "Original", items: [] }];
    configStore.appConfig.customTitle = "InitialTitle";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ version: 2, navVersion: 2 }), { status: 200 }),
      ),
    );
    await expect(saveStore.saveData(true, false, dataVersion, rssFeeds, rssCategories, fetchData)).resolves.toBe("saved");

    // Local user adds a group and sets a pending password change
    groupsStore.groups = [
      { id: "g1", title: "Original", items: [] },
      { id: "g2", title: "LocalNewGroup", items: [] },
    ];
    auth.password = "new-secret-pw";

    const fetchConflictMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === "/api/save") {
        return new Response(JSON.stringify({ currentVersion: 5 }), { status: 409 });
      }
      if (url === "/api/data") {
        return new Response(
          JSON.stringify({
            groups: [{ id: "g1", title: "Original", items: [] }],
            widgets: [],
            appConfig: { customTitle: "InitialTitle" },
            rssFeeds: [],
            rssCategories: [],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchConflictMock);

    const res = await saveStore.saveData(true, false, dataVersion, rssFeeds, rssCategories, fetchData);
    expect(res).toBe("conflict");
    expect(saveStore.conflictState.show).toBe(true);
    // Local group must NOT be silently overwritten
    expect(groupsStore.groups.some((g) => g.id === "g2")).toBe(true);
    // Password must be cleared in finally even after 409 (SEC-7)
    expect(auth.password).toBe("");
  });

  it("does not save a clean snapshot, UI state or an independent memo update", async () => {
    useAuthStore().token = "token";
    const store = useSaveStore();
    const widgets = useWidgetsStore();
    widgets.widgets = [{ id: "memo", type: "memo", enable: true, isPublic: true, data: {content: "old"} }];
    store.recordSnapshot(2, [], []);
    widgets.widgets[0]!.data = {content: "new"};
    widgets.setWidgetUiState("memo", { collapsed: true });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    store.markDirty();
    const result = await store.saveData(true, false, ref(2), ref([]), ref([]), async () => {});
    expect(result).toBe("no_change");
    expect(store.hasUnsavedChanges).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([false, true])("merges remote widget data into a layout edit unless both edited that widget (%s)", async (overlap) => {
    useAuthStore().token = "token";
    const save = useSaveStore();
    const widgets = useWidgetsStore();
    const version = ref(10);
    const nav = ref(4);
    const initial = { id: "a", type: "todo" as const, enable: true, isPublic: true, data: ["one"], widgetVersion: 1 };
    widgets.widgets = [{ ...initial }];
    save.recordSnapshot(10, [], []);
    widgets.widgets[0]!.x = 3;
    if (overlap) widgets.widgets[0]!.data = ["local"];
    save.markDirty();
    const writes: { version: number; widgets: unknown[] }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url, options) => {
      if (url === "/api/data") return Response.json({
        version: 11, navVersion: 4, widgets: [{ ...initial, data: ["remote"], widgetVersion: 2 }],
      });
      if (url !== "/api/save") return Response.json({});
      writes.push(JSON.parse(pako.ungzip(options.body, { to: "string" })));
      if (writes.length === 1) return Response.json({ currentVersion: 11 }, { status: 409 });
      return Response.json({ version: 12, navVersion: 5 });
    }));
    const result = await save.saveData(true, false, version, ref([]), ref([]), async () => {}, nav);
    expect(widgets.widgets[0]!.x).toBe(3);
    expect(save.conflictState.show).toBe(overlap);
    if (overlap) {
      expect(result).toBe("conflict");
      expect(writes).toHaveLength(1);
      expect(widgets.widgets[0]!.data).toEqual(["local"]);
      expect(version.value).toBe(10);
    } else {
      expect(result).toBe("saved");
      expect(writes[1]?.version).toBe(11);
      expect(writes[1]?.widgets[0]).toMatchObject({ x: 3, data: ["remote"], widgetVersion: 2 });
      expect(widgets.widgets[0]!.data).toEqual(["remote"]);
      expect(save.hasUnsavedChanges).toBe(false);
      expect(version.value).toBe(12);
    }
  });

  it.each([false, true])("preserves an ordinary save when a staged wallpaper is rejected (slow=%s)", async slow => {
    useAuthStore().token = "token";
    const config = useConfigStore();
    const save = useSaveStore();
    const version = ref(1);
    config.appConfig.background = "/old.jpg";
    save.recordSnapshot(1, [], []);
    config.appConfig.customTitle = "pending";
    save.markDirty();
    const requests: { appConfig: { background: string; customTitle: string } }[] = [];
    let finish!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(async (url, options) => {
      if (url !== "/api/save") throw new Error("Unexpected script write");
      requests.push(JSON.parse(pako.ungzip(options.body, { to: "string" })));
      if (requests.length === 1) return new Promise<Response>(resolve => { finish = resolve; });
      return Response.json({ version: 2, navVersion: 2 });
    }));
    const ordinary = save.saveData(false, false, version, ref([]), ref([]), async () => {});
    const staged = save.saveData(true, false, version, ref([]), ref([]), async () => {}, undefined, { background: "/new.jpg" });
    if (slow) await vi.advanceTimersByTimeAsync(600);
    finish(Response.json({ currentVersion: 2 }, { status: 409 }));
    expect(await staged).toBe("conflict");
    await vi.advanceTimersByTimeAsync(600);
    await ordinary;
    expect(requests.map(r => r.appConfig.background)).toEqual(["/new.jpg", "/old.jpg"]);
    expect(requests[1]?.appConfig.customTitle).toBe("pending");
    expect(config.appConfig.background).toBe("/old.jpg");
    expect(save.hasUnsavedChanges).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not acknowledge a missed remote revision on a retried PUT", async () => {
    const widgets = useWidgetsStore();
    widgets.widgets = [{ id: "w1", type: "todo", enable: true, isPublic: true }];
    const version = ref(10);
    const nav = ref(2);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ currentVersion: 11 }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ version: 12, navVersion: 3, widgetVersion: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await widgets.saveSingleWidget("w1", { data: [] }, () => ({}), version, nav)).toBe(true);
    expect(version.value).toBe(10);
    expect(nav.value).toBe(2);
  });

  it("generates collision-free group IDs and validates target group before splicing on moveItemToGroup (BUG-I, BUG-J)", () => {
    const groupsStore = useGroupsStore();
    groupsStore.groups = [
      { id: "g1", title: "Source", items: [{ id: "card-1", title: "NAS", url: "https://nas.local", icon: "", isPublic: false }] },
    ];

    vi.spyOn(Date, "now").mockReturnValue(1700000000000);
    const gIdA = groupsStore.addGroup("A");
    const gIdB = groupsStore.addGroup("B");
    expect(gIdA).toBeTruthy();
    expect(gIdB).toBeTruthy();
    expect(gIdA).not.toBe(gIdB);

    const movedToMissing = groupsStore.moveItemToGroup("card-1", "nonexistent-group");
    expect(movedToMissing).toBeNull();
    // Card must still remain in source group g1
    expect(groupsStore.groups[0]!.items.map((i) => i.id)).toContain("card-1");

    // Legacy groups missing isPublic default to true, while explicit false is preserved (IMP-1)
    groupsStore.groups = [
      { id: "g-legacy", title: "Legacy", items: [] },
      { id: "g-priv", title: "Private", isPublic: false, items: [] },
    ];
    groupsStore.cleanInvalidGroups();
    expect(groupsStore.groups.find((g) => g.id === "g-legacy")?.isPublic).toBe(true);
    expect(groupsStore.groups.find((g) => g.id === "g-priv")?.isPublic).toBe(false);
  });

  it("does not blindly retry with serverWidgetVersion + 1 when single-widget PUT hits true widget conflict (BUG-H)", async () => {
    const widgetsStore = useWidgetsStore();
    widgetsStore.widgets = [{ id: "w1", type: "memo", enable: true, isPublic: true, widgetVersion: 2 }];
    const dataVersion = ref(10);

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ currentVersion: 12, widgetVersion: 3 }), { status: 409 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const ok = await widgetsStore.saveSingleWidget("w1", { data: { content: "local" } }, () => ({}), dataVersion);
    expect(ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
