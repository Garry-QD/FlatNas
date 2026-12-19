<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import { useEventBus, useStorage } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { useMainStore } from "@/stores/main";
import { FREE_CANVAS_GROUP_ID } from "@/utils/gridLayout";
import { isFreeCanvasGroup } from "@/utils/canvasMigration";
import { createDefaultWidgetList } from "@/utils/widgetUtils";
import {
  WIDGET_CATALOG,
  type WidgetCatalogItem,
  createCanvasWidgetConfig,
  getWidgetInstanceLabel,
  getWidgetShortBadge,
  isSingleOpenWidgetType,
  isUnknownWidgetType,
} from "@/utils/widgetRegistry";
import { toAppUrl } from "@/utils/runtimeUrls";
import OverlayMotion from "@/components/base/OverlayMotion.vue";
import ProxyToggle from "./ProxyToggle.vue";
import RssSettings from "./RssSettings.vue";
import SearchSettings from "./SearchSettings.vue";
import daoliyuLogo from "@/assets/daoliyu.svg";

// Widget catalog & registry imported from @/utils/widgetRegistry

const props = defineProps<{
  show: boolean;
  initialSectionId?: string;
}>();

const emit = defineEmits<{
  (e: "update:show", val: boolean): void;
  (e: "add-card", sectionId: string): void;
  (e: "add-widget", payload: { catalog: WidgetCatalogItem; sectionId: string }): void;
  (e: "move-widget-here", payload: { widgetId: string; sectionId: string }): void;
  (e: "locate-widget", widgetId: string): void;
  (e: "add-section"): void;
}>();

const { t } = useI18n();
const store = useMainStore();
const currentHour = ref(new Date().getHours());
let daylightTimer: number | null = null;
const updateHour = () => {
  currentHour.value = new Date().getHours();
};
const isNightTime = computed(() => currentHour.value >= 18 || currentHour.value < 6);
const isNightDaylightMode = computed(
  () => store.appConfig.daylightModeEnabled && isNightTime.value,
);
onMounted(() => {
  updateHour();
  if (daylightTimer) window.clearInterval(daylightTimer);
  daylightTimer = window.setInterval(updateHour, 60 * 1000);
});
onUnmounted(() => {
  if (daylightTimer) window.clearInterval(daylightTimer);
  daylightTimer = null;
});
const activeTab = ref<"canvas" | "single" | "multi">("canvas");
const selectedSectionId = ref(FREE_CANVAS_GROUP_ID);
const searchQuery = ref("");

watch(
  () => [props.show, props.initialSectionId] as const,
  ([open, secId]) => {
    if (open) {
      activeTab.value = "canvas";
      selectedSectionId.value = secId || FREE_CANVAS_GROUP_ID;
      searchQuery.value = "";
    }
  },
  { immediate: true },
);

const sectionOptions = computed(() => {
  const named = store.groups
    .filter((g) => !isFreeCanvasGroup(g))
    .map((g) => ({ id: g.id, title: g.title }));
  return [{ id: FREE_CANVAS_GROUP_ID, title: "自由画布 (顶部未分组区)" }, ...named];
});

const getWidgetPlacement = (type: string) => {
  const w = store.widgets.find((item) => item.type === type);
  if (!w) return { state: "missing" as const, widget: undefined, sectionTitle: "" };
  if (!w.enable) return { state: "disabled" as const, widget: w, sectionTitle: "" };
  const gid = w.groupId || FREE_CANVAS_GROUP_ID;
  if (gid === selectedSectionId.value) {
    return { state: "here" as const, widget: w, sectionTitle: "" };
  }
  const groupTitle =
    gid === FREE_CANVAS_GROUP_ID
      ? "自由画布"
      : store.groups.find((g) => g.id === gid)?.title || "其他分组";
  return { state: "elsewhere" as const, widget: w, sectionTitle: groupTitle };
};

const filteredCatalog = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return WIDGET_CATALOG;
  return WIDGET_CATALOG.filter(
    (item) =>
      item.name.toLowerCase().includes(q) ||
      item.desc.toLowerCase().includes(q) ||
      item.type.toLowerCase().includes(q),
  );
});

const close = () => emit("update:show", false);

const handleCreateCard = () => {
  const target = selectedSectionId.value;
  close();
  emit("add-card", target);
};

const handleAddSection = () => {
  close();
  emit("add-section");
};

const handleWidgetClick = (catalog: WidgetCatalogItem) => {
  const target = selectedSectionId.value;
  if (catalog.multi) {
    emit("add-widget", { catalog, sectionId: target });
    close();
    return;
  }
  const placement = getWidgetPlacement(catalog.type);
  if (placement.state === "here") return;
  if (placement.state === "elsewhere" && placement.widget) {
    emit("move-widget-here", { widgetId: placement.widget.id, sectionId: target });
    close();
    return;
  }
  emit("add-widget", { catalog, sectionId: target });
  close();
};

const handleRemoveWidget = (catalog: WidgetCatalogItem) => {
  const target = store.widgets.find((item) => item.type === catalog.type && item.enable);
  if (!target) return;
  target.enable = false;
  store.markDirty();
  void store.saveData();
};

// --- Single-open widgets management (derived from widgetRegistry SSOT) ---
const isSingleOpenWidget = (type: string) => isSingleOpenWidgetType(type);

const sortedWidgets = computed(() => {
  const list = [...store.widgets];
  const playerIndex = list.findIndex((w) => w.type === "player");
  if (playerIndex > -1) {
    const [player] = list.splice(playerIndex, 1);
    if (player) {
      list.unshift(player);
    }
  }
  return list;
});

const singleOpenWidgets = computed(() =>
  sortedWidgets.value.filter((w) => isSingleOpenWidget(w.type)),
);
const shouldShowSingleWidgetDiagnostic = computed(() => singleOpenWidgets.value.length <= 2);
const singleWidgetDiagnosticTypes = computed(() =>
  singleOpenWidgets.value.map((w) => w.type).join("、") || "无",
);

const editingOpacityId = ref<string | null>(null);
const showDeleteWidgetConfirm = ref(false);
const widgetToDeleteId = ref("");

const isUnknownWidget = (type: string) => isUnknownWidgetType(type);

const deleteWidget = (id: string) => {
  widgetToDeleteId.value = id;
  showDeleteWidgetConfirm.value = true;
};

const confirmRemoveWidget = () => {
  const index = store.widgets.findIndex((w) => w.id === widgetToDeleteId.value);
  if (index > -1) {
    store.widgets.splice(index, 1);
    store.markDirty();
    void store.saveData();
  }
  showDeleteWidgetConfirm.value = false;
  widgetToDeleteId.value = "";
};

const restoreMissingWidgets = () => {
  const defaultWidgets = createDefaultWidgetList(store.isLogged);
  let addedCount = 0;
  defaultWidgets.forEach((def) => {
    const exists = store.widgets.some((w) => w.type === def.type);
    if (!exists) {
      store.widgets.push(def);
      addedCount++;
    }
  });

  if (addedCount > 0) {
    store.markDirty();
    void store.saveData();
    alert(`${t("settings.messages.componentsRestored")} ${addedCount} ${t("settings.messages.missingComponents")}`);
  } else {
    alert(t("settings.messages.noMissingComponents"));
  }
};

const persistWidgetChange = () => {
  store.markDirty();
  void store.saveData();
};

const appendMultiOpenWidget = (
  type: string,
  idPrefix: string,
  dataOverrides?: Record<string, unknown>,
) => {
  const sectionId = selectedSectionId.value || FREE_CANVAS_GROUP_ID;
  const targetGroup =
    sectionId === FREE_CANVAS_GROUP_ID
      ? store.groups.find((g) => isFreeCanvasGroup(g))
      : store.groups.find((g) => g.id === sectionId);
  const newWidget = createCanvasWidgetConfig({
    type,
    sectionId,
    existingWidgets: store.widgets,
    existingCards: targetGroup?.items || [],
    group: targetGroup,
    appConfig: store.appConfig,
    colNum: store.appConfig.widgetAreaCols ?? 4,
    id: `${idPrefix}${Date.now()}`,
    dataOverrides,
  });
  store.widgets = [...store.widgets, newWidget];
  persistWidgetChange();
};

const addCustomCssWidget = () => {
  appendMultiOpenWidget("custom-css", "custom-css-", {
    title: t("settings.messages.customComponentTitle"),
    html: t("settings.messages.customComponentHtml"),
    css: ".my-custom-component {\n  padding: 10px;\n  background: linear-gradient(to right, #e0eafc, #cfdef3);\n  border-radius: 8px;\n  text-align: center;\n  height: 100%;\n  display: flex;\n  flex-direction: column;\n  justify-content: center;\n}\n.my-custom-component h3 {\n  margin: 0 0 5px 0;\n  color: #333;\n}",
  });
};

// --- Multi-open widgets management (migrated from SettingsModal) ---
const browserHelperDownloadUrl = computed(() => toAppUrl("/flatnas-helper.zip"));
const tempInputs = ref<Record<string, string>>({});

const handleLocateWidget = (widgetId: string) => {
  emit("locate-widget", widgetId);
};

const updateWidgetAlias = (w: { alias?: string }, value: string) => {
  const trimmed = value.trim();
  w.alias = trimmed || undefined;
  persistWidgetChange();
};

const updateTempInput = (key: string, value: string) => {
  tempInputs.value[key] = value;
};

const confirmTempInput = (w: { data?: Record<string, unknown> }, field: string, key: string) => {
  if (tempInputs.value[key] !== undefined) {
    if (!w.data) w.data = {};
    w.data[field] = tempInputs.value[key];
    persistWidgetChange();
    delete tempInputs.value[key];
  }
};

const addIframeWidget = () => {
  appendMultiOpenWidget("iframe", "w-");
};

const addAmapWeatherWidget = () => {
  appendMultiOpenWidget("amap-weather", "amap-weather-");
  alert(t("settings.messages.weatherAdded"));
};

const addCountdownWidget = () => {
  appendMultiOpenWidget("countdown", "w-cd-", {
    title: "重要时刻",
  });
};

const addCountUpWidget = () => {
  appendMultiOpenWidget("countup", "w-cup-");
};

// Music Player Controls
const musicVolume = useStorage<number>("flat-nas-music-volume", 0.7);
const musicVolumePercent = computed({
  get: () => Math.round((musicVolume.value ?? 0.7) * 100),
  set: (val: number) => {
    const v = Number.isFinite(val) ? val : 70;
    musicVolume.value = Math.min(1, Math.max(0, v / 100));
  },
});
const uploadStatus = ref("");
const musicManagerOpen = ref(false);
const isMusicListLoading = ref(false);
const musicFiles = ref<string[]>([]);
const musicManagerStatus = ref("");
const musicChanged = useEventBus<void>("flatnas:music-changed");

const fetchMusicFiles = async () => {
  isMusicListLoading.value = true;
  musicManagerStatus.value = "";
  try {
    const res = await fetch("/api/music-list", { headers: store.getHeaders() });
    if (!res.ok) throw new Error(String(res.status));
    const list = (await res.json()) as unknown;
    musicFiles.value = Array.isArray(list) ? list.map((x) => String(x)) : [];
  } catch {
    musicFiles.value = [];
    musicManagerStatus.value = t("settings.messages.fetchFailed");
  } finally {
    isMusicListLoading.value = false;
  }
};

const toggleMusicManager = async () => {
  musicManagerOpen.value = !musicManagerOpen.value;
  if (musicManagerOpen.value) {
    await fetchMusicFiles();
  }
};

const deleteMusicFile = async (filePath: string) => {
  if (!filePath) return;
  try {
    const res = await fetch("/api/music", {
      method: "DELETE",
      headers: store.getHeaders(),
      body: JSON.stringify({ path: filePath }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || String(res.status));
    }
    musicChanged.emit();
    await fetchMusicFiles();
  } catch (e: unknown) {
    console.error(e);
    const msg = e instanceof Error ? e.message : String(e);
    alert(`${t("settings.messages.deleteFailed")}: ${msg}`);
  }
};

const uploadMusic = async (event: Event) => {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = "";
  if (!files.length) return;

  const formData = new FormData();
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (file) {
      formData.append("files", file);
    }
  }

  uploadStatus.value = `${t("settings.messages.uploading")} ${files.length} ${t("settings.messages.files")}`;
  try {
    const headers = store.getHeaders();
    delete headers["Content-Type"];

    const res = await fetch("/api/music/upload", {
      method: "POST",
      headers,
      body: formData,
    });
    const data = await res.json();
    if (res.ok && data.success && data.count > 0) {
      musicChanged.emit();
      uploadStatus.value = `${t("settings.messages.uploadSuccess")} ${data.count} ${t("settings.messages.files")}`;
      if (data.errors?.length) uploadStatus.value += " · " + data.errors.join("；");
      if (musicManagerOpen.value) {
        await fetchMusicFiles();
      }
      setTimeout(() => {
        uploadStatus.value = "";
      }, 3000);
    } else {
      uploadStatus.value = `${t("settings.messages.uploadFailed")}: ${data.error || t("settings.messages.weatherUnknown")}`;
    }
  } catch (e) {
    console.error(e);
    uploadStatus.value = t("settings.messages.uploadError");
  }
};
</script>

<template>
  <OverlayMotion
    :show="show"
    :z-index="70"
    close-on-overlay
    overlay-class="bg-black/30 backdrop-blur-sm p-3"
    :panel-class="activeTab === 'canvas' ? 'max-w-2xl' : 'max-w-4xl'"
    @close="close"
  >
    <div
      class="add-canvas-panel flex flex-col max-h-[calc(100dvh-2rem)] backdrop-blur-xl rounded-2xl shadow-2xl w-full overflow-hidden"
      :class="isNightDaylightMode ? 'night-settings bg-slate-900/60 text-slate-100 border border-white/10' : 'bg-white/90'"
    >
      <div class="shrink-0 px-2 sm:px-6 py-2 sm:py-4 border-b border-gray-100 flex items-center justify-between bg-gray-50/50 gap-4">
        <div class="min-w-0 hidden sm:block">
          <h3 class="text-lg font-bold text-gray-900">添加与管理组件 / 卡片</h3>
          <p class="text-xs text-gray-500 mt-0.5">卡片与组件可任意放入同一网格，也可统一管理单开与多开组件</p>
        </div>
        <div class="flex items-center gap-2 shrink-0 max-sm:w-full">
          <div class="add-tabs max-sm:flex-1 flex bg-gray-100 p-1 rounded-xl text-xs font-bold">
            <button
              type="button"
              @click="activeTab = 'canvas'"
              class="px-3 py-1.5 rounded-lg transition-all"
              :data-active-tab="activeTab === 'canvas' ? 'true' : undefined"
              :class="activeTab === 'canvas' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'"
            >
              添加到画布
            </button>
            <button
              type="button"
              @click="activeTab = 'single'"
              class="px-3 py-1.5 rounded-lg transition-all"
              :data-active-tab="activeTab === 'single' ? 'true' : undefined"
              :class="activeTab === 'single' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'"
            >
              {{ $t("settings.tabs.widgets") }}
            </button>
            <button
              type="button"
              @click="activeTab = 'multi'"
              class="px-3 py-1.5 rounded-lg transition-all"
              :data-active-tab="activeTab === 'multi' ? 'true' : undefined"
              :class="activeTab === 'multi' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'"
            >
              {{ $t("settings.tabs.universalWindow") }}
            </button>
          </div>
          <button
            type="button"
            @click="close"
            aria-label="关闭添加面板"
            class="w-8 h-8 rounded-full text-gray-400 hover:text-gray-700 hover:bg-gray-200/70 flex items-center justify-center text-xl leading-none transition-colors"
          >
            &times;
          </button>
        </div>
      </div>

      <div v-if="activeTab === 'canvas'" class="p-5 space-y-5 max-h-[75vh] overflow-y-auto">
        <!-- Target Section & Quick Actions -->
        <div class="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between bg-blue-50/70 border border-blue-100 rounded-xl p-3.5">
          <div class="flex items-center gap-2 flex-1 min-w-0">
            <span class="text-xs font-bold text-blue-900 whitespace-nowrap">放入区域:</span>
            <select
              v-model="selectedSectionId"
              class="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-blue-200 bg-white text-sm font-medium text-gray-800 outline-none focus:border-blue-500"
            >
              <option v-for="sec in sectionOptions" :key="sec.id" :value="sec.id">
                {{ sec.title }}
              </option>
            </select>
          </div>
          <div class="add-actions flex items-center gap-2 shrink-0">
            <button
              type="button"
              @click="handleCreateCard"
              class="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm transition-colors flex items-center gap-1.5"
            >
              <span>➕</span> 新建应用卡片
            </button>
            <button
              type="button"
              @click="handleAddSection"
              class="px-3.5 py-2 rounded-xl bg-white hover:bg-gray-100 text-gray-700 border border-gray-200 text-xs font-bold transition-colors flex items-center gap-1"
            >
              <span>📁</span> 新建分组
            </button>
          </div>
        </div>

        <!-- Widget Search -->
        <div class="flex items-center justify-between gap-3">
          <h4 class="text-sm font-bold text-gray-800 shrink-0">功能组件库</h4>
          <input
            v-model="searchQuery"
            type="search"
            placeholder="搜索组件名称或功能..."
            class="w-full max-w-xs px-3 py-1.5 text-sm rounded-xl border border-gray-200 focus:border-blue-500 outline-none"
          />
        </div>

        <!-- Widget Grid -->
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div
            v-for="cat in filteredCatalog"
            :key="cat.type"
            class="flex items-center justify-between gap-3 p-3 rounded-xl border border-gray-200 hover:border-blue-300 hover:bg-blue-50/30 transition-all"
          >
            <div class="flex items-center gap-3 min-w-0">
              <div class="w-10 h-10 rounded-xl bg-gray-100 flex items-center justify-center text-xl shrink-0">
                {{ cat.icon }}
              </div>
              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <span class="text-sm font-bold text-gray-900 truncate">{{ cat.name }}</span>
                  <span
                    v-if="cat.multi"
                    class="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 font-medium shrink-0"
                  >
                    可多开
                  </span>
                </div>
                <p class="text-xs text-gray-500 truncate">{{ cat.desc }}</p>
              </div>
            </div>

            <div class="shrink-0">
              <button
                v-if="cat.multi"
                type="button"
                @click="handleWidgetClick(cat)"
                class="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
              >
                添加
              </button>
              <template v-else>
                <button
                  v-if="getWidgetPlacement(cat.type).state === 'here'"
                  type="button"
                  data-testid="remove-widget-from-here"
                  @click="handleRemoveWidget(cat)"
                  class="px-3 py-1.5 rounded-lg bg-red-50 hover:bg-red-500 text-red-600 hover:text-white border border-red-200 text-xs font-bold transition-colors"
                >
                  删除
                </button>
                <button
                  v-else-if="getWidgetPlacement(cat.type).state === 'elsewhere'"
                  type="button"
                  @click="handleWidgetClick(cat)"
                  class="px-2.5 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-800 text-xs font-bold transition-colors"
                  :title="`当前在「${getWidgetPlacement(cat.type).sectionTitle}」，点击移入此区域`"
                >
                  移入此区
                </button>
                <button
                  v-else
                  type="button"
                  @click="handleWidgetClick(cat)"
                  class="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
                >
                  添加
                </button>
              </template>
            </div>
          </div>
        </div>
      </div>

      <!-- Single-Open Widgets Tab -->
      <div v-else-if="activeTab === 'single'" class="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
        <div class="flex items-center justify-between mb-2">
          <h4 class="text-base font-bold text-gray-900 border-l-4 border-gray-900 pl-3">
            {{ $t("settings.sections.desktopWidgets") }}
          </h4>
          <div class="flex items-center gap-3 text-xs">
            <button
              type="button"
              @click="restoreMissingWidgets"
              class="text-gray-600 hover:text-gray-900 underline"
            >
              恢复默认组件
            </button>
          </div>
        </div>

        <div
          v-if="shouldShowSingleWidgetDiagnostic"
          class="rounded-xl border border-amber-200 bg-amber-50/80 p-4 text-sm text-amber-900"
        >
          <div class="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div class="space-y-1">
              <div class="font-bold">{{ $t("settings.sections.singleWidgetDiagnostic") }}</div>
              <p class="text-xs leading-relaxed text-amber-800">
                {{
                  $t("settings.sections.singleWidgetDiagnosticDesc", {
                    count: singleOpenWidgets.length,
                    total: store.widgets.length,
                    types: singleWidgetDiagnosticTypes,
                  })
                }}
              </p>
            </div>
            <button
              type="button"
              @click="restoreMissingWidgets"
              class="shrink-0 rounded-lg bg-amber-600 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-amber-700"
            >
              恢复默认组件
            </button>
          </div>
        </div>

        <!-- Single-Open Widgets Grid -->
        <div class="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4">
          <template v-for="w in singleOpenWidgets" :key="w.id">
            <div
              :class="[
                'border border-gray-100 rounded-xl bg-gray-50/70 hover:bg-white hover:shadow-md transition-all relative',
                w.type === 'player'
                  ? 'col-span-2 md:col-span-4 flex flex-col gap-3 p-4 md:grid md:grid-cols-[auto_1fr_auto] md:items-center md:gap-4'
                  : 'flex flex-col items-stretch gap-2 p-3',
              ]"
            >
              <button
                v-if="isUnknownWidget(w.type)"
                type="button"
                @click="deleteWidget(w.id)"
                class="absolute top-1 right-1 w-5 h-5 flex items-center justify-center bg-gray-100 hover:bg-gray-200 text-gray-600 rounded-full text-xs transition-colors z-20"
                :title="$t('settings.sections.deleteWidget')"
              >
                ✕
              </button>

              <template v-if="w.type === 'player'">
                <div class="flex items-center gap-3 flex-shrink-0">
                  <div
                    class="w-10 h-10 rounded-full bg-white flex items-center justify-center text-sm font-medium text-gray-700 shadow-sm"
                  >
                    {{ $t("settings.widgetAbbr.player") }}
                  </div>
                  <span class="font-bold text-gray-700 text-sm">{{ $t("settings.sections.randomMusic") }}</span>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <label
                    class="px-3 py-1.5 text-gray-700 text-xs rounded-lg cursor-pointer transition-colors flex items-center gap-1 whitespace-nowrap bg-white border border-gray-200 hover:bg-gray-100"
                  >
                    <span>{{ $t("settings.sections.uploadMusic") }}</span>
                    <input
                      type="file"
                      accept=".mp3,.flac,.wav,.m4a,.ogg"
                      class="hidden"
                      multiple
                      @change="uploadMusic"
                    />
                  </label>
                  <button
                    type="button"
                    @click="toggleMusicManager"
                    class="px-3 py-1.5 text-gray-700 text-xs rounded-lg cursor-pointer transition-colors flex items-center gap-1 whitespace-nowrap bg-white border border-gray-200 hover:bg-gray-100"
                  >
                    {{ musicManagerOpen ? $t("settings.sections.collapseFiles") : $t("settings.sections.fileManagement") }}
                    ({{ musicFiles.length }})
                  </button>
                  <span
                    v-if="uploadStatus"
                    class="text-xs"
                    :class="
                      uploadStatus.includes(t('settings.messages.uploadFailed')) || uploadStatus.includes('失败')
                        ? 'text-red-500'
                        : 'text-green-500'
                    "
                    >{{ uploadStatus }}</span
                  >
                </div>
                <div class="flex flex-col items-stretch gap-2 md:items-end">
                  <div class="flex items-center gap-2 justify-end">
                    <span class="text-xs text-gray-500 whitespace-nowrap">{{ $t("settings.sections.musicVolume") }}</span>
                    <input
                      v-model.number="musicVolumePercent"
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      class="w-28 h-1 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-blue-400"
                    />
                  </div>
                  <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div class="flex flex-col items-center gap-0.5">
                      <span class="text-[10px] text-gray-400 scale-90">{{ $t("settings.sections.publicAccess") }}</span>
                      <label class="relative inline-flex items-center cursor-pointer" :title="$t('settings.sections.publicAccess')">
                        <input type="checkbox" v-model="w.isPublic" class="sr-only peer" @change="persistWidgetChange()" />
                        <div
                          class="w-7 h-4 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-blue-500"
                        ></div>
                      </label>
                    </div>
                    <div class="flex flex-col items-center gap-0.5">
                      <span class="text-[10px] text-gray-400 scale-90">{{ $t("settings.sections.enabled") }}</span>
                      <label class="relative inline-flex items-center cursor-pointer" :title="$t('settings.sections.enabled')">
                        <input type="checkbox" v-model="w.enable" class="sr-only peer" @change="persistWidgetChange()" />
                        <div
                          class="w-7 h-4 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-green-500"
                        ></div>
                      </label>
                    </div>
                    <div class="flex flex-col items-center gap-0.5">
                      <span class="text-[10px] text-gray-400 scale-90">{{ $t("settings.sections.mobileAccess") }}</span>
                      <label class="relative inline-flex items-center cursor-pointer" :title="$t('settings.sections.mobileAccess')">
                        <input
                          type="checkbox"
                          :checked="!w.hideOnMobile"
                          class="sr-only peer"
                          @change="
                            (e) => {
                              w.hideOnMobile = !(e.target as HTMLInputElement).checked;
                              persistWidgetChange();
                            }
                          "
                        />
                        <div
                          class="w-7 h-4 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-orange-500"
                        ></div>
                      </label>
                    </div>
                    <div class="flex flex-col items-center gap-0.5">
                      <span class="text-[10px] text-gray-400 scale-90">{{ $t("settings.sections.autoPlay") }}</span>
                      <label class="relative inline-flex items-center cursor-pointer" :title="$t('settings.sections.autoPlayTitle')">
                        <input
                          type="checkbox"
                          v-model="store.appConfig.autoPlayMusic"
                          @change="persistWidgetChange()"
                          class="sr-only peer"
                        />
                        <div
                          class="w-7 h-4 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-blue-600"
                        ></div>
                      </label>
                    </div>
                  </div>
                </div>
                <div v-if="musicManagerOpen" class="md:col-start-1 md:col-span-3 space-y-2">
                  <div class="flex items-center gap-2">
                    <button
                      type="button"
                      @click="fetchMusicFiles"
                      class="px-3 py-1.5 bg-gray-100 text-gray-700 text-xs rounded-lg cursor-pointer hover:bg-gray-200 transition-colors flex items-center gap-1 whitespace-nowrap"
                      :disabled="isMusicListLoading"
                    >
                      {{ isMusicListLoading ? $t("settings.sections.refreshing") : $t("settings.sections.refreshList") }}
                    </button>
                    <span v-if="musicManagerStatus" class="text-xs text-red-500">{{ musicManagerStatus }}</span>
                    <span v-else class="text-xs text-gray-500">{{
                      $t("settings.sections.totalFiles", { count: musicFiles.length })
                    }}</span>
                  </div>
                  <div class="border border-gray-100 rounded-xl bg-gray-50 p-3 max-h-44 overflow-auto">
                    <div v-if="isMusicListLoading" class="text-xs text-gray-500">
                      {{ $t("settings.extraSections.loadingVersions") }}
                    </div>
                    <div v-else-if="musicFiles.length === 0" class="text-xs text-gray-500">
                      {{ $t("settings.sections.noMusicFiles") }}
                    </div>
                    <div v-else class="space-y-1">
                      <div v-for="f in musicFiles" :key="f" class="flex items-center gap-2 text-xs">
                        <span class="flex-1 truncate text-gray-700" :title="f">{{ f }}</span>
                        <button
                          type="button"
                          class="px-2 py-1 rounded-md bg-red-50 text-red-600 hover:bg-red-100 transition-colors"
                          @click="deleteMusicFile(f)"
                        >
                          {{ $t("settings.sections.delete") }}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </template>

              <template v-else>
                <div
                  class="flex flex-col items-center gap-1.5 scale-100 cursor-pointer hover:bg-gray-100/70 rounded-lg transition-colors w-full py-1"
                  @click="editingOpacityId = w.id"
                  :title="$t('settings.sections.clickToStyle')"
                >
                  <template v-if="editingOpacityId === w.id">
                    <div class="w-full px-2" @click.stop>
                      <label class="text-[10px] text-gray-500 block mb-1">
                        {{ $t("settings.sections.opacity") }}
                        {{ Math.round((w.opacity ?? (w.type === "search" ? 0.9 : 1)) * 100) }}%
                      </label>
                      <input
                        type="range"
                        min="0.1"
                        max="1"
                        step="0.1"
                        :value="w.opacity ?? (w.type === 'search' ? 0.9 : 1)"
                        @input="
                          (e) => {
                            w.opacity = parseFloat((e.target as HTMLInputElement).value);
                            persistWidgetChange();
                          }
                        "
                        class="w-full h-1 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-blue-400"
                      />
                      <div class="flex items-center justify-between mt-2 gap-2">
                        <label class="text-[10px] text-gray-500">{{ $t("settings.sections.textColor") }}</label>
                        <div class="flex items-center gap-2">
                          <input
                            type="color"
                            :value="w.textColor || (w.type === 'search' ? '#111827' : '#374151')"
                            @input="
                              (e) => {
                                w.textColor = (e.target as HTMLInputElement).value;
                                persistWidgetChange();
                              }
                            "
                            class="w-5 h-5 p-0 border-0 rounded-full cursor-pointer overflow-hidden shadow-sm"
                            :title="$t('settings.extraSections.selectColor')"
                          />
                          <button
                            v-if="w.textColor"
                            type="button"
                            @click.stop="
                              w.textColor = undefined;
                              persistWidgetChange();
                            "
                            class="text-[10px] text-red-400 hover:text-red-600"
                            :title="$t('settings.extraSections.resetColor')"
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        @click.stop="editingOpacityId = null"
                        class="mt-2 text-xs text-gray-600 hover:text-gray-900 w-full text-center border-t border-gray-100 pt-1"
                      >
                        {{ $t("settings.sections.done") }}
                      </button>
                    </div>
                  </template>
                  <template v-else>
                    <div
                      class="w-9 h-9 rounded-full bg-white flex items-center justify-center text-xs font-medium text-gray-700 shadow-sm"
                    >
                      <img v-if="w.type === 'music'" :src="daoliyuLogo" class="w-6 h-6 object-contain" />
                      <template v-else>
                        {{ $t(`settings.widgetAbbr.${w.type}`, w.type) }}
                      </template>
                    </div>
                    <span class="font-bold text-gray-700 text-xs leading-snug text-center truncate w-full px-1">
                      {{
                        w.type === "custom-css"
                          ? w.data?.title || $t("settings.widgetTypes.custom-css")
                          : $t(`settings.widgetTypes.${w.type}`, `未知组件 (${w.type})`)
                      }}
                    </span>
                  </template>
                </div>

                <div class="grid grid-cols-3 gap-1.5 w-full mt-1">
                  <div class="flex flex-col items-center gap-0.5">
                    <span class="text-[10px] text-gray-400 scale-90">公开</span>
                    <label class="relative inline-flex items-center cursor-pointer" title="公开">
                      <input type="checkbox" v-model="w.isPublic" class="sr-only peer" @change="persistWidgetChange()" />
                      <div
                        class="w-7 h-4 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-blue-500"
                      ></div>
                    </label>
                  </div>
                  <div class="flex flex-col items-center gap-0.5">
                    <span class="text-[10px] text-gray-400 scale-90">启用</span>
                    <label class="relative inline-flex items-center cursor-pointer" title="启用">
                      <input type="checkbox" v-model="w.enable" class="sr-only peer" @change="persistWidgetChange()" />
                      <div
                        class="w-7 h-4 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-green-500"
                      ></div>
                    </label>
                  </div>
                  <div class="flex flex-col items-center gap-0.5">
                    <span class="text-[10px] text-gray-400 scale-90">手机</span>
                    <label class="relative inline-flex items-center cursor-pointer" title="手机">
                      <input
                        type="checkbox"
                        :checked="!w.hideOnMobile"
                        class="sr-only peer"
                        @change="
                          (e) => {
                            w.hideOnMobile = !(e.target as HTMLInputElement).checked;
                            persistWidgetChange();
                          }
                        "
                      />
                      <div
                        class="w-7 h-4 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-orange-500"
                      ></div>
                    </label>
                  </div>
                </div>
              </template>
            </div>
          </template>
        </div>

        <div class="border-2 border-gray-900 rounded-xl p-4 mt-6 bg-white/80">
          <h4 class="text-base font-bold text-gray-900 mb-4 flex items-center gap-2">
            高级组件配置
          </h4>
          <div class="space-y-8">
            <RssSettings />
            <div class="border-t border-gray-200"></div>
            <SearchSettings />
          </div>
        </div>
      </div>

      <!-- Multi-Open Widgets Tab -->
      <div v-else class="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
        <!-- Universal Window Widget Section -->
        <div class="flex items-center justify-between mb-4 border-b border-gray-200/70 pb-4">
          <div class="flex items-center gap-2">
            <h4 class="text-base font-bold text-gray-900 border-l-4 border-gray-900 pl-3">
              {{ $t("settings.extraSections.universalWindow") }}
            </h4>
            <span class="text-xs text-gray-600 px-2 py-1 rounded-full bg-gray-100/80 border border-gray-200/70">{{
              $t("settings.extraSections.multiOpen")
            }}</span>
            <button
              type="button"
              @click="addIframeWidget"
              class="px-3 py-1.5 text-xs font-medium text-gray-900 rounded-lg transition-colors flex items-center gap-1 ml-2 bg-white/80 border border-gray-200 hover:bg-white"
            >
              <span class="text-base leading-none">+</span> {{ $t("settings.extraSections.addWindow") }}
            </button>
          </div>
        </div>

        <template v-for="w in store.widgets" :key="'iframe-' + w.id">
          <div
            v-if="w.type === 'iframe'"
            class="flex flex-col gap-3 p-4 border border-gray-200/70 rounded-xl bg-white/65 hover:bg-white/85 hover:shadow-md transition-all"
          >
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-4">
                <div
                  class="w-10 h-10 rounded-full bg-white flex items-center justify-center text-sm font-medium text-gray-700 shadow-sm"
                >
                  {{ $t("settings.widgetAbbr.iframe") }}
                </div>
                <div class="flex flex-col">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="font-bold text-gray-700">{{ $t("settings.extraSections.universalWindow") }}</span>
                    <button
                      type="button"
                      data-testid="locate-multi-widget"
                      :disabled="!w.enable"
                      @click="handleLocateWidget(w.id)"
                      class="px-2 py-0.5 rounded-full text-[11px] font-semibold border transition-colors"
                      :class="w.enable ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100 cursor-pointer' : 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'"
                      :title="w.enable ? '点击定位到画布对应实例' : '组件未启用，无法定位'"
                    >
                      {{ getWidgetInstanceLabel(w, store.widgets) }}
                    </button>
                  </div>
                  <span class="text-[10px] text-gray-400 font-mono">ID: {{ w.id }}</span>
                </div>
              </div>
              <div class="flex items-center gap-4">
                <button
                  type="button"
                  :disabled="!w.enable"
                  @click="handleLocateWidget(w.id)"
                  class="text-indigo-600 hover:text-indigo-700 disabled:text-gray-300 text-xs px-1.5"
                  :title="w.enable ? '在画布中高亮定位' : '组件未启用'"
                >
                  定位
                </button>
                <button
                  type="button"
                  @click="deleteWidget(w.id)"
                  class="text-red-500 hover:text-red-600 text-xs underline px-2"
                  :title="$t('settings.extraSections.deleteWindow')"
                >
                  {{ $t("settings.extraSections.modalDelete") }}
                </button>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.publicAccess") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      v-model="w.isPublic"
                      class="sr-only peer"
                      @change="persistWidgetChange()"
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-500"
                    ></div>
                  </label>
                </div>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.mobileAccess") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      :checked="!w.hideOnMobile"
                      class="sr-only peer"
                      @change="
                        (e) => {
                          w.hideOnMobile = !(e.target as HTMLInputElement).checked;
                          persistWidgetChange();
                        }
                      "
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-orange-500"
                    ></div>
                  </label>
                </div>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.enabled") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      v-model="w.enable"
                      class="sr-only peer"
                      @change="persistWidgetChange()"
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-green-500"
                    ></div>
                  </label>
                </div>
              </div>
            </div>
            <div class="w-full bg-white/75 p-3 rounded-lg border border-gray-100 space-y-3">
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1">实例标记</label>
                <input
                  :value="w.alias || ''"
                  @change="(e: Event) => updateWidgetAlias(w, (e.target as HTMLInputElement).value)"
                  type="text"
                  maxlength="32"
                  :placeholder="`自定义标记（默认 ${getWidgetShortBadge(w, store.widgets)}）`"
                  class="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-xs focus:border-indigo-500 outline-none bg-white/90"
                />
              </div>
              <div>
                <div class="flex justify-between items-center mb-1">
                  <label class="block text-xs font-bold text-gray-600">{{
                    $t("settings.extraSections.publicNetworkUrl")
                  }}</label>
                  <ProxyToggle v-model="w.data.useProxy" @update:model-value="persistWidgetChange()" />
                </div>
                <div class="flex gap-2">
                  <input
                    :value="tempInputs[`${w.id}-url`] ?? w.data.url"
                    @input="(e: Event) => updateTempInput(`${w.id}-url`, (e.target as HTMLInputElement).value)"
                    type="url"
                    :placeholder="$t('settings.extraSections.placeholderExampleUrl')"
                    class="flex-1 px-3 py-2 border border-gray-200 rounded-lg text-xs focus:border-gray-900 outline-none bg-white/90"
                    @keydown.enter="confirmTempInput(w, 'url', `${w.id}-url`)"
                  />
                  <button
                    type="button"
                    @click="confirmTempInput(w, 'url', `${w.id}-url`)"
                    class="px-3 py-2 bg-yellow-500 text-white rounded-lg text-xs font-bold hover:bg-yellow-600 transition-colors whitespace-nowrap"
                  >
                    {{ $t("settings.extraSections.modalConfirm") }}
                  </button>
                </div>
              </div>
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1 flex items-center gap-1">
                  <span>{{ $t("settings.extraSections.lanUrlLabel") }}</span>
                  <span class="text-[10px] font-normal text-gray-500 px-1.5 rounded bg-gray-100">{{
                    $t("settings.extraSections.lanPriority")
                  }}</span>
                </label>
                <div class="flex gap-2">
                  <input
                    :value="tempInputs[`${w.id}-lanUrl`] ?? w.data.lanUrl"
                    @input="(e: Event) => updateTempInput(`${w.id}-lanUrl`, (e.target as HTMLInputElement).value)"
                    type="url"
                    :placeholder="$t('settings.extraSections.placeholderLanUrl')"
                    class="flex-1 px-3 py-2 border border-gray-200 rounded-lg text-xs focus:border-gray-900 outline-none bg-white/90"
                    @keydown.enter="confirmTempInput(w, 'lanUrl', `${w.id}-lanUrl`)"
                  />
                  <button
                    type="button"
                    @click="confirmTempInput(w, 'lanUrl', `${w.id}-lanUrl`)"
                    class="px-3 py-2 bg-yellow-500 text-white rounded-lg text-xs font-bold hover:bg-yellow-600 transition-colors whitespace-nowrap"
                  >
                    确定
                  </button>
                </div>
              </div>
              <p class="text-[10px] text-gray-500 mt-1">
                点击<a
                  :href="browserHelperDownloadUrl"
                  download="flatnas-helper.zip"
                  class="text-blue-500 underline mx-1"
                  >{{ $t("settings.extraSections.downloadBrowserPlugin") }}</a
                >{{ $t("settings.extraSections.removeRestriction") }}
              </p>
              <p class="text-[10px] text-gray-400 mt-1">
                {{ $t("settings.extraSections.networkSwitchHint") }}
              </p>
            </div>
          </div>
        </template>

        <!-- Amap Weather Widget Section -->
        <div class="flex items-center justify-between mb-4 border-b border-gray-200/70 pb-4 mt-8">
          <div class="flex items-center gap-2">
            <h4 class="text-base font-bold text-gray-900 border-l-4 border-gray-900 pl-3">
              {{ $t("settings.extraSections.amapWeatherFull") }}
            </h4>
            <span class="text-xs text-gray-600 px-2 py-1 rounded-full bg-gray-100/80 border border-gray-200/70">{{
              $t("settings.extraSections.multiOpen")
            }}</span>
            <button
              type="button"
              @click="addAmapWeatherWidget"
              class="px-3 py-1.5 text-xs font-medium text-gray-900 rounded-lg transition-colors flex items-center gap-1 ml-2 bg-white/80 border border-gray-200 hover:bg-white"
            >
              <span class="text-base leading-none">+</span> {{ $t("settings.extraSections.addWeatherWidget") }}
            </button>
          </div>
        </div>

        <template v-for="w in store.widgets" :key="'amap-' + w.id">
          <div
            v-if="w.type === 'amap-weather'"
            class="flex flex-col gap-3 p-4 border border-gray-200/70 rounded-xl bg-white/65 hover:bg-white/85 hover:shadow-md transition-all"
          >
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-4">
                <div
                  class="w-10 h-10 rounded-full bg-white flex items-center justify-center text-sm font-medium text-gray-700 shadow-sm"
                >
                  {{ $t("settings.widgetAbbr.amap-weather") }}
                </div>
                <div class="flex flex-col">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="font-bold text-gray-700">{{ $t("settings.extraSections.amapWeatherFull") }}</span>
                    <button
                      type="button"
                      data-testid="locate-multi-widget"
                      :disabled="!w.enable"
                      @click="handleLocateWidget(w.id)"
                      class="px-2 py-0.5 rounded-full text-[11px] font-semibold border transition-colors"
                      :class="w.enable ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100 cursor-pointer' : 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'"
                      :title="w.enable ? '点击定位到画布对应实例' : '组件未启用，无法定位'"
                    >
                      {{ getWidgetInstanceLabel(w, store.widgets) }}
                    </button>
                  </div>
                  <span class="text-[10px] text-gray-400 font-mono">ID: {{ w.id }}</span>
                </div>
              </div>
              <div class="flex items-center gap-4">
                <button
                  type="button"
                  :disabled="!w.enable"
                  @click="handleLocateWidget(w.id)"
                  class="text-indigo-600 hover:text-indigo-700 disabled:text-gray-300 text-xs px-1.5"
                  :title="w.enable ? '在画布中高亮定位' : '组件未启用'"
                >
                  定位
                </button>
                <button
                  type="button"
                  @click="deleteWidget(w.id)"
                  class="text-gray-500 hover:text-gray-900 text-xs underline px-2"
                  :title="$t('settings.extraSections.deleteComponent')"
                >
                  删除
                </button>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.publicAccess") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      v-model="w.isPublic"
                      class="sr-only peer"
                      @change="persistWidgetChange()"
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-500"
                    ></div>
                  </label>
                </div>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.mobileAccess") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      :checked="!w.hideOnMobile"
                      class="sr-only peer"
                      @change="
                        (e) => {
                          w.hideOnMobile = !(e.target as HTMLInputElement).checked;
                          persistWidgetChange();
                        }
                      "
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-orange-500"
                    ></div>
                  </label>
                </div>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.enabled") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      v-model="w.enable"
                      class="sr-only peer"
                      @change="persistWidgetChange()"
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-green-500"
                    ></div>
                  </label>
                </div>
              </div>
            </div>
            <div class="w-full bg-white/75 p-3 rounded-lg border border-gray-100">
              <label class="block text-xs font-bold text-gray-600 mb-1">实例标记</label>
              <input
                :value="w.alias || ''"
                @change="(e: Event) => updateWidgetAlias(w, (e.target as HTMLInputElement).value)"
                type="text"
                maxlength="32"
                :placeholder="`自定义标记（默认 ${getWidgetShortBadge(w, store.widgets)}）`"
                class="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-xs focus:border-indigo-500 outline-none bg-white/90"
              />
            </div>
          </div>
        </template>

        <!-- Countdown Widget Section -->
        <div class="flex items-center justify-between mb-4 border-b border-gray-200/70 pb-4 mt-8">
          <div class="flex items-center gap-2">
            <h4 class="text-base font-bold text-gray-900 border-l-4 border-gray-900 pl-3">
              {{ $t("settings.extraSections.countdownSection") }}
            </h4>
            <span class="text-xs text-gray-600 px-2 py-1 rounded-full bg-gray-100/80 border border-gray-200/70">{{
              $t("settings.extraSections.multiOpen")
            }}</span>
            <button
              type="button"
              @click="addCountdownWidget"
              class="px-3 py-1.5 text-xs font-medium text-gray-900 rounded-lg transition-colors flex items-center gap-1 ml-2 bg-white/80 border border-gray-200 hover:bg-white"
            >
              <span class="text-base leading-none">+</span> {{ $t("settings.extraSections.addCountdown") }}
            </button>
          </div>
        </div>

        <template v-for="w in store.widgets" :key="'cd-' + w.id">
          <div
            v-if="w.type === 'countdown'"
            class="flex flex-col gap-3 p-4 border border-gray-200/70 rounded-xl bg-white/65 hover:bg-white/85 hover:shadow-md transition-all"
          >
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-4">
                <div
                  class="w-10 h-10 rounded-full bg-white flex items-center justify-center text-sm font-medium text-gray-700 shadow-sm"
                >
                  {{ $t("settings.widgetAbbr.countdown") }}
                </div>
                <div class="flex flex-col">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="font-bold text-gray-700">{{ $t("settings.extraSections.countdownSection") }}</span>
                    <button
                      type="button"
                      data-testid="locate-multi-widget"
                      :disabled="!w.enable"
                      @click="handleLocateWidget(w.id)"
                      class="px-2 py-0.5 rounded-full text-[11px] font-semibold border transition-colors"
                      :class="w.enable ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100 cursor-pointer' : 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'"
                      :title="w.enable ? '点击定位到画布对应实例' : '组件未启用，无法定位'"
                    >
                      {{ getWidgetInstanceLabel(w, store.widgets) }}
                    </button>
                  </div>
                  <span class="text-[10px] text-gray-400 font-mono">ID: {{ w.id }}</span>
                </div>
              </div>
              <div class="flex items-center gap-4">
                <button
                  type="button"
                  :disabled="!w.enable"
                  @click="handleLocateWidget(w.id)"
                  class="text-indigo-600 hover:text-indigo-700 disabled:text-gray-300 text-xs px-1.5"
                  :title="w.enable ? '在画布中高亮定位' : '组件未启用'"
                >
                  定位
                </button>
                <button
                  type="button"
                  @click="deleteWidget(w.id)"
                  class="text-gray-500 hover:text-gray-900 text-xs underline px-2"
                  :title="$t('settings.extraSections.deleteComponent')"
                >
                  删除
                </button>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.publicAccess") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      v-model="w.isPublic"
                      class="sr-only peer"
                      @change="persistWidgetChange()"
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-500"
                    ></div>
                  </label>
                </div>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.mobileAccess") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      :checked="!w.hideOnMobile"
                      class="sr-only peer"
                      @change="
                        (e) => {
                          w.hideOnMobile = !(e.target as HTMLInputElement).checked;
                          persistWidgetChange();
                        }
                      "
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-orange-500"
                    ></div>
                  </label>
                </div>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.enabled") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      v-model="w.enable"
                      class="sr-only peer"
                      @change="persistWidgetChange()"
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-green-500"
                    ></div>
                  </label>
                </div>
              </div>
            </div>
            <div class="w-full bg-white/75 p-3 rounded-lg border border-gray-100 space-y-3">
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1">实例标记</label>
                <input
                  :value="w.alias || ''"
                  @change="(e: Event) => updateWidgetAlias(w, (e.target as HTMLInputElement).value)"
                  type="text"
                  maxlength="32"
                  :placeholder="`自定义标记（默认 ${getWidgetShortBadge(w, store.widgets)}）`"
                  class="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-xs focus:border-indigo-500 outline-none bg-white/90"
                />
              </div>
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1">标题</label>
                <input
                  v-model="w.data.title"
                  type="text"
                  :placeholder="$t('settings.extraSections.placeholderCountdownTitle')"
                  @change="persistWidgetChange()"
                  class="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs focus:border-gray-900 outline-none bg-white/90"
                />
              </div>
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1">目标时间</label>
                <input
                  v-model="w.data.targetDate"
                  type="datetime-local"
                  @change="persistWidgetChange()"
                  class="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs focus:border-gray-900 outline-none bg-white/90"
                />
              </div>
            </div>
          </div>
        </template>

        <!-- CountUp Widget Section -->
        <div class="flex items-center justify-between mb-4 border-b border-gray-200/70 pb-4 mt-8">
          <div class="flex items-center gap-2">
            <h4 class="text-base font-bold text-gray-900 border-l-4 border-gray-900 pl-3">
              {{ $t("settings.extraSections.countupSection") }}
            </h4>
            <span class="text-xs text-gray-600 px-2 py-1 rounded-full bg-gray-100/80 border border-gray-200/70">{{
              $t("settings.extraSections.multiOpen")
            }}</span>
            <button
              type="button"
              @click="addCountUpWidget"
              class="px-3 py-1.5 text-xs font-medium text-gray-900 rounded-lg transition-colors flex items-center gap-1 ml-2 bg-white/80 border border-gray-200 hover:bg-white"
            >
              <span class="text-base leading-none">+</span> {{ $t("settings.extraSections.addCountup") }}
            </button>
          </div>
        </div>

        <template v-for="w in store.widgets" :key="'cup-' + w.id">
          <div
            v-if="w.type === 'countup'"
            class="flex flex-col gap-3 p-4 border border-gray-200/70 rounded-xl bg-white/65 hover:bg-white/85 hover:shadow-md transition-all"
          >
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-4">
                <div
                  class="w-10 h-10 rounded-full bg-white flex items-center justify-center text-sm font-medium text-gray-700 shadow-sm"
                >
                  正
                </div>
                <div class="flex flex-col">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="font-bold text-gray-700">{{ $t("settings.extraSections.countupSection") }}</span>
                    <button
                      type="button"
                      data-testid="locate-multi-widget"
                      :disabled="!w.enable"
                      @click="handleLocateWidget(w.id)"
                      class="px-2 py-0.5 rounded-full text-[11px] font-semibold border transition-colors"
                      :class="w.enable ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100 cursor-pointer' : 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'"
                      :title="w.enable ? '点击定位到画布对应实例' : '组件未启用，无法定位'"
                    >
                      {{ getWidgetInstanceLabel(w, store.widgets) }}
                    </button>
                  </div>
                  <span class="text-[10px] text-gray-400 font-mono">ID: {{ w.id }}</span>
                </div>
              </div>
              <div class="flex items-center gap-4">
                <button
                  type="button"
                  :disabled="!w.enable"
                  @click="handleLocateWidget(w.id)"
                  class="text-indigo-600 hover:text-indigo-700 disabled:text-gray-300 text-xs px-1.5"
                  :title="w.enable ? '在画布中高亮定位' : '组件未启用'"
                >
                  定位
                </button>
                <button
                  type="button"
                  @click="deleteWidget(w.id)"
                  class="text-gray-500 hover:text-gray-900 text-xs underline px-2"
                  :title="$t('settings.extraSections.deleteComponent')"
                >
                  删除
                </button>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.publicAccess") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      v-model="w.isPublic"
                      class="sr-only peer"
                      @change="persistWidgetChange()"
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-500"
                    ></div>
                  </label>
                </div>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.mobileAccess") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      :checked="!w.hideOnMobile"
                      class="sr-only peer"
                      @change="
                        (e) => {
                          w.hideOnMobile = !(e.target as HTMLInputElement).checked;
                          persistWidgetChange();
                        }
                      "
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-orange-500"
                    ></div>
                  </label>
                </div>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.enabled") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      v-model="w.enable"
                      class="sr-only peer"
                      @change="persistWidgetChange()"
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-green-500"
                    ></div>
                  </label>
                </div>
              </div>
            </div>
            <div class="w-full bg-white/75 p-3 rounded-lg border border-gray-100 space-y-3">
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1">实例标记</label>
                <input
                  :value="w.alias || ''"
                  @change="(e: Event) => updateWidgetAlias(w, (e.target as HTMLInputElement).value)"
                  type="text"
                  maxlength="32"
                  :placeholder="`自定义标记（默认 ${getWidgetShortBadge(w, store.widgets)}）`"
                  class="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-xs focus:border-indigo-500 outline-none bg-white/90"
                />
              </div>
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1">标题</label>
                <input
                  v-model="w.data.title"
                  type="text"
                  :placeholder="$t('settings.extraSections.placeholderCountupTitle')"
                  @change="persistWidgetChange()"
                  class="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs focus:border-gray-900 outline-none bg-white/90"
                />
              </div>
              <div>
                <label class="block text-xs font-bold text-gray-600 mb-1">开始时间</label>
                <input
                  v-model="w.data.startTime"
                  type="datetime-local"
                  step="1"
                  @change="persistWidgetChange()"
                  class="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs focus:border-gray-900 outline-none bg-white/90"
                />
              </div>
            </div>
          </div>
        </template>

        <!-- Custom HTML/CSS Widget Section -->
        <div class="flex items-center justify-between mb-4 border-b border-gray-200/70 pb-4 mt-8">
          <div class="flex items-center gap-2">
            <h4 class="text-base font-bold text-gray-900 border-l-4 border-gray-900 pl-3">
              {{ $t("settings.widgetTypes.custom-css") }}
            </h4>
            <span class="text-xs text-gray-600 px-2 py-1 rounded-full bg-gray-100/80 border border-gray-200/70">{{
              $t("settings.extraSections.multiOpen")
            }}</span>
            <button
              type="button"
              @click="addCustomCssWidget"
              class="px-3 py-1.5 text-xs font-medium text-gray-900 rounded-lg transition-colors flex items-center gap-1 ml-2 bg-white/80 border border-gray-200 hover:bg-white"
            >
              <span class="text-base leading-none">+</span> 自定义组件
            </button>
          </div>
        </div>

        <template v-for="w in store.widgets" :key="'custom-css-' + w.id">
          <div
            v-if="w.type === 'custom-css'"
            class="flex flex-col gap-3 p-4 border border-gray-200/70 rounded-xl bg-white/65 hover:bg-white/85 hover:shadow-md transition-all"
          >
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-4">
                <div
                  class="w-10 h-10 rounded-full bg-white flex items-center justify-center text-sm font-medium text-gray-700 shadow-sm"
                >
                  {{ $t("settings.widgetAbbr.custom-css") }}
                </div>
                <div class="flex flex-col">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="font-bold text-gray-700">{{ w.data?.title || $t("settings.widgetTypes.custom-css") }}</span>
                    <button
                      type="button"
                      data-testid="locate-multi-widget"
                      :disabled="!w.enable"
                      @click="handleLocateWidget(w.id)"
                      class="px-2 py-0.5 rounded-full text-[11px] font-semibold border transition-colors"
                      :class="w.enable ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100 cursor-pointer' : 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'"
                      :title="w.enable ? '点击定位到画布对应实例' : '组件未启用，无法定位'"
                    >
                      {{ getWidgetInstanceLabel(w, store.widgets) }}
                    </button>
                  </div>
                  <span class="text-[10px] text-gray-400 font-mono">ID: {{ w.id }}</span>
                </div>
              </div>
              <div class="flex items-center gap-4">
                <button
                  type="button"
                  :disabled="!w.enable"
                  @click="handleLocateWidget(w.id)"
                  class="text-indigo-600 hover:text-indigo-700 disabled:text-gray-300 text-xs px-1.5"
                  :title="w.enable ? '在画布中高亮定位' : '组件未启用'"
                >
                  定位
                </button>
                <button
                  type="button"
                  @click="deleteWidget(w.id)"
                  class="text-gray-500 hover:text-gray-900 text-xs underline px-2"
                  :title="$t('settings.extraSections.deleteComponent')"
                >
                  删除
                </button>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.publicAccess") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      v-model="w.isPublic"
                      class="sr-only peer"
                      @change="persistWidgetChange()"
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-500"
                    ></div>
                  </label>
                </div>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.mobileAccess") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      :checked="!w.hideOnMobile"
                      class="sr-only peer"
                      @change="
                        (e) => {
                          w.hideOnMobile = !(e.target as HTMLInputElement).checked;
                          persistWidgetChange();
                        }
                      "
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-orange-500"
                    ></div>
                  </label>
                </div>
                <div class="flex flex-col items-end gap-1">
                  <span class="text-[10px] text-gray-500 font-medium">{{ $t("settings.sections.enabled") }}</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      v-model="w.enable"
                      class="sr-only peer"
                      @change="persistWidgetChange()"
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-green-500"
                    ></div>
                  </label>
                </div>
              </div>
            </div>
            <div class="w-full bg-white/75 p-3 rounded-lg border border-gray-100">
              <label class="block text-xs font-bold text-gray-600 mb-1">实例标记</label>
              <input
                :value="w.alias || ''"
                @change="(e: Event) => updateWidgetAlias(w, (e.target as HTMLInputElement).value)"
                type="text"
                maxlength="32"
                :placeholder="`自定义标记（默认 ${getWidgetShortBadge(w, store.widgets)}）`"
                class="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-xs focus:border-indigo-500 outline-none bg-white/90"
              />
            </div>
          </div>
        </template>
      </div>
    </div>
  </OverlayMotion>

  <!-- Delete Unknown Widget Confirmation -->
  <OverlayMotion
    :show="showDeleteWidgetConfirm"
    :z-index="80"
    overlay-class="bg-black/30 backdrop-blur-sm p-4"
    panel-class="max-w-sm"
    @close="showDeleteWidgetConfirm = false"
  >
    <div
      class="rounded-xl shadow-xl p-6 w-full border border-gray-100"
      :class="isNightDaylightMode ? 'night-settings bg-slate-900/80 text-slate-100 border-white/10' : 'bg-white'"
    >
      <h3 class="text-base font-bold text-gray-900 mb-2">{{ $t("settings.extraSections.confirmDeleteTitle") }}</h3>
      <p class="text-sm text-gray-500 mb-6">{{ $t("settings.extraSections.confirmDeleteWindowDesc") }}</p>
      <div class="flex gap-3">
        <button
          type="button"
          @click="showDeleteWidgetConfirm = false"
          class="flex-1 px-4 py-2 min-h-[44px] bg-gray-100 text-gray-600 rounded-lg text-sm font-bold hover:bg-gray-200 transition-colors"
        >
          取消
        </button>
        <button
          type="button"
          @click="confirmRemoveWidget"
          class="flex-1 px-4 py-2 min-h-[44px] bg-gray-900 text-white rounded-lg text-sm font-bold hover:bg-gray-800 transition-colors"
        >
          删除
        </button>
      </div>
    </div>
  </OverlayMotion>
</template>

<style scoped>
.add-canvas-panel > .overflow-y-auto { overscroll-behavior: contain; }
@media (max-width: 639px) {
  .add-canvas-panel > .overflow-y-auto { padding: 12px; }
  .add-tabs button, .add-actions button { padding-inline: 4px; min-height: 40px; flex: auto; }
  .add-canvas-panel :is(input, select) { min-width: 0; }
}
.night-settings {
  color: #f8fafc;
}
.night-settings :deep(.bg-white\/90),
.night-settings :deep(.bg-white\/85),
.night-settings :deep(.bg-white\/80),
.night-settings :deep(.bg-white\/75),
.night-settings :deep(.bg-white\/70),
.night-settings :deep(.bg-white\/65),
.night-settings :deep(.bg-white\/60),
.night-settings :deep(.bg-white),
.night-settings :deep(.bg-gray-50\/70),
.night-settings :deep(.bg-gray-50\/50),
.night-settings :deep(.bg-gray-50),
.night-settings :deep(.bg-gray-100\/80),
.night-settings :deep(.bg-gray-100),
.night-settings :deep(.bg-white\/90):hover,
.night-settings :deep(.bg-white\/85):hover,
.night-settings :deep(.bg-white\/80):hover,
.night-settings :deep(.bg-white\/75):hover,
.night-settings :deep(.bg-white\/70):hover,
.night-settings :deep(.bg-white\/65):hover,
.night-settings :deep(.bg-white\/60):hover,
.night-settings :deep(.bg-white):hover,
.night-settings :deep(.bg-gray-50\/70):hover,
.night-settings :deep(.bg-gray-50):hover,
.night-settings :deep(.bg-gray-100):hover {
  background-color: rgba(15, 23, 42, 0.55) !important;
  backdrop-filter: blur(12px);
}
.night-settings :deep(.hover\:bg-gray-50):hover,
.night-settings :deep(.hover\:bg-gray-100):hover,
.night-settings :deep(.hover\:bg-gray-200):hover {
  background-color: rgba(30, 41, 59, 0.75) !important;
}
.night-settings :deep(.hover\:bg-blue-50\/30):hover {
  background-color: rgba(30, 58, 138, 0.3) !important;
}
.night-settings :deep(.bg-blue-50\/70) {
  background-color: rgba(30, 58, 138, 0.3) !important;
}
.night-settings :deep(.text-blue-900) {
  color: #e0f2fe !important;
}
.night-settings :deep(.border-blue-100),
.night-settings :deep(.border-blue-200) {
  border-color: rgba(147, 197, 253, 0.25) !important;
}
.night-settings :deep(.text-gray-900),
.night-settings :deep(.text-gray-800),
.night-settings :deep(.text-gray-700),
.night-settings :deep(.text-gray-600),
.night-settings :deep(.text-gray-500),
.night-settings :deep(.text-gray-400) {
  color: #f8fafc !important;
  text-shadow: 0 0 2px rgba(255, 255, 255, 0.4);
}
.night-settings :deep(.border-gray-100),
.night-settings :deep(.border-gray-200\/70),
.night-settings :deep(.border-gray-200),
.night-settings :deep(.border-gray-300),
.night-settings :deep(.border-gray-400) {
  border-color: rgba(255, 255, 255, 0.14) !important;
}
.night-settings :deep(input::placeholder),
.night-settings :deep(textarea::placeholder) {
  color: rgba(248, 250, 252, 0.6);
}
.night-settings :deep(select),
.night-settings :deep(input[type="text"]),
.night-settings :deep(input[type="search"]),
.night-settings :deep(input[type="url"]),
.night-settings :deep(input[type="datetime-local"]) {
  color: #f8fafc;
}
.night-settings :deep(select option) {
  background-color: #0f172a;
  color: #f8fafc;
}
.night-settings :deep([data-active-tab="true"]) {
  background-color: rgba(59, 130, 246, 0.75) !important;
  border: 1px solid rgba(255, 255, 255, 0.45);
  color: #ffffff !important;
}
</style>
