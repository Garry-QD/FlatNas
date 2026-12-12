// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPinia, setActivePinia } from "pinia";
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
    widgetsStore.widgets = [{ id: "w1", type: "memo", enable: true, isPublic: true, widgetVersion: 2 } as any];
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
