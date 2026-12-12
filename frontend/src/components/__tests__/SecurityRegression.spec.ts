// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import IconShape from "../IconShape.vue";
import CustomCssWidget from "../CustomCssWidget.vue";
import { useAuthStore } from "@/stores/auth";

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

describe("Frontend XSS security regressions (SEC-4, SEC-5)", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("sanitizes inline SVG icons in IconShape to strip script tags and event handlers (SEC-4)", () => {
    const maliciousSvg =
      '<svg viewBox="0 0 24 24" onload="window.__xssSvg=1"><script>window.__xssSvg2=1</script><circle cx="12" cy="12" r="8" onclick="alert(1)" /></svg>';
    const wrapper = mount(IconShape, {
      props: {
        shape: "square",
        icon: maliciousSvg,
      },
    });

    const html = wrapper.html();
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onload=");
    expect(html).not.toContain("onclick=");
    expect(html).toContain("<circle");
  });

  it("sanitizes CustomCssWidget HTML and blocks widget JS execution in guest mode (SEC-5)", () => {
    const auth = useAuthStore();
    auth.token = "";
    auth.username = "";

    const win = window as unknown as { __guestJsRan?: boolean };
    delete win.__guestJsRan;

    const wrapper = mount(CustomCssWidget, {
      props: {
        widget: {
          id: "w-css-guest",
          type: "custom-css",
          enable: true,
          isPublic: true,
          data: {
            title: "Demo",
            html: '<div class="safe">Hello</div><img src="x" onerror="window.__guestHtmlXss=1" /><script>window.__guestScript=1</script>',
            css: ".safe { color: red; }",
            js: "window.__guestJsRan = true;",
          },
        },
      },
    });

    const html = wrapper.find(".custom-content").html();
    expect(html).toContain("Hello");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror=");
    expect(document.querySelectorAll(".widget-js-w-css-guest").length).toBe(0);
    expect(win.__guestJsRan).toBeUndefined();
  });
});
