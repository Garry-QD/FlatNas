import { onMounted, onUnmounted } from "vue";

type UseResumeRefreshOptions = {
  onVisible?: () => void;
  onHidden?: () => void;
  onOnline?: () => void;
  enabled?: () => boolean;
  minResumeIntervalMs?: number;
};

export function useResumeRefresh(options: UseResumeRefreshOptions) {
  const canRun = () => (options.enabled ? options.enabled() : true);
  const minInterval = options.minResumeIntervalMs ?? 800;
  let lastVisibleAt = 0;
  let lastOnlineAt = 0;

  const triggerVisible = () => {
    const now = Date.now();
    if (now - lastVisibleAt < minInterval) return;
    lastVisibleAt = now;
    options.onVisible?.();
  };

  const handleVisibilityChange = () => {
    if (!canRun()) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      options.onHidden?.();
      return;
    }
    triggerVisible();
  };

  const handlePageShow = (event: PageTransitionEvent) => {
    if (!canRun()) return;
    // Only refresh on bfcache restoration; skip initial page load to avoid duplicate requests.
    if (!event.persisted) return;
    triggerVisible();
  };

  const handleOnline = () => {
    if (!canRun()) return;
    const now = Date.now();
    if (now - lastOnlineAt < minInterval) return;
    lastOnlineAt = now;
    options.onOnline?.();
  };

  onMounted(() => {
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pageshow", handlePageShow);
      window.addEventListener("online", handleOnline);
    }
  });

  onUnmounted(() => {
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener("online", handleOnline);
    }
  });
}
