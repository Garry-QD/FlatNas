// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { nextTick } from "vue";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import CountUpWidget from "../CountUpWidget.vue";
import { useMainStore } from "@/stores/main";
import { createCanvasWidgetConfig } from "@/utils/widgetRegistry";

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

describe("CountUpWidget", () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
  });

  const mountWithStub = (widget: any) =>
    mount(CountUpWidget, {
      props: { widget },
      global: {
        stubs: {
          OverlayMotion: {
            props: ["show"],
            template: '<div v-if="show"><slot /></div>',
          },
        },
      },
    });

  it("calculates elapsed time cleanly when created from widgetRegistry", async () => {
    const store = useMainStore();
    const w = createCanvasWidgetConfig({ type: "countup", colNum: 4 });
    // Set startTime to 2 hours ago in local YYYY-MM-DDTHH:mm format
    const past = new Date(Date.now() - 2 * 3600 * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    w.data!.startTime = `${past.getFullYear()}-${pad(past.getMonth() + 1)}-${pad(past.getDate())}T${pad(past.getHours())}:${pad(past.getMinutes())}`;
    store.widgets = [w];

    const wrapper = mountWithStub(w);
    await nextTick();
    expect(wrapper.text()).not.toContain("NaN");
    expect(wrapper.text()).toContain("02时");
  });

  it("falls back to legacy startDate field without NaN", async () => {
    const store = useMainStore();
    const past = new Date(Date.now() - 25 * 3600 * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const legacyWidget = {
      id: "cup-legacy",
      type: "countup",
      enable: true,
      isPublic: true,
      w: 1,
      h: 1,
      data: {
        title: "Legacy",
        startDate: `${past.getFullYear()}-${pad(past.getMonth() + 1)}-${pad(past.getDate())}T${pad(past.getHours())}:${pad(past.getMinutes())}`,
      },
    };
    store.widgets = [legacyWidget as any];

    const wrapper = mountWithStub(legacyWidget);
    await nextTick();
    expect(wrapper.text()).not.toContain("NaN");
    expect(wrapper.text()).toContain("1天");
  });
});
