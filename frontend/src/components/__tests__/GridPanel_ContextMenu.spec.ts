// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, VueWrapper } from "@vue/test-utils";
import { createTestingPinia } from "@pinia/testing";
import { ref } from "vue";

// Polyfill localStorage if node environment didn't expose Storage methods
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

vi.mock("vue-draggable-plus", () => ({
  VueDraggable: {
    template: "<div><slot /></div>",
    props: ["modelValue", "group", "disabled", "sort", "handle", "move", "animation", "forceFallback", "ghostClass"],
  },
}));

vi.mock("grid-layout-plus", () => ({
  GridLayout: {
    template: '<div class="grid-layout-stub"><slot /></div>',
    props: ["layout", "col-num", "row-height", "is-draggable", "is-resizable", "vertical-compact", "use-css-transforms", "margin"],
  },
  GridItem: {
    template: '<div class="grid-item"><slot /></div>',
    props: ["x", "y", "w", "h", "i", "drag-allow-from", "drag-ignore-from"],
  },
}));

vi.mock("../../composables/useWallpaperRotation", () => ({
  useWallpaperRotation: () => ({ apiUpdateError: ref(""), resetError: vi.fn() }),
}));
vi.mock("../../composables/useDevice", () => ({
  useDevice: () => ({ deviceKey: ref("desktop"), isMobile: ref(false) }),
}));
vi.mock("@/utils/network", () => ({
  isInternalNetwork: () => false,
  getNetworkConfig: () => ({
    internalDomains: "",
    networkRules: "",
    forceNetworkMode: "auto",
    latencyThresholdMs: 200,
  }),
  computeEffectiveNetworkMode: () => ({ isLan: false, reason: "test" }),
}));

import GridPanel from "../GridPanel.vue";

describe("GridPanel Context Menu & Unified Canvas Migration", () => {
  let wrapper: VueWrapper;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem("flat-nas-token", "test-token");
    localStorage.setItem("flat-nas-username", "admin");

    wrapper = mount(GridPanel, {
      global: {
        plugins: [
          createTestingPinia({
            createSpy: () => vi.fn().mockResolvedValue(undefined),
            initialState: {
              auth: {
                token: "test-token",
                username: "admin",
              },
              widgets: {
                widgets: [
                  {
                    id: "div-card-1",
                    type: "div-card",
                    data: { title: "Test Div Card" },
                    x: 0,
                    y: 0,
                    w: 1,
                    h: 1,
                    enable: true,
                    isPublic: true,
                  },
                ],
              },
              groups: {
                groups: [],
              },
              config: {
                appConfig: {
                  widgetAreaCols: 4,
                  widgetAreaRows: 4,
                  cardLayout: "vertical",
                },
              },
            },
          }),
        ],
        stubs: {
          ClockWidget: true,
          SimpleWeatherWidget: true,
          CalendarWidget: true,
          MemoWidget: true,
          TodoWidget: true,
          MusicWidget: true,
          CalculatorWidget: true,
          CountdownWidget: true,
          CountUpWidget: true,
          IframeWidget: true,
          BookmarkWidget: true,
          HotWidget: true,
          ClockWeatherWidget: true,
          AmapWeatherWidget: true,
          RssWidget: true,
          DockerWidget: true,
          SystemStatusWidget: true,
          CustomCssWidget: true,
          FileTransferWidget: true,
          IconShape: true,
          MiniPlayer: true,
          AppSidebar: true,
          EditModal: true,
          SettingsModal: true,
          GroupSettingsModal: true,
          LoginModal: true,
          AddCanvasItemModal: true,
          SizeSelector: true,
          OverlayMotion: {
            props: ["show"],
            template: '<div v-if="show"><slot /></div>',
          },
          transition: false,
        },
      },
    });
  });

  it("migrates and renders div-card as a unified canvas card", () => {
    const divCard = wrapper.find(".div-card-click-target");
    expect(divCard.exists()).toBe(true);
    expect(divCard.text()).toContain("Test Div Card");
  });

  it("opens context menu on right click on canvas card", async () => {
    const divCard = wrapper.find(".div-card-click-target");
    await divCard.trigger("contextmenu");

    const menu = wrapper.find("[data-grid-context-menu]");
    expect(menu.exists()).toBe(true);
    expect(menu.text()).toContain("编辑卡片");
    expect(menu.text()).toContain("删除卡片");

    const svgs = menu.findAll("svg.w-4.h-4");
    expect(svgs.length).toBeGreaterThan(0);
  });

  it("clicking delete opens delete confirm modal", async () => {
    const divCard = wrapper.find(".div-card-click-target");
    await divCard.trigger("contextmenu");

    const menu = wrapper.find("[data-grid-context-menu]");
    const items = menu.findAll('[role="menuitem"]');
    const deleteBtn = items[items.length - 1];
    if (!deleteBtn) throw new Error("Delete button not found");
    expect(deleteBtn.text()).toContain("删除卡片");
    await deleteBtn.trigger("click");

    expect(wrapper.text()).toContain("删除确认");
  });
});

describe("GridPanel Group/Card/Widget Public Visibility", () => {
  const stubs = {
    ClockWidget: { template: '<div class="clock-stub">clock</div>' },
    SimpleWeatherWidget: { template: '<div class="weather-stub">weather</div>' },
    CalendarWidget: true,
    MemoWidget: true,
    TodoWidget: true,
    MusicWidget: true,
    CalculatorWidget: true,
    CountdownWidget: true,
    CountUpWidget: true,
    IframeWidget: true,
    BookmarkWidget: true,
    HotWidget: true,
    ClockWeatherWidget: true,
    AmapWeatherWidget: true,
    RssWidget: true,
    DockerWidget: true,
    SystemStatusWidget: true,
    CustomCssWidget: true,
    FileTransferWidget: true,
    IconShape: true,
    MiniPlayer: true,
    AppSidebar: true,
    EditModal: true,
    SettingsModal: true,
    GroupSettingsModal: true,
    LoginModal: true,
    AddCanvasItemModal: true,
    SizeSelector: true,
    OverlayMotion: { props: ["show"], template: '<div v-if="show"><slot /></div>' },
    transition: false,
  };

  it("hides non-public groups and their items/widgets in guest mode", () => {
    localStorage.removeItem("flat-nas-token");
    localStorage.removeItem("flat-nas-username");

    const guestWrapper = mount(GridPanel, {
      global: {
        plugins: [
          createTestingPinia({
            createSpy: () => vi.fn().mockResolvedValue(undefined),
            initialState: {
              auth: { token: "", username: "" },
              widgets: {
                widgets: [
                  { id: "w-pub-in-pub", type: "clock", enable: true, isPublic: true, groupId: "g-pub", x: 0, y: 0, w: 1, h: 1 },
                  { id: "w-pub-in-priv", type: "weather", enable: true, isPublic: true, groupId: "g-priv", x: 0, y: 0, w: 1, h: 1 },
                ],
              },
              groups: {
                groups: [
                  {
                    id: "g-pub",
                    title: "公开组",
                    isPublic: true,
                    items: [
                      { id: "c1", title: "PublicCard", url: "https://a.local", icon: "", isPublic: true },
                      { id: "c2", title: "PrivateCard", url: "https://b.local", icon: "", isPublic: false },
                    ],
                  },
                  {
                    id: "g-priv",
                    title: "私密组",
                    isPublic: false,
                    items: [{ id: "c3", title: "HiddenGroupCard", url: "https://c.local", icon: "", isPublic: true }],
                  },
                ],
              },
              config: { appConfig: { widgetAreaCols: 4, widgetAreaRows: 4, cardLayout: "vertical" } },
            },
          }),
        ],
        stubs,
      },
    });

    expect(guestWrapper.text()).toContain("公开组");
    expect(guestWrapper.text()).toContain("PublicCard");
    expect(guestWrapper.text()).toContain("clock");
    expect(guestWrapper.text()).not.toContain("PrivateCard");
    expect(guestWrapper.text()).not.toContain("私密组");
    expect(guestWrapper.text()).not.toContain("HiddenGroupCard");
    expect(guestWrapper.text()).not.toContain("weather");
    expect(guestWrapper.findAll("[data-public-toggle]")).toHaveLength(0);
  });

  it("toggles group, card, and widget isPublic when clicked in edit mode", async () => {
    localStorage.setItem("flat-nas-token", "test-token");
    localStorage.setItem("flat-nas-username", "admin");

    const { useMainStore } = await import("@/stores/main");
    const editWrapper = mount(GridPanel, {
      global: {
        plugins: [
          createTestingPinia({
            stubActions: false,
            createSpy: vi.fn,
            initialState: {
              auth: { token: "test-token", username: "admin" },
              widgets: {
                widgets: [
                  { id: "w1", type: "clock", enable: true, isPublic: false, groupId: "g1", x: 0, y: 0, w: 1, h: 1 },
                ],
              },
              groups: {
                groups: [
                  {
                    id: "g1",
                    title: "测试组",
                    isPublic: false,
                    items: [{ id: "c1", title: "Card1", url: "https://a.local", icon: "", isPublic: true, x: 1, y: 0, w: 0.5, h: 1 }],
                  },
                ],
              },
              config: { appConfig: { widgetAreaCols: 4, widgetAreaRows: 4, cardLayout: "vertical" } },
            },
          }),
        ],
        stubs,
      },
    });

    const store = useMainStore();
    const editBtn = editWrapper.findAll("button").find((b) => b.text().trim() === "编辑");
    expect(editBtn).toBeTruthy();
    await editBtn!.trigger("click");

    expect(editWrapper.findAll("button").some((b) => b.text().trim() === "完成")).toBe(true);
    expect(editWrapper.findAll("button").some((b) => b.text().trim() === "保存")).toBe(false);

    const groupToggle = editWrapper.find('[data-public-toggle="group"]');
    expect(groupToggle.text()).toBe("不公开");
    await groupToggle.trigger("click");
    expect(groupToggle.text()).toBe("公开");
    expect(store.groups.find((g) => g.id === "g1")?.isPublic).toBe(true);

    const itemToggles = editWrapper.findAll('[data-public-toggle="item"]');
    expect(itemToggles.map((b) => b.text())).toEqual(["不公开", "公开"]);
    await itemToggles[0]!.trigger("click");
    await itemToggles[1]!.trigger("click");
    expect(store.widgets.find((w) => w.id === "w1")?.isPublic).toBe(true);
    expect(store.groups.find((g) => g.id === "g1")?.items[0]?.isPublic).toBe(false);
  });
});
