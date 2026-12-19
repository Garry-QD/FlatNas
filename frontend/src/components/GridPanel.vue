<script setup lang="ts">
import {
  ref,
  onMounted,
  onUnmounted,
  computed,
  watch,
  nextTick,
  toRef,
  defineAsyncComponent,
  type Component,
  type AsyncComponentLoader,
} from "vue";
import { VueDraggable } from "vue-draggable-plus";
import { useStorage, useWindowScroll, useWindowSize } from "@vueuse/core";
import { useMainStore } from "../stores/main";
import { useWallpaperRotation } from "../composables/useWallpaperRotation";
import { useAmbientWeather } from "@/composables/useAmbientWeather";
import { useDevice } from "../composables/useDevice";
import { useIconPreloader } from "../composables/useIconPreloader";
import { useResumeRefresh } from "../composables/useResumeRefresh";
import {
  FREE_CANVAS_GROUP_ID,
  getDefaultCardGridSize,
} from "../utils/gridLayout";
import {
  GRID_WIDGET_TYPE_SET,
  createCanvasWidgetConfig,
  getWidgetDefaultSize,
  isMultiOpenWidgetType,
} from "@/utils/widgetRegistry";
import { isFreeCanvasGroup, migrateDivCardsToCanvas } from "../utils/canvasMigration";
import type { NavItem, WidgetConfig, NavGroup } from "@/types";
import OverlayMotion from "@/components/base/OverlayMotion.vue";
import { isInternalNetwork, getNetworkConfig, computeEffectiveNetworkMode } from "@/utils/network";
import DOMPurify from "dompurify";
import CanvasSection from "./CanvasSection.vue";
import { useCanvasDrag } from "@/composables/useCanvasDrag";
import { useCanvasHistory } from "@/composables/useCanvasHistory";
import AddCanvasItemModal from "./AddCanvasItemModal.vue";
import DashboardSearchBar from "./DashboardSearchBar.vue";
const CHUNK_RELOAD_KEY = "flatnas:chunk-reload-at";
const loadAsync = <T extends Component>(loader: AsyncComponentLoader<T>) =>
  defineAsyncComponent({
    loader,
    onError(error, retry, fail, attempts) {
      const msg = error instanceof Error ? error.message : String(error ?? "");
      const chunkFailed =
        /Failed to fetch dynamically imported module/i.test(msg) ||
        /Importing a module script failed/i.test(msg) ||
        /ChunkLoadError/i.test(msg) ||
        /Loading chunk [\w-]+ failed/i.test(msg);
      if (chunkFailed && typeof window !== "undefined") {
        const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || "0");
        const now = Date.now();
        if (!Number.isFinite(last) || now - last > 30000) {
          sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
          const url = new URL(window.location.href);
          url.searchParams.set("_r", String(now));
          window.location.replace(url.toString());
          return;
        }
      }
      if (attempts <= 1) {
        retry();
      } else {
        fail();
      }
    },
  });
const EditModal = loadAsync(() => import("./EditModal.vue"));
const SettingsModal = loadAsync(() => import("./SettingsModal.vue"));
const GroupSettingsModal = loadAsync(() => import("./GroupSettingsModal.vue"));
/** 同步导入，避免生产/Docker 下动态 chunk 请求失败导致登录框无法弹出；LoginModal 内已做 store/authMode 防御 */
import LoginModal from "./LoginModal.vue";
const MiniPlayer = loadAsync(() => import("./MiniPlayer.vue"));
const AppSidebar = loadAsync(() => import("./AppSidebar.vue"));

const store = useMainStore();
const { apiUpdateError } = useWallpaperRotation();
const { deviceKey, isMobile } = useDevice(toRef(store.appConfig, "deviceMode"));
const { width, height } = useWindowSize();
const { y: windowScrollY } = useWindowScroll();
const isHeaderRowLayout = computed(() => width.value >= 1024);
const isStickyHeaderEnabled = computed(() => store.appConfig.stickyHeader !== false);
const isHeaderScrolled = computed(() => isStickyHeaderEnabled.value && windowScrollY.value > 20);
const isLightSolidSurface = computed(
  () =>
    !store.appConfig.empireMode &&
    !store.appConfig.background &&
    !store.appConfig.solidBackgroundColor,
);
const highlightedWidgetId = ref<string | null>(null);
let highlightWidgetTimer: number | null = null;
const handleLocateWidget = async (widgetId: string) => {
  const widget = store.widgets.find((w) => w.id === widgetId);
  if (!widget || !widget.enable) return;
  // Auto-expand collapsed group containing this widget
  if (widget.groupId) {
    const grp = store.groups.find((g) => g.id === widget.groupId);
    if (grp?.collapsed) {
      store.updateGroup(grp.id, { collapsed: false });
    }
    if (isWebPaginationMode.value) {
      activePaginationGroupId.value = widget.groupId;
    }
  }
  showAddCanvasModal.value = false;
  await nextTick();
  await new Promise((resolve) => window.setTimeout(resolve, 80));
  const el = document.querySelector<HTMLElement>(`[data-grid-key="widget:${widgetId}"]`);
  if (el) {
    el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
  }
  highlightedWidgetId.value = widgetId;
  if (highlightWidgetTimer) window.clearTimeout(highlightWidgetTimer);
  highlightWidgetTimer = window.setTimeout(() => {
    highlightedWidgetId.value = null;
    highlightWidgetTimer = null;
  }, 2400);
};
const gridWidgetTypes = GRID_WIDGET_TYPE_SET;

const currentHour = ref(new Date().getHours());
let daylightTimer: ReturnType<typeof setInterval> | null = null;
const updateHour = () => {
  currentHour.value = new Date().getHours();
};
const isNightTime = computed(() => currentHour.value >= 18 || currentHour.value < 6);
const effectiveBackgroundMask = computed(() => {
  const base = store.appConfig.backgroundMask ?? 0;
  const daylightMask = store.appConfig.daylightMask ?? 0.5;
  if (store.appConfig.daylightModeEnabled && isNightTime.value) return daylightMask;
  return base;
});
const effectiveMobileBackgroundMask = computed(() => {
  const base = store.appConfig.mobileBackgroundMask ?? 0;
  const daylightMask = store.appConfig.daylightMask ?? 0.5;
  if (store.appConfig.daylightModeEnabled && isNightTime.value) return daylightMask;
  return base;
});

const AmbientWeather = loadAsync(() => import("./AmbientWeather.vue"));
const { effect: weatherEffect, status: weatherStatus } = useAmbientWeather();

const empireBackgroundUrl = `data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%23d4af37' fill-opacity='0.1'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E`;

const showEditModal = ref(false);
const showSettingsModal = ref(false);
const showGroupSettingsModal = ref(false);

const showLoginModal = ref(false);
const isEditMode = ref(false);
/** 切换编辑模式；进入编辑时设 layoutEditInProgress，退出时 await 保存后再清空，避免外网竞态导致布局被覆盖 */
const toggleEditMode = async () => {
  activeResizeKey.value = null;
  resetCrossDragState();
  if (isEditMode.value) {
    isEditMode.value = false;
    try {
      await saveCanvas(true);
    } finally {
      store.layoutEditInProgress = isEditMode.value;
    }
  } else {
    store.layoutEditInProgress = true;
    isEditMode.value = true;
  }
};
const activeResizeKey = ref<string | null>(null);
const showAddCanvasModal = ref(false);
const addCanvasTargetSectionId = ref<string>(FREE_CANVAS_GROUP_ID);
const currentEditItem = ref<NavItem | null>(null);
const currentGroupId = ref<string>("");
const activePaginationGroupId = computed<string>({
  get: () => store.webPaginationActiveGroupId || "",
  set: (val) => {
    store.webPaginationActiveGroupId = val;
  },
});
const isWebPaginationMode = computed(() => store.appConfig.webGroupPagination && !isMobile.value);
const mainContainerRef = ref<HTMLElement | null>(null);

watch(
  [() => store.groups, isWebPaginationMode],
  ([groups, mode]) => {
    const named = groups.filter((g) => !isFreeCanvasGroup(g));
    if (mode && named.length > 0) {
      if (
        !activePaginationGroupId.value ||
        !named.find((g) => g.id === activePaginationGroupId.value)
      ) {
        const first = named[0];
        if (first) {
          activePaginationGroupId.value = first.id;
        }
      }
    }
  },
  { immediate: true, deep: true },
);

let editingBeforeGroupSettings = false;
watch(showGroupSettingsModal, (val) => {
  if (val) {
    editingBeforeGroupSettings = isEditMode.value;
    store.layoutEditInProgress = true;
    isEditMode.value = true;
  } else {
    isEditMode.value = editingBeforeGroupSettings;
    void saveCanvas(true).finally(() => { store.layoutEditInProgress = isEditMode.value; });
  }
});
const isLanMode = ref(false);
const latency = ref(-1);
const lastLatencyCheckedAt = ref(0);
const LATENCY_STALE_MS = 30_000;
const isChecking = ref(false);
const networkConfig = computed(() => getNetworkConfig(store.appConfig, store.forceNetworkMode));
const forceMode = computed({
  get: () => store.forceNetworkMode,
  set: (val) => {
    store.forceNetworkMode = val;
  },
});
const latencyThresholdMs = computed(() => networkConfig.value.latencyThresholdMs);
const lastKnownClientIp = ref("");
const lastKnownClientIpSource = ref("");
const lastKnownViaCdn = ref(false);

const evaluateNetworkMode = (measuredLatency: number = latency.value) => {
  const cfg = networkConfig.value;
  return computeEffectiveNetworkMode(
    window.location.hostname,
    lastKnownClientIp.value,
    lastKnownClientIpSource.value,
    measuredLatency,
    {
      internalDomains: cfg.internalDomains,
      networkRules: cfg.networkRules,
      whitelistLatencyMode: cfg.whitelistLatencyMode,
      forceNetworkMode: cfg.forceNetworkMode,
      latencyThresholdMs: cfg.latencyThresholdMs,
      viaCdn: lastKnownViaCdn.value,
    },
  );
};

const effectiveIsLan = computed(() => {
  if (!store.isLanModeInited) return false;
  return evaluateNetworkMode(latency.value).isLan;
});

watch(
  [isLanMode, latency, effectiveIsLan],
  ([lan, nextLatency, effective]) => {
    store.isLanMode = lan;
    store.networkLatency = nextLatency >= 0 ? nextLatency : 0;
    store.effectiveIsLan = effective;
  },
  { immediate: true },
);

const sidebarCollapsed = ref(true);
const isSidebarEnabled = computed(() => {
  const w = store.widgets.find((w) => w.type === "sidebar" && w.enable);
  return checkVisible(w) && !(isMobile.value && w?.hideOnMobile);
});

const toggleForceMode = () => {
  if (forceMode.value === "auto") forceMode.value = "lan";
  else if (forceMode.value === "lan") forceMode.value = "wan";
  else if (forceMode.value === "wan") forceMode.value = "latency";
  else forceMode.value = "auto";
};

const searchEngineStored = useStorage("flat-nas-engine", "google");
const engines = computed(
  () =>
    store.appConfig.searchEngines || [
      {
        id: "google",
        key: "google",
        label: "Google",
        urlTemplate: "https://www.google.com/search?q={q}",
      },
      { id: "bing", key: "bing", label: "Bing", urlTemplate: "https://cn.bing.com/search?q={q}" },
      { id: "baidu", key: "baidu", label: "百度", urlTemplate: "https://www.baidu.com/s?wd={q}" },
    ],
);
const sessionEngine = ref<string | null>(null);
const effectiveEngine = computed({
  get: () =>
    sessionEngine.value ||
    (store.appConfig.rememberLastEngine
      ? searchEngineStored.value
      : store.appConfig.defaultSearchEngine || engines.value[0]?.key || "google"),
  set: (val: string) => {
    sessionEngine.value = val;
    if (store.appConfig.rememberLastEngine) {
      searchEngineStored.value = val;
    }
  },
});
const searchText = ref("");

const hexToRgb = (hex: string) => {
  let h = hex.trim();
  if (h.startsWith("#")) h = h.slice(1);
  if (h.length === 3)
    h = h
      .split("")
      .map((c) => c + c)
      .join("");
  if (h.length !== 6) return null;
  const n = Number.parseInt(h, 16);
  if (Number.isNaN(n)) return null;
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
};

const rgbaFromHex = (hex: string, alpha: number) => {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${a})`;
};

const searchWidget = computed(() => {
  const enabled = store.widgets.find((w) => w.type === "search" && w.enable !== false);
  if (enabled) return enabled as WidgetConfig;
  const any = store.widgets.find((w) => w.type === "search");
  return any as WidgetConfig | undefined;
});
const searchTextColor = computed(() => searchWidget.value?.textColor || "#111827");
const searchBgAlpha = computed(() => {
  const raw = searchWidget.value?.opacity;
  if (typeof raw !== "number") return 0.9;
  return Math.max(0.1, Math.min(1, raw));
});
const searchPlaceholderColor = computed(
  () => rgbaFromHex(searchTextColor.value, 0.55) || "rgba(107, 114, 128, 1)",
);

watch(
  () => store.appConfig.defaultSearchEngine,
  (newVal) => {
    if (newVal) {
      // 当默认搜索引擎改变时，重置会话选择
      sessionEngine.value = null;
      // 如果开启了"记住上次选择"，则同步更新存储的值
      if (store.appConfig.rememberLastEngine) {
        searchEngineStored.value = newVal;
      }
    }
  },
);

// --- 核心修复逻辑开始 ---
// 用于清洗 SVG 代码中的无效颜色类名，强制转为白色
const processIcon = (iconStr: string) => {
  if (!iconStr) return "";
  if (!iconStr.trim().startsWith("<svg")) return iconStr;
  let fixed = iconStr;
  const badColorRegex = /fill-[a-z]+-(50|100|200)/g;
  if (badColorRegex.test(fixed)) {
    fixed = fixed.replace(
      /class="([^"]*)\bfill-[a-z]+-(50|100|200)\b([^"]*)"/g,
      'class="$1 $3" style="fill: #ffffff;"',
    );
  }
  return fixed;
};
// --- 核心修复逻辑结束 ---

// --- Wallpaper Preload Logic ---
const isPcBgLoaded = ref(false);
const isMobileBgLoaded = ref(false);

const pcBgUrl = computed(() =>
  store.appConfig.background ? store.getAssetUrl(store.appConfig.background) : "",
);
const mobileBgUrl = computed(() =>
  store.appConfig.mobileBackground ? store.getAssetUrl(store.appConfig.mobileBackground) : "",
);

watch(
  pcBgUrl,
  (url) => {
    if (!url) {
      isPcBgLoaded.value = false;
      return;
    }
    const img = new Image();
    img.src = url;
    if (img.complete) {
      isPcBgLoaded.value = true;
    } else {
      isPcBgLoaded.value = false;
      img.onload = () => {
        isPcBgLoaded.value = true;
      };
      img.onerror = () => {
        isPcBgLoaded.value = true;
      };
    }
  },
  { immediate: true },
);

watch(
  mobileBgUrl,
  (url) => {
    if (!url) {
      isMobileBgLoaded.value = false;
      return;
    }
    const img = new Image();
    img.src = url;
    if (img.complete) {
      isMobileBgLoaded.value = true;
    } else {
      isMobileBgLoaded.value = false;
      img.onload = () => {
        isMobileBgLoaded.value = true;
      };
      img.onerror = () => {
        isMobileBgLoaded.value = true;
      };
    }
  },
  { immediate: true },
);
// ------------------------------

/*
const draggableWidgets = computed({
  get: () =>
    store.widgets.filter(
      (w) =>
        checkVisible(w) &&
        w.type !== "player" &&
        w.type !== "search" &&
        w.type !== "quote" &&
        w.type !== "sidebar",
    ),
  set: (newOrder: WidgetConfig[]) => {
    const hiddenWidgets = store.widgets.filter(
      (w) =>
        !checkVisible(w) ||
        w.type === "player" ||
        w.type === "search" ||
        w.type === "quote" ||
        w.type === "sidebar",
    );
    store.widgets = [...newOrder, ...hiddenWidgets];
    store.markDirty();
  },
});
*/

const isHandheld = computed(() => deviceKey.value === "mobile" || deviceKey.value === "tablet");
const nonPublicGroupIds = computed(
  () => new Set(store.groups.filter((g) => !isFreeCanvasGroup(g) && !g.isPublic).map((g) => g.id)),
);
const checkVisible = (obj?: WidgetConfig | NavItem) => {
  if (!obj) return false;
  if ("enable" in obj && !obj.enable) return false;
  if ("hideOnMobile" in obj && obj.hideOnMobile && isMobile.value) return false;
  if (store.isLogged) return true;
  if ("groupId" in obj && obj.groupId && nonPublicGroupIds.value.has(obj.groupId)) return false;
  return !!obj.isPublic;
};
const isGridWidget = (widget: WidgetConfig) => gridWidgetTypes.has(widget.type);
const isTabletPortrait = computed(() => deviceKey.value === "tablet" && height.value > width.value);
const desktopWidgetAreaCols = computed(() => {
  const raw = store.appConfig.widgetAreaCols ?? store.appConfig.widgetAreaSize;
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : 4;
  const clamped = Math.min(16, Math.max(0.5, n));
  if (store.isExpandedMode) return Math.min(16, Math.max(8, clamped));
  return clamped;
});
const desktopWidgetAreaRows = computed(() => {
  const raw = store.appConfig.widgetAreaRows ?? store.appConfig.widgetAreaSize;
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : 4;
  return Math.min(16, Math.max(0.5, n));
});
const isWideLayout = computed(
  () => deviceKey.value === "desktop" && desktopWidgetAreaCols.value > 4,
);
const mainContentMaxWidth = computed(() => {
  if (deviceKey.value !== "desktop") return undefined;
  const base = 1280;
  const maxAllowed = Math.round(width.value * 0.89);
  if (!Number.isFinite(maxAllowed) || maxAllowed <= 0) return `${base}px`;

  if (desktopWidgetAreaCols.value <= 4) {
    return `${Math.min(base, maxAllowed)}px`;
  }

  const baseColWidth = base / 4;
  const required = Math.round(baseColWidth * desktopWidgetAreaCols.value);
  const target = Math.min(required, maxAllowed);
  return `${Math.max(0, target)}px`;
});
const widgetColNum = computed(() => {
  if (deviceKey.value === "mobile") return 1;
  if (deviceKey.value === "tablet") return isTabletPortrait.value ? 2 : 4;
  return desktopWidgetAreaCols.value;
});
const rowHeight = computed(() =>
  deviceKey.value === "mobile" ? 120 : deviceKey.value === "tablet" ? 130 : 140,
);
const gridScale = 2;
const gridMargin = computed<[number, number]>(() =>
  isMobile.value ? [12, 12] : isHandheld.value ? [16, 16] : [24, 24],
);

const boardMinHeightPx = computed(() => {
  if (deviceKey.value !== "desktop") return undefined;
  return Math.round(desktopWidgetAreaRows.value * rowHeight.value);
});

const namedStoreGroups = computed({
  get: () => store.groups.filter((g) => !isFreeCanvasGroup(g)),
  set: (newNamed: NavGroup[]) => {
    const canvasGroups = store.groups.filter((g) => isFreeCanvasGroup(g));
    store.groups.splice(0, store.groups.length, ...canvasGroups, ...newNamed);
  },
});

const matchesSearch = (title?: string, url?: string) => {
  const q = searchText.value.trim().toLowerCase();
  if (!q) return true;
  return (
    (title || "").toLowerCase().includes(q) ||
    (url || "").toLowerCase().includes(q)
  );
};

const visibleGridWidgets = computed(() =>
  store.mergedWidgets.filter(
    (w) =>
      w.type !== "div-card" &&
      checkVisible(w) &&
      isGridWidget(w) &&
      !(deviceKey.value === "mobile" && w.hideOnMobile) &&
      matchesSearch((w.data?.title as string | undefined) || w.type, w.data?.url as string | undefined),
  ),
);

const namedGroupIds = computed(
  () => new Set(store.groups.filter((g) => !isFreeCanvasGroup(g)).map((g) => g.id)),
);

const freeCanvasGroup = computed(() =>
  store.groups.find((g) => isFreeCanvasGroup(g)),
);

const freeCanvasCards = computed(() => {
  const group = freeCanvasGroup.value;
  if (!group) return [];
  return group.items.filter(
    (item) => checkVisible(item) && matchesSearch(item.title, item.url),
  );
});

const freeCanvasWidgets = computed(() =>
  visibleGridWidgets.value.filter(
    (w) => !w.groupId || w.groupId === FREE_CANVAS_GROUP_ID || !namedGroupIds.value.has(w.groupId),
  ),
);

const showFreeCanvasSection = computed(
  () =>
    isEditMode.value ||
    freeCanvasCards.value.length > 0 ||
    freeCanvasWidgets.value.length > 0,
);

const displayGroups = computed(() => {
  return store.groups
    .filter((g) => !isFreeCanvasGroup(g))
    .map((g) => {
      const visibleCards = g.items.filter(
        (item) => checkVisible(item) && matchesSearch(item.title, item.url),
      );
      const sectionWidgets = visibleGridWidgets.value.filter((w) => w.groupId === g.id);
      return {
        group: g,
        cards: visibleCards,
        widgets: sectionWidgets,
      };
    })
    .filter((entry) => {
      if (store.isLogged && !searchText.value.trim()) return true;
      if (!store.isLogged && !entry.group.isPublic) return false;
      return entry.cards.length > 0 || entry.widgets.length > 0 || (!!entry.group.preset && !searchText.value.trim());
    });
});

const freeCanvasMinHeightPx = computed(() => {
  if (deviceKey.value !== "desktop") return undefined;
  if (displayGroups.value.length === 0) return boardMinHeightPx.value;
  return undefined;
});

const paginationWheelLockUntil = ref(0);
const getScrollElement = () => {
  if (typeof document === "undefined") return null;
  return (document.scrollingElement ||
    document.documentElement ||
    document.body) as HTMLElement | null;
};
const movePaginationGroup = (step: number) => {
  const groups = displayGroups.value;
  if (groups.length === 0) return;
  const ids = groups.map((entry) => entry.group.id);
  let idx = ids.indexOf(activePaginationGroupId.value);
  if (idx < 0) idx = 0;
  const nextId = ids[(idx + step + ids.length) % ids.length];
  if (nextId) activePaginationGroupId.value = nextId;
};
const handleWebPaginationWheel = (e: WheelEvent) => {
  if (!isWebPaginationMode.value) return;
  if (isEditMode.value) return;
  if (
    showEditModal.value ||
    showSettingsModal.value ||
    showGroupSettingsModal.value ||
    showLoginModal.value ||
    showAddCanvasModal.value
  )
    return;
  if (e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (!e.deltaY) return;

  const now = Date.now();
  if (now < paginationWheelLockUntil.value) return;

  const scrollEl = getScrollElement();
  if (!scrollEl) return;

  const canScroll = scrollEl.scrollHeight - scrollEl.clientHeight > 2;
  const atTop = scrollEl.scrollTop <= 0;
  const atBottom = scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 1;
  const shouldPaginate = !canScroll || (e.deltaY < 0 ? atTop : atBottom);
  if (!shouldPaginate) return;

  e.preventDefault();
  e.stopPropagation();

  paginationWheelLockUntil.value = now + 320;
  if (store.appConfig.webGroupPaginationDisableFlip) return;
  movePaginationGroup(e.deltaY > 0 ? 1 : -1);
};

watch(
  [activePaginationGroupId, isWebPaginationMode],
  ([, mode]) => {
    if (!mode) return;
    nextTick(() => {
      const el = getScrollElement();
      el?.scrollTo({ top: 0 });
    });
  },
  { flush: "post" },
);

const sanitizedFooterHtml = computed(() => {
  return DOMPurify.sanitize(store.appConfig.footerHtml || "");
});

onMounted(() => {
  mainContainerRef.value?.addEventListener("wheel", handleWebPaginationWheel, { passive: false });
});

onUnmounted(() => {
  mainContainerRef.value?.removeEventListener("wheel", handleWebPaginationWheel);
});

// --- Unified Canvas Section & Cross-Section Drag Handlers ---
const { free, named, start: onItemDragPointerDown, cancel: resetCrossDragState, targetId, draggingKey, preview } =
  useCanvasDrag(isEditMode, activeResizeKey, deviceKey, gridScale);
const { undo, redo, travel, save: saveCanvas, status: saveStatus, failed: saveFailed } = useCanvasHistory(isEditMode);

const getSectionTitleById = (sectionId: string) => {
  if (sectionId === FREE_CANVAS_GROUP_ID) return "自由画布";
  return store.groups.find((g) => g.id === sectionId)?.title || "目标分组";
};

const toggleSectionCollapse = (sectionId: string) => {
  const group = store.groups.find((g) => g.id === sectionId);
  if (!group) return;
  store.updateGroup(sectionId, { collapsed: !group.collapsed });
  // During editing the history watcher owns the save. Guests only toggle locally.
  if (store.isLogged && !isEditMode.value) void saveCanvas();
};

const openAddCanvasModal = (sectionId: string = FREE_CANVAS_GROUP_ID) => {
  addCanvasTargetSectionId.value = sectionId;
  showAddCanvasModal.value = true;
};

const handleAddCardFromModal = (sectionId: string) => {
  openAddModal(sectionId);
};

const handleAddWidgetFromModal = (payload: {
  catalog: {
    type: string;
    multi?: boolean;
    defaultW: number;
    defaultH: number;
    defaultData?: Record<string, unknown>;
  };
  sectionId: string;
}) => {
  const { catalog, sectionId } = payload;
  const normalizedGroupId = sectionId === FREE_CANVAS_GROUP_ID ? undefined : sectionId;
  const fallbackSize = getWidgetDefaultSize(catalog.type);
  const w = Math.min(widgetColNum.value, catalog.defaultW || fallbackSize.w);
  const h = catalog.defaultH || fallbackSize.h;

  if (!isMultiOpenWidgetType(catalog.type)) {
    const existing = store.widgets.find((item) => item.type === catalog.type);
    if (existing) {
      existing.enable = true;
      existing.groupId = normalizedGroupId;
      existing.x = undefined;
      existing.y = undefined;
      existing.layouts = undefined;
      if (!existing.w) existing.w = existing.colSpan || w;
      if (!existing.h) existing.h = existing.rowSpan || h;
      if (!existing.colSpan) existing.colSpan = existing.w;
      if (!existing.rowSpan) existing.rowSpan = existing.h;
      store.markDirty();
      return;
    }
  }

  const targetGroup = normalizedGroupId
    ? store.groups.find((g) => g.id === normalizedGroupId)
    : store.groups.find((g) => isFreeCanvasGroup(g));
  const newWidget = createCanvasWidgetConfig({
    type: catalog.type,
    sectionId,
    existingWidgets: store.widgets,
    existingCards: targetGroup?.items || [],
    group: targetGroup,
    appConfig: store.appConfig,
    colNum: widgetColNum.value,
    deviceKey: deviceKey.value,
  });
  store.widgets = [...store.widgets, newWidget];
  store.markDirty();
};

const handleMoveWidgetHere = (payload: { widgetId: string; sectionId: string }) => {
  store.moveWidgetToGroup(payload.widgetId, payload.sectionId);
  store.markDirty();
};

const handleRemoveWidgetFromCanvas = (widget: WidgetConfig) => {
  if (isMultiOpenWidgetType(widget.type)) {
    deleteType.value = "widget";
    widgetToDelete.value = widget.id;
    showDeleteConfirm.value = true;
    return;
  }
  const target = store.widgets.find((w) => w.id === widget.id);
  if (target) {
    target.enable = false;
    store.markDirty();
  }
};

const devtoolsClickCount = ref(0);
const devtoolsClickTimer = ref<number | null>(null);

const closeResizeSelector = () => {
  activeResizeKey.value = null;
};
watch([width, deviceKey], closeResizeSelector);
const onCanvasScroll = () => {
  if (!isHandheld.value) closeResizeSelector();
};

const onDocResizePointerDownCapture = (e: PointerEvent) => {
  if (!activeResizeKey.value) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest?.("[data-size-selector-popover], .widget-drag-handle")) return;
  // The press that dismisses the selector must not start a second gesture.
  if (target?.closest?.("[data-grid-key]") && !target.closest("button")) e.stopPropagation();
  closeResizeSelector();
};

const onDocKeyDown = (e: KeyboardEvent) => {
  if (e.key === "Escape") {
    resetCrossDragState();
    closeResizeSelector();
    return;
  }
  if (!isEditMode.value || !(e.ctrlKey || e.metaKey) || e.altKey ||
    showGroupSettingsModal.value || showSettingsModal.value || showEditModal.value ||
    (e.target as HTMLElement)?.closest?.("input, textarea, select, [contenteditable]")) return;
  const key = e.key.toLowerCase();
  if (key === "z" || key === "y") {
    e.preventDefault();
    resetCrossDragState();
    closeResizeSelector();
    travel(key === "y" || e.shiftKey);
  }
};

onMounted(() => {
  document.addEventListener("pointerdown", onDocResizePointerDownCapture, true);
  document.addEventListener("keydown", onDocKeyDown);
  window.addEventListener("scroll", onCanvasScroll, true);
});

onUnmounted(() => {
  document.removeEventListener("pointerdown", onDocResizePointerDownCapture, true);
  document.removeEventListener("keydown", onDocKeyDown);
  window.removeEventListener("scroll", onCanvasScroll, true);
});

const toggleDevTools = () => {
  const style = document.getElementById("devtools-hider");
  if (style) {
    style.remove();
  } else {
    const newStyle = document.createElement("style");
    newStyle.id = "devtools-hider";
    newStyle.innerHTML = `
      #vue-devtools-anchor,
      .vue-devtools__anchor,
      .vue-devtools__trigger,
      [data-v-inspector-toggle] {
        display: none !important;
      }
    `;
    document.head.appendChild(newStyle);
  }
};

const handleNetworkClick = async () => {
  checkLatency();

  const now = Date.now();
  if (!devtoolsClickTimer.value) {
    devtoolsClickTimer.value = now;
    devtoolsClickCount.value = 1;
  } else {
    if (now - devtoolsClickTimer.value > 5000) {
      devtoolsClickTimer.value = now;
      devtoolsClickCount.value = 1;
    } else {
      devtoolsClickCount.value++;
    }
  }

  if (devtoolsClickCount.value >= 10) {
    toggleDevTools();
    devtoolsClickCount.value = 0;
    devtoolsClickTimer.value = null;
  }
};

const fetchWithTimeout = (input: RequestInfo | URL, init: RequestInit = {}, timeoutMs = 500) => {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  return fetch(input, { ...init, signal: controller.signal }).finally(() => {
    window.clearTimeout(timer);
  });
};

const checkLatency = async () => {
  try {
    if (isChecking.value) return;
    isChecking.value = true;
    const samples: number[] = [];
    for (let i = 0; i < 2; i++) {
      const start = performance.now();
      try {
        const res = await fetchWithTimeout(
          `/api/rtt?ts=${Date.now()}`,
          { method: "GET", cache: "no-store" },
          1500,
        );
        const rttData = await res.json().catch(() => null);
        if (rttData && typeof rttData.viaCdn === "boolean") {
          lastKnownViaCdn.value = rttData.viaCdn;
        }
        if (res.ok) {
          samples.push(Math.max(0, Math.round(performance.now() - start)));
        }
      } catch {
        if (forceMode.value === "latency") {
          forceMode.value = "auto";
        }
      }
      if (i === 0) {
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    }
    latency.value = samples.length > 0 ? Math.min(...samples) : -1;
    if (latency.value >= 0) {
      lastLatencyCheckedAt.value = Date.now();
    }

    if (latency.value >= 0 || store.isLanModeInited) {
      isLanMode.value = evaluateNetworkMode(latency.value).isLan;
    }
  } finally {
    isChecking.value = false;
  }
};

watch(forceMode, (val) => {
  if (val === "latency") {
    void checkLatency();
  }
  if (store.isLanModeInited) {
    isLanMode.value = evaluateNetworkMode(latency.value).isLan;
  }
});
watch(
  [
    latencyThresholdMs,
    () => store.appConfig.whitelistLatencyMode,
    () => store.appConfig.internalDomains,
    () => store.appConfig.networkRules,
  ],
  () => {
    const isLatencyMissingOrStale =
      latency.value < 0 || Date.now() - lastLatencyCheckedAt.value > LATENCY_STALE_MS;
    if (
      forceMode.value === "latency" ||
      (forceMode.value === "auto" && (store.appConfig.whitelistLatencyMode === true || isLatencyMissingOrStale))
    ) {
      void checkLatency();
    }
    if (store.isLanModeInited) {
      isLanMode.value = evaluateNetworkMode(latency.value).isLan;
    }
  },
);

useResumeRefresh({
  onVisible: () => {
    void fetchIp(false);
    void checkLatency();
  },
  onOnline: () => {
    void fetchIp(false);
    void checkLatency();
  },
});

onMounted(() => {
  isLanMode.value = evaluateNetworkMode(-1).isLan;
  void checkLatency();
  void fetchIp(false);
  ipInterval = window.setInterval(() => void fetchIp(false), 3600000);
});

let gridPostInitReady = false;
watch(
  () => store.isClientReady,
  (ready) => {
    if (!ready || gridPostInitReady) return;
    gridPostInitReady = true;
    migrateDivCardsToCanvas(store.widgets, store.groups);
    store.cleanInvalidGroups();
  },
  { immediate: true },
);

onMounted(() => {
  // Also run migration immediately on mount in case initial widgets contain legacy div-cards
  migrateDivCardsToCanvas(store.widgets, store.groups);
});

// --- 图标预加载：仅登录态且非编辑弹窗期间缓存远程图标到本地，支持后续新增/导入补缓存 ---
const iconPreloader = useIconPreloader({
  getHeaders: () => store.getHeaders(),
  isLogged: () => store.isLogged,
});
const pendingRemoteIconSignature = computed(() => {
  if (!store.isClientReady || !store.isLogged) return "";
  return iconPreloader.collectRemoteIcons(store.items, store.widgets).sort().join("|");
});
watch(
  [pendingRemoteIconSignature, () => showEditModal.value, () => store.layoutEditInProgress] as const,
  ([sig, editingItem, editingLayout]) => {
    if (!sig || editingItem || editingLayout) return;
    const items = store.items;
    const widgets = store.widgets;
    iconPreloader.preloadIcons(items, widgets).then(() => {
      if (!store.isLogged || showEditModal.value || store.layoutEditInProgress) return;
      const replaced = iconPreloader.applyCachedIcons(store.items, store.widgets);
      if (replaced > 0) void saveCanvas();
    });
  },
  { immediate: true },
);

const doSearch = () => {
  if (!searchText.value) return;
  const eng = engines.value.find((e) => e.key === effectiveEngine.value);
  const template = eng?.urlTemplate || "https://www.google.com/search?q={q}";
  const url = template.replace("{q}", encodeURIComponent(searchText.value));
  window.open(url, "_blank", "noopener,noreferrer");
  searchText.value = "";
};

const openAddModal = (groupId: string) => {
  currentEditItem.value = null;
  currentGroupId.value = groupId;
  showEditModal.value = true;
};
const openEditModal = (item: NavItem, groupId?: string) => {
  currentEditItem.value = item;
  if (groupId) {
    currentGroupId.value = groupId;
  }
  showEditModal.value = true;
};
const handleSave = async (payload: { item: NavItem; groupId?: string }) => {
  if (payload.item.id) {
    const targetGroupId = payload.groupId || FREE_CANVAS_GROUP_ID;
    const currentGroup = store.groups.find((g) => g.items.some((i) => i.id === payload.item.id));
    if (currentGroup && currentGroup.id !== targetGroupId) {
      store.updateItem(payload.item);
      store.moveItemToGroup(payload.item.id, targetGroupId);
    } else {
      store.updateItem(payload.item);
    }
  } else {
    const targetGroupId = payload.groupId || FREE_CANVAS_GROUP_ID;
    const targetGroup = store.groups.find((g) => g.id === targetGroupId);
    const defaults = getDefaultCardGridSize(
      targetGroup,
      store.appConfig,
      widgetColNum.value,
    );
    store.addItem(
      {
        ...payload.item,
        id: Date.now().toString(),
        w: payload.item.w ?? defaults.w,
        h: payload.item.h ?? defaults.h,
      },
      targetGroupId,
    );
  }

  store.markDirty();
  const result = await store.saveData(true);
  if (result === "conflict" || result === "unauthorized") {
    throw new Error(`保存失败：${result === "conflict" ? "发生版本冲突" : "未授权或登录已过期"}`);
  }
};

// const deleteItem = (id: string) => {
//   openDeleteConfirm(id)
// }
let skipNextCardClickId: string | null = null;
const handleCardClick = (item: NavItem) => {
  if (skipNextCardClickId === item.id) {
    skipNextCardClickId = null;
    return;
  }
  if (isEditMode.value) return;

  // 逻辑优化：
  // 1. 默认使用外网链接 (item.url)
  // 2. 只有在【已登录】且【处于内网环境】且【配置了内网链接】时，才优先使用内网链接
  // 3. 支持强制切换模式
  // 4. 修复：统一使用 effectiveIsLan 判断，确保 UI 显示与跳转行为一致

  let targetUrl = item.url;

  // effectiveIsLan 已经封装了 forceMode (LAN/WAN/Latency/Auto) 的所有判断逻辑
  // 直接使用它可以保证 UI 状态（是否显示内网标识）与实际跳转逻辑的一致性
  if (store.isLogged && effectiveIsLan.value && item.lanUrl) {
    targetUrl = item.lanUrl;
  }

  // 特殊情况：如果解析出的 targetUrl 为空（说明没有外网链接），
  // 但存在内网链接（说明是因为未登录被降级了，或者是压根没配外网链接）
  // 此时如果用户未登录，则拦截并提示登录。
  if (!targetUrl && item.lanUrl && !store.isLogged) {
    showLoginModal.value = true;
    return;
  }

  // 如果确实没有链接可跳，则不做反应
  if (!targetUrl) return;

  // Lucky STUN Port Replacement
  // 当配置了 Lucky STUN 且当前访问域名与卡片链接域名一致时，自动替换端口
  // 逻辑升级 V2：
  // 1. 默认行为：只要域名一致，就认为是“同一台机器”，默认尝试替换端口（为了解决从 STUN 端口访问时，卡片仍是内网端口的问题）。
  // 2. 例外处理：如果用户显式勾选了 skipLuckyStun（禁止替换），则保持原样（用于 Plex 等其他服务）。
  const stunData = store.luckyStunData?.data;
  if (stunData?.stun === "success" && stunData?.port) {
    try {
      const urlObj = new URL(targetUrl);
      if (urlObj.hostname === window.location.hostname) {
        // 只要当前不是内网 IP 访问，就自动替换端口
        // (防止在局域网用 IP 访问时，被错误替换成公网端口导致无法访问)
        if (!isInternalNetwork(window.location.hostname)) {
          urlObj.port = String(stunData.port);
          targetUrl = urlObj.toString();
        }
      }
    } catch {
      // Ignore relative or invalid URLs
    }
  }

  window.open(targetUrl, "_blank", "noopener,noreferrer");
};

const handleDockerAction = async (item: NavItem, action: string) => {
  const dockerWidget = store.widgets.find((w) => w.type === "docker" || w.id === "docker");
  const isMockMode = Boolean(dockerWidget?.data?.useMock) || Boolean(item.containerId?.startsWith("mock-"));

  if (!store.systemConfig.enableDocker && !isMockMode) {
    alert("Docker 服务未启用，请在设置 -> Docker 中开启。");
    return;
  }

  let containerId = item.containerId;

  // Resolve ID from name if needed
  if ((!containerId || !containerStatuses.value[containerId]) && item.containerName) {
    const resolvedId = liveContainerNamesMap.value[item.containerName];
    if (resolvedId) {
      containerId = resolvedId;
    }
  }

  if (!containerId) return;

  if (isMockMode) {
    const current = containerStatuses.value[containerId];
    if (current) {
      const nextState =
        action === "stop"
          ? "exited"
          : action === "pause"
            ? "paused"
            : "running";
      containerStatuses.value = {
        ...containerStatuses.value,
        [containerId]: {
          ...current,
          state: nextState,
          hasUpdate: action === "update" ? false : current.hasUpdate,
        },
      };
    }
    return;
  }

  if (action === "update") {
    const confirmed = window.confirm(
      `确定拉取最新镜像并重建更新容器 "${item.containerName || item.title}"？`,
    );
    if (!confirmed) return;
    isUpdating.value.add(containerId);
  }

  try {
    const headers = store.getHeaders();
    const res = await fetch(`/api/docker/container/${encodeURIComponent(containerId)}/${action}`, {
      method: "POST",
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.success === false) {
      alert(`容器操作失败: ${data?.error || `HTTP ${res.status}`}`);
      return;
    }
    if (action === "update" && typeof data?.newId === "string" && data.newId) {
      item.containerId = data.newId;
      store.markDirty();
      void store.saveData(true);
    }
    fetchContainerStatuses();
  } catch (e) {
    console.error(`Failed to ${action} container`, e);
    alert(`容器操作请求异常: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    if (action === "update") {
      isUpdating.value.delete(containerId);
      setTimeout(fetchContainerStatuses, 3000);
    }
  }
};

const containerStatuses = ref<
  Record<
    string,
    {
      state: string;
      hasUpdate?: boolean;
      stats?: {
        cpuPercent: number;
        memPercent: number;
        memUsage: number;
        netIO?: { rx: number; tx: number };
        blockIO?: { read: number; write: number };
      };
    }
  >
>({});

// Track updating containers
const isUpdating = ref<Set<string>>(new Set());

const isItemUpdating = (item: NavItem) => {
  if (!item) return false;
  // Check explicit ID
  if (item.containerId && isUpdating.value.has(item.containerId)) return true;

  // Check resolved ID
  if (item.containerName) {
    const id = liveContainerNamesMap.value[item.containerName];
    if (id && isUpdating.value.has(id)) return true;
  }
  return false;
};

const formatBytes = (bytes: number, decimals = 1) => {
  if (!bytes) return "0B";
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ["B", "KB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const index = Math.min(i, sizes.length - 1);
  return parseFloat((bytes / Math.pow(k, index)).toFixed(dm)) + (sizes[index] || "B");
};

interface ContainerStatus {
  state: string;
  hasUpdate?: boolean;
  stats?: {
    cpuPercent: number;
    memPercent: number;
    memUsage: number;
    netIO?: { rx: number; tx: number };
    blockIO?: { read: number; write: number };
  };
}

interface DockerContainer {
  Id: string;
  Names: string[];
  State: string;
  hasUpdate?: boolean;
  stats?: {
    cpuPercent: number;
    memPercent: number;
    memUsage: number;
    netIO?: { rx: number; tx: number };
    blockIO?: { read: number; write: number };
  };
  [key: string]: unknown;
}

const previousStatsMap = ref<
  Record<
    string,
    {
      time: number;
      netIO?: { rx: number; tx: number };
      blockIO?: { read: number; write: number };
    }
  >
>({});

const liveContainerNamesMap = ref<Record<string, string>>({});

const getContainerStatus = (item: NavItem) => {
  if (!item) return undefined;

  // 1. Try by ID (Fastest)
  if (item.containerId && containerStatuses.value[item.containerId]) {
    return containerStatuses.value[item.containerId];
  }

  // 2. Try by Name (Fallback / No-ID case)
  if (item.containerName) {
    const id = liveContainerNamesMap.value[item.containerName];
    if (id && containerStatuses.value[id]) {
      return containerStatuses.value[id];
    }
  }

  return undefined;
};

const fetchContainerStatuses = async () => {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") {
    return;
  }

  const dockerSystemEnabled = Boolean(store.systemConfig.enableDocker);

  const hasAnyContainerItems = store.groups.some((g) =>
    g.items.some((item) => !!item.containerId || !!item.containerName),
  );
  if (!hasAnyContainerItems) {
    if (Object.keys(containerStatuses.value).length) containerStatuses.value = {};
    if (Object.keys(previousStatsMap.value).length) previousStatsMap.value = {};
    return;
  }

  const statusMap: Record<string, ContainerStatus> = {};
  const now = Date.now();

  // 0. Ensure every docker-bound item has at least a placeholder status
  store.groups.forEach((g) => {
    g.items.forEach((item) => {
      if (!item.containerId && !item.containerName) return;

      // If we only have name, we can't key by ID yet, but we will fix this in step 2
      if (item.containerId) {
        const existing = containerStatuses.value[item.containerId];
        statusMap[item.containerId] = {
          state: existing?.state || "unknown",
          stats: existing?.stats,
        };
      }
    });
  });

  // 1. Generate Mock Data for known mock containers (ALWAYS do this for testing)
  store.groups.forEach((g) => {
    g.items.forEach((item) => {
      if (item.containerId && item.containerId.startsWith("mock-")) {
        const existing = containerStatuses.value[item.containerId];
        // Simulate fluctuating stats
        const cpuPercent = Math.min(
          100,
          Math.max(0, (existing?.stats?.cpuPercent || 30) + (Math.random() - 0.5) * 20),
        );
        const memPercent = Math.min(
          100,
          Math.max(0, (existing?.stats?.memPercent || 40) + (Math.random() - 0.5) * 10),
        );
        const memUsage = (memPercent / 100) * 1024 * 1024 * 1024; // Mock 1GB limit

        // Mock IO
        const rx = Math.random() * 1024 * 1024; // 0-1MB
        const tx = Math.random() * 512 * 1024; // 0-512KB
        const read = Math.random() * 2 * 1024 * 1024; // 0-2MB
        const write = Math.random() * 1024 * 1024; // 0-1MB

        statusMap[item.containerId] = {
          state: existing?.state || "running",
          hasUpdate: existing?.hasUpdate !== undefined ? existing.hasUpdate : Math.random() > 0.7, // Demo: 30% chance of update
          stats: {
            cpuPercent,
            memPercent,
            memUsage,
            netIO: { rx, tx },
            blockIO: { read, write },
          },
        };
      }
    });
  });

  const dockerWidget = store.widgets.find((w) => w.type === "docker" || w.id === "docker");
  const dockerMockEnabled = Boolean(dockerWidget?.data && dockerWidget.data.useMock);

  if (!dockerSystemEnabled && !dockerMockEnabled) {
    if (Object.keys(containerStatuses.value).length) containerStatuses.value = {};
    if (Object.keys(previousStatsMap.value).length) previousStatsMap.value = {};
    if (Object.keys(liveContainerNamesMap.value).length) liveContainerNamesMap.value = {};
    return;
  }

  if (dockerMockEnabled) {
    store.groups.forEach((g) => {
      g.items.forEach((item) => {
        if (!item.containerId || item.containerId.startsWith("mock-")) return;
        const existing = containerStatuses.value[item.containerId];
        const cpuPercent = Math.min(
          100,
          Math.max(0, (existing?.stats?.cpuPercent || 30) + (Math.random() - 0.5) * 20),
        );
        const memPercent = Math.min(
          100,
          Math.max(0, (existing?.stats?.memPercent || 40) + (Math.random() - 0.5) * 10),
        );
        const memUsage = (memPercent / 100) * 1024 * 1024 * 1024;
        const rx = Math.random() * 1024 * 1024;
        const tx = Math.random() * 512 * 1024;
        const read = Math.random() * 2 * 1024 * 1024;
        const write = Math.random() * 1024 * 1024;
        statusMap[item.containerId] = {
          state: existing?.state || "running",
          hasUpdate: existing?.hasUpdate !== undefined ? existing.hasUpdate : Math.random() > 0.7,
          stats: {
            cpuPercent,
            memPercent,
            memUsage,
            netIO: { rx, tx },
            blockIO: { read, write },
          },
        };
      });
    });
  }

  // 2. Try to fetch real data
  // Only fetch if there are container items to update
  const hasRealDockerItems = store.groups.some((g) =>
    g.items.some(
      (item) => (item.containerId && !item.containerId.startsWith("mock-")) || item.containerName,
    ),
  );

  if (hasRealDockerItems && !dockerMockEnabled) {
    try {
      const headers = store.getHeaders();
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 20000);

      const res = await fetch("/api/docker/containers", { headers, signal: controller.signal });
      clearTimeout(timeoutId);
      const data = await res.json();
      if (data.success) {
        const liveContainers = (data.data || []) as DockerContainer[];

        // Build Name -> ID map for fallback lookups
        const newNameMap: Record<string, string> = {};
        liveContainers.forEach((c) => {
          if (c.Names && c.Names.length) {
            c.Names.forEach((n) => {
              const cleanName = n.replace(/^\//, "");
              newNameMap[cleanName] = c.Id;
            });
          }
        });
        liveContainerNamesMap.value = newNameMap;

        let needsSave = false;
        store.groups.forEach((g) => {
          g.items.forEach((item) => {
            // Case 1: Has ID. Check if valid, or fix if invalid.
            if (item.containerId && !item.containerId.startsWith("mock-")) {
              const foundById = liveContainers.find((c) => c.Id === item.containerId);
              if (!foundById) {
                // Try to find by name (handle ID change after container recreation)
                let foundByName: DockerContainer | undefined;

                // 1. Try strict match by containerName (if set)
                if (item.containerName) {
                  foundByName = liveContainers.find((c) =>
                    (c.Names || []).some((n) => n.replace(/^\//, "") === item.containerName),
                  );
                }

                // 2. Fallback to match by item.title (legacy support or if name matches title)
                if (!foundByName && item.title) {
                  foundByName = liveContainers.find((c) =>
                    (c.Names || []).some((n) => n.replace(/^\//, "") === item.title),
                  );
                }

                if (foundByName) {
                  console.log(
                    `[Docker Fix] Container ID changed. Updating ${item.containerId} -> ${foundByName.Id} (Name: ${foundByName.Names?.[0]})`,
                  );
                  item.containerId = foundByName.Id;

                  // Ensure containerName is synced to the real container name
                  // This ensures future updates work even if user renames the card title
                  const realName = (foundByName.Names?.[0] || "").replace(/^\//, "");
                  if (realName && item.containerName !== realName) {
                    item.containerName = realName;
                  }

                  needsSave = true;
                }
              }
            }
            // Case 2: No ID (or mock ID), but has Name. Try to bind.
            else if (
              (!item.containerId || item.containerId.startsWith("mock-")) &&
              item.containerName
            ) {
              const foundByName = liveContainers.find((c) =>
                (c.Names || []).some((n) => n.replace(/^\//, "") === item.containerName),
              );

              if (foundByName) {
                console.log(
                  `[Docker Bind] Found container by name. Binding ${item.containerName} -> ${foundByName.Id}`,
                );
                item.containerId = foundByName.Id;
                needsSave = true;
              }
            }
          });
        });

        // Only a repaired binding changes the configuration, never a stats pulse.
        if (needsSave && store.isLogged) void saveCanvas();

        liveContainers.forEach((c) => {
          let stats = c.stats;

          if (stats && stats.netIO && stats.blockIO) {
            const prev = previousStatsMap.value[c.Id];
            const currentNetRx = stats.netIO.rx || 0;
            const currentNetTx = stats.netIO.tx || 0;
            const currentBlockRead = stats.blockIO.read || 0;
            const currentBlockWrite = stats.blockIO.write || 0;

            let rxRate = 0;
            let txRate = 0;
            let readRate = 0;
            let writeRate = 0;

            if (prev) {
              const dt = (now - prev.time) / 1000;
              if (dt > 0) {
                rxRate = Math.max(0, (currentNetRx - (prev.netIO?.rx || 0)) / dt);
                txRate = Math.max(0, (currentNetTx - (prev.netIO?.tx || 0)) / dt);
                readRate = Math.max(0, (currentBlockRead - (prev.blockIO?.read || 0)) / dt);
                writeRate = Math.max(0, (currentBlockWrite - (prev.blockIO?.write || 0)) / dt);
              }
            }

            previousStatsMap.value[c.Id] = {
              time: now,
              netIO: { rx: currentNetRx, tx: currentNetTx },
              blockIO: { read: currentBlockRead, write: currentBlockWrite },
            };

            stats = {
              ...stats,
              netIO: { rx: rxRate, tx: txRate },
              blockIO: { read: readRate, write: writeRate },
            };
          }

          statusMap[c.Id] = {
            state: c.State,
            hasUpdate: c.hasUpdate,
            stats: stats,
          };
        });
      }
    } catch {
      // ignore
    } finally {
      // ignore
    }
  }

  // 3. Update State
  containerStatuses.value = { ...containerStatuses.value, ...statusMap };
  // Next poll is driven by dashboard pulse (store), no self-scheduling here.
};

const isMounted = ref(false);

const handleContainerVisibilityChange = () => {
  if (!isMounted.value) return;
  if (document.visibilityState === "hidden") return;
  fetchContainerStatuses();
};

onMounted(() => {
  isMounted.value = true;
  store.registerDashboardPulse(fetchContainerStatuses);
  fetchContainerStatuses();
  document.addEventListener("visibilitychange", handleContainerVisibilityChange);
});

onUnmounted(() => {
  isMounted.value = false;
  store.unregisterDashboardPulse(fetchContainerStatuses);
  document.removeEventListener("visibilitychange", handleContainerVisibilityChange);
});

// 监听 store.groups 变化，一旦出现容器组件，立即拉一次状态（之后由脉冲每 15s 驱动）
watch(
  () => store.groups,
  () => {
    const hasAny = store.groups.some((g) =>
      g.items.some((item) => !!item.containerId || !!item.containerName),
    );
    if (hasAny && isMounted.value && document.visibilityState !== "hidden") {
      fetchContainerStatuses();
    }
  },
  { deep: true },
);

const handleAuthAction = async () => {
  if (store.isLogged) {
    const wasEditing = isEditMode.value;
    isEditMode.value = false;
    if (wasEditing) {
      try {
        await store.saveData(true);
      } finally {
        store.layoutEditInProgress = false;
      }
    }
    store.logout();
  } else {
    showLoginModal.value = true;
  }
};
const openSettings = () => {
  if (!store.isLogged) {
    showLoginModal.value = true;
  } else {
    showSettingsModal.value = true;
  }
};
const openEditOrLogin = () => {
  if (!store.isLogged) {
    showLoginModal.value = true;
  } else {
    toggleEditMode();
  }
};

// const updateGroupName = (id: string, e: Event) => {
//   const val = (e.target as HTMLElement).innerText
//   store.updateGroupTitle(id, val)
// }

const openBackupUrl = (url: string | { url: string }) => {
  const target = typeof url === "string" ? url : url.url;
  if (!target) return;
  window.open(target, "_blank", "noopener,noreferrer");
};

// --- Context Menu Logic ---
const showContextMenu = ref(false);
const contextMenuPosition = ref({ x: 0, y: 0 });
const contextMenuItem = ref<NavItem | null>(null);
const contextMenuGroupId = ref<string | undefined>(undefined);
let ignoreNextNativeContextMenu = false;

const openContextMenuAt = (x: number, y: number, item: NavItem, groupId?: string) => {
  if (!store.isLogged) return;
  contextMenuItem.value = item;
  contextMenuGroupId.value = groupId;

  // Prevent menu from going off-screen (basic logic)
  const menuWidth = 150;
  const menuHeight = 100;
  let finalX = x;
  let finalY = y;

  if (finalX + menuWidth > window.innerWidth) finalX -= menuWidth;
  if (finalY + menuHeight > window.innerHeight) finalY -= menuHeight;

  contextMenuPosition.value = { x: finalX, y: finalY };
  showContextMenu.value = true;
};

const openContextMenu = (e: MouseEvent, item: NavItem, groupId?: string) => {
  if (!store.isLogged) return;
  e.preventDefault();
  openContextMenuAt(e.clientX, e.clientY, item, groupId);
};

const hasTouch = computed(() => {
  if (typeof navigator === "undefined") return false;
  const n = navigator as Navigator & { msMaxTouchPoints?: number };
  const maxPoints = Math.max(0, n.maxTouchPoints || 0, n.msMaxTouchPoints || 0);
  if (maxPoints > 0) return true;
  return typeof window !== "undefined" && "ontouchstart" in window;
});
const enableLongPressContextMenu = computed(() => hasTouch.value);
let cardLongPressTimer: number | null = null;
let cardLongPressStartX = 0;
let cardLongPressStartY = 0;
let cardLongPressItem: NavItem | null = null;
let cardLongPressGroupId: string | undefined;
let cardLongPressSource: "touch" | "pointer" | null = null;

const clearCardLongPress = () => {
  if (cardLongPressTimer) window.clearTimeout(cardLongPressTimer);
  cardLongPressTimer = null;
  cardLongPressItem = null;
  cardLongPressGroupId = undefined;
  cardLongPressSource = null;
};

const onCardTouchStart = (e: TouchEvent, item: NavItem, groupId?: string) => {
  if (!store.isLogged) return;
  if (!enableLongPressContextMenu.value) return;
  if (showContextMenu.value) return;
  if (cardLongPressSource === "pointer") return;

  const t = e.touches && e.touches[0];
  if (!t) return;

  clearCardLongPress();
  cardLongPressSource = "touch";
  cardLongPressStartX = t.clientX;
  cardLongPressStartY = t.clientY;
  cardLongPressItem = item;
  cardLongPressGroupId = groupId;
  cardLongPressTimer = window.setTimeout(() => {
    if (!cardLongPressItem) return;
    skipNextCardClickId = cardLongPressItem.id;
    openContextMenuAt(
      cardLongPressStartX,
      cardLongPressStartY,
      cardLongPressItem,
      cardLongPressGroupId,
    );
    clearCardLongPress();
  }, 520);
};

const onCardTouchMove = (e: TouchEvent) => {
  if (!cardLongPressTimer) return;
  if (cardLongPressSource !== "touch") return;
  const t = e.touches && e.touches[0];
  if (!t) return;
  const dx = t.clientX - cardLongPressStartX;
  const dy = t.clientY - cardLongPressStartY;
  if (dx * dx + dy * dy > 256) clearCardLongPress();
};

const onCardTouchEnd = () => {
  clearCardLongPress();
};

const onCardPointerDown = (e: PointerEvent, item: NavItem, groupId?: string) => {
  if (!store.isLogged) return;
  if (!enableLongPressContextMenu.value) return;
  if (showContextMenu.value) return;
  if (e.pointerType !== "touch") return;

  clearCardLongPress();
  cardLongPressSource = "pointer";
  cardLongPressStartX = e.clientX;
  cardLongPressStartY = e.clientY;
  cardLongPressItem = item;
  cardLongPressGroupId = groupId;
  cardLongPressTimer = window.setTimeout(() => {
    if (!cardLongPressItem) return;
    skipNextCardClickId = cardLongPressItem.id;
    openContextMenuAt(
      cardLongPressStartX,
      cardLongPressStartY,
      cardLongPressItem,
      cardLongPressGroupId,
    );
    clearCardLongPress();
  }, 520);
};

const onCardPointerMove = (e: PointerEvent) => {
  if (!cardLongPressTimer) return;
  if (cardLongPressSource !== "pointer") return;
  if (e.pointerType !== "touch") return;
  const dx = e.clientX - cardLongPressStartX;
  const dy = e.clientY - cardLongPressStartY;
  if (dx * dx + dy * dy > 256) clearCardLongPress();
};

const onCardPointerUp = () => {
  clearCardLongPress();
};

const handleContextMenu = (e: MouseEvent, item: NavItem, groupId?: string) => {
  if (!store.isLogged) return;
  if (ignoreNextNativeContextMenu && e.type === "contextmenu") {
    ignoreNextNativeContextMenu = false;
    e.preventDefault();
    return;
  }
  openContextMenu(e, item, groupId);
};

const handleContextMenuPointerDown = (e: MouseEvent, item: NavItem, groupId?: string) => {
  if (!store.isLogged) return;
  ignoreNextNativeContextMenu = true;
  openContextMenu(e, item, groupId);
};

const closeContextMenu = () => {
  showContextMenu.value = false;
};

const onDocPointerDownCapture = (e: PointerEvent) => {
  if (!showContextMenu.value) return;
  if (e.button !== 0) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest?.("[data-grid-context-menu]")) return;
  closeContextMenu();
};

const handleMenuLanOpen = () => {
  const item = contextMenuItem.value;
  closeContextMenu();

  if (!item || !item.lanUrl) return;

  // 内网访问依然需要登录权限
  if (!store.isLogged) {
    showLoginModal.value = true;
    return;
  }

  window.open(item.lanUrl, "_blank", "noopener,noreferrer");
};

const handleMenuWanOpen = () => {
  const item = contextMenuItem.value;
  closeContextMenu();
  if (!item || !item.url) return;
  window.open(item.url, "_blank", "noopener,noreferrer");
};

const handleMenuOpen = (url: string | { url: string }) => {
  closeContextMenu();
  const target = typeof url === "string" ? url : url.url;
  if (!target) return;
  window.open(target, "_blank", "noopener,noreferrer");
};

const handleMenuEdit = () => {
  if (contextMenuItem.value) {
    openEditModal(contextMenuItem.value, contextMenuGroupId.value);
  }
  closeContextMenu();
};

const handleMenuDelete = () => {
  const item = contextMenuItem.value;
  closeContextMenu();
  if (item) {
    openDeleteConfirm(item.id);
  }
};

// --- Delete Confirmation Logic ---
const showDeleteConfirm = ref(false);
const deleteType = ref<"item" | "group" | "widget">("item");
const itemToDelete = ref<string | null>(null);
const groupToDelete = ref<string | null>(null);
const widgetToDelete = ref<string | null>(null);

const openDeleteConfirm = (id: string) => {
  deleteType.value = "item";
  itemToDelete.value = id;
  showDeleteConfirm.value = true;
};

const openGroupDeleteConfirm = (id: string) => {
  deleteType.value = "group";
  groupToDelete.value = id;
  showDeleteConfirm.value = true;
};

const confirmDelete = async () => {
  if (deleteType.value === "item" && itemToDelete.value) {
    store.deleteItem(itemToDelete.value);
  } else if (deleteType.value === "widget" && widgetToDelete.value) {
    store.widgets = store.widgets.filter((w) => w.id !== widgetToDelete.value);
    store.markDirty();
  } else if (deleteType.value === "group" && groupToDelete.value) {
    store.deleteGroup(groupToDelete.value, true);
  }
  showDeleteConfirm.value = false;
  itemToDelete.value = null;
  groupToDelete.value = null;
  widgetToDelete.value = null;
  try {
    const result = await store.saveData(true);
    if (result === "conflict" || result === "unauthorized") {
      alert(`删除已执行，但保存失败：${result === "conflict" ? "发生版本冲突" : "未授权或登录已过期"}`);
    }
  } catch {
    alert("删除已执行，但保存失败，请重试");
  }
};

onMounted(() => {
  document.addEventListener("pointerdown", onDocPointerDownCapture, true);
  document.addEventListener("scroll", closeContextMenu, true);
});

onUnmounted(() => {
  document.removeEventListener("pointerdown", onDocPointerDownCapture, true);
  document.removeEventListener("scroll", closeContextMenu, true);
  if (ipInterval) {
    clearInterval(ipInterval);
    ipInterval = null;
  }
});

// --- Group Settings ---
const activeGroupId = ref<string | null>(null);

const toggleGroupSettings = (id: string) => {
  activeGroupId.value = id;
  showGroupSettingsModal.value = true;
};

const toggleGroupPublic = (groupId: string) => {
  const g = store.groups.find((group) => group.id === groupId);
  if (!g || isFreeCanvasGroup(g)) return;
  store.updateGroup(groupId, { isPublic: !g.isPublic });
  store.markDirty();
  void store.saveData();
};

const toggleCardPublic = (cardId: string) => {
  for (const group of store.groups) {
    const found = group.items.find((item) => item.id === cardId);
    if (found) {
      store.updateItem({ ...found, isPublic: !found.isPublic });
      store.markDirty();
      void store.saveData();
      return;
    }
  }
};

const toggleWidgetPublic = (widgetId: string) => {
  const w = store.widgets.find((widget) => widget.id === widgetId);
  if (!w) return;
  w.isPublic = !w.isPublic;
  store.markDirty();
  void store.saveData();
};

const checkMove = () => {
  return true;
};

const onGroupDragEnd = ({ oldIndex, newIndex }: { oldIndex?: number; newIndex?: number }) => {
  if (oldIndex != null && newIndex != null && oldIndex !== newIndex) {
    store.reorderNamedGroups(oldIndex, newIndex);
    store.markDirty();
  }
};

// Close settings when clicking outside
// Note: In a real app we might use onClickOutside from @vueuse/core on the menu ref,
// but here we can just rely on the fact that clicking elsewhere (if not stopped) handles it?
// Actually, a global click listener or backdrop is safer.
// For now, let's use a simple window click listener or just rely on the toggle.
// Better: Use a transparent fixed inset div when menu is open to catch clicks.

const hitokoto = ref({ hitokoto: "加载中...", from: "" });
const fetchHitokoto = async () => {
  try {
    const res = await fetch("https://v1.hitokoto.cn/?c=i&c=d&c=k");
    hitokoto.value = await res.json();
  } catch {
    hitokoto.value = { hitokoto: "生活原本沉闷，但跑起来就有风。", from: "网络" };
  }
};

// --- IP 组件 ---
let ipInterval: number | null = null;
const ipInfo = ref({
  wanIp: "",
  lanIp: "",
  location: "",
  clientIp: "",
  clientIpSource: "",
  baiduLatency: "--",
});

const hasWanIp = computed(() => {
  const v = String(ipInfo.value.wanIp || "").trim();
  return !!v && v !== "Error" && v !== "获取失败";
});

const hasLanIp = computed(() => {
  const v = String(ipInfo.value.lanIp || "").trim();
  return !!v;
});

const displayIp = computed(() => {
  if (hasWanIp.value) return ipInfo.value.wanIp;
  if (hasLanIp.value) return ipInfo.value.lanIp;
  return "加载中...";
});

const copiedToast = ref("");
let copiedToastTimer: number | null = null;
const copyToClipboard = async (text: string) => {
  const value = String(text || "").trim();
  if (!value) return;
  if (value === "加载中..." || value === "检测中..." || value === "Error")
    return;
  try {
    await navigator.clipboard.writeText(value);
    copiedToast.value = "已复制";
  } catch {
    try {
      const el = document.createElement("textarea");
      el.value = value;
      el.style.position = "fixed";
      el.style.left = "-9999px";
      el.style.top = "0";
      document.body.appendChild(el);
      el.select();
      document.execCommand("copy");
      document.body.removeChild(el);
      copiedToast.value = "已复制";
    } catch {
      copiedToast.value = "复制失败";
    }
  }

  if (copiedToastTimer) window.clearTimeout(copiedToastTimer);
  copiedToastTimer = window.setTimeout(() => {
    copiedToast.value = "";
    copiedToastTimer = null;
  }, 1200);
};

const detectedCity = ref("");
const formattedLocation = computed(() => store.appConfig.ipCityOverride?.trim() || detectedCity.value);

const fetchIp = async (force = false) => {
  const initialIsLanMode = isLanMode.value;
  const isFirstFetch = !store.isLanModeInited;
  store.ipFetchStatus = "loading";

  if (isFirstFetch) {
    ipInfo.value = {
      wanIp: "",
      lanIp: "",
      location: "",
      clientIp: "",
      clientIpSource: "",
      baiduLatency: "...",
    };
  }

  // 检测 223.5.5.5 延迟 (通过后端 /api/ping)
  fetch("/api/ping?target=223.5.5.5", { cache: "no-store" })
    .then((res) => res.json())
    .then((data) => {
      if (data.success) {
        ipInfo.value.baiduLatency = data.latency;
      } else {
        ipInfo.value.baiduLatency = "Timeout";
      }
    })
    .catch(() => {
      ipInfo.value.baiduLatency = "Error";
    });

  try {
    const refreshParam = force ? "&refresh=1" : "";
    const res = await fetchWithTimeout(
      `/api/ip?ts=${Date.now()}${refreshParam}`,
      { method: "GET", cache: "no-store" },
      30000,
    );
    const data = await res.json();

    ipInfo.value.wanIp = data.ip || "";
    ipInfo.value.lanIp = data.clientIp || "";
    ipInfo.value.clientIp = data.clientIp || "";
    ipInfo.value.clientIpSource = data.clientIpSource || "";
    lastKnownClientIp.value = ipInfo.value.clientIp;
    lastKnownClientIpSource.value = ipInfo.value.clientIpSource;
    lastKnownViaCdn.value = Boolean(data.viaCdn);

    if (data.success) {
      const city = data.city?.trim() || data.region?.trim() || data.country?.trim() || "";
      detectedCity.value = city && data.cityConfirmed === false ? "≈ " + city : city;
      ipInfo.value.location = data.location || city;
      isLanMode.value = evaluateNetworkMode(latency.value).isLan;
      store.ipFetchStatus = "success";
    } else {
      detectedCity.value = "";
      ipInfo.value.location = "";
      isLanMode.value = evaluateNetworkMode(latency.value).isLan ?? initialIsLanMode;
      store.ipFetchStatus = "error";
    }
    store.isLanModeInited = true;
  } catch (e) {
    console.error("IP Fetch Error", e);
    detectedCity.value = "";
    ipInfo.value.location = "";
    ipInfo.value.wanIp = "";
    lastKnownClientIp.value = "";
    lastKnownClientIpSource.value = "";
    lastKnownViaCdn.value = false;
    isLanMode.value = initialIsLanMode;
    store.ipFetchStatus = "error";
    store.isLanModeInited = true;
  }
};

// --- IP 组件结束 ---

// Visitor Stats
const onlineDuration = ref("00:00:00");
const totalVisitors = ref(0);
const todayVisitors = ref(0);
let onlineTimer: ReturnType<typeof setInterval> | null = null;
let onlineStartTime = 0;
let onlineElapsedMs = 0;

const updateOnlineDuration = () => {
  const elapsed = onlineElapsedMs + (onlineStartTime ? Date.now() - onlineStartTime : 0);
  const diff = Math.floor(elapsed / 1000);
  const h = Math.floor(diff / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  onlineDuration.value = `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
};

const startOnlineTimer = () => {
  if (onlineTimer) clearInterval(onlineTimer);
  onlineStartTime = Date.now();
  updateOnlineDuration();
  onlineTimer = setInterval(() => {
    updateOnlineDuration();
  }, 5000);
};

const stopOnlineTimer = () => {
  if (onlineStartTime) {
    onlineElapsedMs += Date.now() - onlineStartTime;
    onlineStartTime = 0;
  }
  if (onlineTimer) clearInterval(onlineTimer);
  onlineTimer = null;
};

const handleFooterVisibilityChange = () => {
  if (!store.appConfig.showFooterStats) return;
  if (document.visibilityState === "hidden") stopOnlineTimer();
  else startOnlineTimer();
};

const recordVisit = async () => {
  try {
    const res = await fetch("/api/visitor/track", { method: "POST" });
    const data = await res.json();
    if (data.success) {
      totalVisitors.value = data.totalVisitors;
      todayVisitors.value = data.todayVisitors;
    }
  } catch (e) {
    console.error("Failed to record visit", e);
  }
};

watch(
  () => store.appConfig.showFooterStats,
  (val) => {
    if (val) {
      onlineElapsedMs = 0;
      startOnlineTimer();
      document.addEventListener("visibilitychange", handleFooterVisibilityChange);
      recordVisit();
    } else {
      stopOnlineTimer();
      document.removeEventListener("visibilitychange", handleFooterVisibilityChange);
    }
  },
  { immediate: true },
);

onMounted(() => {
  fetchHitokoto();
  updateHour();
  if (daylightTimer) clearInterval(daylightTimer);
  daylightTimer = setInterval(updateHour, 60 * 1000);
});

onUnmounted(() => {
  if (daylightTimer) clearInterval(daylightTimer);
});
</script>

<template>
  <div class="flatnas-handshake-signal" style="display: none !important"></div>
  <div
    class="min-h-dvh relative overflow-x-clip flex flex-col pt-[env(safe-area-inset-top)]"
    :class="{ 'empire-theme': store.appConfig.empireMode }"
  >
    <!-- Wallpaper Auto-Update Error Toast -->
    <Transition
      enter-active-class="transition-all duration-300 ease-out"
      enter-from-class="opacity-0 -translate-y-4"
      enter-to-class="opacity-100 translate-y-0"
      leave-active-class="transition-all duration-200 ease-in"
      leave-from-class="opacity-100 translate-y-0"
      leave-to-class="opacity-0 -translate-y-4"
    >
      <div
        v-if="apiUpdateError"
        class="fixed top-4 left-1/2 -translate-x-1/2 z-[100] bg-red-500/90 backdrop-blur-sm text-white px-4 py-2 rounded-xl shadow-lg flex items-center gap-3 text-sm font-medium max-w-[90vw]"
      >
        <svg class="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
        </svg>
        <span class="truncate">{{ apiUpdateError }}</span>
        <button
          @click="apiUpdateError = ''"
          class="shrink-0 ml-2 w-5 h-5 flex items-center justify-center rounded-full hover:bg-white/20 transition-colors"
        >
          ×
        </button>
      </div>
    </Transition>

    <!-- ✨ Global Background Layer -->
    <div class="fixed inset-0 z-0 pointer-events-none select-none">
      <!-- Default Background (Gradient Clouds) -->
      <div
        v-if="!store.appConfig.empireMode && store.appConfig.solidBackgroundColor"
        class="absolute inset-0 transition-all duration-500"
        :style="{ backgroundColor: store.appConfig.solidBackgroundColor }"
      ></div>
      <div
        v-else-if="!store.appConfig.empireMode"
        class="absolute inset-0 transition-all duration-500"
        style="background-image: linear-gradient(to top, #a18cd1 0%, #fbc2eb 100%)"
      ></div>

      <!-- Empire Mode Background -->
      <div
        v-if="store.appConfig.empireMode"
        class="absolute inset-0 z-20"
        style="background: radial-gradient(circle at 50% 50%, #2a2a2a, #000000)"
      >
        <div
          class="absolute inset-0 opacity-30"
          :style="{ backgroundImage: `url('${store.getAssetUrl(empireBackgroundUrl)}')` }"
        ></div>
      </div>

      <!-- Desktop Image Layer -->
      <div
        class="absolute inset-[-20px] bg-cover bg-center bg-no-repeat"
        :class="(store.appConfig.enableMobileWallpaper ?? true) ? 'hidden md:block' : 'block'"
        v-if="store.appConfig.background"
        :style="{
          backgroundImage: `url('${store.getAssetUrl(store.appConfig.background)}')`,
          filter: `blur(${store.appConfig.backgroundBlur ?? 0}px)`,
          opacity: isPcBgLoaded ? 1 : 0,
          transition: 'opacity 0.5s ease-in-out, filter 0.3s ease-in-out',
        }"
      ></div>

      <!-- Mobile Image Layer -->
      <div
        class="absolute inset-[-20px] bg-cover bg-center bg-no-repeat md:hidden"
        v-if="(store.appConfig.enableMobileWallpaper ?? true) && store.appConfig.mobileBackground"
        :style="{
          backgroundImage: `url('${store.getAssetUrl(store.appConfig.mobileBackground)}')`,
          filter: `blur(${store.appConfig.mobileBackgroundBlur ?? 0}px)`,
          opacity: isMobileBgLoaded ? 1 : 0,
          transition: 'opacity 0.5s ease-in-out, filter 0.3s ease-in-out',
        }"
      ></div>

      <!-- Desktop Mask Layer -->
      <div
        class="absolute inset-0 transition-all duration-300"
        :class="(store.appConfig.enableMobileWallpaper ?? true) ? 'hidden md:block' : 'block'"
        :style="{
          backgroundColor: `rgba(0,0,0,${effectiveBackgroundMask})`,
        }"
      ></div>

      <!-- Mobile Mask Layer -->
      <div
        class="absolute inset-0 transition-all duration-300 md:hidden"
        v-if="store.appConfig.enableMobileWallpaper ?? true"
        :style="{
          backgroundColor: `rgba(0,0,0,${effectiveMobileBackgroundMask})`,
        }"
      ></div>
    </div>

    <AmbientWeather v-if="weatherEffect" :key="weatherEffect" :effect="weatherEffect" />

    <AppSidebar
      v-if="isSidebarEnabled"
      v-model:collapsed="sidebarCollapsed"
      class="fixed left-0 top-0 z-40 pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)]"
      :class="isMobile && sidebarCollapsed ? 'h-auto' : 'h-full'"
      :onOpenSettings="openSettings"
      :onOpenEdit="openEditOrLogin"
    />

    <div
      class="flex-1 w-full p-4 md:p-8 transition-all pb-[calc(2rem+env(safe-area-inset-bottom))] md:pb-[calc(2.5rem+env(safe-area-inset-bottom))] relative z-10"
      ref="mainContainerRef"
      :class="{ 'touch-dashboard': isHandheld }"
      :style="{
        backgroundColor:
          store.appConfig.background || store.appConfig.solidBackgroundColor
            ? 'transparent'
            : '#f3f4f6',
        '--group-title-color': store.appConfig.groupTitleColor || '#ffffff',
        '--card-bg-color': store.appConfig.cardBgColor || 'transparent',
        '--card-border-color': store.appConfig.cardBorderColor || 'transparent',
        '--card-border-hover-color':
          store.appConfig.cardBorderColor && store.appConfig.cardBorderColor !== 'transparent'
            ? store.appConfig.cardBorderColor
            : store.appConfig.background || store.appConfig.solidBackgroundColor
              ? 'rgba(255, 255, 255, 0.35)'
              : 'rgba(15, 23, 42, 0.12)',
        paddingLeft:
          isSidebarEnabled && !isMobile ? (sidebarCollapsed ? '100px' : '288px') : undefined,
      }"
    >
      <div class="mx-auto transition-all duration-300" :style="{ maxWidth: mainContentMaxWidth }">
        <div
          class="flatnas-header-sticky-shell transition-colors duration-200"
          :class="[
            isStickyHeaderEnabled && isHeaderRowLayout ? 'flatnas-header-sticky-shell--pc' : '',
            isStickyHeaderEnabled && isHeaderRowLayout && isHeaderScrolled
              ? isLightSolidSurface
                ? 'flatnas-header-sticky-shell--scrolled-light'
                : 'flatnas-header-sticky-shell--scrolled-dark'
              : '',
            isHeaderRowLayout ? 'mb-4' : 'mb-3',
          ]"
        >
        <div
          class="flex flex-col lg:flex-row lg:justify-between items-center gap-6 lg:gap-3 xl:gap-6 relative flatnas-header-container"
        >
          <div
          class="dashboard-title flex flex-col sm:flex-row items-center gap-2 sm:gap-4 flex-shrink-0 relative z-[60] transition-all duration-500"
            :style="{ order: isHeaderRowLayout && store.appConfig.titleAlign === 'right' ? 2 : 0 }"
          >
            <h1
              class="font-bold transition-all duration-300 whitespace-nowrap"
              :style="{
                fontSize: isHandheld ? 'min(' + store.appConfig.titleSize + 'px, 8vw, 36px)' : store.appConfig.titleSize + 'px',
                color: store.appConfig.titleColor,
                textShadow: store.appConfig.background ? '0 2px 8px rgba(0,0,0,0.5)' : 'none',
              }"
            >
              {{ store.appConfig.customTitle }}
            </h1>
            <div
              class="dashboard-actions items-center bg-white/90 backdrop-blur border border-gray-200 shadow-sm rounded-full p-1 gap-1 h-8"
              :class="store.appConfig.hideHeaderOnMobile ? 'hidden lg:flex' : 'flex'"
            >
              <button
                data-testid="settings" aria-label="设置" @click="openSettings"
                class="lg:hidden w-6 h-6 rounded-full bg-gray-100 text-gray-500 hover:bg-gray-200 flex items-center justify-center transition-all"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  class="w-4 h-4"
                >
                  <path
                    fill-rule="evenodd"
                    d="M11.078 2.25c-.917 0-1.699.663-1.85 1.567l-.091.549a.798.798 0 01-.517.608 7.45 7.45 0 00-.478.198.798.798 0 01-.796-.064l-.453-.324a1.875 1.875 0 00-2.416.2l-.043.044a1.875 1.875 0 00-.204 2.416l.325.454a.798.798 0 01.064.796 7.448 7.448 0 00-.198.478.798.798 0 01-.608.517l-.55.092a1.875 1.875 0 00-1.566 1.849v.044c0 .917.663 1.699 1.567 1.85l.549.091c.281.047.508.25.608.517.06.162.127.321.198.478a.798.798 0 01-.064.796l-.324.453a1.875 1.875 0 00.2 2.416l.044.043a1.875 1.875 0 002.416.204l.454-.325a.798.798 0 01.796-.064c.157.071.316.137.478.198.267.1.47.327.517.608l.092.55c.15.903.932 1.566 1.849 1.566h.044c.917 0 1.699-.663 1.85-1.567l.091-.549a.798.798 0 01.517-.608 7.52 7.52 0 00.478-.198.798.798 0 01.796.064l.453.324a1.875 1.875 0 002.416-.2l.043-.044a1.875 1.875 0 00.204-2.416l-.325-.454a.798.798 0 01-.064-.796c.071-.157.137-.316.198-.478.1-.267.327-.47.608-.517l.55-.092a1.875 1.875 0 001.566-1.849v-.044c0-.917-.663-1.699-1.567-1.85l-.549-.091a.798.798 0 01-.608-.517 7.507 7.507 0 00-.198-.478.798.798 0 01.064-.796l.324-.453a1.875 1.875 0 00-.2-2.416l-.044-.043a1.875 1.875 0 00-2.416-.204l-.454.325a.798.798 0 01-.796.064 7.462 7.462 0 00-.478-.198.798.798 0 01-.517-.608l-.092-.55a1.875 1.875 0 00-1.849-1.566h-.044zM12 15.75a3.75 3.75 0 100-7.5 3.75 3.75 0 000 7.5z"
                    clip-rule="evenodd"
                  />
                </svg>
              </button>
              <button
                v-if="store.isLogged"
                data-testid="toggle-edit-mode" @click="toggleEditMode"
                class="lg:hidden px-3 h-6 rounded-full text-[10px] font-bold transition-all"
                :class="
                  isEditMode
                    ? 'bg-red-500 text-white'
                    : 'bg-gray-100 text-gray-500 hover:bg-gray-200'
                "
              >
                {{ isEditMode ? "完成" : "编辑" }}
              </button>
              <button
                v-if="store.isLogged && isEditMode && !isHandheld"
                @click="openAddCanvasModal(FREE_CANVAS_GROUP_ID)"
                class="lg:hidden px-2.5 h-6 rounded-full text-[10px] font-bold bg-blue-500 text-white hover:bg-blue-600 transition-all"
              >
                + 添加
              </button>
              <button
                @click="toggleForceMode"
                class="px-3 h-6 rounded-full text-[10px] font-bold transition-all"
                :class="{
                  'bg-gray-100 text-gray-400 hover:bg-gray-200': forceMode === 'auto',
                  'bg-green-100 text-green-600 hover:bg-green-200': forceMode === 'lan',
                  'bg-blue-100 text-blue-600 hover:bg-blue-200': forceMode === 'wan',
                  'bg-yellow-100 text-yellow-700 hover:bg-yellow-200': forceMode === 'latency',
                }"
              >
                {{
                  forceMode === "auto"
                    ? "自动"
                    : forceMode === "lan"
                      ? "强制内网"
                      : forceMode === "wan"
                        ? "强制外网"
                        : "延迟判定"
                }}
              </button>
              <div
                class="flex items-center gap-2 px-3 h-full rounded-full text-[10px] font-medium cursor-pointer hover:bg-gray-100 transition-all select-none"
                @click="handleNetworkClick"
              >
                <template v-if="isChecking"
                  ><div
                    class="w-2 h-2 border-2 border-gray-300 border-t-blue-500 rounded-full animate-spin"
                  ></div
                ></template>
                <template v-else
                  ><div
                    class="w-1.5 h-1.5 rounded-full"
                    :class="effectiveIsLan ? 'bg-green-500' : 'bg-blue-500'"
                  ></div>
                  <span :class="effectiveIsLan ? 'text-green-700' : 'text-blue-700'">{{
                    effectiveIsLan ? "内网" : "外网"
                  }}</span
                  ><span class="latency text-gray-400 border-l pl-2 ml-1">{{
                    latency >= 0 ? `${latency}ms` : "--"
                  }}</span></template
                >
              </div>
              <button
                @click="handleAuthAction"
                class="px-3 h-6 rounded-full text-[10px] font-bold transition-all"
                :class="[
                  store.isLogged
                    ? 'bg-red-500 text-white hover:bg-red-600'
                    : 'bg-gray-100 text-gray-500 hover:bg-blue-500 hover:text-white',
                ]"
              >
                {{ store.isLogged ? "退出" : "登录" }}
              </button>
            </div>
          </div>

          <div
            v-if="isHeaderRowLayout && checkVisible(store.widgets.find((w) => w.id === 'w5'))"
            class="w-full lg:absolute lg:left-1/2 lg:-translate-x-1/2 z-50 transition-all duration-300"
            :class="isWideLayout ? 'lg:w-[24rem] xl:w-[32rem]' : 'lg:w-56 xl:w-64'"
          >
            <DashboardSearchBar
              v-model="searchText"
              v-model:engine="effectiveEngine"
              :engines="engines"
              :bg-alpha="searchBgAlpha"
              :text-color="searchTextColor"
              :placeholder-color="searchPlaceholderColor"
              :autofocus="!isHandheld"
              @submit="doSearch"
            />
          </div>

          <div
            class="flex gap-1 lg:gap-2 xl:gap-3 flex-shrink-0 z-10 items-center transition-all duration-500 flatnas-handshake-signal absolute left-0 top-0 w-full lg:w-auto lg:static opacity-80 hover:opacity-100 lg:opacity-100 pointer-events-none lg:pointer-events-auto"
            :style="{ order: isHeaderRowLayout && store.appConfig.titleAlign === 'right' ? 0 : 2 }"
          >
            <MiniPlayer
              v-if="checkVisible(store.widgets.find((w) => w.type === 'player'))"
              key="mini-player-static"
              class="mr-auto lg:mr-0 pointer-events-auto"
            />
            <button
              data-testid="settings" @click="openSettings"
              class="hidden lg:flex pointer-events-auto rounded-full text-white items-center justify-center backdrop-blur transition-all w-8 h-8 lg:w-10 lg:h-10 bg-transparent lg:bg-white/20 lg:hover:bg-white/40 border-0 lg:border lg:border-white/20 shadow-none lg:shadow-sm"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="currentColor"
                class="w-6 h-6"
              >
                <path
                  fill-rule="evenodd"
                  d="M11.078 2.25c-.917 0-1.699.663-1.85 1.567l-.091.549a.798.798 0 01-.517.608 7.45 7.45 0 00-.478.198.798.798 0 01-.796-.064l-.453-.324a1.875 1.875 0 00-2.416.2l-.043.044a1.875 1.875 0 00-.204 2.416l.325.454a.798.798 0 01.064.796 7.448 7.448 0 00-.198.478.798.798 0 01-.608.517l-.55.092a1.875 1.875 0 00-1.566 1.849v.044c0 .917.663 1.699 1.567 1.85l.549.091c.281.047.508.25.608.517.06.162.127.321.198.478a.798.798 0 01-.064.796l-.324.453a1.875 1.875 0 00.2 2.416l.044.043a1.875 1.875 0 002.416.204l.454-.325a.798.798 0 01.796-.064c.157.071.316.137.478.198.267.1.47.327.517.608l.092.55c.15.903.932 1.566 1.849 1.566h.044c.917 0 1.699-.663 1.85-1.567l.091-.549a.798.798 0 01.517-.608 7.52 7.52 0 00.478-.198.798.798 0 01.796.064l.453.324a1.875 1.875 0 002.416-.2l.043-.044a1.875 1.875 0 00.204-2.416l-.325-.454a.798.798 0 01-.064-.796c.071-.157.137-.316.198-.478.1-.267.327-.47.608-.517l.55-.092a1.875 1.875 0 001.566-1.849v-.044c0-.917-.663-1.699-1.567-1.85l-.549-.091a.798.798 0 01-.608-.517 7.507 7.507 0 00-.198-.478.798.798 0 01.064-.796l.324-.453a1.875 1.875 0 00-.2-2.416l-.044-.043a1.875 1.875 0 00-2.416-.204l-.454.325a.798.798 0 01-.796.064 7.462 7.462 0 00-.478-.198.798.798 0 01-.517-.608l-.092-.55a1.875 1.875 0 00-1.849-1.566h-.044zM12 15.75a3.75 3.75 0 100-7.5 3.75 3.75 0 000 7.5z"
                  clip-rule="evenodd"
                />
              </svg>
            </button>
            <button
              v-if="store.isLogged"
              data-testid="toggle-edit-mode" @click="toggleEditMode"
              class="hidden lg:block pointer-events-auto rounded-lg text-sm font-medium transition-all"
              :class="
                isEditMode
                  ? 'bg-red-500 text-white px-4 py-2 shadow-sm'
                  : 'bg-transparent text-white/70 hover:text-white lg:bg-white lg:text-gray-700 lg:hover:bg-gray-50 px-2 py-1 lg:px-3.5 xl:px-4 lg:py-2 lg:shadow-sm shadow-none'
              "
            >
              {{ isEditMode ? "完成" : "编辑" }}
            </button>
            <button
              v-if="store.isLogged && isEditMode"
              @click="openAddCanvasModal(FREE_CANVAS_GROUP_ID)"
              class="hidden lg:flex pointer-events-auto rounded-lg text-sm font-medium transition-all bg-blue-500 text-white px-3.5 xl:px-4 py-2 shadow-sm hover:bg-blue-600 items-center gap-1"
            >
              <span>➕</span> 添加组件/卡片
            </button>
          </div>
        </div>
        </div>

        <!-- Mobile / narrow viewport: only the search bar sticks on scroll -->
        <div
          v-if="!isHeaderRowLayout && checkVisible(store.widgets.find((w) => w.id === 'w5'))"
          class="mobile-search-sticky-shell mb-4 transition-colors duration-200"
          :class="[
            isStickyHeaderEnabled ? 'mobile-search-sticky-shell--enabled' : '',
            isStickyHeaderEnabled && isHeaderScrolled
              ? isLightSolidSurface
                ? 'mobile-search-sticky-shell--scrolled-light'
                : 'mobile-search-sticky-shell--scrolled-dark'
              : '',
          ]"
        >
          <DashboardSearchBar
            v-model="searchText"
            v-model:engine="effectiveEngine"
            :engines="engines"
            :bg-alpha="searchBgAlpha"
            :text-color="searchTextColor"
            :placeholder-color="searchPlaceholderColor"
            :autofocus="false"
            @submit="doSearch"
          />
        </div>

        <VueDraggable
          v-if="isWebPaginationMode"
          v-model="namedStoreGroups"
          class="mb-3 flex items-center gap-2 overflow-x-auto scrollbar-hide py-1"
          :group="{ name: 'pagination-groups', pull: false, put: false }"
          :sort="isEditMode && !searchText"
          :disabled="!isEditMode || !!searchText"
          @end="() => store.markDirty()"
        >
          <button
            v-for="entry in displayGroups"
            :key="entry.group.id"
            type="button"
            @click="activePaginationGroupId = entry.group.id"
            class="shrink-0 h-9 px-3.5 rounded-xl text-sm font-medium backdrop-blur-md transition-colors border shadow-sm bg-white/10 text-white/75 hover:bg-white/15 hover:text-white/90 active:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:ring-offset-2 focus-visible:ring-offset-black/30"
            :class="
              activePaginationGroupId === entry.group.id
                ? 'bg-white/22 border-white/35 text-white shadow-[0_6px_18px_rgba(0,0,0,0.18)] ring-1 ring-white/35'
                : 'border-white/12'
            "
          >
            {{ entry.group.title }}
          </button>
        </VueDraggable>

        <!-- Unified Homarr-style Sectioned Free Canvas -->
        <div
          class="flex flex-col transition-all"
          :style="{
            minHeight: boardMinHeightPx ? boardMinHeightPx + 'px' : undefined,
          }"
        >
          <!-- Top Free Canvas Section (Ungrouped Cards & Widgets) -->
          <CanvasSection
            v-if="showFreeCanvasSection" ref="free"
            :section-id="FREE_CANVAS_GROUP_ID"
            title="自由画布"
            :group="freeCanvasGroup"
            is-free-canvas
            :widgets="freeCanvasWidgets"
            :cards="freeCanvasCards"
            :col-num="widgetColNum"
            :row-height="rowHeight"
            :grid-margin="gridMargin"
            :grid-scale="gridScale"
            :device-key="deviceKey"
            :is-edit-mode="isEditMode"
            :is-handheld="isHandheld"
            :effective-is-lan="effectiveIsLan"
            :search-text="searchText"
            :min-height-px="freeCanvasMinHeightPx"
            :active-resize-key="activeResizeKey"
            :highlighted-widget-id="highlightedWidgetId"
            :is-drop-target="targetId === FREE_CANVAS_GROUP_ID"
            :dragged-item-key="draggingKey"
            :get-container-status="getContainerStatus"
            :is-item-updating="isItemUpdating"
            :process-icon="processIcon"
            :format-bytes="formatBytes"
            :ip-info="ipInfo"
            :formatted-location="formattedLocation"
            :has-wan-ip="hasWanIp"
            :has-lan-ip="hasLanIp"
            :display-ip="displayIp"
            :copied-toast="copiedToast"
            :copy-to-clipboard="copyToClipboard"
            :fetch-ip="fetchIp"
            :style="{ marginBottom: (store.appConfig.groupGap ?? 30) + 'px' }"
            @open-add="openAddCanvasModal"
            @open-resize="(key) => (activeResizeKey = key)"
            @close-resize="closeResizeSelector"
            @toggle-card-public="toggleCardPublic"
            @toggle-widget-public="toggleWidgetPublic"
            @delete-card="openDeleteConfirm"
            @remove-widget="handleRemoveWidgetFromCanvas"
            @card-click="handleCardClick"
            @edit-card="openEditModal"
            @card-contextmenu="handleContextMenu"
            @card-contextmenu-pointerdown="handleContextMenuPointerDown"
            @card-pointerdown="onCardPointerDown"
            @card-pointermove="onCardPointerMove"
            @card-pointerup="onCardPointerUp"
            @card-touchstart="onCardTouchStart"
            @card-touchmove="onCardTouchMove"
            @card-touchend="onCardTouchEnd"
            @open-backup="openBackupUrl"
            @item-drag-pointerdown="onItemDragPointerDown"
          />

          <Transition name="fade">
            <div v-if="store.isLogged && isEditMode" class="flex justify-center mb-4 gap-3 flex-wrap">
              <button
                data-testid="add-group-btn"
                @click="store.addGroup()"
                class="bg-white/10 hover:bg-white/20 text-white backdrop-blur border border-white/20 px-6 py-2 rounded-full font-bold transition-all flex items-center gap-2 shadow-lg"
              >
                <span>➕</span> 新建分组
              </button>
              <button
                type="button"
                @click="openAddCanvasModal(FREE_CANVAS_GROUP_ID)"
                class="bg-blue-500/80 hover:bg-blue-500 text-white backdrop-blur border border-blue-400/40 px-6 py-2 rounded-full font-bold transition-all flex items-center gap-2 shadow-lg"
              >
                <span>🧩</span> 添加卡片 / 组件
              </button>
            </div>
          </Transition>

          <!-- Named Group Sections (Each Section is a Free Mixed Grid) -->
          <VueDraggable
            :model-value="namedStoreGroups"
            handle=".group-handle"
            filter="button, input, [data-group-sliders], .vgl-layout, .vgl-item"
            :prevent-on-filter="false"
            :move="checkMove"
            :animation="300"
            :forceFallback="true"
            :disabled="!isEditMode || isWebPaginationMode"
            @end="onGroupDragEnd"
            class="pb-20 flex flex-col transition-all"
            :style="{ gap: (store.appConfig.groupGap ?? 30) + 'px' }"
          >
            <CanvasSection
              v-for="entry in displayGroups" ref="named"
              :key="entry.group.id"
              v-show="!isWebPaginationMode || entry.group.id === activePaginationGroupId"
              :section-id="entry.group.id"
              :title="entry.group.title"
              :group="entry.group"
              :widgets="entry.widgets"
              :cards="entry.cards"
              :col-num="widgetColNum"
              :row-height="rowHeight"
              :grid-margin="gridMargin"
              :grid-scale="gridScale"
              :device-key="deviceKey"
              :is-edit-mode="isEditMode"
              :is-handheld="isHandheld"
              :effective-is-lan="effectiveIsLan"
              :search-text="searchText"
              :active-resize-key="activeResizeKey"
              :highlighted-widget-id="highlightedWidgetId"
              :is-drop-target="targetId === entry.group.id"
              :dragged-item-key="draggingKey"
              :get-container-status="getContainerStatus"
              :is-item-updating="isItemUpdating"
              :process-icon="processIcon"
              :format-bytes="formatBytes"
              :ip-info="ipInfo"
              :formatted-location="formattedLocation"
              :has-wan-ip="hasWanIp"
              :has-lan-ip="hasLanIp"
              :display-ip="displayIp"
              :copied-toast="copiedToast"
              :copy-to-clipboard="copyToClipboard"
              :fetch-ip="fetchIp"
              @toggle-collapse="toggleSectionCollapse"
              @open-add="openAddCanvasModal"
              @open-group-settings="toggleGroupSettings"
              @toggle-group-public="toggleGroupPublic"
              @toggle-card-public="toggleCardPublic"
              @toggle-widget-public="toggleWidgetPublic"
              @delete-group="openGroupDeleteConfirm"
              @open-resize="(key) => (activeResizeKey = key)"
              @close-resize="closeResizeSelector"
              @delete-card="openDeleteConfirm"
              @remove-widget="handleRemoveWidgetFromCanvas"
              @card-click="handleCardClick"
              @edit-card="openEditModal"
              @card-contextmenu="handleContextMenu"
              @card-contextmenu-pointerdown="handleContextMenuPointerDown"
              @card-pointerdown="onCardPointerDown"
              @card-pointermove="onCardPointerMove"
              @card-pointerup="onCardPointerUp"
              @card-touchstart="onCardTouchStart"
              @card-touchmove="onCardTouchMove"
              @card-touchend="onCardTouchEnd"
              @open-backup="openBackupUrl"
              @item-drag-pointerdown="onItemDragPointerDown"
            />
          </VueDraggable>
        </div>
      </div>
    </div>

    <!-- Footer -->
    <footer
      class="w-full z-10 relative shrink-0 px-8 transition-all flex items-center pb-[env(safe-area-inset-bottom)]"
      :class="[
        !store.appConfig.footerHeight ? 'pt-6' : '',
        isMobile
          ? 'pb-[calc(6rem+env(safe-area-inset-bottom))]'
          : !store.appConfig.footerHeight
            ? 'pb-[calc(1.5rem+env(safe-area-inset-bottom))]'
            : '',
      ]"
      :style="{
        height: store.appConfig.footerHeight ? store.appConfig.footerHeight + 'px' : 'auto',
        marginBottom: (store.appConfig.footerMarginBottom || 0) + 'px',
      }"
    >
      <div
        class="mx-auto flex justify-between items-center w-full"
        :class="{ 'flex-col gap-6': isMobile }"
        :style="{
          maxWidth: (store.appConfig.footerWidth || 1280) + 'px',
          fontSize: (store.appConfig.footerFontSize || 12) + 'px',
        }"
      >
        <!-- Left: Visitor Stats -->
        <div
          class="flex-1 flex items-center justify-start gap-4"
          :class="{ '!justify-center order-last': isMobile }"
        >
          <!-- Connection Status -->
          <div
            v-if="false"
            class="flex items-center gap-2 opacity-80 select-none"
            :title="store.isConnected ? '已连接到服务器' : '与服务器断开连接'"
          >
            <div
              class="w-2 h-2 rounded-full transition-colors duration-300"
              :class="
                store.isConnected
                  ? 'bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.8)]'
                  : 'bg-red-500 animate-pulse'
              "
            ></div>
            <span
              class="text-xs font-mono font-bold"
              :class="store.appConfig.background ? 'text-white shadow-text' : 'text-gray-500'"
              >{{ store.isConnected ? "LIVE" : "OFFLINE" }}</span
            >
          </div>

          <div
            v-if="store.appConfig.showFooterStats"
            class="flex gap-4 opacity-60 select-none"
            :class="store.appConfig.background ? 'text-white shadow-text' : 'text-gray-500'"
          >
            <div class="flex flex-col gap-1">
              <span>访客记录</span>
              <span class="font-mono">{{ totalVisitors }}</span>
            </div>
            <div class="w-px bg-current opacity-30"></div>
            <div class="flex flex-col gap-1">
              <span>今日访客</span>
              <span class="font-mono">{{ todayVisitors }}</span>
            </div>
            <div class="w-px bg-current opacity-30"></div>
            <div class="flex flex-col gap-1">
              <span>在线时长</span>
              <span class="font-mono">{{ onlineDuration }}</span>
            </div>
          </div>
        </div>

        <!-- Center: Custom HTML -->
        <div class="flex-1 flex justify-center px-4">
          <div
            v-if="store.appConfig.footerHtml"
            v-html="sanitizedFooterHtml"
            class="text-center opacity-60"
            :class="store.appConfig.background ? 'text-white shadow-text' : 'text-gray-500'"
          ></div>
        </div>

        <!-- Right: Quote -->
        <div class="flex-1 flex justify-end" :class="{ '!justify-center order-first': isMobile }">
          <div
            v-if="checkVisible(store.widgets.find((w) => w.id === 'w7'))"
            class="text-right max-w-md cursor-pointer hover:opacity-80 transition-opacity select-none"
            :class="{ '!text-center': isMobile }"
            @click="fetchHitokoto"
            title="点击刷新"
          >
            <p
              class="font-serif italic mb-1 opacity-70"
              :class="store.appConfig.background ? 'text-white shadow-text' : 'text-gray-600'"
              style="font-size: 1.25em"
            >
              “ {{ hitokoto.hitokoto }} ”
            </p>
            <p
              class="opacity-70"
              :class="store.appConfig.background ? 'text-white/80 shadow-text' : 'text-gray-400'"
            >
              —— {{ hitokoto.from }}
            </p>
          </div>
        </div>
      </div>
    </footer>

    <!-- Group Settings Overlay -->
    <GroupSettingsModal
      v-if="showGroupSettingsModal"
      v-model:show="showGroupSettingsModal"
      :groupId="activeGroupId"
      :process-icon="processIcon"
      :format-bytes="formatBytes"
    />

    <EditModal
      v-if="showEditModal"
      v-model:show="showEditModal"
      :data="currentEditItem"
      :groupId="currentGroupId"
      :onSave="handleSave"
    />
    <SettingsModal v-if="showSettingsModal" v-model:show="showSettingsModal" :weather-status="weatherStatus" />
    <LoginModal v-if="showLoginModal" v-model:show="showLoginModal" />
    <AddCanvasItemModal
      v-if="showAddCanvasModal"
      v-model:show="showAddCanvasModal"
      :initial-section-id="addCanvasTargetSectionId"
      @add-card="handleAddCardFromModal"
      @add-widget="handleAddWidgetFromModal"
      @move-widget-here="handleMoveWidgetHere"
      @locate-widget="handleLocateWidget"
      @add-section="() => store.addGroup()"
    />

    <Teleport to="body">
      <div v-if="preview" class="fixed pointer-events-none rounded-2xl border-2 border-dashed z-[9999]"
        data-drop-preview
        :class="preview.outside ? 'bg-red-400/20 border-red-400' : 'bg-blue-400/20 border-blue-400'"
        :style="{ left: preview.left+'px', top: preview.top+'px', width: preview.width+'px', height: preview.height+'px' }">
        <span v-if="preview.hint || targetId" class="rounded-lg bg-blue-600 text-xs text-white px-2 py-1 whitespace-nowrap">
          {{ targetId ? '移动到「'+getSectionTitleById(targetId)+'」' : preview.hint }}
        </span>
      </div>
      <div v-if="isEditMode || saveFailed"
        v-show="!isHandheld || !(activeResizeKey || draggingKey || showEditModal || showAddCanvasModal || showSettingsModal || showGroupSettingsModal || showDeleteConfirm || showLoginModal)"
        :class="{ 'touch-toolbar': isHandheld }"
        class="fixed z-[90] bottom-5 left-1/2 -translate-x-1/2 flex items-center gap-3 rounded-full bg-slate-900/95 px-4 py-2 shadow-xl text-xs text-white whitespace-nowrap">
        <template v-if="isEditMode">
          <button v-if="isHandheld" class="bg-white/15 rounded-full" @click="openAddCanvasModal()">＋ 添加</button>
          <button title="撤销 (Ctrl+Z)" :disabled="!undo.length || !!draggingKey" class="disabled:opacity-40" @click="travel()">↶ 撤销</button>
          <button title="重做 (Ctrl+Shift+Z)" :disabled="!redo.length || !!draggingKey" class="disabled:opacity-40" @click="travel(true)">↷ 重做</button>
        </template>
        <button data-save-status :disabled="!saveFailed" :class="saveFailed ? 'text-red-300' : 'text-slate-300'" @click="saveCanvas(true)">{{ saveStatus }}</button>
        <button v-if="isHandheld && isEditMode" class="bg-blue-600 rounded-full font-bold" @click="toggleEditMode">完成</button>
      </div>
    </Teleport>

    <!-- Context Menu -->
    <OverlayMotion
      :show="showContextMenu"
      :z-index="50"
      variant="context-menu"
      panel-class="fixed bg-white rounded-lg shadow-xl border border-gray-200 py-1 min-w-[160px] overflow-hidden"
      :panel-style="{ top: contextMenuPosition.y + 'px', left: contextMenuPosition.x + 'px' }"
    >
    <div
      ref="contextMenuRef"
      data-grid-context-menu
      role="menu"
    >
      <div
        v-if="contextMenuItem?.lanUrl"
        @click="handleMenuLanOpen"
        class="px-4 py-2 hover:bg-green-50 text-green-700 cursor-pointer flex items-center gap-3 text-sm transition-colors border-b border-gray-100 truncate"
        role="menuitem"
        :aria-label="'内网访问 ' + (contextMenuItem.title || '')"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9" />
        </svg>
        <span class="text-[14px] truncate">内网访问</span>
      </div>
      <!-- Backup LAN URLs -->
      <template v-if="contextMenuItem?.backupLanUrls && contextMenuItem.backupLanUrls.length > 0">
        <div
          v-for="(url, index) in contextMenuItem.backupLanUrls"
          :key="'backup-lan-' + index"
          @click="handleMenuOpen(url)"
          class="px-4 py-2 hover:bg-green-50 text-green-600 cursor-pointer flex items-center gap-3 text-sm transition-colors border-b border-gray-100 truncate"
          role="menuitem"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9" />
          </svg>
          <span class="text-[14px] truncate">{{ typeof url === "string" ? "备用内网 " + (index + 1) : url.name || "备用内网 " + (index + 1) }}</span>
        </div>
      </template>

      <div
        v-if="contextMenuItem?.url"
        @click="handleMenuWanOpen"
        class="px-4 py-2 hover:bg-blue-50 text-blue-700 cursor-pointer flex items-center gap-3 text-sm transition-colors border-b border-gray-100 truncate"
        role="menuitem"
        :aria-label="'外网访问 ' + (contextMenuItem.title || '')"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
        </svg>
        <span class="text-[14px] truncate">外网访问</span>
      </div>
      <!-- Backup WAN URLs -->
      <template v-if="contextMenuItem?.backupUrls && contextMenuItem.backupUrls.length > 0">
        <div
          v-for="(url, index) in contextMenuItem.backupUrls"
          :key="'backup-wan-' + index"
          @click="handleMenuOpen(url)"
          class="px-4 py-2 hover:bg-blue-50 text-blue-600 cursor-pointer flex items-center gap-3 text-sm transition-colors border-b border-gray-100 truncate"
          role="menuitem"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
          </svg>
          <span class="text-[14px] truncate">{{ typeof url === "string" ? "备用外网 " + (index + 1) : url.name || "备用外网 " + (index + 1) }}</span>
        </div>
      </template>

      <!-- Docker Actions -->
      <template v-if="contextMenuItem?.containerId || contextMenuItem?.containerName">
        <div
          v-if="getContainerStatus(contextMenuItem)?.hasUpdate && !isItemUpdating(contextMenuItem)"
          @click="
            handleDockerAction(contextMenuItem, 'update');
            closeContextMenu();
          "
          class="px-4 py-2 hover:bg-yellow-50 text-yellow-600 cursor-pointer flex items-center gap-3 text-sm transition-colors border-b border-gray-100 truncate"
          role="menuitem"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          <span class="text-[14px] truncate">升级镜像</span>
        </div>

        <div
          v-if="getContainerStatus(contextMenuItem)?.state === 'running' && contextMenuItem.allowStop !== false"
          @click="
            handleDockerAction(contextMenuItem, 'stop');
            closeContextMenu();
          "
          class="px-4 py-2 hover:bg-red-50 text-red-600 cursor-pointer flex items-center gap-3 text-sm transition-colors border-b border-gray-100 truncate"
          role="menuitem"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 10a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-4z" />
          </svg>
          <span class="text-[14px] truncate">停止容器</span>
        </div>
        <div
          v-else-if="getContainerStatus(contextMenuItem)?.state !== 'running'"
          @click="
            handleDockerAction(contextMenuItem, getContainerStatus(contextMenuItem)?.state === 'paused' ? 'unpause' : 'start');
            closeContextMenu();
          "
          class="px-4 py-2 hover:bg-green-50 text-green-600 cursor-pointer flex items-center gap-3 text-sm transition-colors border-b border-gray-100 truncate"
          role="menuitem"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <span class="text-[14px] truncate">{{ getContainerStatus(contextMenuItem)?.state === 'paused' ? '恢复容器' : '启动容器' }}</span>
        </div>

        <div
          v-if="contextMenuItem.allowRestart !== false"
          @click="
            handleDockerAction(contextMenuItem, 'restart');
            closeContextMenu();
          "
          class="px-4 py-2 hover:bg-blue-50 text-blue-600 cursor-pointer flex items-center gap-3 text-sm transition-colors border-b border-gray-100 truncate"
          role="menuitem"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          <span class="text-[14px] truncate">重启容器</span>
        </div>
      </template>

      <div
        @click="handleMenuEdit"
        class="px-4 py-2 hover:bg-blue-50 text-gray-700 cursor-pointer flex items-center gap-3 text-sm transition-colors"
        role="menuitem"
        aria-label="编辑卡片"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
        </svg>
        <span class="text-[14px] truncate">编辑卡片</span>
      </div>
      <div
        @click="handleMenuDelete"
        class="px-4 py-2 hover:bg-red-50 text-red-600 cursor-pointer flex items-center gap-3 text-sm transition-colors border-t border-gray-100"
        role="menuitem"
        aria-label="删除卡片"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
        </svg>
        <span class="text-[14px] truncate">删除卡片</span>
      </div>
    </div>
    </OverlayMotion>

    <!-- Delete Confirm Modal -->
    <OverlayMotion
      :show="showDeleteConfirm"
      :z-index="60"
      close-on-overlay
      overlay-class="bg-black/50 backdrop-blur-sm p-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(1rem+env(safe-area-inset-bottom))]"
      panel-class="max-w-sm"
      @close="showDeleteConfirm = false"
    >
      <div class="bg-white rounded-xl shadow-2xl p-6 w-full border border-gray-100">
        <h3 class="text-lg font-bold text-gray-900 mb-2 flex items-center gap-2">
          <span class="text-red-500 text-xl">⚠️</span> 删除确认
        </h3>
        <p class="text-gray-600 mb-6">
          确定要删除这个{{
            deleteType === "group" ? "分组" : deleteType === "widget" ? "组件" : "卡片"
          }}吗？此操作无法撤销。
        </p>
        <div class="flex justify-end gap-3">
          <button
            @click="showDeleteConfirm = false"
            class="px-4 py-2 min-h-[44px] rounded-lg text-gray-600 hover:bg-gray-100 font-medium transition-colors"
          >
            取消
          </button>
          <button
            @click="confirmDelete"
            class="px-4 py-2 min-h-[44px] rounded-lg bg-red-500 text-white hover:bg-red-600 font-medium shadow-sm transition-colors flex items-center gap-1"
          >
            <span>🗑️</span> 删除
          </button>
        </div>
      </div>
    </OverlayMotion>
  </div>
</template>

<style scoped>
.flatnas-header-sticky-shell--pc {
  position: sticky;
  top: 0;
  z-index: 40;
  padding-block: 10px;
  padding-inline: 16px;
  margin-inline: -16px;
  border-radius: 0 0 16px 16px;
  border-bottom: 1px solid transparent;
  transition: background-color 200ms ease, box-shadow 200ms ease, border-color 200ms ease, backdrop-filter 200ms ease;
}
.flatnas-header-sticky-shell--scrolled-dark {
  background-color: rgba(15, 23, 42, 0.55);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border-bottom-color: rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22);
}
.flatnas-header-sticky-shell--scrolled-light {
  background-color: rgba(243, 244, 246, 0.85);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border-bottom-color: rgba(15, 23, 42, 0.1);
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.08);
}
.mobile-search-sticky-shell {
  position: relative;
  width: 100%;
  padding-block: 6px;
  border-bottom: 1px solid transparent;
}
.mobile-search-sticky-shell--enabled {
  position: sticky;
  top: env(safe-area-inset-top, 0px);
  z-index: 40;
  margin-inline: -6px;
  padding-inline: 6px;
  width: calc(100% + 12px);
  border-radius: 0 0 18px 18px;
  transition: background-color 200ms ease, box-shadow 200ms ease, border-color 200ms ease, backdrop-filter 200ms ease;
}
.mobile-search-sticky-shell--scrolled-dark {
  background-color: rgba(15, 23, 42, 0.45);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-bottom-color: rgba(255, 255, 255, 0.12);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.2);
}
.mobile-search-sticky-shell--scrolled-light {
  background-color: rgba(243, 244, 246, 0.82);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-bottom-color: rgba(15, 23, 42, 0.08);
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.08);
}
.touch-dashboard {
  min-width: 0;
  padding-top: max(12px, env(safe-area-inset-top));
  padding-inline: max(10px, env(safe-area-inset-left)) max(10px, env(safe-area-inset-right));
}
.touch-dashboard .flatnas-header-container { gap: 14px; }
.touch-dashboard .dashboard-title { max-width: 100%; min-width: 0; }
.touch-dashboard h1 {
  max-width: min(60vw, 20rem);
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 44px;
}
.touch-dashboard .dashboard-actions {
  max-width: 100%;
  height: auto;
  flex-wrap: wrap;
  justify-content: center;
  border-radius: 24px;
  white-space: nowrap;
}
.touch-dashboard .dashboard-actions > * {
  height: 38px;
  min-width: 38px;
  padding-inline: 9px;
  font-size: 12px;
}
.touch-dashboard .dashboard-actions > div { gap: 5px; }
.touch-dashboard .flatnas-search-input { min-width: 0; padding-inline: 14px 6px; font-size: 16px; }
.touch-dashboard .flatnas-search-select { max-width: 100%; padding-inline: 8px; }
.touch-toolbar {
  bottom: calc(10px + env(safe-area-inset-bottom));
  max-width: calc(100% - 12px);
  gap: 2px;
  padding: 6px;
  font-size: 13px;
}
.touch-toolbar button { height: 44px; min-width: 48px; padding-inline: 11px; }
.touch-toolbar [data-save-status] { font-size: 12px; white-space: normal; line-height: 1.2; }
@media (max-width: 900px) {
  .touch-dashboard .dashboard-title { flex-direction: column; gap: 8px; }
}
@media (min-width: 1024px) {
  .touch-dashboard { padding-top: calc(46px + env(safe-area-inset-top)); }
  .touch-dashboard .flatnas-header-container { padding-inline: 16px; }
}
@media (min-width: 640px) and (max-height: 500px) {
  .touch-dashboard .dashboard-title { flex-direction: row; }
  .touch-dashboard h1 { max-width: 25vw; }
  .touch-dashboard .flatnas-header-container { gap: 8px; }
}
@media (max-width: 410px) {
  .touch-dashboard .latency { display: none; }
  .touch-toolbar button { padding-inline: 6px; }
}
.ghost {
  opacity: 0.4;
  background: rgba(255, 255, 255, 0.5);
  border: 2px dashed #9ca3af;
}
.shadow-text {
  text-shadow: 0 2px 4px rgba(0, 0, 0, 0.6);
}
.flatnas-search-input,
.flatnas-search-select {
  color: var(--flatnas-search-text-color, #111827);
}
.flatnas-search-input::placeholder {
  color: var(--flatnas-search-placeholder-color, rgba(107, 114, 128, 1));
}
.card-item {
  border-color: var(--card-border-color);
  transition:
    border-color 200ms ease,
    box-shadow 200ms ease,
    transform 200ms ease;
}
.card-item:hover {
  border-color: var(--card-border-hover-color);
}
[contenteditable]:focus {
  background-color: rgba(255, 255, 255, 0.2);
}
.fade-enter-active,
.fade-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

:deep(path[class*="fill-sky-100"]),
:deep(path[class*="fill-blue-100"]),
:deep(path[class*="fill-blue-50"]),
:deep(path[class*="fill-gray-100"]),
:deep(path[class*="fill-purple-100"]),
:deep(path[class*="fill-green-100"]),
:deep(path[class*="fill-red-100"]),
:deep(path[class*="fill-yellow-100"]),
:deep(path[class*="fill-orange-100"]) {
  fill: #ffffff !important;
}

.empire-theme {
  --group-title-color: #ffd700 !important;
  --card-title-color: #ffd700 !important;
  color: #ffd700 !important;
}

.empire-theme :deep(.text-gray-900),
.empire-theme :deep(.text-gray-800),
.empire-theme :deep(.text-gray-700),
.empire-theme :deep(.text-gray-600),
.empire-theme :deep(.text-gray-500),
.empire-theme :deep(.text-gray-400) {
  color: #ffd700 !important;
}

.empire-theme :deep(.bg-white) {
  backdrop-filter: blur(10px);
}

.empire-theme :deep(.bg-gray-50) {
  background-color: rgba(0, 0, 0, 0.2) !important;
}

.empire-theme :deep(svg) {
  color: #ffd700 !important;
  fill: currentColor;
}

.empire-theme :deep(.border-gray-200),
.empire-theme :deep(.border-gray-100) {
  border-color: rgba(255, 215, 0, 0.2) !important;
}

/* Force background override for ALL widget root elements */
.empire-theme .vgl-item > :not([data-layout="canvas"]) {
  background-color: #000000 !important;
  background-image:
    url("data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%23d4af37' fill-opacity='0.1'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E"),
    radial-gradient(circle at 50% 50%, #2a2a2a, #000000) !important;
  border: 1px solid rgba(255, 215, 0, 0.6) !important;
  box-shadow:
    inset 0 0 20px rgba(0, 0, 0, 0.8),
    0 0 10px rgba(255, 215, 0, 0.2) !important;
}

/* Hide original backgrounds of inner elements */
.empire-theme .vgl-item > * > [class*="bg-"],
.empire-theme .vgl-item > * > [class*="bg-gradient-"],
.empire-theme :deep(.bg-white),
.empire-theme :deep(.bg-white\/80),
.empire-theme :deep(.bg-yellow-100\/90),
.empire-theme :deep(.bg-gradient-to-br) {
  background: transparent !important;
  box-shadow: none !important;
  border: none !important;
}

/* Ensure backdrop-blur doesn't make things white */
.empire-theme :deep(.backdrop-blur),
.empire-theme :deep(.backdrop-blur-md),
.empire-theme :deep(.backdrop-blur-sm) {
  backdrop-filter: none !important;
}

/* Specific fix for Calendar, Todo, Bookmarks which use specific classes */
.empire-theme .vgl-item :deep(.bg-white\/90),
.empire-theme .vgl-item :deep(.bg-white\/50),
.empire-theme .vgl-item :deep(.hover\:bg-white:hover) {
  background-color: transparent !important;
}

/* Fix for Memo Widget */
.empire-theme :deep(.bg-yellow-100\/90) {
  background-color: transparent !important;
  border-color: transparent !important;
}

/* Ensure text visibility on the dark background */
.empire-theme :deep(.text-gray-900),
.empire-theme :deep(.text-gray-800),
.empire-theme :deep(.text-gray-700),
.empire-theme :deep(.text-gray-600),
.empire-theme :deep(.text-gray-500),
.empire-theme :deep(.text-gray-400),
.empire-theme :deep(.text-gray-300) {
  color: #ffd700 !important;
}

/* Fix for Todo Widget input area */
.empire-theme :deep(.bg-gray-50),
.empire-theme :deep(.focus\:bg-white:focus),
.empire-theme :deep(input),
.empire-theme :deep(textarea) {
  background-color: rgba(255, 255, 255, 0.05) !important;
  color: #ffd700 !important;
  border-color: rgba(255, 215, 0, 0.3) !important;
}

/* Fix for buttons and active states */
.empire-theme :deep(.bg-blue-50),
.empire-theme :deep(.bg-blue-100),
.empire-theme :deep(.bg-red-50),
.empire-theme :deep(.bg-red-100),
.empire-theme :deep(.bg-orange-50),
.empire-theme :deep(.bg-green-100),
.empire-theme :deep(.hover\:bg-gray-100:hover),
.empire-theme :deep(.hover\:bg-gray-200:hover) {
  background-color: rgba(255, 215, 0, 0.1) !important;
  color: #ffd700 !important;
  border-color: rgba(255, 215, 0, 0.2) !important;
}

/* Fix for specific text colors (Blue/Red/Green usually used for links/status) */
.empire-theme :deep(.text-blue-600),
.empire-theme :deep(.text-blue-500),
.empire-theme :deep(.text-blue-400),
.empire-theme :deep(.text-red-600),
.empire-theme :deep(.text-red-500),
.empire-theme :deep(.text-green-600),
.empire-theme :deep(.text-orange-600) {
  color: #ffd700 !important;
  text-shadow: 0 0 5px rgba(255, 215, 0, 0.3);
}

/* Calendar Today Highlight */
.empire-theme :deep(.text-red-600.font-bold) {
  color: #ff4500 !important;
  text-shadow: 0 0 10px rgba(255, 69, 0, 0.5);
}

/* Docker Status Bars */
.empire-theme :deep(.bg-gray-200) {
  background-color: rgba(255, 255, 255, 0.1) !important;
}
</style>
