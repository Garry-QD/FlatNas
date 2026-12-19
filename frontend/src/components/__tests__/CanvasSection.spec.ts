// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";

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


import CanvasSection from "../CanvasSection.vue";
import { useMainStore } from "@/stores/main";
import { FREE_CANVAS_GROUP_ID } from "@/utils/gridLayout";

describe("CanvasSection & Cross-Section Store Operations", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("renders both widgets and cards inside the same section grid", () => {
    const store = useMainStore();
    store.widgets = [
      { id: "w-clock", type: "clock", enable: true, isPublic: true, groupId: "g1", x: 0, y: 0, w: 1, h: 1 },
    ];
    store.groups.push({
      id: "g1",
      title: "常用服务",
      items: [{ id: "app-1", title: "NAS", url: "https://nas.local", icon: "", isPublic: true, x: 1, y: 0, w: 0.5, h: 1 }],
    });

    const wrapper = mount(CanvasSection, {
      props: {
        sectionId: "g1",
        title: "常用服务",
        group: store.groups[0],
        widgets: store.widgets,
        cards: store.groups[0]!.items,
        colNum: 4,
        rowHeight: 140,
        gridMargin: [24, 24],
        gridScale: 2,
        deviceKey: "desktop",
        isEditMode: true,
        isHandheld: false,
        effectiveIsLan: false,
        activeResizeKey: null,
        getContainerStatus: () => undefined,
        isItemUpdating: () => false,
        processIcon: (s) => s,
        formatBytes: (b) => `${b}B`,
        ipInfo: { wanIp: "", lanIp: "", location: "", clientIp: "", clientIpSource: "", baiduLatency: "--" },
        formattedLocation: "",
        hasWanIp: false,
        hasLanIp: false,
        displayIp: "",
        copiedToast: "",
        copyToClipboard: vi.fn(),
        fetchIp: vi.fn(),
      },
      global: {
        stubs: {
          CanvasWidgetRenderer: { template: '<div class="widget-stub">{{ widget.id }}</div>', props: ["widget"] },
          IconShape: true,
        },
      },
    });

    const items = wrapper.findAll("[data-grid-key]");
    expect(items).toHaveLength(2);
    expect(wrapper.find(".widget-stub").text()).toContain("w-clock");
    expect(wrapper.find(".card-item").text()).toContain("NAS");
  });

  it("supports moving cards and widgets freely between Free Canvas and named groups", () => {
    const store = useMainStore();
    store.widgets = [
      { id: "w-clock", type: "clock", enable: true, isPublic: true, x: 0, y: 0, w: 1, h: 1 },
    ];
    store.groups.push({
      id: "g1",
      title: "媒体中心",
      items: [{ id: "app-jellyfin", title: "Jellyfin", url: "https://jf.local", icon: "", isPublic: true }],
    });

    // Move card from g1 -> Free Canvas
    store.moveItemToGroup("app-jellyfin", FREE_CANVAS_GROUP_ID, {
      x: 1,
      y: 0,
      w: 0.5,
      h: 1,
      deviceKey: "desktop",
    });

    const canvasGroup = store.groups.find((g) => g.id === FREE_CANVAS_GROUP_ID);
    expect(canvasGroup?.items.map((i) => i.id)).toEqual(["app-jellyfin"]);
    expect(store.groups.find((g) => g.id === "g1")?.items).toHaveLength(0);

    // Move widget from Free Canvas -> g1
    store.moveWidgetToGroup("w-clock", "g1", {
      x: 0,
      y: 0,
      w: 2,
      h: 1,
      deviceKey: "desktop",
    });

    expect(store.widgets[0]?.groupId).toBe("g1");
    expect(store.widgets[0]?.w).toBe(2);
    expect(store.widgets[0]?.layouts?.desktop).toEqual({ x: 0, y: 0, w: 2, h: 1 });
  });

  it("shows clickable public/private toggles only in edit mode for cards, widgets, and named groups", async () => {
    const store = useMainStore();
    store.widgets = [
      { id: "w-clock", type: "clock", enable: true, isPublic: false, groupId: "g1", x: 0, y: 0, w: 1, h: 1 },
    ];
    store.groups.push({
      id: "g1",
      title: "常用服务",
      isPublic: false,
      items: [
        { id: "app-pub", title: "PublicApp", url: "https://a.local", icon: "", isPublic: true, x: 1, y: 0, w: 0.5, h: 1 },
        { id: "app-priv", title: "PrivateApp", url: "https://b.local", icon: "", isPublic: false, x: 1.5, y: 0, w: 0.5, h: 1 },
      ],
    });

    const baseProps = {
      sectionId: "g1",
      title: "常用服务",
      group: store.groups[0],
      widgets: store.widgets,
      cards: store.groups[0]!.items,
      colNum: 4,
      rowHeight: 140,
      gridMargin: [24, 24] as [number, number],
      gridScale: 2,
      deviceKey: "desktop" as const,
      isEditMode: true,
      isHandheld: false,
      effectiveIsLan: false,
      activeResizeKey: null,
      getContainerStatus: () => undefined,
      isItemUpdating: () => false,
      processIcon: (s: string) => s,
      formatBytes: (b: number) => `${b}B`,
      ipInfo: { wanIp: "", lanIp: "", location: "", clientIp: "", clientIpSource: "", baiduLatency: "--" },
      formattedLocation: "",
      hasWanIp: false,
      hasLanIp: false,
      displayIp: "",
      copiedToast: "",
      copyToClipboard: vi.fn(),
      fetchIp: vi.fn(),
    };

    const stubs = {
      CanvasWidgetRenderer: { template: '<div class="widget-stub">{{ widget.id }}</div>', props: ["widget"] },
      IconShape: true,
    };

    const editWrapper = mount(CanvasSection, { props: baseProps, global: { stubs } });

    const groupToggle = editWrapper.find('[data-public-toggle="group"]');
    expect(groupToggle.exists()).toBe(true);
    expect(groupToggle.text()).toBe("不公开");
    await groupToggle.trigger("click");
    expect(editWrapper.emitted("toggle-group-public")).toEqual([["g1"]]);

    const itemToggles = editWrapper.findAll('[data-public-toggle="item"]');
    expect(itemToggles).toHaveLength(3);
    expect(itemToggles.map((b) => b.text())).toEqual(["不公开", "公开", "不公开"]);

    await itemToggles[0]!.trigger("click");
    await itemToggles[1]!.trigger("click");
    expect(editWrapper.emitted("toggle-widget-public")).toEqual([["w-clock"]]);
    expect(editWrapper.emitted("toggle-card-public")).toEqual([["app-pub"]]);

    const viewWrapper = mount(CanvasSection, {
      props: { ...baseProps, isEditMode: false },
      global: { stubs },
    });
    expect(viewWrapper.findAll("[data-public-toggle]")).toHaveLength(0);
    expect(viewWrapper.find("[data-group-sliders]").exists()).toBe(false);
  });

  it("renders live gridGap, cardSize, and iconSize sliders in edit-mode group header", async () => {
    const store = useMainStore();
    store.groups.push({
      id: "g1",
      title: "常用",
      isPublic: true,
      items: [{ id: "app-1", title: "NAS", url: "https://nas.local", icon: "", isPublic: true }],
    });

    const wrapper = mount(CanvasSection, {
      props: {
        sectionId: "g1",
        title: "常用",
        group: store.groups[0],
        widgets: [],
        cards: store.groups[0]!.items,
        colNum: 4,
        rowHeight: 140,
        gridMargin: [24, 24],
        gridScale: 2,
        deviceKey: "desktop",
        isEditMode: true,
        isHandheld: false,
        effectiveIsLan: false,
        activeResizeKey: null,
        getContainerStatus: () => undefined,
        isItemUpdating: () => false,
        processIcon: (s) => s,
        formatBytes: (b) => `${b}B`,
        ipInfo: { wanIp: "", lanIp: "", location: "", clientIp: "", clientIpSource: "", baiduLatency: "--" },
        formattedLocation: "",
        hasWanIp: false,
        hasLanIp: false,
        displayIp: "",
        copiedToast: "",
        copyToClipboard: vi.fn(),
        fetchIp: vi.fn(),
      },
      global: {
        stubs: {
          CanvasWidgetRenderer: true,
          IconShape: true,
        },
      },
    });

    expect(wrapper.find("[data-group-sliders]").exists()).toBe(true);

    const gapSlider = wrapper.find('[data-testid="group-slider-gridGap"]');
    const sizeSlider = wrapper.find('[data-testid="group-slider-cardSize"]');
    const iconSlider = wrapper.find('[data-testid="group-slider-iconSize"]');

    await gapSlider.setValue("12");
    await sizeSlider.setValue("96");
    await iconSlider.setValue("64");

    expect(store.groups[0]?.gridGap).toBe(12);
    expect(store.groups[0]?.cardSize).toBe(96);
    expect(store.groups[0]?.iconSize).toBe(64);

    // Click value badge to directly type and commit numeric value with clamping & Escape cancel
    await wrapper.find('[data-testid="group-slider-value-cardSize"]').trigger("click");
    const cardInput = wrapper.find('[data-testid="group-slider-input-cardSize"]');
    expect(cardInput.exists()).toBe(true);
    await cardInput.setValue("142");
    await cardInput.trigger("keydown.enter");
    expect(store.groups[0]?.cardSize).toBe(142);
    expect(wrapper.find('[data-testid="group-slider-value-cardSize"]').text()).toBe("142px");

    // Out-of-range value is clamped to min/max on blur
    await wrapper.find('[data-testid="group-slider-value-gridGap"]').trigger("click");
    const gapInput = wrapper.find('[data-testid="group-slider-input-gridGap"]');
    await gapInput.setValue("99");
    await gapInput.trigger("blur");
    expect(store.groups[0]?.gridGap).toBe(32);

    // Escape cancels without changing stored value
    await wrapper.find('[data-testid="group-slider-value-iconSize"]').trigger("click");
    const iconInput = wrapper.find('[data-testid="group-slider-input-iconSize"]');
    await iconInput.setValue("30");
    await iconInput.trigger("keydown.escape");
    expect(store.groups[0]?.iconSize).toBe(64);

    const lengthSelector = '[data-testid="group-slider-cardLength"]';
    expect(wrapper.find(lengthSelector).exists()).toBe(false);
    store.updateGroup("g1", { cardLayout: "horizontal" });
    await wrapper.vm.$nextTick();
    const length = wrapper.get(".group-header " + lengthSelector);
    expect((length.element as HTMLInputElement).value).toBe("355");
    (length.element as HTMLInputElement).value = "217";
    await length.trigger("input");
    expect(store.groups[0]?.cardLength).toBeUndefined();
    expect(wrapper.get('[data-testid="group-slider-value-cardLength"]').text()).toBe("217px");
    await length.trigger("change");
    expect(store.groups[0]?.cardLength).toBe(217);
    await wrapper.get('[aria-label="自动调整卡片长度"]').trigger("click");
    expect(store.groups[0]?.cardLength).toBeUndefined();
    expect((length.element as HTMLInputElement).value).toBe("355");
    await wrapper.setProps({ isEditMode: false });
    expect(wrapper.find(lengthSelector).exists()).toBe(false);
  });

  it("scales both width and height proportionally with cardSize, keeps card size constant under gridGap, and auto-wraps columns", async () => {
    localStorage.setItem("flat-nas-token", "test-token");
    const store = useMainStore();
    const cards = Array.from({ length: 12 }, (_, idx) => ({
      id: `app-${idx + 1}`,
      title: `App ${idx + 1}`,
      url: `https://app${idx + 1}.local`,
      icon: "",
      isPublic: true,
    }));
    store.groups.push({
      id: "g1",
      title: "常用",
      isPublic: true,
      items: cards,
    });

    const colNum = 4;
    const gridScale = 2;
    const wrapper = mount(CanvasSection, {
      props: {
        sectionId: "g1",
        title: "常用",
        group: store.groups[0],
        widgets: [],
        cards: store.groups[0]!.items,
        colNum,
        rowHeight: 140,
        gridMargin: [24, 24],
        gridScale,
        deviceKey: "desktop",
        isEditMode: true,
        isHandheld: false,
        effectiveIsLan: false,
        activeResizeKey: null,
        getContainerStatus: () => undefined,
        isItemUpdating: () => false,
        processIcon: (s) => s,
        formatBytes: (b) => `${b}B`,
        ipInfo: { wanIp: "", lanIp: "", location: "", clientIp: "", clientIpSource: "", baiduLatency: "--" },
        formattedLocation: "",
        hasWanIp: false,
        hasLanIp: false,
        displayIp: "",
        copiedToast: "",
        copyToClipboard: vi.fn(),
        fetchIp: vi.fn(),
      },
      global: {
        stubs: {
          CanvasWidgetRenderer: true,
          IconShape: true,
        },
      },
    });

    const getCardMetrics = () => {
      const gridEl = wrapper.find('[data-canvas-grid-el="g1"]');
      const styleWidthMatch = (gridEl.attributes("style") || "").match(/width:\s*(\d+)px/);
      const containerW = styleWidthMatch ? Number(styleWidthMatch[1]) : 1280;
      const { style } = wrapper.get<HTMLElement>(".vgl-layout").element;
      const subCols = Number(style.gridTemplateColumns.match(/repeat\((\d+),/)?.[1]);
      const rowHeight = parseFloat(style.gridAutoRows);
      const marginX = parseFloat(style.columnGap);
      const marginY = parseFloat(style.rowGap);
      const cardW = Math.round((containerW - marginX * (subCols + 1)) / subCols);
      const cardH = Math.round(rowHeight * gridScale + (gridScale - 1) * marginY);
      return { containerW, subCols, marginX, marginY, cardW, cardH };
    };

    const getItemPos = (index: number) => {
      const { style } = wrapper.get<HTMLElement>(`[data-grid-key="card:app-${index}"]`).element;
      return {
        x: Number(style.gridColumnStart) - 1,
        y: Number(style.gridRowStart) - 1,
      };
    };

    const baseline = getCardMetrics();
    expect(baseline).toEqual({
      containerW: 1280,
      subCols: 8,
      marginX: 24,
      marginY: 24,
      cardW: 133,
      cardH: 140,
    });
    expect(getItemPos(8)).toEqual({ x: 7, y: 0 });
    expect(getItemPos(9)).toEqual({ x: 0, y: 2 });

    // Changing only gridGap must keep card width & height unchanged
    await wrapper.find('[data-testid="group-slider-gridGap"]').setValue("12");
    const afterGap12 = getCardMetrics();
    expect(afterGap12.marginX).toBe(12);
    expect(afterGap12.marginY).toBe(12);
    expect(afterGap12.cardW).toBe(baseline.cardW);
    expect(afterGap12.cardH).toBe(baseline.cardH);

    // Enlarging cardSize to 136 must enlarge both width & height AND wrap to 7 columns so containerW <= 1280
    await wrapper.find('[data-testid="group-slider-cardSize"]').setValue("136");
    const afterEnlarge = getCardMetrics();
    expect(afterEnlarge.subCols).toBe(7);
    expect(afterEnlarge.containerW).toBeLessThanOrEqual(1280);
    expect(afterEnlarge.cardW).toBeGreaterThan(baseline.cardW);
    expect(afterEnlarge.cardH).toBeGreaterThan(baseline.cardH);
    expect(getItemPos(7)).toEqual({ x: 6, y: 0 });
    expect(getItemPos(8)).toEqual({ x: 0, y: 2 });

    // Shrinking cardSize to 88 must shrink both width & height AND reflow up to 11 columns per row
    await wrapper.find('[data-testid="group-slider-cardSize"]').setValue("88");
    const afterShrink = getCardMetrics();
    expect(afterShrink.subCols).toBe(11);
    expect(afterShrink.containerW).toBeLessThanOrEqual(1280);
    expect(afterShrink.cardW).toBe(98);
    expect(afterShrink.cardH).toBe(103);
    expect(getItemPos(11)).toEqual({ x: 10, y: 0 });
    expect(getItemPos(12)).toEqual({ x: 0, y: 2 });
  });

  it("compacts guest view purely in memory and restores saved coordinates on login", async () => {
    localStorage.removeItem("flat-nas-token");
    const store = useMainStore();
    store.groups.push({
      id: "g1",
      title: "常用",
      isPublic: true,
      items: [
        { id: "c1", title: "One", url: "https://one.local", icon: "", isPublic: true, x: 1, y: 0, w: 0.5, h: 1 },
        { id: "c2", title: "Two", url: "https://two.local", icon: "", isPublic: true, x: 3, y: 2, w: 0.5, h: 1 },
      ],
    });

    const wrapper = mount(CanvasSection, {
      props: {
        sectionId: "g1",
        title: "常用",
        group: store.groups[0],
        widgets: [],
        cards: store.groups[0]!.items,
        colNum: 4,
        rowHeight: 140,
        gridMargin: [24, 24],
        gridScale: 2,
        deviceKey: "desktop",
        isEditMode: false,
        isHandheld: false,
        effectiveIsLan: false,
        activeResizeKey: null,
        getContainerStatus: () => undefined,
        isItemUpdating: () => false,
        processIcon: (s) => s,
        formatBytes: (b) => `${b}B`,
        ipInfo: { wanIp: "", lanIp: "", location: "", clientIp: "", clientIpSource: "", baiduLatency: "--" },
        formattedLocation: "",
        hasWanIp: false,
        hasLanIp: false,
        displayIp: "",
        copiedToast: "",
        copyToClipboard: vi.fn(),
        fetchIp: vi.fn(),
      },
      global: { stubs: { CanvasWidgetRenderer: true, IconShape: true } },
    });

    const c1El = () => wrapper.get<HTMLElement>('[data-grid-key="card:c1"]').element.style;
    const c2El = () => wrapper.get<HTMLElement>('[data-grid-key="card:c2"]').element.style;
    // Guest mode compacts strictly in view layer: (0,0) and (0.5,0) => column starts 1 and 2
    expect(c1El().gridColumnStart).toBe("1");
    expect(c1El().gridRowStart).toBe("1");
    expect(c2El().gridColumnStart).toBe("2");
    expect(c2El().gridRowStart).toBe("1");
    // Underlying coordinates must be untouched
    expect(store.groups[0]!.items[0]).toMatchObject({ x: 1, y: 0 });
    expect(store.groups[0]!.items[1]).toMatchObject({ x: 3, y: 2 });

    // Simulate login: exact saved positions restore immediately
    store.setToken("logged-token");
    await wrapper.vm.$nextTick();
    expect(c1El().gridColumnStart).toBe("3"); // x=1 => 1 + 1*2 = 3
    expect(c1El().gridRowStart).toBe("1");
    expect(c2El().gridColumnStart).toBe("7"); // x=3 => 1 + 3*2 = 7
    expect(c2El().gridRowStart).toBe("5"); // y=2 => 1 + 2*2 = 5
    localStorage.removeItem("flat-nas-token");
  });

  it("renders mobile horizontal cards in two columns by default", () => {
    const store = useMainStore();
    store.groups.push({
      id: "g-horiz",
      title: "卡片组",
      cardLayout: "horizontal",
      isPublic: true,
      items: [
        { id: "h1", title: "Alpha", url: "https://a.local", icon: "", isPublic: true },
        { id: "h2", title: "Beta", url: "https://b.local", icon: "", isPublic: true },
      ],
    });
    const wrapper = mount(CanvasSection, {
      props: {
        sectionId: "g-horiz",
        title: "卡片组",
        group: store.groups[0],
        widgets: [],
        cards: store.groups[0]!.items,
        colNum: 1,
        rowHeight: 120,
        gridMargin: [12, 12],
        gridScale: 2,
        deviceKey: "mobile",
        isEditMode: false,
        isHandheld: true,
        effectiveIsLan: false,
        activeResizeKey: null,
        getContainerStatus: () => undefined,
        isItemUpdating: () => false,
        processIcon: (s) => s,
        formatBytes: (b) => `${b}B`,
        ipInfo: { wanIp: "", lanIp: "", location: "", clientIp: "", clientIpSource: "", baiduLatency: "--" },
        formattedLocation: "",
        hasWanIp: false,
        hasLanIp: false,
        displayIp: "",
        copiedToast: "",
        copyToClipboard: vi.fn(),
        fetchIp: vi.fn(),
      },
      global: { stubs: { CanvasWidgetRenderer: true, IconShape: true } },
    });

    const layoutStyle = wrapper.get<HTMLElement>(".vgl-layout").element.style;
    expect(layoutStyle.gridTemplateColumns).toBe("repeat(2, minmax(0, 1fr))");
    expect(wrapper.get<HTMLElement>(".vgl-layout").attributes("data-mobile-columns")).toBe("2");
    expect(wrapper.findAll("[data-grid-key]")).toHaveLength(2);
    expect(wrapper.get<HTMLElement>(".card-item").attributes("data-mobile-card")).toBe("horizontal");
  });

  it("projects legacy mobile horizontal cards with saved w=1 into two columns without mutating store", () => {
    const store = useMainStore();
    store.groups.push({
      id: "g-horiz-legacy",
      title: "历史卡片组",
      cardLayout: "horizontal",
      isPublic: true,
      items: [
        { id: "hl1", title: "Legacy1", url: "https://a.local", icon: "", isPublic: true, layouts: { mobile: { x: 0, y: 0, w: 1, h: 1 } } },
        { id: "hl2", title: "Legacy2", url: "https://b.local", icon: "", isPublic: true, layouts: { mobile: { x: 0, y: 1, w: 1, h: 1 } } },
      ],
    });
    const wrapper = mount(CanvasSection, {
      props: {
        sectionId: "g-horiz-legacy",
        title: "历史卡片组",
        group: store.groups[0],
        widgets: [],
        cards: store.groups[0]!.items,
        colNum: 1,
        rowHeight: 120,
        gridMargin: [12, 12],
        gridScale: 2,
        deviceKey: "mobile",
        isEditMode: false,
        isHandheld: true,
        effectiveIsLan: false,
        activeResizeKey: null,
        getContainerStatus: () => undefined,
        isItemUpdating: () => false,
        processIcon: (s) => s,
        formatBytes: (b) => `${b}B`,
        ipInfo: { wanIp: "", lanIp: "", location: "", clientIp: "", clientIpSource: "", baiduLatency: "--" },
        formattedLocation: "",
        hasWanIp: false,
        hasLanIp: false,
        displayIp: "",
        copiedToast: "",
        copyToClipboard: vi.fn(),
        fetchIp: vi.fn(),
      },
      global: { stubs: { CanvasWidgetRenderer: true, IconShape: true } },
    });

    const layoutStyle = wrapper.get<HTMLElement>(".vgl-layout").element.style;
    expect(layoutStyle.gridTemplateColumns).toBe("repeat(2, minmax(0, 1fr))");
    expect(wrapper.get<HTMLElement>(".vgl-layout").attributes("data-mobile-columns")).toBe("2");
    // Persisted mobile layouts remain untouched
    expect(store.groups[0]!.items[0]!.layouts?.mobile).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(store.groups[0]!.items[1]!.layouts?.mobile).toEqual({ x: 0, y: 1, w: 1, h: 1 });
  });

  it("supports mobile vertical/horizontal column selection, holistic horizontal scaling, live icon resizing, and desktop isolation", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    try {
      const store = useMainStore();
      store.setToken("test-token");
      store.groups.push({
        id: "g-mobile-flex",
        title: "移动分组",
        cardLayout: "vertical",
        isPublic: true,
        items: [
          { id: "m1", title: "One", url: "https://1.local", icon: "", isPublic: true },
          { id: "m2", title: "Two", url: "https://2.local", icon: "", isPublic: true },
          { id: "m3", title: "Three", url: "https://3.local", icon: "", isPublic: true },
          { id: "m4", title: "Four", url: "https://4.local", icon: "", isPublic: true },
        ],
      });

      const baseProps = {
        sectionId: "g-mobile-flex",
        title: "移动分组",
        group: store.groups[0],
        widgets: [],
        cards: store.groups[0]!.items,
        colNum: 1,
        rowHeight: 120,
        gridMargin: [12, 12] as [number, number],
        gridScale: 2,
        deviceKey: "mobile" as const,
        isEditMode: true,
        isHandheld: true,
        effectiveIsLan: false,
        activeResizeKey: null,
        getContainerStatus: () => undefined,
        isItemUpdating: () => false,
        processIcon: (s: string) => s,
        formatBytes: (b: number) => `${b}B`,
        ipInfo: { wanIp: "", lanIp: "", location: "", clientIp: "", clientIpSource: "", baiduLatency: "--" },
        formattedLocation: "",
        hasWanIp: false,
        hasLanIp: false,
        displayIp: "",
        copiedToast: "",
        copyToClipboard: vi.fn(),
        fetchIp: vi.fn(),
      };
      const stubs = { CanvasWidgetRenderer: true, IconShape: true };

      const wrapper = mount(CanvasSection, { props: baseProps, global: { stubs } });
      // Auto vertical columns on 390px phone => 4 cols
      expect(wrapper.get<HTMLElement>(".vgl-layout").element.style.gridTemplateColumns).toBe("repeat(4, minmax(0, 1fr))");

      // Expand mobile layout tools
      await wrapper.get('button[aria-expanded="false"]').trigger("click");
      // Desktop-only cardLength slider must not appear
      expect(wrapper.find('[data-testid="group-slider-cardLength"]').exists()).toBe(false);
      // Vertical mode size slider label is 卡片高度
      expect(wrapper.get('[data-testid="group-slider-mobileCardSize"]').attributes("aria-label")).toBe("卡片高度");

      // Switch to 3 columns then 5 columns
      await wrapper.get('[data-testid="mobile-cols-3"]').trigger("click");
      expect(wrapper.get<HTMLElement>(".vgl-layout").element.style.gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
      await wrapper.get('[data-testid="mobile-cols-5"]').trigger("click");
      expect(wrapper.get<HTMLElement>(".vgl-layout").element.style.gridTemplateColumns).toBe("repeat(5, minmax(0, 1fr))");

      // Drag mobile icon size slider in vertical mode => updates --icon-size directly
      await wrapper.get('[data-testid="group-slider-mobileIconSize"]').setValue("64");
      expect(wrapper.get<HTMLElement>(".card-item").element.style.getPropertyValue("--icon-size")).toBe("64px");

      // Switch to horizontal mode => clamps 5 cols to 3, auto button resets to 2 cols
      await wrapper.get('[data-testid="mobile-layout-horizontal"]').trigger("click");
      expect(wrapper.get<HTMLElement>(".vgl-layout").element.style.gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
      await wrapper.get('[data-testid="mobile-cols-0"]').trigger("click");
      expect(wrapper.get<HTMLElement>(".vgl-layout").element.style.gridTemplateColumns).toBe("repeat(2, minmax(0, 1fr))");
      // Horizontal mode size slider label is 卡片大小 and scales holistically beyond 80px
      expect(wrapper.get('[data-testid="group-slider-mobileCardSize"]').attributes("aria-label")).toBe("卡片大小");
      await wrapper.get('[data-testid="group-slider-mobileCardSize"]').setValue("108");
      expect(wrapper.get<HTMLElement>(".vgl-layout").element.style.gridAutoRows).toBe("108px");
      const cardStyle = wrapper.get<HTMLElement>(".card-item").element.style;
      expect(cardStyle.getPropertyValue("--m-pad-x")).toBe("15px");
      expect(cardStyle.getPropertyValue("--m-title-size")).toBe("19px");

      // Horizontal icon size slider responds smoothly beyond old 36px freeze
      await wrapper.get('[data-testid="group-slider-mobileIconSize"]').setValue("72");
      expect(wrapper.get<HTMLElement>(".card-item").element.style.getPropertyValue("--icon-size")).toBe("72px");

      // Strict desktop isolation: desktop grid must ignore mobileColumns/mobileCardSize/mobileIconSize
      const desktopWrapper = mount(CanvasSection, {
        props: { ...baseProps, deviceKey: "desktop", colNum: 4, isHandheld: false, rowHeight: 140 },
        global: { stubs },
      });
      expect(desktopWrapper.get<HTMLElement>(".vgl-layout").attributes("data-mobile-columns")).toBeUndefined();
      expect(desktopWrapper.get<HTMLElement>(".card-item").attributes("data-mobile-card")).toBeUndefined();
    } finally {
      Object.defineProperty(window, "innerWidth", { value: originalWidth, configurable: true });
      localStorage.removeItem("flat-nas-token");
    }
  });

  it("shows multi-open widget alias badges only in edit mode and supports inline editing", async () => {
    const store = useMainStore();
    store.setToken("test-token");
    store.widgets = [
      { id: "w-1", type: "iframe", enable: true, isPublic: true, x: 0, y: 0, w: 2, h: 2 },
      { id: "w-2", type: "iframe", alias: "监控", enable: true, isPublic: true, x: 2, y: 0, w: 2, h: 2 },
    ];
    const baseProps = {
      sectionId: FREE_CANVAS_GROUP_ID,
      title: "自由画布",
      isFreeCanvas: true,
      widgets: store.widgets,
      cards: [],
      colNum: 4,
      rowHeight: 140,
      gridMargin: [24, 24] as [number, number],
      gridScale: 2,
      deviceKey: "desktop" as const,
      isEditMode: false,
      isHandheld: false,
      effectiveIsLan: false,
      activeResizeKey: null,
      getContainerStatus: () => undefined,
      isItemUpdating: () => false,
      processIcon: (s: string) => s,
      formatBytes: (b: number) => `${b}B`,
      ipInfo: { wanIp: "", lanIp: "", location: "", clientIp: "", clientIpSource: "", baiduLatency: "--" },
      formattedLocation: "",
      hasWanIp: false,
      hasLanIp: false,
      displayIp: "",
      copiedToast: "",
      copyToClipboard: vi.fn(),
      fetchIp: vi.fn(),
    };
    const stubs = { CanvasWidgetRenderer: true, IconShape: true };

    const viewWrapper = mount(CanvasSection, { props: baseProps, global: { stubs } });
    expect(viewWrapper.findAll("[data-widget-alias-badge]")).toHaveLength(0);

    const editWrapper = mount(CanvasSection, { props: { ...baseProps, isEditMode: true }, global: { stubs } });
    const badges = editWrapper.findAll("[data-widget-alias-badge]");
    expect(badges.map((b) => b.text())).toEqual(["#1", "监控"]);

    await badges[0]!.trigger("click");
    const input = editWrapper.get("[data-widget-alias-editor] input");
    await input.setValue("路由器");
    await input.trigger("keydown.enter");
    expect(store.widgets[0]?.alias).toBe("路由器");
    localStorage.removeItem("flat-nas-token");
  });
});
