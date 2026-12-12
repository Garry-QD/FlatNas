// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createI18n } from "vue-i18n";
import zhCNSettings from "@/locales/zh-CN/settings.json";
import AddCanvasItemModal from "../AddCanvasItemModal.vue";
import { useMainStore } from "@/stores/main";
import { FREE_CANVAS_GROUP_ID } from "@/utils/gridLayout";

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

const i18n = createI18n({
  legacy: false,
  locale: "zh-CN",
  messages: {
    "zh-CN": {
      settings: zhCNSettings,
    },
  },
});

describe("AddCanvasItemModal", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  const mountModal = () =>
    mount(AddCanvasItemModal, {
      props: {
        show: true,
        initialSectionId: FREE_CANVAS_GROUP_ID,
      },
      global: {
        plugins: [i18n],
        stubs: {
          OverlayMotion: {
            props: ["show", "overlayClass", "panelClass"],
            template: '<div v-if="show" :data-overlay-class="overlayClass" :data-panel-class="panelClass"><slot /></div>',
          },
          ProxyToggle: { template: '<div data-testid="proxy-toggle-stub" />' },
          RssSettings: { template: '<div data-testid="rss-settings-stub" />' },
          SearchSettings: { template: '<div data-testid="search-settings-stub" />' },
        },
      },
    });

  it("shows 删除 instead of 已在此区 for widgets already in section and disables on click without closing", async () => {
    const store = useMainStore();
    store.widgets = [
      { id: "w-clock", type: "clock", enable: true, isPublic: true, x: 0, y: 0, w: 1, h: 1 },
    ];

    const wrapper = mountModal();
    expect(wrapper.text()).not.toContain("已在此区");

    const removeBtn = wrapper.find('[data-testid="remove-widget-from-here"]');
    expect(removeBtn.exists()).toBe(true);
    expect(removeBtn.text().trim()).toBe("删除");

    await removeBtn.trigger("click");

    expect(store.widgets[0]?.enable).toBe(false);
    expect(wrapper.emitted("update:show")).toBeFalsy();
    expect(wrapper.find('[data-testid="remove-widget-from-here"]').exists()).toBe(false);
  });

  it("manages single-open widgets and advanced settings inside the modal tab", async () => {
    const store = useMainStore();
    store.widgets = [
      { id: "player", type: "player", enable: true, isPublic: true },
      { id: "w5", type: "search", enable: true, isPublic: false },
      { id: "w1", type: "clock", enable: true, isPublic: true },
    ];

    const wrapper = mountModal();
    const singleTabBtn = wrapper.findAll("button").find((b) => b.text().trim() === "单开组件");
    expect(singleTabBtn).toBeTruthy();
    await singleTabBtn!.trigger("click");

    expect(wrapper.find('[data-testid="rss-settings-stub"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="search-settings-stub"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("随机音乐");
    expect(wrapper.text()).toContain("搜索");
    expect(wrapper.text()).toContain("时钟");
  });

  it("matches settings modal styling and manages multi-open widgets", async () => {
    const store = useMainStore();
    store.widgets = [
      { id: "w-iframe", type: "iframe", enable: true, isPublic: true, data: { url: "https://example.com" } },
    ];

    const wrapper = mountModal();
    const overlay = wrapper.find("[data-overlay-class]");
    expect(overlay.attributes("data-overlay-class")).toBe("bg-black/30 backdrop-blur-sm p-3");
    expect(wrapper.find(".bg-white\\/90.backdrop-blur-xl").exists()).toBe(true);

    const multiTabBtn = wrapper.findAll("button").find((b) => b.text().trim() === "多开组件");
    expect(multiTabBtn).toBeTruthy();
    await multiTabBtn!.trigger("click");

    expect(wrapper.text()).toContain("万能窗口");
    expect(wrapper.text()).toContain("高德天气");
    expect(wrapper.text()).toContain("倒计时");
    expect(wrapper.text()).toContain("正计时");

    const addCountdownBtn = wrapper.findAll("button").find((b) => b.text().includes("新增倒计时"));
    expect(addCountdownBtn).toBeTruthy();
    await addCountdownBtn!.trigger("click");
    const createdCountdown = store.widgets.find((w) => w.type === "countdown");
    expect(createdCountdown).toBeTruthy();
    expect(createdCountdown?.w).toBe(1);
    expect(createdCountdown?.h).toBe(1);
    expect(createdCountdown?.colSpan).toBe(1);
    expect(createdCountdown?.rowSpan).toBe(1);
    expect(typeof createdCountdown?.x).toBe("number");
    expect(typeof createdCountdown?.y).toBe("number");
  });

  it("renders system-status properly in single tab, keeps multi-open types out, and lets broken w-1767524251605 be deleted", async () => {
    const store = useMainStore();
    store.widgets = [
      { id: "system-status", type: "system-status", enable: false, isPublic: true },
      { id: "music-1", type: "music", enable: true, isPublic: true },
      {
        id: "w-1767524251605",
        type: "iframe",
        enable: false,
        isPublic: false,
        colSpan: 2,
        rowSpan: 2,
        hideOnMobile: true,
        data: { url: "https://www.baidu.com/", lanUrl: "https://www.baidu.com/", scaled: true },
      },
    ];

    const wrapper = mountModal();

    // 1. Single-open tab: system-status shows localized title, music is shown, + 自定义组件 is NOT in single tab
    const singleTabBtn = wrapper.findAll("button").find((b) => b.text().trim() === "单开组件");
    await singleTabBtn!.trigger("click");
    expect(wrapper.text()).toContain("系统状态");
    expect(wrapper.text()).not.toContain("未知组件 (system-status)");
    expect(wrapper.text()).toContain("道理鱼音乐");
    expect(wrapper.text()).not.toContain("+ 自定义组件");

    // 2. Multi-open tab: shows custom-css section and broken legacy iframe w-1767524251605 with delete button
    const multiTabBtn = wrapper.findAll("button").find((b) => b.text().trim() === "多开组件");
    await multiTabBtn!.trigger("click");
    expect(wrapper.text()).toContain("自定义组件");
    expect(wrapper.text()).toContain("w-1767524251605");

    // Create two multi-open widgets sequentially -> non-overlapping w/h/x/y
    const addIframeBtn = wrapper.findAll("button").find((b) => b.text().includes("新增窗口"));
    await addIframeBtn!.trigger("click");
    const addCountupBtn = wrapper.findAll("button").find((b) => b.text().includes("新增正计时"));
    await addCountupBtn!.trigger("click");

    const newIframe = store.widgets.find((w) => w.type === "iframe" && w.id !== "w-1767524251605");
    const newCountup = store.widgets.find((w) => w.type === "countup");
    expect(newIframe?.w).toBe(2);
    expect(newIframe?.h).toBe(2);
    expect(newCountup?.w).toBe(1);
    expect(newCountup?.h).toBe(1);
    expect(newCountup?.data?.startTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

    // Delete broken legacy iframe w-1767524251605 via modal delete confirmation
    const brokenRow = wrapper
      .findAll("div")
      .find((el) => el.text().includes("ID: w-1767524251605") && el.find("button").exists());
    expect(brokenRow).toBeTruthy();
    const deleteBtn = brokenRow!.findAll("button").find((b) => b.text().trim() === "删除");
    expect(deleteBtn).toBeTruthy();
    await deleteBtn!.trigger("click");

    const confirmBtn = wrapper.findAll("button").find((b) => b.text().trim() === "删除" && b.classes().includes("bg-gray-900"));
    expect(confirmBtn).toBeTruthy();
    await confirmBtn!.trigger("click");
    expect(store.widgets.some((w) => w.id === "w-1767524251605")).toBe(false);
  });
});
