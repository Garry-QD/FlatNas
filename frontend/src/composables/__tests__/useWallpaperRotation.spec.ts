import { mount } from "@vue/test-utils";
import { reactive } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import { wallpaperPaused } from "@/utils/wallpaper";
import { useWallpaperRotation } from "../useWallpaperRotation";

const state = reactive({
  isLogged: true,
  getHeaders: () => ({}),
  fetchWallpaperLists: async () => {},
  appConfig: {
    background: "/original.jpg",
    wallpaperConfig: {
      url: "https://example.com/random",
      enabled: true,
      imagePath: "/original.jpg",
      lastUpdated: 0,
    },
  },
});
vi.mock("@/stores/main", () => ({ useMainStore: () => state }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("three failed automatic updates pause the scheduler, retry after 24 hours and preserve the image", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const proxy = vi.fn().mockResolvedValue({ ok: false, status: 502 });
  vi.stubGlobal("fetch", proxy);
  const wrapper = mount({ setup: useWallpaperRotation, template: "<div />" });
  const hour = 3600000;
  try {
    await vi.advanceTimersByTimeAsync(5000 + 6 * hour);
    expect(proxy).toHaveBeenCalledTimes(3);
    expect(wallpaperPaused.value).toBe(true);
    await vi.advanceTimersByTimeAsync(24 * hour - 1);
    expect(proxy).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(proxy).toHaveBeenCalledTimes(4);
    expect(wallpaperPaused.value).toBe(false);
    expect(state.appConfig.background).toBe("/original.jpg");
    expect(state.appConfig.wallpaperConfig.lastUpdated).toBe(0);
  } finally {
    wrapper.unmount();
  }
});
