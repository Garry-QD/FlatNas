import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { defineComponent } from "vue";
import { mount } from "@vue/test-utils";
import { useResumeRefresh } from "../useResumeRefresh";

describe("useResumeRefresh", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T10:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const mountWithHook = (onVisible: () => void, onOnline: () => void, minResumeIntervalMs = 800) => {
    const Comp = defineComponent({
      setup() {
        useResumeRefresh({ onVisible, onOnline, minResumeIntervalMs });
        return () => null;
      },
    });
    return mount(Comp);
  };

  it("ignores initial non-persisted pageshow and refreshes only on bfcache persisted pageshow", () => {
    const onVisible = vi.fn();
    const onOnline = vi.fn();
    const wrapper = mountWithHook(onVisible, onOnline);

    // Initial load pageshow (persisted = false) must NOT trigger duplicate refresh
    const nonPersisted = new Event("pageshow") as PageTransitionEvent;
    Object.defineProperty(nonPersisted, "persisted", { value: false });
    window.dispatchEvent(nonPersisted);
    expect(onVisible).not.toHaveBeenCalled();

    // Advance clock past debounce window -> bfcache restore (persisted = true) triggers refresh
    vi.advanceTimersByTime(1000);
    const persisted = new Event("pageshow") as PageTransitionEvent;
    Object.defineProperty(persisted, "persisted", { value: true });
    window.dispatchEvent(persisted);
    expect(onVisible).toHaveBeenCalledTimes(1);

    // Rapid follow-up visibilitychange within cooldown window is debounced
    document.dispatchEvent(new Event("visibilitychange"));
    expect(onVisible).toHaveBeenCalledTimes(1);

    // After cooldown expires, visibilitychange fires again
    vi.advanceTimersByTime(900);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(onVisible).toHaveBeenCalledTimes(2);

    wrapper.unmount();
  });

  it("debounces rapid online bursts", () => {
    const onVisible = vi.fn();
    const onOnline = vi.fn();
    const wrapper = mountWithHook(onVisible, onOnline);

    vi.advanceTimersByTime(1000);
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
    expect(onOnline).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(900);
    window.dispatchEvent(new Event("online"));
    expect(onOnline).toHaveBeenCalledTimes(2);

    wrapper.unmount();
  });
});
