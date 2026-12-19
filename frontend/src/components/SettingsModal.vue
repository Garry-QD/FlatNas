<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { AmbientStatus } from "@/composables/useAmbientWeather";
import { useMainStore } from "../stores/main";
import { useI18nStore, type SupportedLocale } from "@/stores/i18n";
import type { WidgetConfig, NavGroup, NavItem } from "@/types";
import SettingsShell from "./SettingsShell.vue";
import WallpaperLibrary from "./WallpaperLibrary.vue";
import PasswordConfirmModal from "./PasswordConfirmModal.vue";
import DockerManageModal from "./DockerManageModal.vue";
import SystemStatusWidget from "./SystemStatusWidget.vue";
import PortScanSettings from "./PortScanSettings.vue";
import ScriptManager from "./ScriptManager.vue";
import OverlayMotion from "@/components/base/OverlayMotion.vue";
import { toApiUrl, toAppUrl } from "@/utils/runtimeUrls";
import { normalizeIncomingWidgets } from "@/utils/widgetUtils";
import { stripForceNetworkMode } from "@/utils/storeHelpers";

const { t } = useI18n();
const props = defineProps<{ show: boolean; weatherStatus?: AmbientStatus }>();
const weatherLabel = computed(() => {
  const status = props.weatherStatus;
  if (!status) return "";
  if (typeof status === "string") return t("settings.ambient." + status);
  return [status.egress && t("settings.ambient.egress"), status.city, status.text].filter(Boolean).join(" · ");
});
const emit = defineEmits(["update:show"]);
const store = useMainStore();
const i18nStore = useI18nStore();

const LOCALE_LABELS: Record<SupportedLocale, string> = {
  "zh-CN": "简体中文",
  "en-US": "English",
  "ja-JP": "日本語",
  "de-DE": "Deutsch",
  "zh-TW": "繁體中文",
  "fr-FR": "Français",
  "es-ES": "Español",
};

const LOCALE_FLAGS: Record<SupportedLocale, string> = {
  "zh-CN": "🇨🇳",
  "en-US": "🇺🇸",
  "ja-JP": "🇯🇵",
  "de-DE": "🇩🇪",
  "zh-TW": "🇹🇼",
  "fr-FR": "🇫🇷",
  "es-ES": "🇪🇸",
};

const isImporting = ref(false);
// Do not send an imported server snapshot back as a local edit.
watch(
  [() => store.widgets, () => store.appConfig],
  () => {
    if (props.show && !isImporting.value) {
      store.saveData();
    }
  },
  { deep: true }
);

const handleEscapeKey = (e: KeyboardEvent) => {
  if (e.key === "Escape" && props.show) {
    if (showWallpaperLibrary.value) {
      showWallpaperLibrary.value = false;
      e.stopPropagation();
      return;
    }
    if (showPasswordConfirm.value || showDeleteWidgetConfirm.value ||
        showMultiUserWarning.value || showRenameModal.value || isImporting.value) return;
    if (showDockerManageModal.value) {
      showDockerManageModal.value = false;
      e.stopPropagation();
      return;
    }
    e.stopPropagation();
    emit("update:show", false);
  }
};

onMounted(() => {
  store.lockServerSync();
  document.addEventListener("keydown", handleEscapeKey);
});
onUnmounted(() => {
  store.unlockServerSync();
  document.removeEventListener("keydown", handleEscapeKey);
  onMouseUp();
});

const DEFAULT_LATENCY_THRESHOLD_MS = 200;
const latencyThresholdDraft = ref("");
const latencyThresholdTouched = ref(false);
const latencyThresholdAppliedToast = ref("");
let latencyThresholdToastTimer: number | null = null;
const latencyThresholdValidation = computed(() => {
  const raw = latencyThresholdDraft.value.trim();
  if (!raw) return { ok: false, value: null as number | null, error: t('settings.validation.latencyInput') };
  if (!/^\d+$/.test(raw)) return { ok: false, value: null as number | null, error: t('settings.validation.positiveInteger') };
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return { ok: false, value: null as number | null, error: t('settings.validation.invalidValue') };
  if (n < 20 || n > 30000) return { ok: false, value: n, error: t('settings.validation.latencyRange') };
  return { ok: true, value: n, error: "" };
});
const whitelistLatencyEnabled = computed(() => {
  return store.appConfig.whitelistLatencyMode === true;
});
const toggleWhitelistLatency = () => {
  store.appConfig.whitelistLatencyMode = !store.appConfig.whitelistLatencyMode;
  store.markDirty();
};
const syncLatencyThresholdDraft = () => {
  const v = store.appConfig.latencyThresholdMs ?? DEFAULT_LATENCY_THRESHOLD_MS;
  latencyThresholdDraft.value = String(v);
  latencyThresholdTouched.value = false;
};
watch(
  () => store.forceNetworkMode,
  (mode) => {
    if (mode === "latency") syncLatencyThresholdDraft();
  },
  { immediate: true },
);
watch(
  () => store.appConfig.latencyThresholdMs,
  () => {
    if (!latencyThresholdTouched.value) syncLatencyThresholdDraft();
  },
);
const onLatencyThresholdInput = (e: Event) => {
  latencyThresholdTouched.value = true;
  const raw = (e.target as HTMLInputElement).value ?? "";
  const digits = raw.replace(/[^\d]/g, "");
  latencyThresholdDraft.value = digits;
};
const applyLatencyThreshold = async () => {
  const v = latencyThresholdValidation.value;
  if (!v.ok || typeof v.value !== "number") return;
  store.appConfig.latencyThresholdMs = v.value;
  latencyThresholdTouched.value = false;
  store.markDirty();
  latencyThresholdAppliedToast.value = `${t('settings.messages.saved')}：${v.value} ms`;
  if (latencyThresholdToastTimer) window.clearTimeout(latencyThresholdToastTimer);
  latencyThresholdToastTimer = window.setTimeout(() => {
    latencyThresholdAppliedToast.value = "";
    latencyThresholdToastTimer = null;
  }, 1200);
};
const onLatencyThresholdBlur = async () => {
  if (!latencyThresholdTouched.value) return;
  const v = latencyThresholdValidation.value;
  if (!v.ok || typeof v.value !== "number") {
    syncLatencyThresholdDraft();
    return;
  }
  await applyLatencyThreshold();
};
const resetLatencyThreshold = async () => {
  store.appConfig.latencyThresholdMs = DEFAULT_LATENCY_THRESHOLD_MS;
  syncLatencyThresholdDraft();
  store.markDirty();
  latencyThresholdAppliedToast.value = `${t('settings.messages.reset')}：${DEFAULT_LATENCY_THRESHOLD_MS} ms`;
  if (latencyThresholdToastTimer) window.clearTimeout(latencyThresholdToastTimer);
  latencyThresholdToastTimer = window.setTimeout(() => {
    latencyThresholdAppliedToast.value = "";
    latencyThresholdToastTimer = null;
  }, 1200);
};

const showWallpaperLibrary = ref(false);
const currentHour = ref(new Date().getHours());
let daylightTimer: number | null = null;
const updateHour = () => {
  currentHour.value = new Date().getHours();
};
const isNightTime = computed(() => currentHour.value >= 18 || currentHour.value < 6);
const isNightDaylightMode = computed(
  () => store.appConfig.daylightModeEnabled && isNightTime.value,
);
const daylightMaskPercent = computed({
  get: () => Math.round((store.appConfig.daylightMask ?? 0.5) * 100),
  set: (val: number) => {
    const v = Number.isFinite(val) ? val : 50;
    const clamped = Math.min(100, Math.max(0, v));
    store.appConfig.daylightMask = clamped / 100;
    store.markDirty();
  },
});
const cardBorderHoverPreview = computed(() =>
  store.appConfig.cardBorderColor && store.appConfig.cardBorderColor !== "transparent"
    ? store.appConfig.cardBorderColor
    : store.appConfig.background || store.appConfig.solidBackgroundColor
      ? "rgba(255, 255, 255, 0.35)"
      : "rgba(15, 23, 42, 0.12)",
);
const styleVariableRows = computed(() => [
  {
    name: "--group-title-color",
    desc: "分组标题文字颜色",
    value: store.appConfig.groupTitleColor || "#ffffff",
  },
  {
    name: "--card-bg-color",
    desc: "卡片背景颜色",
    value: store.appConfig.cardBgColor || "transparent",
  },
  {
    name: "--card-border-color",
    desc: "卡片边框颜色",
    value: store.appConfig.cardBorderColor || "transparent",
  },
  {
    name: "--card-border-hover-color",
    desc: "卡片边框悬停颜色",
    value: cardBorderHoverPreview.value,
  },
  {
    name: "--card-title-color",
    desc: "卡片标题文字颜色",
    value: store.appConfig.cardTitleColor || "#111827",
  },
]);
const styleVariableStatus = {
  contrast: "待校验",
  visual: "未配置",
};
const solidBackgroundColorProxy = computed({
  get: () => store.appConfig.solidBackgroundColor || "#f3f4f6",
  set: (val: string) => {
    store.appConfig.solidBackgroundColor = val;
    store.markDirty();
  },
});

const setSolidColorAsWallpaper = () => {
  const color = store.appConfig.solidBackgroundColor || "#f3f4f6";
  if (!color) return;

  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const dataUrl = canvas.toDataURL("image/png");
    store.appConfig.background = dataUrl;
    store.appConfig.solidBackgroundColor = "";
    store.markDirty();
  }
};

const handleWallpaperSelect = (payload: { url: string; type: string } | string) => {
  const url = typeof payload === "string" ? payload : payload.url;
  const type = typeof payload === "string" ? "pc" : payload.type;

  if (type === "mobile") {
    store.appConfig.mobileBackground = url;
  } else {
    store.appConfig.background = url;
  }
  store.markDirty();
};

const activeTab = ref("style");

const footerFields = [
  { key: "footerHeight", label: "footerHeight", placeholder: "0" },
  { key: "footerWidth", label: "footerContentWidth", placeholder: "1280" },
  { key: "footerMarginBottom", label: "footerMarginBottom", placeholder: "0" },
  { key: "footerFontSize", label: "footerFontSize", placeholder: "12" },
] as const;
const dockerPresets = [
  { label: "", value: "" },
  { label: "Linux Sock", value: "unix:///var/run/docker.sock" },
  { label: "Win Pipe", value: "npipe:////./pipe/docker_engine" },
];

const dockerWidget = computed(() => store.widgets.find((w) => w.type === "docker"));
const systemStatusWidget = computed(() => store.widgets.find((w) => w.type === "system-status"));
const musicWidget = computed(() => store.widgets.find((w) => w.type === "music"));



// Ensure Docker Widget Exists
onMounted(async () => {
  if (import.meta.env.MODE === "test") return;

  // 移除强制恢复逻辑，避免覆盖用户配置
  // const hasDocker = store.widgets.some((w) => w.type === "docker");
  // if (!hasDocker) { ... }
  updateHour();
  if (daylightTimer) window.clearInterval(daylightTimer);
  daylightTimer = window.setInterval(updateHour, 60 * 1000);
});

onUnmounted(() => {
  if (daylightTimer) window.clearInterval(daylightTimer);
  daylightTimer = null;
});

const testWeatherResult = ref<{ success: boolean; message: string } | null>(null);
const isTestingWeather = ref(false);

const testMusicAuthResult = ref<{ success: boolean; message: string } | null>(null);
const isTestingMusicAuth = ref(false);

const selectedMusicSize = ref({ cols: 1, rows: 1 });

watch(
  () => [musicWidget.value?.colSpan, musicWidget.value?.rowSpan],
  ([cols, rows]) => {
    if (cols && rows) {
      selectedMusicSize.value = { cols: Number(cols), rows: Number(rows) };
    }
  },
  { immediate: true },
);

const setMusicSize = (cols: number, rows: number) => {
  const index = store.widgets.findIndex((w) => w.type === "music");
  if (index !== -1) {
    const oldWidget = store.widgets[index];
    if (!oldWidget) return;

    const newLayouts = oldWidget.layouts ? JSON.parse(JSON.stringify(oldWidget.layouts)) : {};

    // Update desktop layout if it exists to ensure GridPanel picks up the change
    if (newLayouts.desktop) {
      newLayouts.desktop.w = cols;
      newLayouts.desktop.h = rows;
    }

    store.widgets[index] = {
      ...oldWidget,
      id: oldWidget.id || "",
      type: oldWidget.type || "music",
      enable: oldWidget.enable ?? true,
      colSpan: cols,
      rowSpan: rows,
      w: cols,
      h: rows,
      layouts: newLayouts,
    };
    store.widgets = [...store.widgets]; // Force reactivity for GridPanel watcher
    store.markDirty();
  }
};

const getApiBase = (url?: string) => {
  let base = url || "/api";
  base = base.replace(/\/$/, "");
  if (!/\/api(\/v\d+)?$/.test(base)) base += "/api";
  return base;
};

const testMusicAuth = async () => {
  if (!musicWidget.value) return;

  const username = musicWidget.value.data.username;
  const password = musicWidget.value.data.password;

  if (!username || !password) {
    testMusicAuthResult.value = { success: false, message: t('settings.validation.enterUsernamePassword') };
    return;
  }

  isTestingMusicAuth.value = true;
  testMusicAuthResult.value = null;

  try {
    const apiBase = getApiBase(musicWidget.value.data.apiUrl);
    const res = await fetch(`${apiBase}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: username, password }),
    });

    if (res.ok) {
      const data = await res.json();
      if (data.token) {
        musicWidget.value.data.token = data.token;

        // Fetch User Profile
        try {
          const profileRes = await fetch(`${apiBase}/auth/profile`, {
            headers: { Authorization: `Bearer ${data.token}` },
          });
          if (profileRes.ok) {
            const profile = await profileRes.json();
            musicWidget.value.data.userProfile = profile;
          }
        } catch (e) {
          console.error("Failed to fetch profile", e);
        }

        store.markDirty();
        testMusicAuthResult.value = { success: true, message: t('settings.messages.musicAuth.success') };
      } else {
        testMusicAuthResult.value = { success: false, message: t('settings.messages.musicAuth.noToken') };
      }
    } else {
      const errText = await res.text();
      testMusicAuthResult.value = {
        success: false,
        message: `${t('settings.messages.loginFailed')} (${res.status}): ${errText}`,
      };
    }
  } catch (e: unknown) {
    console.error("Auth test error:", e);
    testMusicAuthResult.value = { success: false, message: `${t('settings.messages.requestError')}: ${(e as Error).message}` };
  } finally {
    isTestingMusicAuth.value = false;
  }
};

const isUpdatingProfile = ref(false);
const showRenameModal = ref(false);
const newDisplayName = ref("");

const openRenameModal = () => {
  if (!musicWidget.value || !musicWidget.value.data?.token) return;
  newDisplayName.value =
    musicWidget.value.data.userProfile?.displayName || musicWidget.value.data.username || "";
  showRenameModal.value = true;
};

const updateDisplayName = async () => {
  if (!musicWidget.value || !musicWidget.value.data?.token) return;
  const nextName = newDisplayName.value.trim();
  if (!nextName) return;

  isUpdatingProfile.value = true;
  try {
    const apiBase = getApiBase(musicWidget.value.data.apiUrl);
    const res = await fetch(`${apiBase}/auth/myprofile`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${musicWidget.value.data.token}`,
      },
      body: JSON.stringify({ displayName: nextName }),
    });

    if (res.ok) {
      const updated = await res.json();
      // Update local profile
      if (!musicWidget.value.data.userProfile) musicWidget.value.data.userProfile = updated;
      musicWidget.value.data.userProfile.displayName = updated.displayName || nextName;
      store.markDirty();
      // alert("昵称修改成功");
      showRenameModal.value = false;
    } else {
      alert(`${t('settings.messages.nicknameFailed')}: ` + (await res.text()));
    }
  } catch (e: unknown) {
    alert(`${t('settings.messages.requestError')}: ` + (e as Error).message);
  } finally {
    isUpdatingProfile.value = false;
  }
};

const getMusicAvatarUrl = (path?: string) => {
  if (!path) return "";
  if (path.startsWith("http")) return path;
  const apiBase = getApiBase(musicWidget.value?.data?.apiUrl);
  // If it's a relative path like /static/..., prepend API base
  const url = path.startsWith("/") ? `${apiBase}${path}` : `${apiBase}/${path}`;
  return store.getAssetUrl(url);
};

const testWeatherConnection = async (sourceOverride?: string) => {
  isTestingWeather.value = true;
  testWeatherResult.value = null;

  const source = sourceOverride || store.appConfig.weatherSource || "uapi";
  // Use "Shanghai" as a safe default for testing connectivity
  const city = "Shanghai";
  
  let url = "";
  if (source === "qweather") {
    const projectId = store.appConfig.qweatherProjectId || "";
    const keyId = store.appConfig.qweatherKeyId || "";
    const privateKey = store.appConfig.qweatherPrivateKey || "";
    url = `/api/weather?city=${encodeURIComponent(city)}&source=qweather&projectId=${encodeURIComponent(projectId)}&keyId=${encodeURIComponent(keyId)}&privateKey=${encodeURIComponent(privateKey)}`;
  } else if (source === "amap") {
    const key = store.appConfig.amapKey || "";
    url = `/api/weather?city=${encodeURIComponent(city)}&source=amap&key=${encodeURIComponent(key)}`;
  } else {
    // Default / UAPI (OpenMeteo)
    url = `/api/weather?city=${encodeURIComponent(city)}&source=uapi`;
  }

  try {
    const res = await fetch(url);
    const j = await res.json();
    if (res.ok && j.success && j.data) {
      testWeatherResult.value = {
        success: true,
        message: `${t('settings.messages.weatherSuccess')} ${j.data.city} ${t('settings.messages.weather')}: ${j.data.text} ${j.data.temp}°C`,
      };
    } else {
      testWeatherResult.value = {
        success: false,
        message: `${t('settings.messages.weatherFailed')}: ${j.error || t('settings.messages.weatherUnknown')}`,
      };
    }
  } catch (e) {
    testWeatherResult.value = {
      success: false,
      message: `${t('settings.messages.weatherError')}: ${(e as Error).message || String(e)}`,
    };
  } finally {
    isTestingWeather.value = false;
  }
};

const passwordInput = ref("");
const newPasswordInput = ref("");
const hasAdminAccess = computed(
  () => store.isLogged && (store.systemConfig.authMode === "single" || store.username === "admin"),
);
const canManageUsers = computed(() => hasAdminAccess.value && store.systemConfig.authMode === "multi");
const isDockerSystemEnabled = computed(() => Boolean(store.systemConfig.enableDocker));
const isUpdatingDockerSystem = ref(false);

const toggleDockerSystemEnabled = async (checked: boolean) => {
  if (isUpdatingDockerSystem.value) return;
  const current = Boolean(store.systemConfig.enableDocker);
  if (current === checked) return;

  isUpdatingDockerSystem.value = true;
  try {
    const success = await store.updateSystemConfig({ enableDocker: checked });
    if (!success) {
      alert(t('settings.messages.dockerSwitchFailed'));
    }
  } finally {
    isUpdatingDockerSystem.value = false;
  }
};

const ensureDockerConfigRecord = (): WidgetConfig => {
  let w = store.widgets.find((item) => item.type === "docker" || item.id === "docker");
  if (!w) {
    w = {
      id: "docker",
      type: "docker",
      enable: false,
      isPublic: true,
      colSpan: 1,
      rowSpan: 2,
      data: { useMock: false },
    };
    store.widgets.push(w);
  }
  if (!w.data) w.data = {};
  return w;
};

const setDockerOption = (key: "autoUpdate" | "autoUpdateKeepImages" | "autoUpdateMinFreeGB" | "lanHost", value: boolean | number | string) => {
  const widget = ensureDockerConfigRecord();
  widget.data![key] = value;
  store.markDirty();
};

const toggleHostWidget = (event: Event) => {
  if ((event.target as HTMLInputElement).checked) enableSystemStatusWidget();
  else if (systemStatusWidget.value) {
    systemStatusWidget.value.enable = false;
    store.markDirty();
  }
};

const toggleDockerMock = (checked: boolean) => {
  const w = ensureDockerConfigRecord();
  w.data!.useMock = checked;
  store.markDirty();
};

// Delete Confirmation Logic
const showDeleteWidgetConfirm = ref(false);
const widgetToDeleteId = ref("");

const confirmRemoveWidget = () => {
  const index = store.widgets.findIndex((w) => w.id === widgetToDeleteId.value);
  if (index > -1) {
    store.widgets.splice(index, 1);
    store.markDirty();
  }
  showDeleteWidgetConfirm.value = false;
  widgetToDeleteId.value = "";
};
const fileInput = ref<HTMLInputElement | null>(null);

const formatDockerConnectionError = (error: string, socketPath?: string) => {
  const lower = error.toLowerCase();
  if (lower.includes("docker is disabled")) {
    return "Docker 服务已关闭。\n请先打开“Docker 服务”总开关，再进行连接测试。";
  }
  if (lower.includes("docker not available")) {
    return `Docker 未启用或未配置连接地址。\n容器部署请挂载 /var/run/docker.sock 并设置 dockerHost=unix:///var/run/docker.sock\nSocket: ${socketPath || "-"}`;
  }
  if (lower.includes("docker.sock") || lower.includes("unix:///var/run/docker.sock")) {
    return `无法连接 Docker Socket，请确认宿主机 Docker 已启动，并在容器中挂载 /var/run/docker.sock\nSocket: ${socketPath || "-"}`;
  }
  return `连接失败: ${error}\nSocket: ${socketPath || "-"}`;
};

const checkDockerConnection = async () => {
  if (!isDockerSystemEnabled.value) {
    alert("Docker 服务当前已关闭。\n开启总开关后才会尝试连接 Docker Engine。");
    return;
  }
  try {
    const headers = store.getHeaders();
    const res = await fetch("/api/docker/info", { headers });
    const data = await res.json();
    if (data.success && data.state === "ready") {
      alert(
        `连接成功!\n\nSocket: ${data.socketPath}\n版本: ${data.version.Version}\n系统: ${data.info.OSType} / ${data.info.Architecture}\n容器: ${data.info.Containers}\n名称: ${data.info.Name}`,
      );
    } else if (data.state === "disabled") {
      alert("Docker 服务已关闭。\n请先打开“Docker 服务”总开关。");
    } else {
      alert(formatDockerConnectionError(data.error || "Docker 不可用", data.socketPath));
    }
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    alert("网络错误: " + msg);
  }
};

const isExportingDockerLogs = ref(false);
const showDockerManageModal = ref(false);
const dockerHostDraft = ref(store.systemConfig.dockerHost || "");
const isSavingDockerHost = ref(false);

watch(
  () => store.systemConfig.dockerHost,
  (val) => {
    dockerHostDraft.value = val || "";
  },
);

const boundDockerCardsCount = computed(() =>
  store.groups.reduce(
    (sum, g) => sum + g.items.filter((i) => Boolean(i.containerId || i.containerName)).length,
    0,
  ),
);

const saveDockerHostConfig = async (preset?: string) => {
  if (typeof preset === "string") dockerHostDraft.value = preset;
  isSavingDockerHost.value = true;
  try {
    const ok = await store.updateSystemConfig({ dockerHost: dockerHostDraft.value.trim() });
    if (ok) {
      await checkDockerConnection();
    } else {
      alert("保存 Docker Host 失败（需要管理员权限）");
    }
  } finally {
    isSavingDockerHost.value = false;
  }
};
const exportDockerLogs = async () => {
  if (isExportingDockerLogs.value) return;
  if (!isDockerSystemEnabled.value) {
    alert("Docker 服务当前已关闭，已停止日志导出请求。");
    return;
  }
  try {
    isExportingDockerLogs.value = true;
    const headers = store.getHeaders();
    const res = await fetch("/api/docker/export-logs", { headers });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || String(res.status));
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const link = document.createElement("a");
    link.href = url;
    link.download = `docker-logs-${ts}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    alert(`${t('settings.messages.exportFailed')}: ${msg}`);
  } finally {
    isExportingDockerLogs.value = false;
  }
};

// Password Confirm Logic
const showPasswordConfirm = ref(false);
const showMultiUserWarning = ref(false);
const pendingAction = ref<(() => void | Promise<void>) | null>(null);
const confirmTitle = ref("");

const requestAuth = (action: () => void | Promise<void>, title: string) => {
  pendingAction.value = action;
  confirmTitle.value = title;
  showPasswordConfirm.value = true;
};

const onAuthSuccess = async () => {
  const action = pendingAction.value;
  pendingAction.value = null;
  if (!action) return;
  await action();
};

const close = () => emit("update:show", false);

const showPassword = ref(false);

const handleLogin = async () => {
  try {
    const success = await store.login("admin", passwordInput.value);
    if (success) {
      alert(t('settings.messages.loginSuccess'));
      passwordInput.value = "";
    }
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : t('settings.validation.enterPassword');
    alert(msg);
  }
};
const handleChangePassword = () => {
  if (!newPasswordInput.value || newPasswordInput.value.length < 4) return alert(t('settings.validation.passwordMin'));
  requestAuth(async () => {
    try {
      await store.submitPasswordChange(newPasswordInput.value);
      alert(t('settings.messages.passwordChanged'));
      newPasswordInput.value = "";
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : t('settings.validation.enterPassword');
      alert(msg);
    }
  }, t('settings.messages.confirmPassword'));
};

// Admin User Management
const userList = ref<string[]>([]);
const newUser = ref("");
const newPwd = ref("");
const licenseKey = ref("");

const loadUsers = async () => {
  if (!canManageUsers.value) {
    userList.value = [];
    return;
  }
  const users = await store.fetchUsers();
  if (Array.isArray(users)) {
    userList.value = users;
  }
};

const handleAddUser = async () => {
  if (!newUser.value || !newPwd.value) return alert(t('settings.validation.enterUsernamePassword'));
  try {
    await store.addUser(newUser.value, newPwd.value);
    alert(t('settings.messages.addSuccess'));
    newUser.value = "";
    newPwd.value = "";
    loadUsers();
  } catch (e: unknown) {
    alert((e as Error).message || t('settings.messages.addSuccess'));
  }
};

const handleDeleteUser = async (u: string) => {
  if (!confirm(`${t('settings.messages.confirmDeleteUser')} ${u}？`)) return;
  try {
    await store.deleteUser(u);
    alert(t('settings.messages.deleteSuccess'));
    loadUsers();
  } catch {
    alert(t('settings.messages.deleteFailed'));
  }
};

const handleUploadLicense = async () => {
  if (!licenseKey.value) return alert(t('settings.validation.enterKey'));
  try {
    await store.uploadLicense(licenseKey.value);
    alert(t('settings.messages.licenseSuccess'));
    licenseKey.value = "";
  } catch (e: unknown) {
    alert((e as Error).message || t('settings.messages.licenseFailed'));
  }
};

const toggleAuthMode = async () => {
  const currentMode = store.systemConfig.authMode;
  const newMode = currentMode === "single" ? "multi" : "single";

  if (newMode === "single") {
    if (!confirm(t('settings.messages.confirmSwitchSingle'))) return;
    requestAuth(() => performAuthModeSwitch(newMode), t('settings.messages.confirmSwitchAuth'));
  } else {
    // Show custom warning for multi-user mode switch
    showMultiUserWarning.value = true;
  }
};

const performAuthModeSwitch = async (newMode: string) => {
  const success = await store.updateSystemConfig({ authMode: newMode });
  if (success) {
    close();
    store.logout();
  } else {
    alert(t('settings.messages.switchFailed'));
  }
};

onMounted(() => {
  store.checkUpdate();
});

// 单用户模式：配置版本管理
const versionLabel = ref("");
const versions = ref<{ id: string; label: string; createdAt: number; size: number }[]>([]);
const loadingVersions = ref(false);
/** 上传阶段 | 导入完成后后台补图标 */
const importOverlayMode = ref<"upload" | "icons">("upload");
const importProgress = ref(0);
const importTotal = ref(0);

const findNavItemByIdInStore = (id: string): NavItem | null => {
  for (const g of store.groups) {
    const found = g.items.find((it) => it.id === id);
    if (found) return found;
  }
  return null;
};

const fetchVersions = async () => {
  try {
    loadingVersions.value = true;
    const token = localStorage.getItem("flat-nas-token");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const r = await fetch("/api/config-versions", { headers });
    if (!r.ok) return;
    const j = await r.json();
    versions.value = j.versions || [];
  } catch (error) {
    console.warn("[SettingsModal] Failed to load versions", error);
  } finally {
    loadingVersions.value = false;
  }
};

const saveVersion = async () => {
  try {
    const token = localStorage.getItem("flat-nas-token");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const r = await fetch("/api/config-versions", {
      method: "POST",
      headers,
      body: JSON.stringify({ label: versionLabel.value.trim() }),
    });
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      alert(`${t('settings.messages.saveFailed')}: ${d.error || r.status}`);
      return;
    }
    versionLabel.value = "";
    await fetchVersions();
  } catch (e) {
    console.error("[SettingsModal][SaveVersion]", e);
  }
};

const restoreVersion = async (id: string) => {
  try {
    if (!confirm(t('settings.messages.confirmRestoreVersion'))) return;
    const token = localStorage.getItem("flat-nas-token");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const r = await fetch("/api/config-versions/restore", {
      method: "POST",
      headers,
      body: JSON.stringify({ id }),
    });
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      alert(`${t('settings.messages.restoreFailed')}: ${d.error || r.status}`);
      return;
    }
    window.location.reload();
  } catch (e) {
    console.error("[SettingsModal][RestoreVersion]", e);
  }
};

const deleteVersion = async (id: string) => {
  try {
    const token = localStorage.getItem("flat-nas-token");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const r = await fetch(`/api/config-versions/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers,
    });
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      alert(`${t('settings.messages.deleteFailed')}: ${d.error || r.status}`);
      return;
    }
    await fetchVersions();
  } catch (e) {
    console.error("[SettingsModal][DeleteVersion]", e);
  }
};

const getWebhookUrl = () => {
  return toApiUrl("/api/webhook/lucky/stun");
};

const browserHelperDownloadUrl = computed(() => toAppUrl("/flatnas-helper.zip"));
const browserHelperHandshakeLink = computed(() => {
  if (typeof window === "undefined") return "";
  const token = localStorage.getItem("flat-nas-token") || "";
  if (!token) return "";

  const origin = window.location.origin;
  const url = new URL(`${origin}/`);
  const params = new URLSearchParams();
  params.set("flatnas-helper-handshake", "1");
  params.set("origin", origin);
  params.set("token", token);
  params.set("source", "open-center");
  url.hash = params.toString();
  return url.toString();
});

const copyBrowserHelperHandshakeLink = async () => {
  const link = browserHelperHandshakeLink.value;
  if (!link) {
    alert(t('settings.messages.loginFirst'));
    return;
  }
  await navigator.clipboard.writeText(link);
  alert(t('settings.messages.copiedHandshake'));
};

const openBrowserHelperHandshakeLink = () => {
  const link = browserHelperHandshakeLink.value;
  if (!link) {
    alert(t('settings.messages.loginFirst'));
    return;
  }
  window.open(link, "_blank", "noopener,noreferrer");
};

const copyWebhookUrl = () => {
  navigator.clipboard.writeText(getWebhookUrl()).then(() => {
    alert(t('settings.messages.copiedWebhook'));
  });
};

const formatTime = (ts?: number) => {
  if (!ts) return "-";
  return new Date(ts).toLocaleString();
};

onMounted(() => {
  store.fetchLuckyStunData();
});

const addAmapWeatherWidget = () => {
  const newId = "amap-weather-" + Date.now();
  store.widgets.push({
    id: newId,
    type: "amap-weather",
    enable: true,
    data: { city: "110101", apiKey: "" },
    colSpan: 1,
    rowSpan: 1,
    isPublic: true,
  });
  store.markDirty();
  alert(t('settings.messages.weatherAdded'));
};

const addMusicWidget = () => {
  const newId = "music-" + Date.now();
  store.widgets.push({
    id: newId,
    type: "music",
    enable: true,
    data: { title: t('settings.messages.musicTitle'), apiUrl: "", username: "", password: "" },
    colSpan: 1,
    rowSpan: 1,
    isPublic: true,
  });
  store.markDirty();
};

const toggleSystemStatusMock = (checked: boolean) => {
  const w = systemStatusWidget.value;
  if (w) {
    if (!w.data) w.data = {};
    w.data.useMock = checked;
    store.markDirty();
  }
};

const enableSystemStatusWidget = () => {
  const def: WidgetConfig = {
    id: "system-status",
    type: "system-status",
    enable: true,
    isPublic: true,
    colSpan: 1,
    rowSpan: 1,
    data: { useMock: false },
  };
  const exists = store.widgets.find((w) => w.type === "system-status");
  if (!exists) {
    store.widgets.push(def);
    store.markDirty();
  } else {
    exists.enable = true;
    store.markDirty();
  }
};

const onMobileSystemStatusDisplayChange = (e: Event) => {
  const checked = (e.target as HTMLInputElement | null)?.checked ?? false;
  const w = systemStatusWidget.value;
  if (w) {
    w.hideOnMobile = !checked;
    store.markDirty();
  }
};

const handleExport = async () => {
  try {
    const backupData = {
      items: store.items,
      widgets: store.widgets,
      appConfig: store.appConfig,
      groups: store.groups,
      rssFeeds: store.rssFeeds,
      rssCategories: store.rssCategories,
    };
    const jsonString = JSON.stringify(backupData, null, 2);
    const blob = new Blob([jsonString], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `flat-nas-backup-${new Date().toISOString().substring(0, 10).replace(/-/g, "")}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (e) {
    alert(t('settings.messages.exportFailed'));
    console.error("[SettingsModal][Export] failed", e);
  }
};

const triggerImport = () => {
  fileInput.value?.click();
};

const AUTO_ICON_CHECK_TIMEOUT_MS = 1500;
const autoIconCache = new Map<string, Promise<string>>();

const checkImage = (url: string, timeoutMs = AUTO_ICON_CHECK_TIMEOUT_MS): Promise<boolean> => {
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const finalize = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      // Stop any pending image work once we already know the result.
      img.src = "";
      resolve(ok);
    };
    const timer = window.setTimeout(() => finalize(false), timeoutMs);
    img.onload = () => finalize(true);
    img.onerror = () => finalize(false);
    img.src = url;
  });
};

const getAutoIcon = async (url: string) => {
  if (!url) return "";
  try {
    const urlObj = new URL(url);
    const hostname = urlObj.hostname.toLowerCase();
    const cacheKey = hostname || url;
    let task = autoIconCache.get(cacheKey);

    if (!task) {
      task = (async () => {
        const candidates = [
          `https://www.favicon.vip/get.php?url=${encodeURIComponent(url)}`,
          `https://icon.bqb.cool?url=${encodeURIComponent(url)}`,
          `https://icons.duckduckgo.com/ip3/${hostname}.ico`,
          `${urlObj.origin}/favicon.ico`,
        ];
        for (const src of candidates) {
          if (await checkImage(src)) return src;
        }
        return "";
      })();
      autoIconCache.set(cacheKey, task);
    }

    return await task;
  } catch {
    // ignore
  }
  return "";
};

const handleFileChange = (event: Event) => {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async (e: ProgressEvent<FileReader>) => {
    let sunPanelItemsNeedingIcons: NavItem[] = [];
    try {
      const content = e.target?.result as string;
      let data = JSON.parse(content);

      // Finish pending edits before constructing an import from the current layout.
      if (store.isSaving || store.conflictState.show) throw new Error("Settings are busy");
      if (store.hasPendingSave || store.hasUnsavedChanges) {
        const saved = await store.saveData(true);
        if ((saved !== "saved" && saved !== "no_change") || store.hasUnsavedChanges || store.isSaving) {
          throw new Error("Could not save pending settings");
        }
      }

      // SunPanel format support
      if (Array.isArray(data.icons)) {
        const newGroups: NavGroup[] = data.icons.map(
          (
            g: {
              title?: string;
              children?: {
                title?: string;
                url?: string;
                lanUrl?: string;
                description?: string;
                openMethod?: number;
                icon?: { src?: string };
              }[];
            },
            gIdx: number,
          ) => ({
            id: Date.now().toString() + "_" + gIdx,
            title: g.title || "New Group",
            isPublic: true,
            items: (g.children || []).map(
              (
                c: {
                  title?: string;
                  url?: string;
                  lanUrl?: string;
                  description?: string;
                  openMethod?: number;
                  icon?: { src?: string };
                },
                cIdx: number,
              ) => {
                let icon = c.icon?.src || "";
                // Only keep absolute URLs (http/https), discard relative paths (server-local)
                if (!icon.startsWith("http")) {
                  icon = "";
                }

                return {
                  id: Date.now().toString() + "_" + gIdx + "_" + cIdx,
                  title: c.title || "New Item",
                  url: c.url || "",
                  lanUrl: c.lanUrl || "",
                  icon: icon,
                  description1: c.description || "",
                  // SunPanel: 2 usually means new tab
                  openInNewTab: c.openMethod === 2,
                  isPublic: true,
                };
              },
            ),
          }),
        );

        // SunPanel：先快速导入；图标在「导入成功」后于后台抓取并单独保存（见下方 POST 之后逻辑）
        const allItems = newGroups.flatMap((g) => g.items);
        sunPanelItemsNeedingIcons = allItems.filter((it) => !it.icon && !!(it.url || it.lanUrl));

        // Preserve existing config, append new groups
        const existingGroups = store.groups;
        const finalGroups = [...existingGroups, ...newGroups];

        data = {
          groups: finalGroups,
          items: finalGroups.flatMap((g) => g.items),
          widgets: store.widgets,
          appConfig: store.appConfig,
        };
      } else if ((!data.groups || data.groups.length === 0) && data.items) {
        const items = data.items.map((item: NavItem) => ({
          ...item,
          isPublic: item.isPublic ?? true,
        }));
        data.groups = [{ id: Date.now().toString(), title: "默认分组", isPublic: true, items: items }];
      } else if (Array.isArray(data.groups)) {
        data.groups = data.groups.map((g: NavGroup) => ({
          ...g,
          isPublic: typeof g.isPublic === "boolean" ? g.isPublic : true,
          items: Array.isArray(g.items)
            ? g.items.map((item: NavItem) => ({
                ...item,
                isPublic: typeof item.isPublic === "boolean" ? item.isPublic : true,
              }))
            : [],
        }));
      }
      if (data.appConfig && typeof data.appConfig === "object") {
        data.appConfig = {
          ...stripForceNetworkMode(store.appConfig as unknown as Record<string, unknown>),
          ...(data.appConfig as Record<string, unknown>),
        };
      }
      if (Array.isArray(data.widgets)) {
        data.widgets = normalizeIncomingWidgets(data.widgets as WidgetConfig[], true);
      }
      if ("password" in data) {
        delete data.password;
      }

      isImporting.value = true;
      importOverlayMode.value = "upload";
      importProgress.value = 0;
      importTotal.value = 0;

      // Use the current device's revision, never an old backup's revision.
      data.version = store.dataVersion;
      const r = await fetch("/api/data/import", {
        method: "POST",
        headers: store.getHeaders(),
        body: JSON.stringify(data),
      });
      if (!r.ok) throw new Error("import_post_failed:" + r.status);

      // The modal blocks automatic updates. Apply this import before icon lookup.
      await store.fetchData(true);

      if (sunPanelItemsNeedingIcons.length > 0) {
        importOverlayMode.value = "icons";
        importTotal.value = sunPanelItemsNeedingIcons.length;
        importProgress.value = 0;

        const batchSize = 10;
        for (let i = 0; i < sunPanelItemsNeedingIcons.length; i += batchSize) {
          const batch = sunPanelItemsNeedingIcons.slice(i, i + batchSize);
          await Promise.all(
            batch.map(async (refItem) => {
              try {
                const live = findNavItemByIdInStore(refItem.id);
                if (!live || live.icon) return;
                const targetUrl = live.url || live.lanUrl;
                if (targetUrl) {
                  const icon = await getAutoIcon(targetUrl);
                  if (icon) live.icon = icon;
                }
              } finally {
                importProgress.value++;
              }
            }),
          );
        }

        const saveResult = await store.saveData(true, true);
        if (saveResult !== "saved" && saveResult !== "no_change") {
          console.warn("[SettingsModal][Import] post-icon saveData:", saveResult);
          if (saveResult === "conflict") {
            alert(t('settings.messages.configConflict'));
            return;
          }
        }
      }

      alert(t('settings.messages.importSuccess'));
    } catch (err) {
      alert(t('settings.messages.importFailed'));
      console.error("[SettingsModal][Import] failed", err);
    } finally {
      if (fileInput.value) fileInput.value.value = "";
      isImporting.value = false;
      importOverlayMode.value = "upload";
      importProgress.value = 0;
      importTotal.value = 0;
    }
  };
  reader.readAsText(file);
};

const saveDefaultBtnText = ref("设为默认模板");

const handleReset = async () => {
  requestAuth(async () => {
    // 密码验证通过后直接执行
    try {
      const token = localStorage.getItem("flat-nas-token");
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers["Authorization"] = `Bearer ${token}`;

      const r = await fetch("/api/reset", {
        method: "POST",
        headers,
      });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        throw new Error(data.error || "reset_failed");
      }
      // 移除成功弹窗，直接刷新
      window.location.reload();
    } catch (e: unknown) {
      const err = e as Error;
      alert("恢复失败: " + (err.message || "未知错误"));
      console.error("[SettingsModal][Reset] failed", e);
    }
  }, "请输入密码以确认恢复初始化");
};

const isCleaningIconCache = ref(false);

const formatCacheBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const handleCleanIconCache = async () => {
  if (isCleaningIconCache.value || !hasAdminAccess.value) return;
  isCleaningIconCache.value = true;
  try {
    const dryRes = await fetch("/api/icon-cache/gc", {
      method: "POST",
      headers: store.getHeaders(),
      body: JSON.stringify({ dryRun: true }),
    });
    const dryData = await dryRes.json().catch(() => null);
    if (!dryRes.ok || !dryData?.success) {
      throw new Error(dryData?.error || `HTTP ${dryRes.status}`);
    }

    const deletedCount = Number(dryData.deletedCount || 0);
    const scannedFiles = Number(dryData.scannedFiles || 0);
    const skippedRecent = Number(dryData.skippedRecentCount || 0);
    const freedText = formatCacheBytes(Number(dryData.freedBytes || 0));

    if (deletedCount === 0) {
      alert(
        `当前没有可清理的未使用图标缓存（共扫描 ${scannedFiles} 个文件，24 小时内受保护跳过 ${skippedRecent} 个）。`,
      );
      return;
    }

    const confirmed = window.confirm(
      `扫描完成：发现 ${deletedCount} 个超过 24 小时且未被任何配置引用的图标缓存，预计可释放 ${freedText}（另保护跳过 ${skippedRecent} 个 24 小时内文件）。\n\n确认立即清理吗？`,
    );
    if (!confirmed) return;

    const runRes = await fetch("/api/icon-cache/gc", {
      method: "POST",
      headers: store.getHeaders(),
      body: JSON.stringify({ dryRun: false }),
    });
    const runData = await runRes.json().catch(() => null);
    if (!runRes.ok || !runData?.success) {
      throw new Error(runData?.error || `HTTP ${runRes.status}`);
    }
    alert(
      `图标缓存清理完成：共删除 ${Number(runData.deletedCount || 0)} 个文件，释放 ${formatCacheBytes(Number(runData.freedBytes || 0))}。`,
    );
  } catch (e: unknown) {
    const err = e as Error;
    alert("清理图标缓存失败: " + (err.message || "未知错误"));
  } finally {
    isCleaningIconCache.value = false;
  }
};

const handleSaveAsDefault = async () => {
  requestAuth(async () => {
    // 密码验证通过后直接执行
    try {
      const token = localStorage.getItem("flat-nas-token");
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers["Authorization"] = `Bearer ${token}`;

      const r = await fetch("/api/default/save", {
        method: "POST",
        headers,
      });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        throw new Error(data.error || "save_default_failed");
      }

      // 移除成功弹窗，使用按钮文字反馈
      saveDefaultBtnText.value = "保存成功！";
      setTimeout(() => {
        saveDefaultBtnText.value = "设为默认模板";
      }, 2000);
    } catch (e: unknown) {
      const err = e as Error;
      alert("保存失败: " + (err.message || "未知错误"));
      console.error("[SettingsModal][SaveDefault] failed", e);
    }
  }, "请输入密码以确认保存默认模板");
};

const normalizeFileTransferWidgets = () => {
  const list = store.widgets;
  const all = list.filter((w) => w.type === "file-transfer");
  if (all.length === 0) return;

  const keep = all.find((w) => w.id === "file-transfer") || all[0]!;
  let changed = false;

  for (let i = list.length - 1; i >= 0; i--) {
    const w = list[i];
    if (w && w.type === "file-transfer" && w.id !== keep.id) {
      list.splice(i, 1);
      changed = true;
    }
  }

  if (
    keep.id !== "file-transfer" &&
    !list.some((w) => w.id === "file-transfer" && w.type !== "file-transfer")
  ) {
    keep.id = "file-transfer";
    changed = true;
  }

  if (changed) store.markDirty();
};

// 修复：移除 computed 中的副作用，改用 onMounted 初始化
onMounted(() => {
  store.widgets.forEach((w: WidgetConfig) => {
    if (w.type === "iframe" && !w.data) {
      w.data = { url: "" };
    }
  });
  normalizeFileTransferWidgets();
});

const removeWidget = (id: string) => {
  widgetToDeleteId.value = id;
  showDeleteWidgetConfirm.value = true;
};

// Dragging Logic
const modalPosition = ref({ x: 0, y: 0 });
const isDragging = ref(false);
const dragStart = { x: 0, y: 0 };
const initialModalPosition = { x: 0, y: 0 };

const onMouseDown = (e: MouseEvent) => {
  if (window.innerWidth < 760 || e.button !== 0) return;
  // Prevent dragging if clicking on interactive elements
  if ((e.target as HTMLElement).closest("button, input, textarea, a, .no-drag")) return;

  isDragging.value = true;
  dragStart.x = e.clientX;
  dragStart.y = e.clientY;
  initialModalPosition.x = modalPosition.value.x;
  initialModalPosition.y = modalPosition.value.y;

  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);
};

const onMouseMove = (e: MouseEvent) => {
  if (!isDragging.value) return;
  const dx = e.clientX - dragStart.x;
  const dy = e.clientY - dragStart.y;
  const maxX = Math.max(0, (window.innerWidth - 480) / 2);
  const maxY = Math.max(0, (window.innerHeight - 380) / 2);
  modalPosition.value.x = Math.max(-maxX, Math.min(maxX, initialModalPosition.x + dx));
  modalPosition.value.y = Math.max(-maxY, Math.min(maxY, initialModalPosition.y + dy));
};

const onMouseUp = () => {
  isDragging.value = false;
  window.removeEventListener("mousemove", onMouseMove);
  window.removeEventListener("mouseup", onMouseUp);
};

const onSectionChange = (section: string) => {
  if (section === "versions" && store.isLogged) void fetchVersions();
  if (section === "users" && canManageUsers.value) void loadUsers();
  if (section !== "profile") showPassword.value = false;
};
</script>

<template>
  <OverlayMotion
    :show="show"
    :z-index="50"
    overlay-class="pref-overlay"
    panel-class="pref-panel"
  >
    <div
      v-if="isImporting"
      class="fixed inset-0 z-[60] bg-black/50 backdrop-blur-sm flex items-center justify-center"
    >
      <div class="bg-white rounded-xl p-6 shadow-2xl max-w-sm w-full mx-4 text-center space-y-4">
        <div
          class="animate-spin rounded-full h-12 w-12 border-4 border-blue-500 border-t-transparent mx-auto"
        ></div>
        <div>
          <h3 class="text-lg font-bold text-gray-900">
            {{ importOverlayMode === "upload" ? $t('settings.messages.importingConfig') : $t('settings.messages.fetchingIcons') }}
          </h3>
          <p class="text-sm text-gray-500 mt-1">
            <template v-if="importOverlayMode === 'upload'">
              {{ $t('settings.messages.savingToServer') }}
            </template>
            <template v-else>
              {{ $t('settings.messages.configSavedFetchingIcons') }}
            </template>
          </p>
        </div>
        <div v-if="importOverlayMode === 'icons' && importTotal > 0" class="space-y-1">
          <div class="w-full bg-gray-200 rounded-full h-2.5 overflow-hidden">
            <div
              class="bg-blue-600 h-2.5 rounded-full transition-all duration-300 ease-out"
              :style="{ width: `${(importProgress / importTotal) * 100}%` }"
            ></div>
          </div>
          <p class="text-xs text-gray-400">{{ $t('settings.messages.iconProgress') }} {{ importProgress }} / {{ importTotal }}</p>
        </div>
      </div>
    </div>

    <SettingsShell
      v-model="activeTab" :night="isNightDaylightMode" :manage-users="canManageUsers"
      :style="{ transform: `translate(${modalPosition.x}px, ${modalPosition.y}px)` }"
      @drag="onMouseDown" @close="close" @section-change="onSectionChange" v-slot="{ section }"
    >
      <div v-if="activeTab === 'style'" class="pref-form">
        <template v-if="section === 'basic'">
          <div class="pref-wall" :style="{ backgroundColor: store.appConfig.solidBackgroundColor }">
            <img v-if="store.appConfig.background" alt="" :src="store.getAssetUrl(store.appConfig.background)"
              :style="{ filter: 'blur(' + (store.appConfig.backgroundBlur ?? 0) + 'px)' }" />
            <div class="pref-wall-tint" :style="{ opacity: store.appConfig.backgroundMask ?? 0 }"></div>
            <button type="button" class="pref-wall-open" :aria-label="$t('settings.sections.backgroundImage')" @click="showWallpaperLibrary = true"></button>
            <strong>{{ $t('settings.sections.backgroundImage') }}</strong>
            <div class="pref-actions">
              <button v-if="store.appConfig.background" @click="store.appConfig.background = ''; store.markDirty()">
                {{ $t('settings.sections.clearBackground') }}
              </button>
              <button @click="showWallpaperLibrary = true">
                <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m3 17 6-6 4 4 3-3 5 5M15 8h.1"/></svg>
                {{ $t('settings.sections.manageWallpaperLibrary') }}
              </button>
            </div>
          </div>
          <label class="pref-row wide">
            <span>{{ $t('settings.sections.siteTitle') }}</span>
            <input type="text" v-model="store.appConfig.customTitle" />
          </label>
          <div class="pref-row wide">
            <label for="pref-solid">{{ $t('settings.sections.solidColor') }}</label>
            <div class="pref-actions">
              <input type="color" v-model="solidBackgroundColorProxy" :aria-label="$t('settings.sections.solidColor')" />
              <input type="text" class="hex" id="pref-solid" placeholder="#f3f4f6"
                v-model="store.appConfig.solidBackgroundColor" @change="store.markDirty()" />
              <button @click="store.appConfig.solidBackgroundColor = ''; store.markDirty()"
                :title="$t('settings.extraSections.clearSolidBg')">{{ $t('common.common.reset') }}</button>
              <button @click="setSolidColorAsWallpaper">{{ $t('settings.sections.setAsWallpaper') }}</button>
            </div>
          </div>
          <div class="pref-row">
            <label for="pref-day">{{ $t('settings.sections.dayMode') }}
              <small>{{ $t('settings.sections.dayModeDesc') }} {{ daylightMaskPercent }}%</small>
            </label>
            <div class="pref-actions">
              <input type="number" min="0" max="100" step="1" v-model.number="daylightMaskPercent"
                :aria-label="$t('settings.sections.nightMask')" /> %
              <input type="checkbox" id="pref-day" v-model="store.appConfig.daylightModeEnabled" @change="store.markDirty()" />
            </div>
          </div>
          <label class="pref-row">
            <span>
              {{ $t('settings.sections.weatherEffect') }}
              <small id="weather-effect-description">{{ $t('settings.sections.weatherEffectDesc') }}</small>
              <small v-if="store.appConfig.weatherEffectEnabled && weatherStatus" role="status" class="weather-status">
                {{ weatherLabel }}
              </small>
            </span>
            <input type="checkbox" v-model="store.appConfig.weatherEffectEnabled"
              :aria-label="$t('settings.sections.weatherEffect')" aria-describedby="weather-effect-description"
              @change="store.markDirty()" />
          </label>
        </template>

        <template v-else-if="section === 'layout'">
          <div class="pref-row">
            <span>{{ $t('settings.sections.topBarLayout') }}</span>
            <div class="pref-choice">
              <button v-for="align in (['left', 'right'] as const)" :key="align"
                :aria-pressed="(store.appConfig.titleAlign ?? 'left') === align"
                @click="store.appConfig.titleAlign = align">
                {{ $t(align === 'left' ? 'settings.sections.standardLayout' : 'settings.sections.invertedLayout') }}
              </button>
            </div>
          </div>
          <label class="pref-row">
            {{ $t('settings.sections.hideHeaderOnMobile') }}
            <input type="checkbox" v-model="store.appConfig.hideHeaderOnMobile" @change="store.markDirty()" />
          </label>
          <label class="pref-row">
            {{ $t('settings.sections.stickyHeader') }}
            <input
              type="checkbox"
              data-testid="toggle-sticky-header"
              :checked="store.appConfig.stickyHeader !== false"
              @change="
                (e) => {
                  store.appConfig.stickyHeader = (e.target as HTMLInputElement).checked;
                  store.markDirty();
                }
              "
            />
          </label>
          <label class="pref-row">
            {{ $t('settings.sections.titleSizeLabel') }}
            <span class="pref-slider"><input type="range" min="20" max="80" v-model.number="store.appConfig.titleSize" />
              <output>{{ store.appConfig.titleSize }} px</output></span>
          </label>
          <div class="pref-row">
            <label for="pref-title-color">{{ $t('settings.sections.titleColorLabel') }}</label>
            <div class="pref-actions">
              <input id="pref-title-color" type="color" v-model="store.appConfig.titleColor" />
              <button @click="store.appConfig.titleColor = '#ffffff'">{{ $t('common.common.reset') }}</button>
            </div>
          </div>
          <div class="pref-row">
            <span>{{ $t('settings.sections.displayMode') }}</span>
            <div class="pref-choice">
              <button :aria-pressed="!store.appConfig.webGroupPagination" @click="store.appConfig.webGroupPagination = false">{{ $t('settings.sections.singleColumn') }}</button>
              <button :aria-pressed="!!store.appConfig.webGroupPagination" @click="store.appConfig.webGroupPagination = true">{{ $t('settings.sections.pageByGroup') }}</button>
            </div>
          </div>
          <label v-if="store.appConfig.webGroupPagination" class="pref-row">
            {{ $t('settings.sections.disablePagination') }}
            <input type="checkbox" v-model="store.appConfig.webGroupPaginationDisableFlip" />
          </label>
          <div class="pref-row">
            <span>{{ $t('settings.sections.widgetAreaSize') }}</span>
            <div class="pref-actions">
              <input type="number" min="0.5" max="16" step="0.5" aria-label="组件区列数" v-model.number="store.appConfig.widgetAreaCols" />
              ×
              <input type="number" min="0.5" max="16" step="0.5" aria-label="组件区行数" v-model.number="store.appConfig.widgetAreaRows" />
            </div>
          </div>
          <label class="pref-row">
            {{ $t('settings.sections.groupVerticalGap') }}
            <span class="pref-slider"><input type="range" min="0" max="100" step="5" v-model.number="store.appConfig.groupGap" />
              <output>{{ store.appConfig.groupGap ?? 30 }} px</output></span>
          </label>
          <label class="pref-row">
            {{ $t('settings.sections.mouseHoverEffect') }}
            <select v-model="store.appConfig.mouseHoverEffect">
              <option value="scale">{{ $t('settings.sections.hoverScale') }}</option>
              <option value="lift">{{ $t('settings.sections.hoverLift') }}</option>
              <option value="glow">{{ $t('settings.sections.hoverGlow') }}</option>
              <option value="none">{{ $t('settings.sections.hoverNone') }}</option>
            </select>
          </label>
        </template>

        <template v-else>
          <label class="pref-row">
            {{ $t('settings.sections.showVisitorStats') }}
            <input type="checkbox" v-model="store.appConfig.showFooterStats" />
          </label>
          <label v-for="field in footerFields" :key="field.key" class="pref-row">
            <span>{{ $t('settings.sections.' + field.label) }}<small>{{ $t('settings.sections.' + field.label + 'Desc') }}</small></span>
            <input type="number" v-model.number="store.appConfig[field.key]" :placeholder="field.placeholder" />
          </label>
          <label class="pref-stack">
            {{ $t('settings.sections.customFooterHtml') }}
            <textarea v-model="store.appConfig.footerHtml" rows="4" :placeholder="$t('settings.sections.customFooterHtmlPlaceholder')"></textarea>
          </label>
        </template>
      </div>

      <div v-if="activeTab === 'docker'" class="pref-form">
        <template v-if="section === 'service'">
          <div class="pref-summary">
            <div>
              <strong>{{ $t('settings.sections.containerManagement') }}</strong>
              <small>已绑定 {{ boundDockerCardsCount }} 张卡片{{ dockerWidget?.data?.useMock ? ' · 模拟数据模式' : '' }}</small>
            </div>
            <button class="primary" @click="showDockerManageModal = true">
              打开管理控制台
              <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8 6h10v10M18 6 6 18"/></svg>
            </button>
          </div>
          <label class="pref-row">
            <span>{{ $t('settings.sections.dockerService') }}
              <small>{{ $t(!hasAdminAccess ? 'settings.sections.dockerNote2' : isDockerSystemEnabled ? 'settings.sections.dockerEnabledDesc' : 'settings.extraSections.dockerServiceClosedDesc') }}</small>
            </span>
            <input type="checkbox" :checked="isDockerSystemEnabled" :disabled="isUpdatingDockerSystem || !hasAdminAccess"
              :aria-label="$t('settings.extraSections.dockerServiceAriaLabel')"
              @change="(e) => toggleDockerSystemEnabled((e.target as HTMLInputElement).checked)" />
          </label>
          <div class="pref-stack">
            <label for="pref-host">Docker Host</label>
            <input id="pref-host" v-model="dockerHostDraft" type="text" placeholder="留空自动探测"
              :disabled="isSavingDockerHost || !hasAdminAccess" @keydown.enter="saveDockerHostConfig()" />
            <div class="pref-actions">
              <button v-for="preset in dockerPresets" :key="preset.value" :title="preset.value"
                :disabled="isSavingDockerHost || !hasAdminAccess" @click="saveDockerHostConfig(preset.value)">
                {{ preset.label || $t('common.common.auto') }}
              </button>
              <button class="primary push" :disabled="isSavingDockerHost || !hasAdminAccess" @click="saveDockerHostConfig()">
                {{ isSavingDockerHost ? "保存中…" : "保存并测试" }}
              </button>
            </div>
          </div>
          <div class="pref-row">
            <span>{{ $t('settings.sections.checkConnection') }}</span>
            <div class="pref-actions">
              <button @click="exportDockerLogs" :disabled="isExportingDockerLogs || !isDockerSystemEnabled">
                {{ $t(isExportingDockerLogs ? 'settings.sections.exporting' : 'settings.sections.exportLogs') }}
              </button>
              <button @click="checkDockerConnection" :disabled="!isDockerSystemEnabled || isUpdatingDockerSystem">
                {{ $t('settings.sections.testConnection') }}
              </button>
            </div>
          </div>
          <label class="pref-row wide">
            {{ $t('settings.extraSections.intranetHost') }}
            <input type="text" :value="dockerWidget?.data?.lanHost"
              :placeholder="$t('settings.extraSections.placeholderIntranetHost')"
              @change="(e) => setDockerOption('lanHost', (e.target as HTMLInputElement).value)" />
          </label>
          <label class="pref-row">
            {{ $t('settings.sections.dockerMock') }}
            <input type="checkbox" :checked="!!dockerWidget?.data?.useMock"
              @change="(e) => toggleDockerMock((e.target as HTMLInputElement).checked)" />
          </label>
        </template>
        <template v-else-if="section === 'policy'">
          <label class="pref-row">
            {{ $t('settings.sections.autoUpdate') }}
            <input type="checkbox" :checked="!!dockerWidget?.data?.autoUpdate"
              @change="(e) => setDockerOption('autoUpdate', (e.target as HTMLInputElement).checked)" />
          </label>
          <label class="pref-row">
            {{ $t('settings.extraSections.keepVersions') }}
            <span class="pref-actions">
              <input type="number" min="1" max="20" :disabled="!dockerWidget?.data?.autoUpdate"
                :value="dockerWidget?.data?.autoUpdateKeepImages ?? 2"
                @change="(e) => setDockerOption('autoUpdateKeepImages', Math.max(1, Math.min(20, Number((e.target as HTMLInputElement).value || 2))))" />
              {{ $t('settings.extraSections.unitCount') }}
            </span>
          </label>
          <label class="pref-row">
            {{ $t('settings.extraSections.diskThreshold') }}
            <span class="pref-actions">
              <input type="number" min="0" step="0.5" :disabled="!dockerWidget?.data?.autoUpdate"
                :value="dockerWidget?.data?.autoUpdateMinFreeGB ?? 5"
                @change="(e) => setDockerOption('autoUpdateMinFreeGB', Math.max(0, Number((e.target as HTMLInputElement).value || 5)))" />
              GB
            </span>
          </label>
        </template>
        <template v-else>
          <label class="pref-row">
            {{ $t('settings.sections.hostStatusWidget') }}
            <input type="checkbox" :checked="!!systemStatusWidget?.enable"
              @change="toggleHostWidget" />
          </label>
          <template v-if="systemStatusWidget?.enable">
            <label class="pref-row">
              {{ $t('settings.sections.publicAccessLabel') }}
              <input type="checkbox" v-model="systemStatusWidget.isPublic" />
            </label>
            <label class="pref-row">
              {{ $t('settings.sections.mobileDisplay') }}
              <input type="checkbox" :checked="!systemStatusWidget.hideOnMobile" @change="onMobileSystemStatusDisplayChange" />
            </label>
            <label class="pref-row">
              {{ $t('settings.sections.useMockData') }}
              <input type="checkbox" :checked="!!systemStatusWidget.data?.useMock"
                @change="(e) => toggleSystemStatusMock((e.target as HTMLInputElement).checked)" />
            </label>
            <div class="pref-host-preview"><SystemStatusWidget :widget="systemStatusWidget" /></div>
          </template>
        </template>
      </div>

      <div v-if="activeTab === 'network'" class="pref-secondary">
        <label class="pref-row">
          <span>IP 组件显示城市<small>自动定位显示服务器公网出口的大致城市。若与实际位置不符，可手动填写，仅影响 IP 组件。留空恢复自动。</small></span>
          <input type="text" maxlength="32" placeholder="自动定位" v-model.trim="store.appConfig.ipCityOverride" @change="store.markDirty()" />
        </label>


        <div class="bg-gray-50 border border-gray-100 rounded-xl p-4 space-y-3">
          <div class="flex items-start gap-2">
            <span
              class="text-xs text-gray-500 font-medium border border-gray-200 rounded px-1.5 py-0.5 mt-0.5"
              >注</span
            >
            <p class="text-xs text-gray-600 leading-relaxed">
              {{ $t('settings.extraSections.domainWhitelistHint') }}
            </p>
          </div>

          <div class="space-y-2">
            <label class="block text-sm font-medium text-gray-700">{{ $t('settings.extraSections.domainWhitelist') }}</label>
            <textarea
              v-model="store.appConfig.internalDomains"
              @change="store.markDirty()"
              rows="5"
              class="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs focus:border-gray-900 outline-none font-mono"
              :placeholder="$t('settings.extraSections.placeholderDomainWhitelist')"
            ></textarea>
          </div>
        </div>

        <div class="bg-gray-50 border border-gray-100 rounded-xl p-4">
          <h5 class="text-sm font-medium text-gray-700 mb-3">{{ $t('settings.extraSections.whitelistLatencyMode') }}</h5>
          <div class="flex items-center gap-3 mb-3">
            <button
              type="button"
              @click="toggleWhitelistLatency"
              class="px-3 py-1.5 rounded-lg text-xs font-bold transition-colors border whitespace-nowrap"
              :class="
                whitelistLatencyEnabled
                  ? 'bg-blue-50 text-blue-600 border-blue-200 hover:bg-blue-100'
                  : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
              "
            >
              {{ whitelistLatencyEnabled ? $t('settings.extraSections.whitelistLatencyEnabled') : $t('settings.extraSections.enableWhitelistLatency') }}
            </button>
            <span class="text-[11px] text-gray-500">
              {{ whitelistLatencyEnabled ? $t('settings.extraSections.whitelistLatencyDesc') : $t('settings.extraSections.whitelistLatencyDisabledDesc') }}
            </span>
          </div>
          <div v-if="whitelistLatencyEnabled" class="flex items-center gap-2">
            <input
              :value="latencyThresholdDraft"
              inputmode="numeric"
              @input="onLatencyThresholdInput"
              @blur="onLatencyThresholdBlur"
              @keydown.enter.prevent="applyLatencyThreshold"
              placeholder="20–30000"
              class="w-32 px-3 py-2 border rounded-lg text-xs outline-none font-mono focus:border-gray-900"
              :class="
                latencyThresholdTouched && !latencyThresholdValidation.ok
                  ? 'border-red-300'
                  : 'border-gray-200'
              "
            />
            <span class="text-xs text-gray-500">ms</span>
            <button
              type="button"
              @click="applyLatencyThreshold"
              :disabled="!latencyThresholdValidation.ok"
              class="px-3 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap"
              :class="
                latencyThresholdValidation.ok
                  ? 'bg-blue-600 text-white hover:bg-blue-500'
                  : 'bg-gray-200 text-gray-500 cursor-not-allowed'
              "
            >
              {{ $t('settings.extraSections.confirmApplyDefaults') }}
            </button>
            <button
              type="button"
              @click="resetLatencyThreshold"
              class="px-3 py-2 bg-white text-gray-600 border border-gray-200 rounded-lg text-xs font-bold hover:bg-gray-50 transition-colors whitespace-nowrap"
            >
              {{ $t('settings.extraSections.resetToDefault') }}
            </button>
            <div class="text-[10px] text-gray-400">
              {{ $t('settings.extraSections.defaultLatency', { ms: DEFAULT_LATENCY_THRESHOLD_MS }) }}
            </div>
          </div>
          <p
            v-if="latencyThresholdTouched && !latencyThresholdValidation.ok"
            class="mt-2 text-[11px] text-red-600"
          >
            {{ latencyThresholdValidation.error }}
          </p>
          <p v-else-if="latencyThresholdAppliedToast" class="mt-2 text-[11px] text-green-600">
            {{ latencyThresholdAppliedToast }}
          </p>
          <p v-else class="mt-2 text-[11px] text-gray-500">
            {{ $t('settings.extraSections.latencyThresholdDesc', { ms: DEFAULT_LATENCY_THRESHOLD_MS }) }}
          </p>
        </div>
      </div>

      <div v-if="activeTab === 'port-scan'" class="pref-secondary">
        <PortScanSettings />
      </div>

      <div v-if="activeTab === 'lucky-stun'" class="pref-secondary">


        <div v-show="section === 'helper'" class="bg-gray-50 border border-gray-100 rounded-xl p-4 mb-6 space-y-3">
          <div class="flex items-center justify-between gap-3">
            <div>
              <h4 class="text-base font-bold text-gray-900">{{ $t('settings.extraSections.browserHelperComms') }}</h4>
              <p class="text-xs text-gray-500 mt-1">
                {{ $t('settings.extraSections.browserHelperDesc') }}
              </p>
            </div>
          </div>

          <template v-if="browserHelperHandshakeLink">
            <a
              :href="browserHelperHandshakeLink"
              :data-flatnas-helper-link="browserHelperHandshakeLink"
              target="_blank"
              rel="noopener noreferrer"
              class="block w-full px-3 py-2 rounded-lg border border-gray-200 bg-white text-[11px] text-blue-600 break-all hover:border-blue-300 transition-colors"
            >
              {{ browserHelperHandshakeLink }}
            </a>
            <div class="flex flex-wrap items-center gap-2">
              <button
                @click="copyBrowserHelperHandshakeLink"
                class="px-3 py-1.5 bg-gray-900 hover:bg-black text-white text-xs rounded-lg transition-colors"
              >
                复制握手链接
              </button>
              <button
                @click="openBrowserHelperHandshakeLink"
                class="px-3 py-1.5 bg-white border border-gray-200 hover:border-gray-300 text-gray-700 text-xs rounded-lg transition-colors"
              >
                打开握手页
              </button>
              <a
                :href="browserHelperDownloadUrl"
                download="flatnas-helper.zip"
                class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs rounded-lg transition-colors inline-block"
              >
                下载浏览器助手
              </a>
            </div>
            <p class="text-[11px] text-gray-500">
              {{ $t('settings.extraSections.helperNotDetected') }}
            </p>
          </template>
          <p v-else class="text-[11px] text-amber-600">
            {{ $t('settings.extraSections.noLoginToken') }}
          </p>
        </div>


        <!-- Music Widget Settings -->
        <div v-show="section === 'music'" id="music-settings" class="bg-gray-50 border border-gray-100 rounded-xl p-4 mb-6">
          <div class="flex items-center justify-between mb-4">
            <h4 class="text-base font-bold text-gray-900">{{ $t('settings.extraSections.musicSettings') }}</h4>
            <label class="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                :checked="!!musicWidget"
                @change="
                  (e) => {
                    if ((e.target as HTMLInputElement).checked) addMusicWidget();
                    else if (musicWidget) {
                      removeWidget(musicWidget.id);
                    }
                  }
                "
                class="sr-only peer"
              />
              <div
                class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-600"
              ></div>
            </label>
          </div>

          <div v-if="musicWidget && musicWidget.data" class="space-y-3 animate-fade-in">
            <div>
              <label class="block text-xs font-bold text-gray-600 mb-1">{{ $t('settings.extraSections.apiAddress') }}</label>
              <input
                v-model="musicWidget.data.apiUrl"
                @change="store.markDirty()"
                class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:border-gray-900 outline-none"
                :placeholder="$t('settings.extraSections.placeholderMusicApiUrl')"
              />
            </div>

            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1">{{ $t('settings.sections.username') }}</label>
                <input
                  v-model="musicWidget.data.username"
                  @change="store.markDirty()"
                  type="text"
                  class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:border-gray-900 outline-none"
                  :placeholder="$t('settings.extraSections.placeholderUsername')"
                  autocomplete="off"
                />
              </div>
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1">{{ $t('settings.sections.password') }}</label>
                <input
                  v-model="musicWidget.data.password"
                  @change="store.markDirty()"
                  type="password"
                  class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:border-gray-900 outline-none"
                  :placeholder="$t('settings.extraSections.placeholderPassword')"
                  autocomplete="new-password"
                />
              </div>
            </div>

            <div class="flex items-center gap-2 mt-2">
              <button
                @click="testMusicAuth"
                class="px-3 py-1.5 bg-gray-900 hover:bg-gray-800 text-white text-xs rounded transition-colors flex items-center gap-1"
                :disabled="isTestingMusicAuth"
              >
                <span v-if="isTestingMusicAuth" class="animate-spin text-xs">●</span>
                {{ isTestingMusicAuth ? $t('settings.extraSections.loggingIn') : $t('settings.extraSections.loginAndTest') }}
              </button>
              <span
                v-if="testMusicAuthResult"
                class="text-xs"
                :class="testMusicAuthResult.success ? 'text-gray-600' : 'text-gray-500'"
              >
                {{ testMusicAuthResult.message }}
              </span>
              <span class="text-[15px] text-gray-400"
                >{{ $t('settings.extraSections.musicSettingsTip') }}</span
              >
            </div>

            <div
              v-if="musicWidget.data.token"
              class="bg-white border border-gray-200 rounded-lg p-3"
            >
              <div class="flex items-center gap-3">
                <img
                  v-if="musicWidget.data.userProfile?.avatar"
                  :src="getMusicAvatarUrl(musicWidget.data.userProfile.avatar)"
                  class="w-10 h-10 rounded-full object-cover border border-gray-200 bg-white"
                  alt="Avatar"
                />
                <div
                  v-else
                  class="w-10 h-10 rounded-full bg-gray-100 flex items-center justify-center text-gray-600 font-bold text-sm"
                >
                  {{
                    (
                      musicWidget.data.userProfile?.displayName ||
                      musicWidget.data.username ||
                      "U"
                    )
                      .charAt(0)
                      .toUpperCase()
                  }}
                </div>

                <div class="flex-1 min-w-0">
                  <div class="flex items-center gap-2">
                    <span class="text-sm font-bold text-gray-900 truncate">
                      {{
                        musicWidget.data.userProfile?.displayName || musicWidget.data.username
                      }}
                    </span>
                    <button
                      @click="openRenameModal"
                      class="text-xs text-gray-500 hover:text-gray-900 shrink-0"
                      :disabled="isUpdatingProfile"
                    >
                      {{ $t('settings.extraSections.editProfile') }}
                    </button>
                  </div>
                  <div class="text-[10px] text-gray-500 truncate">
                    {{
                      musicWidget.data.userProfile?.id
                        ? `ID: ${musicWidget.data.userProfile.id}`
                        : $t('settings.extraSections.notFetchedProfile')
                    }}
                  </div>
                </div>

                <button
                  @click="
                    () => {
                      if (musicWidget && musicWidget.data) {
                        musicWidget.data.token = '';
                        musicWidget.data.userProfile = null;
                        store.markDirty();
                        testMusicAuthResult = null;
                      }
                    }
                  "
                  class="px-3 py-1.5 bg-gray-100 border border-gray-200 text-gray-600 rounded-lg text-xs font-bold hover:bg-gray-200 transition-colors"
                >
                  {{ $t('settings.extraSections.logoutMusic') }}
                </button>
              </div>
            </div>

            <div>
              <label class="block text-xs font-bold text-gray-600 mb-2">{{ $t('settings.extraSections.componentSize') }}</label>
              <div class="flex items-center gap-4">
                <div class="flex gap-3">
                  <label class="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="music-size"
                      :checked="selectedMusicSize.cols === 1 && selectedMusicSize.rows === 1"
                      @change="selectedMusicSize = { cols: 1, rows: 1 }"
                      class="text-gray-900 accent-blue-400"
                    />
                    <span class="text-sm">{{ $t('settings.extraSections.mini') }}</span>
                  </label>
                  <label class="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="music-size"
                      :checked="selectedMusicSize.cols === 2 && selectedMusicSize.rows === 3"
                      @change="selectedMusicSize = { cols: 2, rows: 3 }"
                      class="text-gray-900 accent-blue-400"
                    />
                    <span class="text-sm">{{ $t('settings.extraSections.standard') }}</span>
                  </label>
                </div>
                <button
                  v-if="
                    musicWidget.colSpan !== selectedMusicSize.cols ||
                    musicWidget.rowSpan !== selectedMusicSize.rows
                  "
                  @click="setMusicSize(selectedMusicSize.cols, selectedMusicSize.rows)"
                  class="px-3 py-1 bg-gray-900 text-white text-xs rounded hover:bg-gray-800 transition-colors animate-fade-in"
                >
                  确定
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- Custom CSS Section -->
        <div v-show="section === 'scripts'" class="bg-gray-50 border border-gray-100 rounded-xl p-4 mb-6">
          <h4 class="text-base font-bold mb-4 text-gray-900">{{ $t('settings.extraSections.customCss') }}</h4>
          <div>
            <ScriptManager
              v-if="store.appConfig.customCssList"
              v-model="store.appConfig.customCssList"
              type="css"
              placeholder="/* 输入自定义 CSS 代码 */
.card-item {
  border-radius: 20px;
}"
              @change="store.updateCustomScripts()"
            />
            <div class="text-xs text-gray-500 mt-2">
              {{ $t('settings.extraSections.customCssTip') }}
            </div>
            <div class="mt-3 rounded-xl border border-gray-100 bg-white/70">
              <div class="px-3 py-2 text-xs font-bold text-gray-700">{{ $t('settings.extraSections.styleVariableTable') }}</div>
              <div
                class="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] gap-y-2 gap-x-3 px-3 pb-3 text-xs"
              >
                <div class="text-[10px] font-semibold text-gray-400">{{ $t('settings.extraSections.styleVarName') }}</div>
                <div class="text-[10px] font-semibold text-gray-400">{{ $t('settings.extraSections.styleVarDesc') }}</div>
                <div class="text-[10px] font-semibold text-gray-400">{{ $t('settings.extraSections.styleVarValue') }}</div>
                <template v-for="row in styleVariableRows" :key="row.name">
                  <div class="font-mono text-[11px] text-gray-700">{{ row.name }}</div>
                  <div class="text-gray-500">{{ row.desc }}</div>
                  <div class="font-mono text-[11px] text-gray-600">{{ row.value }}</div>
                </template>
              </div>
              <div
                class="flex items-center justify-between px-3 py-2 border-t border-gray-100 text-[10px] text-gray-500"
              >
                <span>{{ $t('settings.extraSections.styleVarContrast') }}{{ styleVariableStatus.contrast }}</span>
                <span>{{ $t('settings.extraSections.styleVarVisual') }}{{ styleVariableStatus.visual }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Custom JS Section -->
        <div v-show="section === 'scripts'" class="bg-gray-50 border border-gray-100 rounded-xl p-4 mb-6">
          <h4 class="text-base font-bold mb-4 text-gray-900">{{ $t('settings.extraSections.customJs') }}</h4>

          <div
            v-if="!store.appConfig.customJsDisclaimerAgreed"
            class="p-4 bg-white rounded-lg border border-gray-200 shadow-sm"
          >
            <h5 class="font-bold text-gray-700 mb-2 flex items-center gap-2">{{ $t('settings.extraSections.jsDisclaimerTitle') }}</h5>
            <div class="text-sm text-gray-600 mb-3 leading-relaxed">
              {{ $t('settings.extraSections.jsDisclaimerDesc1') }}
              <ul class="list-disc list-inside ml-2 mt-1 space-y-1 text-xs">
                <li>{{ $t('settings.extraSections.jsDisclaimerXss') }}</li>
                <li>{{ $t('settings.extraSections.jsDisclaimerCrash') }}</li>
                <li>{{ $t('settings.extraSections.jsDisclaimerLeak') }}</li>
              </ul>
            </div>
            <p class="text-sm text-gray-600 mb-4 font-bold">
              {{ $t('settings.extraSections.jsDisclaimerDesc2') }}
            </p>
            <label class="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                v-model="store.appConfig.customJsDisclaimerAgreed"
                class="w-4 h-4 text-gray-900 rounded border-gray-300 focus:ring-blue-400 accent-blue-400"
              />
              <span class="text-sm font-medium text-gray-700"
                >{{ $t('settings.extraSections.jsDisclaimerAgree') }}</span
              >
            </label>
          </div>

          <div v-else>
            <ScriptManager
              v-if="store.appConfig.customJsList"
              v-model="store.appConfig.customJsList"
              type="js"
              placeholder="// 输入自定义 JS 代码
console.log('Hello from Custom JS!');
document.querySelector('.card-item').addEventListener('click', () => {
  alert('Clicked!');
});"
              @change="store.updateCustomScripts()"
            />
            <div class="text-xs text-gray-500 mt-2 flex justify-between items-center">
              <span>{{ $t('settings.extraSections.customJsTip') }}</span>
              <button
                @click="store.appConfig.customJsDisclaimerAgreed = false"
                class="text-xs text-gray-500 hover:text-gray-600 underline"
              >
                撤销免责声明并禁用
              </button>
            </div>
          </div>
        </div>

        <!-- Weather Service Settings -->
        <div v-show="section === 'weather'" class="bg-gray-50 border border-gray-100 rounded-xl p-4 mb-6">
          <div class="flex items-center justify-between mb-4">
            <h4 class="text-base font-bold text-gray-900">{{ $t('settings.extraSections.weatherServiceSettings') }}</h4>
          </div>
          <div class="space-y-3">
            <div>
              <label class="block text-xs font-bold text-gray-600 mb-2">{{ $t('settings.extraSections.weatherSourceSelect') }}</label>
              <div class="flex items-center gap-4 mb-3">
                <label class="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    v-model="store.appConfig.weatherSource"
                    value="uapi"
                    class="text-gray-900 accent-blue-400"
                  />
                  <span class="text-sm">{{ $t('settings.extraSections.openMeteo') }}</span>
                </label>
                <label class="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    v-model="store.appConfig.weatherSource"
                    value="amap"
                    class="text-gray-900 accent-blue-400"
                  />
                  <span class="text-sm">{{ $t('settings.extraSections.amapSource') }}</span>
                </label>
                <label class="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    v-model="store.appConfig.weatherSource"
                    value="qweather"
                    class="text-gray-900 accent-blue-400"
                  />
                  <span class="text-sm">{{ $t('settings.extraSections.qweatherSource') }}</span>
                </label>
              </div>

              <!-- OpenMeteo Settings -->
              <div v-if="(!store.appConfig.weatherSource || store.appConfig.weatherSource === 'uapi')" class="animate-fade-in mt-2 mb-4 p-3 bg-blue-50 rounded-lg border border-blue-100">
                <p class="text-xs text-blue-700 mb-2">
                  {{ $t('settings.extraSections.openMeteoDesc') }}
                </p>
                <div class="flex items-center gap-2">
                  <button
                    @click="testWeatherConnection('uapi')"
                    class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs rounded transition-colors flex items-center gap-1"
                    :disabled="isTestingWeather"
                  >
                    <span v-if="isTestingWeather" class="animate-spin text-xs">●</span>
                    {{ isTestingWeather ? $t('settings.extraSections.weatherTesting') : $t('settings.extraSections.weatherTestBtn') }}
                  </button>
                  <span
                    v-if="testWeatherResult"
                    class="text-xs"
                    :class="testWeatherResult.success ? 'text-green-600' : 'text-red-500'"
                  >
                    {{ testWeatherResult.message }}
                  </span>
                </div>
              </div>
            </div>

            <div v-if="store.appConfig.weatherSource === 'amap'" class="animate-fade-in">
              <label class="block text-xs font-bold text-gray-600 mb-1">{{ $t('settings.extraSections.amapApiKey') }}</label>
              <input
                v-model="store.appConfig.amapKey"
                class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:border-gray-900 outline-none"
                :placeholder="$t('settings.extraSections.placeholderAmapKey')"
              />
              <div class="flex items-center justify-between mt-2">
                <p class="text-[10px] text-gray-500">
                  {{ $t('settings.extraSections.applyForAmapKey') }}
                </p>
                <button
                  @click="addAmapWeatherWidget"
                  class="px-3 py-1 text-xs font-medium bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-100 transition-colors flex items-center gap-1"
                >
                  <span>+</span> {{ $t('settings.extraSections.addWeatherComponentToDesktop') }}
                </button>
              </div>
            </div>

            <div
              v-if="store.appConfig.weatherSource === 'qweather'"
              class="animate-fade-in space-y-2"
            >
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1">Project ID</label>
                <input
                  v-model="store.appConfig.qweatherProjectId"
                  class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:border-gray-900 outline-none"
                  placeholder="请输入 Project ID"
                />
              </div>
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1">Key ID</label>
                <input
                  v-model="store.appConfig.qweatherKeyId"
                  class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:border-gray-900 outline-none"
                  placeholder="请输入 Key ID"
                />
              </div>
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1">Private Key</label>
                <textarea
                  v-model="store.appConfig.qweatherPrivateKey"
                  class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:border-gray-900 outline-none min-h-[80px]"
                  placeholder="请输入 Private Key (需包含 -----BEGIN PRIVATE KEY----- 头尾)"
                ></textarea>
              </div>
              <p class="text-[10px] text-gray-500 mt-1">
                请前往
                <a
                  href="https://console.qweather.com/"
                  target="_blank"
                  class="text-gray-600 underline hover:text-gray-900"
                  >和风天气控制台</a
                >
                获取 JWT 凭证。
              </p>
              <div class="flex items-center gap-2 mt-2">
                <button
                  @click="testWeatherConnection('qweather')"
                  class="px-3 py-1.5 bg-gray-900 hover:bg-gray-800 text-white text-xs rounded transition-colors flex items-center gap-1"
                  :disabled="isTestingWeather"
                >
                  <span v-if="isTestingWeather" class="animate-spin text-xs">●</span>
                  {{ isTestingWeather ? "测试中..." : "测试连接" }}
                </button>
                <span
                  v-if="testWeatherResult"
                  class="text-xs"
                  :class="testWeatherResult.success ? 'text-gray-600' : 'text-gray-500'"
                >
                  {{ testWeatherResult.message }}
                </span>
              </div>
            </div>

            <div>
              <label class="block text-xs font-bold text-gray-600 mb-1">自定义天气源 URL</label>
              <input
                v-model="store.appConfig.weatherApiUrl"
                class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:border-gray-900 outline-none"
                placeholder="默认使用内置源，输入 URL 以自定义"
              />
              <p class="text-[10px] text-gray-500 mt-1">
                若填写，将直接请求该地址获取天气数据。返回格式需包含：
                <code>{ data: { temp, text, city, humidity, today: { min, max } } }</code>
              </p>
            </div>
          </div>
        </div>

        <!-- Webhook Settings -->
        <div v-show="section === 'webhook'" class="bg-gray-50 border border-gray-100 rounded-xl p-4">
          <div class="flex items-center justify-between mb-4">
            <h4 class="text-base font-bold text-gray-900">{{ $t('settings.extraSections.webhookSettings') }}</h4>
          </div>

          <div class="mb-6">
            <h5 class="font-bold text-gray-900 mb-2">{{ $t('settings.extraSections.webhookAddress') }}</h5>
            <div class="flex items-center gap-2 bg-white/60 p-2 rounded border border-gray-200">
              <code class="text-xs text-gray-600 flex-1 break-all">{{ getWebhookUrl() }}</code>
              <button
                @click="copyWebhookUrl"
                class="text-xs bg-blue-100 text-blue-600 px-2 py-1 rounded hover:bg-blue-200 font-bold transition-colors"
              >
                复制
              </button>
            </div>
            <p class="text-xs text-gray-500 mt-2">
              请在 STUN 穿透配置中，将全局 Webhook 的地址设置为上述地址，并使用以下配置：
            </p>

            <div class="mt-3 space-y-3 bg-white/60 p-3 rounded-lg border border-gray-200">
              <div>
                <div class="flex items-center gap-2 mb-1">
                  <span class="text-xs font-bold text-gray-700">{{ $t('settings.extraSections.webhookHeader') }}</span>
                </div>
                <code
                  class="block text-xs text-gray-600 font-mono bg-gray-50 p-1.5 rounded border border-gray-200"
                  >Content-Type: application/json</code
                >
              </div>
              <div>
                <div class="flex items-center gap-2 mb-1">
                  <span class="text-xs font-bold text-gray-700">{{ $t('settings.extraSections.webhookBody') }}</span>
                </div>
                <pre
                  class="text-xs text-gray-600 font-mono bg-gray-50 p-1.5 rounded border border-gray-200 whitespace-pre"
                >
{
  "stun": "success",
  "ip": "#{ip}",
  "port": "#{port}"
}</pre
                >
              </div>
            </div>
          </div>

          <div class="space-y-3">
            <h5 class="font-bold text-gray-900">{{ $t('settings.extraSections.latestStatus') }}</h5>
            <div
              v-if="store.luckyStunData && store.luckyStunData.data"
              class="grid grid-cols-2 gap-3"
            >
              <div class="bg-white/60 p-3 rounded-lg border border-gray-200">
                <div class="text-xs text-gray-500 mb-1">{{ $t('settings.extraSections.statusLabel') }}</div>
                <div
                  class="font-bold"
                  :class="
                    store.luckyStunData.data.stun === 'success'
                      ? 'text-gray-900'
                      : 'text-gray-500'
                  "
                >
                  {{ store.luckyStunData.data.stun || "未知" }}
                </div>
              </div>
              <div class="bg-white/60 p-3 rounded-lg border border-gray-200">
                <div class="text-xs text-gray-500 mb-1">{{ $t('settings.extraSections.pubIp') }}</div>
                <div class="font-bold text-gray-900 font-mono break-all">
                  {{ store.luckyStunData.data.ip || "-" }}
                </div>
              </div>
              <div class="bg-white/60 p-3 rounded-lg border border-gray-200">
                <div class="text-xs text-gray-500 mb-1">{{ $t('settings.extraSections.port') }}</div>
                <div class="font-bold text-gray-900">
                  {{ store.luckyStunData.data.port || "-" }}
                </div>
              </div>
              <div class="bg-white/60 p-3 rounded-lg border border-gray-200">
                <div class="text-xs text-gray-500 mb-1">{{ $t('settings.extraSections.updateTime') }}</div>
                <div class="text-xs text-gray-900">
                  {{ formatTime(store.luckyStunData.ts) }}
                </div>
              </div>
            </div>
            <div
              v-else
              class="text-center py-8 text-gray-400 text-sm bg-white rounded-xl border border-dashed border-gray-200"
            >
              {{ $t('settings.extraSections.noWebhookData') }}
            </div>
          </div>

          <div class="flex justify-end mt-4">
            <button
              @click="store.fetchLuckyStunData"
              class="text-sm text-gray-500 hover:text-gray-900 hover:underline flex items-center gap-1 font-bold transition-colors"
            >
              <span>🔄</span> {{ $t('settings.extraSections.refreshData') }}
            </button>
          </div>
        </div>

      </div>

      <div v-if="activeTab === 'account'" class="pref-form">
        <form v-if="!store.isLogged" class="pref-stack" @submit.prevent="handleLogin">
          <label for="pref-login">{{ $t('settings.extraSections.loginAsAdmin') }}</label>
          <input id="pref-login" v-model="passwordInput" type="password" autocomplete="current-password"
            :placeholder="$t('settings.extraSections.placeholderPasswordLogin')" />
          <button class="primary">{{ $t('settings.extraSections.loginBtn') }}</button>
        </form>
        <template v-else-if="section === 'profile'">
          <div class="pref-summary">
            <div>
              <strong>{{ store.username }}</strong>
              <small>{{ $t(hasAdminAccess ? 'settings.extraSections.admin' : 'settings.sections.username') }}</small>
            </div>
            <button @click="store.logout">{{ $t('settings.extraSections.logoutBtn') }}</button>
          </div>
          <div v-if="hasAdminAccess" class="pref-row wide">
            <div>{{ $t('settings.extraSections.systemMode') }} · {{ $t(store.systemConfig.authMode === 'single' ? 'settings.sections.singleUser' : 'settings.sections.multiUser') }}
              <small>{{ $t(store.systemConfig.authMode === 'single' ? 'settings.extraSections.singleModeHint' : 'settings.extraSections.multiModeHint') }}</small>
            </div>
            <button @click="toggleAuthMode">
              {{ $t('settings.extraSections.switchToMode', { mode: $t(store.systemConfig.authMode === 'single' ? 'settings.sections.multiUser' : 'settings.sections.singleUser') }) }}
            </button>
          </div>
          <div class="pref-stack">
            <label for="pref-password">{{ $t('settings.sections.changePassword') }}
              <small>{{ $t('settings.extraSections.modifyPasswordHint') }}</small>
            </label>
            <div class="pref-actions">
              <div class="relative flex-1 min-w-0">
                <input id="pref-password" v-model="newPasswordInput" :type="showPassword ? 'text' : 'password'"
                  autocomplete="new-password" :placeholder="$t('settings.extraSections.placeholderNewPassword')"
                  @keydown.enter="handleChangePassword" />
                <button type="button" class="pref-eye" @click="showPassword = !showPassword"
                  :title="$t(showPassword ? 'settings.extraSections.hidePassword' : 'settings.extraSections.showPassword')">
                  <svg
                    v-if="showPassword"
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke-width="1.5"
                    stroke="currentColor"
                    class="w-5 h-5"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"
                    />
                  </svg>
                  <svg
                    v-else
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke-width="1.5"
                    stroke="currentColor"
                    class="w-5 h-5"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z"
                    />
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                    />
                  </svg>
                </button>
              </div>
              <button class="primary" @click="handleChangePassword">{{ $t('settings.sections.changePassword') }}</button>
            </div>
          </div>
          <details v-if="hasAdminAccess">
            <summary>默认密码说明</summary>
            <small>{{ $t('settings.extraSections.defaultPasswords') }}</small>
          </details>
        </template>
        <template v-else-if="section === 'backup'">
          <div class="pref-row wide">
            <span>{{ $t('settings.extraSections.backupRestore') }}</span>
            <div class="pref-actions">
              <button :disabled="store.isSaving || isImporting" @click="triggerImport">{{ $t('settings.sections.importConfig') }}</button>
              <button class="primary" @click="handleExport">{{ $t('settings.sections.exportConfig') }}</button>
              <input ref="fileInput" type="file" accept=".navbak,.json" class="hidden" @change="handleFileChange" />
            </div>
          </div>
          <div v-if="hasAdminAccess" class="pref-row">
            <span>默认模板</span>
            <button @click="handleSaveAsDefault">{{ saveDefaultBtnText }}</button>
          </div>
          <div v-if="hasAdminAccess" class="pref-row">
            <span>图标缓存</span>
            <button data-testid="clean-icon-cache-btn" :disabled="isCleaningIconCache" @click="handleCleanIconCache">
              {{ isCleaningIconCache ? "正在扫描…" : "清理未使用图标缓存" }}
            </button>
          </div>
          <div class="pref-row">
            <span>重置配置<small>建议先导出当前配置。</small></span>
            <button class="danger" @click="handleReset">恢复初始化</button>
          </div>
        </template>
        <template v-else-if="section === 'versions'">
          <form class="pref-stack" @submit.prevent="saveVersion">
            <label for="pref-version">{{ $t('settings.sections.versionLabel') }}</label>
            <div class="pref-actions">
              <input id="pref-version" type="text" v-model="versionLabel" :placeholder="$t('settings.extraSections.placeholderVersionLabel')" />
              <button class="primary">{{ $t('settings.extraSections.saveAsVersion') }}</button>
            </div>
            <small>{{ $t(store.systemConfig.authMode === 'single' ? 'settings.extraSections.saveLocation' : 'settings.extraSections.saveLocationUser') }}</small>
          </form>
          <p class="pref-empty" v-if="loadingVersions">{{ $t('settings.extraSections.loadingVersions') }}</p>
          <p class="pref-empty" v-else-if="!versions.length">{{ $t('settings.extraSections.noVersionsSaved') }}</p>
          <div class="pref-row" v-for="v in versions" :key="v.id">
            <span>{{ v.label || $t('settings.extraSections.unnamedVersion') }}
              <small>{{ new Date(v.createdAt).toLocaleString() }} · {{ Math.round(v.size / 1024) }} KB</small>
            </span>
            <div class="pref-actions">
              <button @click="restoreVersion(v.id)">{{ $t('settings.sections.restore') }}</button>
              <button class="danger" @click="deleteVersion(v.id)">{{ $t('settings.sections.delete') }}</button>
            </div>
          </div>
        </template>
        <template v-else-if="canManageUsers && section === 'users'">
          <div class="pref-stack">
            <span>{{ $t('settings.sections.addUser') }}</span>
            <div class="pref-actions user-create">
              <input type="text" v-model="newUser" :placeholder="$t('settings.sections.username')" />
              <input type="password" v-model="newPwd" autocomplete="new-password" :placeholder="$t('settings.sections.password')" />
              <button class="primary" @click="handleAddUser">{{ $t('settings.sections.addUser') }}</button>
            </div>
          </div>
          <div v-for="u in userList" :key="u" class="pref-row">
            <span>{{ u }}</span>
            <small v-if="u === 'admin'">{{ $t('settings.extraSections.admin') }}</small>
            <button v-else class="danger" @click="handleDeleteUser(u)">{{ $t('settings.sections.delete') }}</button>
          </div>
          <div class="pref-stack">
            <label for="pref-key">{{ $t('settings.sections.licenseKey') }}</label>
            <div class="pref-actions">
              <input id="pref-key" type="text" v-model="licenseKey" :placeholder="$t('settings.extraSections.placeholderLicenseKey')" />
              <button @click="handleUploadLicense">{{ $t('settings.sections.import') }}</button>
            </div>
            <small>{{ $t('settings.extraSections.licenseKeyHint') }}</small>
          </div>
        </template>
      </div>
      <div v-if="activeTab === 'about'" class="pref-secondary">
        <div class="bg-white/60 border border-gray-100 rounded-xl p-4">
          <h5 class="text-sm font-bold text-gray-900 mb-2">{{ $t('settings.about.thanks') }}</h5>
          <div class="text-xs text-gray-600 leading-relaxed">
            <div class="text-sm">
              <span class="font-medium text-gray-800">{{ $t('settings.about.feeders') }}：</span>
              <span class="font-bold text-base text-gray-900">你应爱</span>；小浣熊；*俊；*牛社区主理人；*a；*甜蜜主理人；*坤；T*t;*O；*陈等
            </div>
            <div class="mt-2">
              <span class="font-medium text-gray-800">{{ $t('settings.about.specialThanks') }}：</span>
              Excel;徐大大;时也,命也;大星;友人A;汪仔饭;Assassin;多度;Wheezer;苍蝇炖粉条等
            </div>
          </div>
        </div>
        <div
          class="mt-4 bg-white/60 border border-gray-100 rounded-xl p-4 flex flex-row items-center justify-center gap-6"
        >
          <div
            class="text-lg font-bold text-gray-700"
            style="writing-mode: vertical-rl; text-orientation: mixed"
          >
            {{ $t('settings.about.feedAuthor') }}
          </div>
          <div class="flex flex-row flex-wrap items-start justify-center gap-6">
            <div class="flex flex-col items-center gap-2">
              <img
                src="/alipay.jpg"
                class="w-36 h-36 rounded-lg shadow-sm border border-gray-100 object-contain transition-all"
                alt="Alipay"
              />
              <span class="text-sm text-gray-500">{{ $t('settings.about.alipay') }}</span>
            </div>
            <div class="flex flex-col items-center gap-2">
              <img
                src="/wechat.jpg"
                class="w-36 h-36 rounded-lg shadow-sm border border-gray-100 object-contain transition-all"
                alt="WeChat"
              />
              <span class="text-sm text-gray-500">{{ $t('settings.about.wechat') }}</span>
            </div>
          </div>
        </div>

        <div class="mt-auto pt-4">
          <div class="bg-white/60 border border-gray-100 rounded-xl p-4">
            <div class="flex items-center justify-between gap-4">
              <div class="flex items-baseline gap-2">
                <span class="text-xs text-gray-500">{{ $t('settings.about.qqGroup') }}</span>
                <span class="text-lg text-gray-700 font-mono">613835409</span>
              </div>
              <div class="flex items-center gap-2">
                <span class="text-lg text-gray-400 font-mono">v{{ store.currentVersion }}</span>
              </div>
            </div>

            <div class="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
              <div class="text-xs text-gray-500">
                {{ $t('settings.about.officialSite') }}：
                <a
                  href="https://flatnas.top/"
                  target="_blank"
                  class="text-gray-600 underline hover:text-gray-900"
                >
                  https://flatnas.top/
                </a>
              </div>
              <div class="text-xs text-gray-500">
                {{ $t('settings.about.wiki') }}：
                <a
                  href="http://qdnas.icu/"
                  target="_blank"
                  class="text-gray-600 underline hover:text-gray-900"
                >
                  http://qdnas.icu/
                </a>
              </div>
              <div class="text-xs text-gray-500">
                {{ $t('settings.about.iconLibrary') }}：
                <a
                  href="https://nasicon.top/"
                  target="_blank"
                  class="text-gray-600 underline hover:text-gray-900"
                >
                  https://nasicon.top/
                </a>
              </div>
              <div class="text-xs text-gray-500">
                {{ $t('settings.about.iconLibrary2') }}：
                <a
                  href="https://2.nasicon.top/"
                  target="_blank"
                  class="text-gray-600 underline hover:text-gray-900"
                >
                  https://2.nasicon.top/
                </a>
              </div>
              <div class="text-xs text-gray-500">
                {{ $t('settings.about.iconLibrary3') }}：
                <a
                  href="https://4.nasicon.top/"
                  target="_blank"
                  class="text-gray-600 underline hover:text-gray-900"
                >
                  https://4.nasicon.top/
                </a>
              </div>
            </div>

            <div class="mt-4 flex items-center justify-end gap-6">
              <a
                href="https://github.com/Garry-QD/FlatNas"
                target="_blank"
                class="text-gray-700 hover:text-gray-900 hover:opacity-80 transition-opacity"
                title="GitHub"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  class="w-6 h-6"
                >
                  <path
                    d="M12 .296c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.385-1.332-1.754-1.332-1.754-1.09-.744.084-.729.084-.729 1.205.084 1.84 1.236 1.84 1.236 1.07 1.835 2.807 1.305 3.492.998.108-.776.418-1.305.762-1.604-2.665-.305-5.467-1.335-5.467-5.932 0-1.31.465-2.38 1.235-3.22-.135-.304-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23a11.52 11.52 0 013.003-.405c1.02.006 2.045.138 3.003.405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.872.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.922.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.296c0-6.627-5.373-12-12-12"
                  />
                </svg>
              </a>
              <a
                href="https://gitee.com/gjx0808/FlatNas"
                target="_blank"
                class="text-gray-700 hover:text-gray-900 hover:opacity-80 transition-opacity"
                title="Gitee"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  class="w-6 h-6"
                >
                  <path
                    fill-rule="evenodd"
                    clip-rule="evenodd"
                    d="M11.984 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0zm5.811 17.914l-.943-.896c-.342-.325-.92-.332-1.19-.026l-2.72 3.067a.772.772 0 0 1-1.05.09l-6.55-5.314a.775.775 0 0 1 .1-1.267l6.894-4.003a.775.775 0 0 1  1.03.22l2.214 3.285a.775.775 0 0 0 1.19.12l1.024-.967a.775.775 0 0 0 .08-1.02l-3.65-5.504a.775.775 0 0 0-1.17-.14l-8.78 7.32a.775.775 0 0 0-.15 1.08l7.87 6.38a.775.775 0 0 0 1.05-.09l3.58-4.034a.775.775 0 0 0 .02-1.08z"
                  />
                </svg>
              </a>
              <a
                href="https://hub.docker.com/r/qdnas/flatnas"
                target="_blank"
                class="text-blue-600 hover:text-blue-700 hover:opacity-80 transition-opacity"
                title="Docker"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  class="w-6 h-6"
                >
                  <path
                    d="M13.84 10.74H16v2.14h-2.16v-2.14zm-2.38 0h2.16v2.14h-2.16v-2.14zm-2.38 0h2.16v2.14H9.08v-2.14zm-2.38 0h2.16v2.14H6.7v-2.14zm2.38-2.32h2.16v2.14H9.08V8.42zm2.38 0h2.16v2.14h-2.16V8.42zm-2.38-2.32h2.16v2.14H9.08V6.1zM22.45 11.09c-.2-.14-.66-.28-1.2-.2a3.22 3.22 0 00-1.52.72 4.86 4.86 0 00-.98-1.6l-.22-.2-.2.22a4.42 4.42 0 00-.9 1.46 8.92 8.92 0 00-.56 2.1H1.53a.25.25 0 00-.24.28 8.47 8.47 0 001.14 3.24c1.22 1.86 3.22 2.8 5.98 2.8 5.98 0 10.4-2.76 12.16-7.56.66.04 2.08-.02 2.42-1.3.02-.06.18-.72-.54-1.06z"
                  />
                </svg>
              </a>
            </div>
          </div>
        </div>
      </div>

      <div v-if="activeTab === 'language'" class="pref-form">
        <div class="pref-language">
          <button v-for="locale in i18nStore.availableLocales" :key="locale"
            :aria-pressed="i18nStore.currentLocale === locale" @click="i18nStore.setLocale(locale, true)">
            <span>{{ LOCALE_FLAGS[locale] }}　{{ LOCALE_LABELS[locale] }}</span>
          </button>
        </div>
        <small>{{ $t('settings.language.tip') }}</small>
      </div>
    </SettingsShell>
    <WallpaperLibrary v-model:show="showWallpaperLibrary" @select="handleWallpaperSelect" />
  </OverlayMotion>
  <PasswordConfirmModal
    v-model:show="showPasswordConfirm"
    :title="confirmTitle"
    :on-success="onAuthSuccess"
  />

  <!-- Multi-User Warning Modal -->
  <OverlayMotion
    :show="showMultiUserWarning"
    :z-index="80"
    overlay-class="bg-black/40 backdrop-blur-sm p-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(1rem+env(safe-area-inset-bottom))]"
    panel-class="max-w-sm"
  >
    <div class="bg-white rounded-xl shadow-xl p-6 w-full border border-gray-100">
      <div class="flex items-center gap-3 mb-4">
        <div class="w-10 h-10 rounded-full bg-gray-100 flex items-center justify-center text-2xl">
          !
        </div>
        <h3 class="text-base font-bold text-gray-900">{{ $t('settings.extraSections.switchModeWarning') }}</h3>
      </div>

      <p class="text-sm text-gray-600 mb-6 leading-relaxed">
        请先导出配置！<br />
        切换到多用户模式会导致当前单用户配置丢失（数据隔离），是否确认继续？
      </p>

      <div class="flex gap-3">
        <button
          @click="showMultiUserWarning = false"
          class="flex-1 px-4 py-2.5 min-h-[44px] bg-gray-100 text-gray-600 rounded-lg text-sm font-bold hover:bg-gray-200 transition-colors"
        >
          取消
        </button>
        <button
          @click="
            showMultiUserWarning = false;
            requestAuth(() => performAuthModeSwitch('multi'), t('settings.messages.confirmSwitchAuth'));
          "
          class="flex-1 px-4 py-2.5 min-h-[44px] bg-gray-900 text-white rounded-lg text-sm font-bold hover:bg-gray-800 transition-colors shadow-md"
        >
          确认切换
        </button>
      </div>
    </div>
  </OverlayMotion>

  <!-- Delete Confirmation Modal -->
  <OverlayMotion
    :show="showDeleteWidgetConfirm"
    :z-index="70"
    overlay-class="bg-black/20 backdrop-blur-sm p-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(1rem+env(safe-area-inset-bottom))]"
    panel-class="max-w-sm"
  >
    <div class="bg-white rounded-xl shadow-xl p-6 w-full border border-gray-100">
      <h3 class="text-base font-bold text-gray-900 mb-2">{{ $t('settings.extraSections.confirmDeleteTitle') }}</h3>
      <p class="text-sm text-gray-500 mb-6">{{ $t('settings.extraSections.confirmDeleteWindowDesc') }}</p>
      <div class="flex gap-3">
        <button
          @click="showDeleteWidgetConfirm = false"
          class="flex-1 px-4 py-2 min-h-[44px] bg-gray-100 text-gray-600 rounded-lg text-sm font-bold hover:bg-gray-200 transition-colors"
        >
          取消
        </button>
        <button
          @click="confirmRemoveWidget"
          class="flex-1 px-4 py-2 min-h-[44px] bg-gray-900 text-white rounded-lg text-sm font-bold hover:bg-gray-800 transition-colors"
        >
          删除
        </button>
      </div>
    </div>
  </OverlayMotion>

  <OverlayMotion
    :show="showRenameModal"
    :z-index="90"
    overlay-class="bg-black/40 backdrop-blur-sm p-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(1rem+env(safe-area-inset-bottom))]"
    panel-class="max-w-sm"
  >
    <div class="bg-white rounded-xl shadow-xl w-full p-4 border border-gray-100">
      <div class="text-base font-bold text-gray-900">修改昵称</div>
      <div class="text-xs text-gray-500 mt-1">将同步更新到道理鱼音乐账户资料</div>

      <input
        v-model="newDisplayName"
        type="text"
        class="mt-3 w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:border-gray-900 outline-none"
        placeholder="请输入新的昵称"
        @keyup.enter="updateDisplayName"
      />

      <div class="mt-4 flex justify-end gap-2">
        <button
          @click="showRenameModal = false"
          class="px-4 py-2 min-h-[44px] text-gray-600 hover:bg-gray-100 rounded-lg text-sm transition-colors"
        >
          取消
        </button>
        <button
          @click="updateDisplayName"
          :disabled="isUpdatingProfile"
          class="px-4 py-2 min-h-[44px] bg-gray-900 text-white rounded-lg text-sm font-bold hover:bg-gray-800 disabled:opacity-50 transition-colors"
        >
          {{ isUpdatingProfile ? "保存中..." : "保存" }}
        </button>
      </div>
    </div>
  </OverlayMotion>

  <!-- 独立的宽屏 Docker 容器管理弹窗 -->
  <DockerManageModal v-model:show="showDockerManageModal" :widget="dockerWidget" />

</template>

<style scoped>
.pref-form small.weather-status {
  color: var(--accent);
  font-weight: 600;
}
.night-settings {
  color: #f8fafc;
}
.night-settings :deep(.bg-white\/90),
.night-settings :deep(.bg-white\/80),
.night-settings :deep(.bg-white\/70),
.night-settings :deep(.bg-white\/60),
.night-settings :deep(.bg-white),
.night-settings :deep(.bg-gray-50),
.night-settings :deep(.bg-gray-100),
.night-settings :deep(.bg-white\/90):hover,
.night-settings :deep(.bg-white\/80):hover,
.night-settings :deep(.bg-white\/70):hover,
.night-settings :deep(.bg-white\/60):hover,
.night-settings :deep(.bg-white):hover,
.night-settings :deep(.bg-gray-50):hover,
.night-settings :deep(.bg-gray-100):hover {
  background-color: rgba(15, 23, 42, 0.55) !important;
  backdrop-filter: blur(12px);
}
/* 夜间模式：侧栏等使用 hover:bg-gray-50 的按钮悬停时用深色背景，避免与浅色文字同色 */
.night-settings :deep(.hover\:bg-gray-50):hover,
.night-settings :deep(.hover\:bg-gray-100):hover {
  background-color: rgba(15, 23, 42, 0.55) !important;
  backdrop-filter: blur(8px);
}
.night-settings :deep(.text-gray-900),
.night-settings :deep(.text-gray-800),
.night-settings :deep(.text-gray-700),
.night-settings :deep(.text-gray-600),
.night-settings :deep(.text-gray-500),
.night-settings :deep(.text-gray-400) {
  color: #f8fafc !important;
}
.night-settings :deep(.border-gray-100),
.night-settings :deep(.border-gray-200),
.night-settings :deep(.border-gray-300),
.night-settings :deep(.border-gray-400) {
  border-color: rgba(255, 255, 255, 0.12) !important;
}
</style>
