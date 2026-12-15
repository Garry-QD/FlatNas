import { computed, onUnmounted, ref, watch } from "vue";
import { useMainStore } from "@/stores/main";

export type WeatherEffect = "rain" | "snow" | "fog";
export type AmbientStatus = "loading" | "missing" | "unavailable" | { city: string; text: string; egress: boolean };
const HOUR = 60 * 60 * 1000;

export function effectForWeather(text: string): WeatherEffect | null {
  // Only use current observations. Sleet gets a single snow layer.
  if (/雪/.test(text)) return "snow";
  if (/雨/.test(text)) return "rain";
  if (/雾|霧/.test(text)) return "fog";
  return null;
}

export function useAmbientWeather() {
  const store = useMainStore();
  const enabled = computed(() => !!store.appConfig.weatherEffectEnabled);
  const widget = computed(() => {
    if (!enabled.value || store.appConfig.amapKey) return;
    const candidates = store.widgets.filter(w => w.type === "amap-weather");
    return candidates.find(w => !!w.data?.apiKey) ?? candidates[0];
  });
  const status = ref<AmbientStatus>("loading");
  const visible = ref(!document.hidden);
  const effect = computed(() =>
    enabled.value && visible.value && typeof status.value === "object" ? effectForWeather(status.value.text) : null,
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | undefined;
  let due = 0;
  let sourceChanged = false;

  function stop() {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
  }

  function schedule() {
    clearTimeout(timer);
    if (!enabled.value || document.hidden || request) return;
    const remaining = due - Date.now();
    if (remaining > 0) timer = setTimeout(schedule, remaining);
    else void refresh();
  }

  async function refresh() {
    const controller = new AbortController();
    request = controller;
    const timeout = setTimeout(() => controller.abort(), 22000);
    const params = new URLSearchParams({ location: "ip", extensions: "base" });
    if (widget.value) params.set("widgetId", widget.value.id);
    try {
      const response = await fetch("/api/amap/weather?" + params, {
        headers: store.getHeaders(), cache: "no-store", signal: controller.signal,
      });
      const data = await response.json();
      if (request !== controller) return;
      const current = data?.lives?.[0];
      if (data?.info === "AMAP_NOT_CONFIGURED") {
        status.value = "missing";
      } else if (response.ok && data?.status === "1" && typeof current?.weather === "string" && current.weather.trim()) {
        status.value = {
          city: typeof current.city === "string" ? current.city : "",
          text: current.weather.trim(),
          egress: response.headers.get("X-Weather-Location") === "egress",
        };
      } else {
        throw new Error("No current weather");
      }
    } catch {
      if (request !== controller) return;
      status.value = "unavailable";
    } finally {
      clearTimeout(timeout);
      if (request === controller) {
        request = undefined;
        due = Date.now() + HOUR;
        schedule();
      }
    }
  }

  function reset() {
    stop();
    status.value = "loading";
    due = 0;
    sourceChanged = false;
    schedule();
  }
  function resume() {
    visible.value = !document.hidden;
    if (document.hidden) stop();
    else schedule();
  }
  function online() {
    if (status.value === "unavailable") due = 0;
    schedule();
  }

  watch(enabled, reset, { immediate: true });
  // The server reads the saved configuration. Typing into a key field
  // must not issue one request per keystroke or send that key in a URL.
  watch([enabled, () => store.appConfig.amapKey, () => widget.value?.id, () => widget.value?.data?.apiKey], ([active], [previous]) => {
    if (active && previous) sourceChanged = true;
  });
  watch(() => store.dataVersion, () => {
    if (sourceChanged && enabled.value) reset();
  });
  watch(() => store.username, reset);
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("pageshow", resume);
  window.addEventListener("online", online);
  onUnmounted(() => {
    stop();
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("pageshow", resume);
    window.removeEventListener("online", online);
  });

  return { effect, status };
}
