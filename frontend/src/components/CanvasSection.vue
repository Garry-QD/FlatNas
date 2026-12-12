<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from "vue";
import { GridLayout, GridItem } from "grid-layout-plus";
import type { NavGroup, NavItem, WidgetConfig } from "@/types";
import { useMainStore } from "@/stores/main";
import {
  type CanvasGridItem,
  resolveLayoutCollisions,
  generateSectionLayout,
  getCardGridKey,
  getWidgetGridKey,
  getDefaultCardGridSize,
  FREE_CANVAS_GROUP_ID,
} from "@/utils/gridLayout";
import { isMultiOpenWidgetType } from "@/utils/widgetRegistry";
import CanvasCard, { type ContainerStatusInfo } from "./CanvasCard.vue";
import CanvasWidgetRenderer, { type IpInfoState } from "./CanvasWidgetRenderer.vue";
import SizeSelector, { type AnchorRect } from "./SizeSelector.vue";

const props = defineProps<{
  sectionId: string;
  title: string;
  group?: NavGroup;
  isFreeCanvas?: boolean;
  widgets: WidgetConfig[];
  cards: NavItem[];
  colNum: number;
  rowHeight: number;
  gridMargin: [number, number];
  gridScale: number;
  deviceKey: "desktop" | "tablet" | "mobile";
  isEditMode: boolean;
  isHandheld: boolean;
  effectiveIsLan: boolean;
  searchText?: string;
  minHeightPx?: number;
  activeResizeKey: string | null;
  isDropTarget?: boolean;
  draggedItemKey?: string | null;
  isCrossDraggingOut?: boolean;
  // Shared card/widget helpers from GridPanel
  getContainerStatus: (item: NavItem) => ContainerStatusInfo | undefined;
  isItemUpdating: (item: NavItem) => boolean;
  processIcon: (icon: string) => string;
  formatBytes: (bytes: number, decimals?: number) => string;
  ipInfo: IpInfoState;
  formattedLocation: string;
  hasWanIp: boolean;
  hasLanIp: boolean;
  displayIp: string;
  copiedToast: string;
  copyToClipboard: (text: string) => void;
  fetchIp: (force?: boolean) => void;
}>();

const emit = defineEmits<{
  (e: "toggle-collapse", sectionId: string): void;
  (e: "open-add", sectionId: string): void;
  (e: "open-group-settings", sectionId: string): void;
  (e: "toggle-group-public", sectionId: string): void;
  (e: "toggle-card-public", cardId: string): void;
  (e: "toggle-widget-public", widgetId: string): void;
  (e: "delete-group", sectionId: string): void;
  (e: "open-resize", itemKey: string): void;
  (e: "close-resize"): void;
  (e: "delete-card", cardId: string): void;
  (e: "remove-widget", widget: WidgetConfig): void;
  (e: "card-click", item: NavItem): void;
  (e: "card-contextmenu", event: MouseEvent, item: NavItem, groupId?: string): void;
  (e: "card-contextmenu-pointerdown", event: MouseEvent, item: NavItem, groupId?: string): void;
  (e: "card-pointerdown", event: PointerEvent, item: NavItem, groupId?: string): void;
  (e: "card-pointermove", event: PointerEvent): void;
  (e: "card-pointerup"): void;
  (e: "card-touchstart", event: TouchEvent, item: NavItem, groupId?: string): void;
  (e: "card-touchmove", event: TouchEvent): void;
  (e: "card-touchend"): void;
  (e: "open-backup", url: string | { name?: string; url: string }): void;
  (e: "item-drag-pointerdown", event: PointerEvent, item: CanvasGridItem): void;
  (e: "layout-synced", sectionId: string, layout: CanvasGridItem[]): void;
  (e: "register-grid-el", sectionId: string, el: HTMLElement | null): void;
}>();

const store = useMainStore();
const gridWrapperRef = ref<HTMLElement | null>(null);
const outerGridMeasureRef = ref<HTMLElement | null>(null);
const outerGridWidth = ref(0);
const isMountedReady = ref(false);
let outerGridResizeObserver: ResizeObserver | null = null;
const gridLayoutRef = ref<{
  state?: {
    isDragging?: boolean;
    placeholder?: { x: number; y: number; w: number; h: number; i: string | number };
  };
} | null>(null);
const layoutData = ref<CanvasGridItem[]>([]);
const isGridAlive = ref(true);
const resizeAnchorRect = ref<AnchorRect | null>(null);
let skipNextLayoutSave = false;
let isInternalUpdate = false;

const clearDragPlaceholder = () => {
  const reset = () => {
    const gl = gridLayoutRef.value;
    if (gl?.state) {
      gl.state.isDragging = false;
      if (gl.state.placeholder) {
        gl.state.placeholder.x = 0;
        gl.state.placeholder.y = 0;
        gl.state.placeholder.w = 0;
        gl.state.placeholder.h = 0;
        gl.state.placeholder.i = "";
      }
    }
  };
  reset();
  nextTick(reset);
  window.setTimeout(reset, 32);
};

const isCollapsed = computed(() => !props.isFreeCanvas && !!props.group?.collapsed);

const effectiveGridGap = computed(() =>
  props.group?.gridGap ?? store.appConfig.gridGap ?? props.gridMargin[0],
);

const hasCustomGroupMetrics = computed(
  () =>
    !props.isFreeCanvas &&
    !!props.group &&
    (props.group.cardSize !== undefined || props.group.gridGap !== undefined),
);

const effectiveMargin = computed<[number, number]>(() => {
  if (hasCustomGroupMetrics.value) {
    const rawGap = effectiveGridGap.value;
    const gap = props.isHandheld ? Math.min(rawGap, 16) : rawGap;
    return [gap, gap];
  }
  return props.gridMargin;
});

const effectiveCardSize = computed(() =>
  props.group?.cardSize ?? store.appConfig.cardSize ?? 120,
);

const effectiveIconSize = computed(() =>
  props.group?.iconSize ?? store.appConfig.iconSize ?? 48,
);

const cardScaleFactor = computed(() => {
  if (!hasCustomGroupMetrics.value) return 1;
  const baseCardSize = store.appConfig.cardSize || 120;
  return effectiveCardSize.value / baseCardSize;
});

const effectiveRowHeight = computed(() => {
  if (hasCustomGroupMetrics.value) {
    return Math.max(48, Math.round(props.rowHeight * cardScaleFactor.value));
  }
  return props.rowHeight;
});

const scaledRowHeight = computed(() => {
  const unitSpanMargin = Math.max(0, props.gridScale - 1) * effectiveMargin.value[1];
  return Math.max(1, (effectiveRowHeight.value - unitSpanMargin) / props.gridScale);
});

const getSlotMetrics = () => {
  const baseSubCols = Math.max(1, Math.round(props.colNum * props.gridScale));
  const baseWidth = outerGridWidth.value > 0 ? outerGridWidth.value : 1280;
  const defaultGap = props.gridMargin[0];
  const naturalSlotW = Math.max(24, (baseWidth - defaultGap * (baseSubCols + 1)) / baseSubCols);
  const targetSlotW = Math.max(24, naturalSlotW * cardScaleFactor.value);
  const gap = effectiveMargin.value[0];
  return { baseSubCols, baseWidth, targetSlotW, gap };
};

const effectiveSubCols = computed<number>(() => {
  const { baseSubCols, baseWidth, targetSlotW, gap } = getSlotMetrics();
  if (!hasCustomGroupMetrics.value || props.deviceKey === "mobile") {
    return baseSubCols;
  }
  return Math.max(1, Math.floor((baseWidth - gap + 1e-6) / (targetSlotW + gap)));
});

const effectiveColNum = computed<number>(() => effectiveSubCols.value / props.gridScale);

const gridLayoutWidth = computed<number | undefined>(() => {
  if (!hasCustomGroupMetrics.value || props.deviceKey === "mobile") {
    return undefined;
  }
  const { targetSlotW, gap } = getSlotMetrics();
  const cols = effectiveSubCols.value;
  return Math.round(targetSlotW * cols + gap * (cols + 1));
});

const onGroupSliderInput = (
  field: "gridGap" | "cardSize" | "iconSize",
  event: Event,
) => {
  if (!props.group || props.isFreeCanvas) return;
  const val = parseInt((event.target as HTMLInputElement).value, 10);
  if (!Number.isFinite(val)) return;
  store.updateGroup(props.sectionId, { [field]: val });
};

const onGroupSliderCommit = () => {
  store.markDirty();
  void store.saveData();
};

type GroupSliderField = "gridGap" | "cardSize" | "iconSize";

const groupSliderConfigs = computed<
  Array<{
    field: GroupSliderField;
    label: string;
    min: number;
    max: number;
    step: number;
    value: number;
    widthClass: string;
  }>
>(() => [
  {
    field: "gridGap",
    label: "卡片间距",
    min: 4,
    max: 32,
    step: 2,
    value: effectiveGridGap.value,
    widthClass: "w-10",
  },
  {
    field: "cardSize",
    label: "卡片大小",
    min: 60,
    max: 216,
    step: 4,
    value: effectiveCardSize.value,
    widthClass: "w-11",
  },
  {
    field: "iconSize",
    label: "图标大小",
    min: 20,
    max: 100,
    step: 2,
    value: effectiveIconSize.value,
    widthClass: "w-10",
  },
]);

const editingSliderField = ref<GroupSliderField | null>(null);
const editingSliderDraft = ref("");
const sliderNumberInputRef = ref<HTMLInputElement | HTMLInputElement[] | null>(null);

const startSliderNumberEdit = (field: GroupSliderField, currentValue: number) => {
  editingSliderField.value = field;
  editingSliderDraft.value = String(currentValue);
  nextTick(() => {
    const raw = sliderNumberInputRef.value;
    const el = Array.isArray(raw) ? raw[0] : raw;
    if (el) {
      el.focus();
      el.select();
    }
  });
};

const commitSliderNumberEdit = (field: GroupSliderField, min: number, max: number) => {
  if (editingSliderField.value !== field) return;
  const rawStr = String(editingSliderDraft.value ?? "").trim();
  const parsed = Number(rawStr);
  editingSliderField.value = null;
  if (!props.group || props.isFreeCanvas || rawStr === "" || !Number.isFinite(parsed)) return;
  const clamped = Math.min(max, Math.max(min, Math.round(parsed)));
  store.updateGroup(props.sectionId, { [field]: clamped });
  onGroupSliderCommit();
};

const cancelSliderNumberEdit = () => {
  editingSliderField.value = null;
};

const scaleGridValue = (value: number) => Math.round(value * props.gridScale);
const unscaleGridValue = (value: number) => Math.round(value) / props.gridScale;

const getItemMinSize = (item: { kind?: "widget" | "card"; widget?: WidgetConfig }) => {
  if (item.kind === "widget" && item.widget?.type === "docker") {
    return { minCols: 1, minRows: 2 };
  }
  return { minCols: 0.5, minRows: 0.5 };
};

const buildLayoutFromProps = (forceReflow = false): CanvasGridItem[] => {
  const key = props.deviceKey;
  const colNum = effectiveColNum.value;

  const widgetInputs = props.widgets.map((w) => {
    const spec = w.layouts?.[key];
    const minSize = getItemMinSize({ kind: "widget", widget: w });
    let width = Math.max(minSize.minCols, spec?.w ?? (key === "desktop" ? w.w : undefined) ?? w.colSpan ?? 1);
    let height = Math.max(minSize.minRows, spec?.h ?? (key === "desktop" ? w.h : undefined) ?? w.rowSpan ?? 1);
    let x = spec?.x ?? (key === "desktop" ? w.x : undefined);
    let y = spec?.y ?? (key === "desktop" ? w.y : undefined);

    if (key === "mobile") {
      if (!spec) {
        x = undefined;
        y = undefined;
      }
      if (
        [
          "clockweather",
          "calendar",
          "rss",
          "iframe",
          "todo",
          "memo",
          "bookmarks",
          "hot",
        ].includes(w.type)
      ) {
        width = colNum;
      }
    }

    if (width > colNum) width = colNum;

    return {
      i: getWidgetGridKey(w.id),
      kind: "widget" as const,
      entityId: w.id,
      sectionId: props.sectionId,
      x,
      y,
      w: width,
      h: height,
      widget: w,
    };
  });

  const cardInputs = props.cards.map((card) => {
    const spec = card.layouts?.[key];
    const defaults = getDefaultCardGridSize(props.group, store.appConfig, colNum, key);
    let width = spec?.w ?? (key === "desktop" ? card.w : undefined) ?? defaults.w;
    let height = spec?.h ?? (key === "desktop" ? card.h : undefined) ?? defaults.h;
    let x = spec?.x ?? (key === "desktop" ? card.x : undefined);
    let y = spec?.y ?? (key === "desktop" ? card.y : undefined);

    if (key === "mobile" && !spec) {
      x = undefined;
      y = undefined;
    }
    if (width > colNum) width = colNum;

    return {
      i: getCardGridKey(card.id),
      kind: "card" as const,
      entityId: card.id,
      sectionId: props.sectionId,
      x,
      y,
      w: width,
      h: height,
      card,
      group: props.group,
    };
  });

  // Sort combined items by reading order (y, then x) before layout generation
  const combined = [...widgetInputs, ...cardInputs].sort((a, b) => {
    const ay = a.y ?? Number.MAX_SAFE_INTEGER;
    const by = b.y ?? Number.MAX_SAFE_INTEGER;
    if (ay !== by) return ay - by;
    const ax = a.x ?? Number.MAX_SAFE_INTEGER;
    const bx = b.x ?? Number.MAX_SAFE_INTEGER;
    return ax - bx;
  });

  const step = 1 / props.gridScale;
  const anyOverflow = combined.some(
    (item) =>
      item.x !== undefined &&
      item.y !== undefined &&
      item.x + Math.min(colNum, Math.max(step, item.w ?? 1)) > colNum + 1e-6,
  );
  const layoutInputs =
    forceReflow || anyOverflow
      ? combined.map((item) => ({
          ...item,
          x: undefined,
          y: undefined,
        }))
      : combined;

  return resolveLayoutCollisions(generateSectionLayout(layoutInputs, colNum, props.gridScale), props.gridScale);
};

const lastDeviceKey = ref(props.deviceKey);
const lastColNum = ref(effectiveColNum.value);

const rebuildLayout = (allowRemount = false, forceReflow = false) => {
  const shouldRemount =
    allowRemount &&
    props.deviceKey !== lastDeviceKey.value;
  lastDeviceKey.value = props.deviceKey;
  lastColNum.value = effectiveColNum.value;

  skipNextLayoutSave = true;
  layoutData.value = buildLayoutFromProps(forceReflow);

  if (shouldRemount && !isInternalUpdate) {
    isGridAlive.value = false;
    nextTick(() => {
      isGridAlive.value = true;
      nextTick(() => {
        emit("register-grid-el", props.sectionId, gridWrapperRef.value);
      });
    });
  }
};

const reflowCurrentLayout = (persist = false) => {
  const colNum = effectiveColNum.value;
  const step = 1 / props.gridScale;
  const source = layoutData.value.length > 0 ? layoutData.value : buildLayoutFromProps(true);
  const sorted = [...source].sort((a, b) => a.y - b.y || a.x - b.x);
  const reflowInputs = sorted.map((item) => {
    const baseMin = getItemMinSize(item);
    const rawW =
      item.kind === "widget"
        ? item.widget?.layouts?.[props.deviceKey]?.w ??
          (props.deviceKey === "desktop" ? item.widget?.w : undefined) ??
          item.widget?.colSpan ??
          item.w
        : item.card?.layouts?.[props.deviceKey]?.w ??
          (props.deviceKey === "desktop" ? item.card?.w : undefined) ??
          item.w;
    const width = Math.min(colNum, Math.max(baseMin.minCols, step, rawW || item.w));
    return {
      ...item,
      x: undefined,
      y: undefined,
      w: width,
    };
  });

  const reflowed = resolveLayoutCollisions(
    generateSectionLayout(reflowInputs, colNum, props.gridScale),
    props.gridScale,
  );
  if (persist && props.isEditMode && store.isLogged) {
    persistSectionLayout(reflowed, true);
  }
  skipNextLayoutSave = true;
  layoutData.value = reflowed;
};

watch(
  () => [props.widgets, props.cards, effectiveColNum.value, props.deviceKey, props.group?.cardLayout, props.group?.showCardBackground] as const,
  () => {
    if (isInternalUpdate) return;
    const colChanged = effectiveColNum.value !== lastColNum.value;
    // During edit mode, still rebuild if items were added/removed/moved externally (count or id set changed),
    // or reflow in reading order when column count changed from cardSize/gridGap sliders;
    // otherwise preserve active drag coordinates.
    if (props.isEditMode) {
      const nextIds = new Set([
        ...props.widgets.map((w) => getWidgetGridKey(w.id)),
        ...props.cards.map((c) => getCardGridKey(c.id)),
      ]);
      const curIds = new Set(layoutData.value.map((l) => l.i));
      const sameSet =
        nextIds.size === curIds.size && [...nextIds].every((id) => curIds.has(id));
      if (sameSet) {
        if (colChanged) {
          lastColNum.value = effectiveColNum.value;
          reflowCurrentLayout(isMountedReady.value);
          return;
        }
        // Refresh card/widget object references inside existing layoutData without resetting positions
        const widgetMap = new Map(props.widgets.map((w) => [getWidgetGridKey(w.id), w]));
        const cardMap = new Map(props.cards.map((c) => [getCardGridKey(c.id), c]));
        layoutData.value = layoutData.value.map((item) => {
          if (item.kind === "widget") {
            const w = widgetMap.get(item.i);
            return w ? { ...item, widget: w } : item;
          }
          const c = cardMap.get(item.i);
          return c ? { ...item, card: c, group: props.group } : item;
        });
        return;
      }
    }
    rebuildLayout(!props.isEditMode, colChanged && isMountedReady.value);
  },
  { deep: true, immediate: true },
);

const scaledLayoutData = computed<CanvasGridItem[]>({
  get: () =>
    layoutData.value.map((item) => ({
      ...item,
      x: scaleGridValue(item.x),
      y: scaleGridValue(item.y),
      w: scaleGridValue(item.w),
      h: scaleGridValue(item.h),
    })),
  set: (next) => {
    const current = new Map(layoutData.value.map((item) => [item.i, item]));
    layoutData.value = next.map((item) => {
      const base = current.get(item.i);
      const x = unscaleGridValue(item.x);
      const y = unscaleGridValue(item.y);
      const w = unscaleGridValue(item.w);
      const h = unscaleGridValue(item.h);
      if (base) {
        return { ...base, x, y, w, h };
      }
      return { ...item, x, y, w, h };
    });
  },
});

const persistSectionLayout = (newLayout: CanvasGridItem[], forceSave = false) => {
  if (!forceSave && skipNextLayoutSave) {
    skipNextLayoutSave = false;
    return;
  }

  const key = props.deviceKey;
  let changed = false;

  for (const l of newLayout) {
    if (l.kind === "widget") {
      const w = store.widgets.find((sw) => sw.id === l.entityId);
      const spec = w?.layouts?.[key];
      const curX = spec?.x ?? w?.x;
      const curY = spec?.y ?? w?.y;
      const curW = spec?.w ?? w?.w ?? w?.colSpan ?? 1;
      const curH = spec?.h ?? w?.h ?? w?.rowSpan ?? 1;
      const topMismatch =
        key === "desktop" && w && (w.x !== l.x || w.y !== l.y || w.w !== l.w || w.h !== l.h);
      if (!w || curX !== l.x || curY !== l.y || curW !== l.w || curH !== l.h || topMismatch) {
        changed = true;
        break;
      }
    } else {
      const targetGroup = store.groups.find((g) => g.id === props.sectionId);
      const card = targetGroup?.items.find((it) => it.id === l.entityId);
      const spec = card?.layouts?.[key];
      const curX = spec?.x ?? card?.x;
      const curY = spec?.y ?? card?.y;
      const curW = spec?.w ?? card?.w;
      const curH = spec?.h ?? card?.h;
      const topMismatch =
        key === "desktop" && card && (card.x !== l.x || card.y !== l.y || card.w !== l.w || card.h !== l.h);
      if (!card || curX !== l.x || curY !== l.y || curW !== l.w || curH !== l.h || topMismatch) {
        changed = true;
        break;
      }
    }
  }

  if (!changed) return;

  isInternalUpdate = true;

  for (const l of newLayout) {
    if (l.kind === "widget") {
      const w = store.widgets.find((sw) => sw.id === l.entityId);
      if (w) {
        const layouts = w.layouts || {};
        layouts[key] = { x: l.x, y: l.y, w: l.w, h: l.h };
        w.layouts = layouts;
        if (key === "desktop") {
          w.x = l.x;
          w.y = l.y;
          w.w = l.w;
          w.h = l.h;
          w.colSpan = l.w;
          w.rowSpan = l.h;
        }
      }
    } else {
      const targetGroup = store.groups.find((g) => g.id === props.sectionId);
      const card = targetGroup?.items.find((it) => it.id === l.entityId);
      if (card) {
        const layouts = card.layouts || {};
        layouts[key] = { x: l.x, y: l.y, w: l.w, h: l.h };
        card.layouts = layouts;
        if (key === "desktop") {
          card.x = l.x;
          card.y = l.y;
          card.w = l.w;
          card.h = l.h;
        }
      }
    }
  }

  store.markDirty();
  emit("layout-synced", props.sectionId, newLayout);

  nextTick(() => {
    isInternalUpdate = false;
  });
};

const handleScaledLayoutUpdated = (newLayout: CanvasGridItem[]) => {
  // Only skip persisting on the source section when actively transferring an item out to another section
  if (props.isCrossDraggingOut) {
    clearDragPlaceholder();
    return;
  }

  const unscaled = newLayout.map((item) => ({
    ...item,
    x: unscaleGridValue(item.x),
    y: unscaleGridValue(item.y),
    w: unscaleGridValue(item.w),
    h: unscaleGridValue(item.h),
  }));

  const resolved = resolveLayoutCollisions(unscaled, props.gridScale);
  const isChanged =
    layoutData.value.length !== resolved.length ||
    layoutData.value.some((item) => {
      const match = resolved.find((c) => c.i === item.i);
      if (!match) return true;
      return match.x !== item.x || match.y !== item.y || match.w !== item.w || match.h !== item.h;
    });

  if (isChanged) {
    layoutData.value = resolved;
  }
  persistSectionLayout(resolved);
  clearDragPlaceholder();
};

// SizeSelector click & handheld tap/drag logic
let handlePointerId: number | null = null;
let handleStartX = 0;
let handleStartY = 0;
const suppressNextHandleClick = ref(false);

const onHandlePointerDown = (e: PointerEvent) => {
  if (!props.isHandheld) return;
  handlePointerId = e.pointerId;
  handleStartX = e.clientX;
  handleStartY = e.clientY;
  suppressNextHandleClick.value = false;
};

const onHandlePointerMove = (e: PointerEvent) => {
  if (!props.isHandheld) return;
  if (handlePointerId === null || e.pointerId !== handlePointerId) return;
  const dx = e.clientX - handleStartX;
  const dy = e.clientY - handleStartY;
  if (dx * dx + dy * dy > 64) suppressNextHandleClick.value = true;
};

const onHandlePointerUp = (e: PointerEvent) => {
  if (!props.isHandheld) return;
  if (handlePointerId === null || e.pointerId !== handlePointerId) return;
  handlePointerId = null;
};

const onHandleClick = (item: CanvasGridItem, event: MouseEvent) => {
  if (props.isHandheld && suppressNextHandleClick.value) {
    suppressNextHandleClick.value = false;
    return;
  }
  if (props.activeResizeKey === item.i) {
    resizeAnchorRect.value = null;
    emit("close-resize");
  } else {
    const btn = event.currentTarget as HTMLElement | null;
    if (btn) {
      const r = btn.getBoundingClientRect();
      resizeAnchorRect.value = {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    }
    emit("open-resize", item.i);
  }
};

const handleSizeSelect = (item: CanvasGridItem, size: { colSpan: number; rowSpan: number }) => {
  const maxCols = props.deviceKey === "mobile" ? 1 : Math.min(4, effectiveColNum.value);
  const maxRows = 4;
  const { minCols, minRows } = getItemMinSize(item);
  const normalize = (value: number) => Math.round(value * 2) / 2;
  const nextW = Math.min(Math.max(normalize(size.colSpan), minCols), maxCols);
  const nextH = Math.min(Math.max(normalize(size.rowSpan), minRows), maxRows);

  const nextLayout = layoutData.value.map((it) => {
    if (it.i !== item.i) return it;
    const nextX = Math.max(0, Math.min(it.x, effectiveColNum.value - nextW));
    return { ...it, x: nextX, w: nextW, h: nextH };
  });
  const resolved = resolveLayoutCollisions(nextLayout, props.gridScale);
  layoutData.value = resolved;
  persistSectionLayout(resolved);
  resizeAnchorRect.value = null;
  emit("close-resize");
};

const onGridItemPointerDown = (e: PointerEvent, item: CanvasGridItem) => {
  if (!props.isEditMode) return;
  if (e.button !== 0 && e.pointerType === "mouse") return;
  const target = e.target as HTMLElement | null;
  if (target?.closest?.("button, input, select, textarea, [data-size-selector-popover]")) return;
  if (props.isHandheld && !target?.closest?.(".widget-drag-handle")) return;
  emit("item-drag-pointerdown", e, item);
};

const isEmpireCloudWidget = (type: string) =>
  ["bookmarks", "countdown", "rss", "todo", "calendar", "hot"].includes(type);

const isMultiWidgetType = (type: string) => isMultiOpenWidgetType(type);

const onRemoveItemClick = (item: CanvasGridItem) => {
  if (item.kind === "card") {
    emit("delete-card", item.entityId);
  } else if (item.widget) {
    emit("remove-widget", item.widget);
  }
};

const isGridItemPublic = (item: CanvasGridItem): boolean => {
  if (item.kind === "card") return !!item.card?.isPublic;
  if (item.kind === "widget") return !!item.widget?.isPublic;
  return false;
};

const onToggleItemPublic = (item: CanvasGridItem) => {
  if (item.kind === "card") {
    emit("toggle-card-public", item.entityId);
  } else if (item.widget) {
    emit("toggle-widget-public", item.widget.id);
  }
};

watch(
  () => props.isEditMode,
  (editing) => {
    if (!editing) {
      clearDragPlaceholder();
    }
  },
);

watch(
  () => props.draggedItemKey,
  (nextKey, prevKey) => {
    if (prevKey && !nextKey) {
      clearDragPlaceholder();
    }
  },
);

onMounted(() => {
  emit("register-grid-el", props.sectionId, gridWrapperRef.value);
  const syncOuterWidth = () => {
    const w = outerGridMeasureRef.value?.clientWidth || 0;
    if (w > 0) {
      outerGridWidth.value = w;
    }
  };
  syncOuterWidth();
  if (effectiveColNum.value !== lastColNum.value) {
    rebuildLayout(false, true);
  }
  nextTick(() => {
    isMountedReady.value = true;
  });
  if (typeof ResizeObserver !== "undefined" && outerGridMeasureRef.value) {
    outerGridResizeObserver = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width ?? outerGridMeasureRef.value?.clientWidth ?? 0;
      if (w > 0) {
        outerGridWidth.value = w;
      }
    });
    outerGridResizeObserver.observe(outerGridMeasureRef.value);
  }
  window.addEventListener("pointerup", clearDragPlaceholder);
  window.addEventListener("pointercancel", clearDragPlaceholder);
  window.addEventListener("blur", clearDragPlaceholder);
});

watch(gridWrapperRef, (el) => {
  emit("register-grid-el", props.sectionId, el);
});

onUnmounted(() => {
  emit("register-grid-el", props.sectionId, null);
  outerGridResizeObserver?.disconnect();
  outerGridResizeObserver = null;
  window.removeEventListener("pointerup", clearDragPlaceholder);
  window.removeEventListener("pointercancel", clearDragPlaceholder);
  window.removeEventListener("blur", clearDragPlaceholder);
});

defineExpose({
  rebuildLayout,
  clearDragPlaceholder,
  getGridEl: () => gridWrapperRef.value,
});
</script>

<template>
  <section
    :data-canvas-section-id="sectionId"
    :id="isFreeCanvas ? 'canvas-free-section' : 'group-' + sectionId"
    class="group-container relative rounded-2xl transition-all duration-200"
    :class="[
      isDropTarget
        ? 'ring-2 ring-blue-400 bg-blue-500/15 shadow-[0_0_24px_rgba(59,130,246,0.28)]'
        : isEditMode
          ? 'bg-white/[0.04] border border-dashed border-white/20 p-2 md:p-3'
          : '',
    ]"
  >
    <!-- Drop Overlay Indicator -->
    <div
      v-if="isDropTarget"
      class="pointer-events-none absolute inset-0 z-40 rounded-2xl border-2 border-dashed border-blue-400 flex items-start justify-center pt-2"
    >
      <span class="px-3 py-1 rounded-full bg-blue-600/95 text-white text-xs font-bold shadow-lg backdrop-blur-sm">
        松手放入「{{ title }}」
      </span>
    </div>

    <!-- Named Group Header -->
    <div
      v-if="!isFreeCanvas && group"
      class="flex flex-wrap items-center gap-2.5 mb-2 group-header relative transition-opacity duration-200"
      :class="{ 'opacity-0 hover:opacity-100': group.autoHideTitle && !isEditMode }"
    >
      <div
        v-if="isEditMode"
        class="group-handle cursor-move text-white/60 hover:text-white p-1 select-none text-xl leading-none"
        title="拖拽调整分组顺序"
      >
        ⋮⋮
      </div>

      <button
        type="button"
        @click.stop="emit('toggle-collapse', sectionId)"
        class="w-7 h-7 rounded-full bg-white/10 hover:bg-white/25 text-white/80 hover:text-white flex items-center justify-center transition-all shrink-0"
        :title="isCollapsed ? '展开分组' : '折叠分组'"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          class="w-4 h-4 transition-transform duration-200"
          :class="isCollapsed ? '-rotate-90' : ''"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      <h2
        @click="emit('toggle-collapse', sectionId)"
        class="text-xl font-bold shadow-text px-1 rounded transition-colors outline-none cursor-pointer select-none"
        :style="{
          color: group.titleColor || store.appConfig.groupTitleColor || 'var(--group-title-color)',
        }"
      >
        {{ group.title }}
      </h2>

      <span
        v-if="isCollapsed"
        class="text-xs px-2 py-0.5 rounded-full bg-white/15 text-white/75 font-medium"
      >
        {{ layoutData.length }} 项
      </span>

      <div class="flex items-center gap-2">
        <button
          v-if="store.isLogged"
          type="button"
          @click.stop="emit('open-add', sectionId)"
          class="w-7 h-7 rounded-full bg-white/10 hover:bg-white/30 text-white flex items-center justify-center transition-all shadow-sm border border-white/10"
          title="添加卡片或组件到本分组"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4" />
          </svg>
        </button>

        <button
          v-if="store.isLogged"
          type="button"
          @click.stop="emit('open-group-settings', sectionId)"
          class="w-7 h-7 rounded-full bg-white/10 hover:bg-white/30 text-white flex items-center justify-center transition-all shadow-sm border border-white/10"
          title="分组设置"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
            />
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        </button>

        <button
          v-if="store.isLogged && isEditMode"
          type="button"
          @click.stop="emit('delete-group', sectionId)"
          class="w-7 h-7 rounded-full bg-white/10 hover:bg-red-500 hover:text-white text-white/50 flex items-center justify-center transition-all shadow-sm border border-white/10"
          title="删除分组"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
            <path
              fill-rule="evenodd"
              d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z"
              clip-rule="evenodd"
            />
          </svg>
        </button>
      </div>

      <button
        v-if="isEditMode"
        type="button"
        data-public-toggle="group"
        @pointerdown.stop
        @mousedown.stop
        @touchstart.stop
        @click.stop="emit('toggle-group-public', sectionId)"
        class="text-[11px] font-medium px-2 py-0.5 rounded border transition-all cursor-pointer select-none shadow-sm"
        :class="
          group.isPublic
            ? 'bg-green-100/95 text-green-700 border-green-200 hover:bg-green-200'
            : 'bg-slate-700/90 text-white border-white/30 hover:bg-slate-600'
        "
        :title="
          group.isPublic
            ? '公开（不登录可见），点击切换为不公开'
            : '不公开（仅登录后可见），点击切换为公开'
        "
      >
        {{ group.isPublic ? "公开" : "不公开" }}
      </button>

      <span
        v-if="group.preset"
        class="text-[10px] bg-yellow-100 text-yellow-700 px-2 py-0.5 rounded border border-yellow-200"
      >
        预设
      </span>

      <!-- Live Group Sliders in Edit Mode -->
      <div
        v-if="isEditMode"
        data-group-sliders
        @pointerdown.stop
        @mousedown.stop
        @touchstart.stop
        @click.stop
        class="ml-auto flex flex-wrap items-center gap-3 sm:gap-4 px-3 py-1.5 rounded-xl bg-black/25 backdrop-blur-md border border-white/15 text-xs text-white/90 shadow-sm"
      >
        <div
          v-for="slider in groupSliderConfigs"
          :key="slider.field"
          class="flex items-center gap-2"
        >
          <span class="text-[11px] text-white/80 whitespace-nowrap select-none">{{ slider.label }}</span>
          <input
            type="range"
            :min="slider.min"
            :max="slider.max"
            :step="slider.step"
            :value="slider.value"
            :data-testid="`group-slider-${slider.field}`"
            @input="(e) => onGroupSliderInput(slider.field, e)"
            @change="onGroupSliderCommit"
            class="w-20 sm:w-24 h-1.5 bg-white/25 rounded-lg appearance-none cursor-pointer accent-blue-400"
          />
          <input
            v-if="editingSliderField === slider.field"
            ref="sliderNumberInputRef"
            v-model="editingSliderDraft"
            type="number"
            :min="slider.min"
            :max="slider.max"
            :data-testid="`group-slider-input-${slider.field}`"
            @keydown.enter.prevent="commitSliderNumberEdit(slider.field, slider.min, slider.max)"
            @keydown.escape.prevent="cancelSliderNumberEdit"
            @blur="commitSliderNumberEdit(slider.field, slider.min, slider.max)"
            class="w-12 px-1 py-0.5 rounded bg-white/20 border border-blue-400 text-[11px] font-mono text-white text-center outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
          <button
            v-else
            type="button"
            :data-testid="`group-slider-value-${slider.field}`"
            @click.stop="startSliderNumberEdit(slider.field, slider.value)"
            title="点击直接修改数值"
            :class="[
              slider.widthClass,
              'text-[11px] font-mono text-blue-200 hover:text-white hover:bg-white/15 px-1 py-0.5 rounded text-center transition-colors cursor-text',
            ]"
          >
            {{ slider.value }}px
          </button>
        </div>
      </div>
    </div>

    <!-- Free Canvas Header (Edit Mode only) -->
    <div v-else-if="isFreeCanvas && isEditMode" class="flex items-center justify-between mb-2 px-1">
      <div class="flex items-center gap-2 text-xs font-semibold text-white/80">
        <span class="px-2 py-0.5 rounded-full bg-white/15 border border-white/15">自由画布</span>
        <span class="text-white/55 hidden sm:inline">卡片与组件可在此混排，也可直接拖入下方任意分组</span>
      </div>
      <button
        v-if="store.isLogged"
        type="button"
        @click.stop="emit('open-add', FREE_CANVAS_GROUP_ID)"
        class="px-3 py-1 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs font-bold border border-white/15 transition-colors flex items-center gap-1"
      >
        <span>➕</span> 添加到此画布
      </button>
    </div>

    <!-- Section Grid Canvas -->
    <div v-show="!isCollapsed" ref="outerGridMeasureRef" class="w-full overflow-x-auto">
      <div
        ref="gridWrapperRef"
        :data-canvas-grid-el="sectionId"
        class="relative transition-[min-height] duration-150"
        :class="[
          isEditMode ? 'canvas-section--editing pb-12' : 'canvas-section--readonly',
        ]"
        :style="{
          width: gridLayoutWidth ? gridLayoutWidth + 'px' : undefined,
          minHeight: minHeightPx && (isEditMode || layoutData.length > 0) ? minHeightPx + 'px' : undefined,
        }"
      >
      <!-- Subtle edit-mode column guides so blank cells are easy to target -->
      <div
        v-if="isEditMode && effectiveSubCols >= 1"
        class="pointer-events-none absolute inset-0 grid opacity-35"
        :style="{
          gridTemplateColumns: `repeat(${Math.max(1, Math.floor(effectiveSubCols))}, minmax(0, 1fr))`,
          gap: effectiveMargin[0] + 'px',
          padding: `${effectiveMargin[1]}px ${effectiveMargin[0]}px`,
        }"
      >
        <div
          v-for="colIdx in Math.max(1, Math.floor(effectiveSubCols))"
          :key="colIdx"
          class="rounded-xl border border-dashed border-white/25 bg-white/[0.02]"
        ></div>
      </div>

      <div
        v-if="layoutData.length === 0 && isEditMode"
        class="min-h-[110px] rounded-xl flex flex-col items-center justify-center text-white/50 text-xs gap-2 py-6 select-none relative z-10"
      >
        <span>将任意卡片或组件拖拽到这里，或点击“+”添加</span>
      </div>

      <GridLayout
        v-if="isGridAlive && layoutData.length > 0"
        ref="gridLayoutRef"
        v-model:layout="scaledLayoutData"
        :col-num="effectiveSubCols"
        :row-height="scaledRowHeight"
        :is-draggable="isEditMode && !activeResizeKey"
        :is-resizable="false"
        :vertical-compact="false"
        :use-css-transforms="true"
        :margin="effectiveMargin"
        @layout-updated="handleScaledLayoutUpdated"
        :class="[
          'text-white select-none transition-all duration-300',
          activeResizeKey ? 'smooth-size' : '',
        ]"
      >
        <GridItem
          v-for="item in layoutData"
          :key="item.i"
          :x="scaleGridValue(item.x)"
          :y="scaleGridValue(item.y)"
          :w="scaleGridValue(item.w)"
          :h="scaleGridValue(item.h)"
          :i="item.i"
          :drag-allow-from="isHandheld && isEditMode ? '.widget-drag-handle' : undefined"
          :drag-ignore-from="
            isEditMode
              ? isHandheld
                ? 'a, [data-size-selector-popover], [data-public-toggle]'
                : 'a, button, input, select, textarea, [data-size-selector-popover], [data-public-toggle]'
              : undefined
          "
          @pointerdown="(e: PointerEvent) => onGridItemPointerDown(e, item)"
          class="transition-all duration-300 relative"
          :class="[
            isEditMode
              ? 'ring-2 ring-blue-400/50 rounded-2xl cursor-move hover:ring-blue-500'
              : '',
            item.kind === 'widget' && item.widget?.hideOnMobile ? 'hidden md:block' : '',
            activeResizeKey === item.i ? '!z-[1000]' : '',
            draggedItemKey === item.i ? 'opacity-60' : '',
            item.kind === 'widget' &&
            item.widget &&
            store.appConfig.empireMode &&
            isEmpireCloudWidget(item.widget.type)
              ? 'empire-cloud-widget'
              : '',
          ]"
        >
          <!-- Card Content -->
          <CanvasCard
            v-if="item.kind === 'card' && item.card"
            :item="item.card"
            :group="group"
            :is-edit-mode="isEditMode"
            :container-status="getContainerStatus(item.card)"
            :is-updating="isItemUpdating(item.card)"
            :process-icon="processIcon"
            :format-bytes="formatBytes"
            @card-click="(card) => emit('card-click', card)"
            @card-contextmenu="(ev, card, gid) => emit('card-contextmenu', ev, card, gid)"
            @card-contextmenu-pointerdown="(ev, card, gid) => emit('card-contextmenu-pointerdown', ev, card, gid)"
            @card-pointerdown="(ev, card, gid) => emit('card-pointerdown', ev, card, gid)"
            @card-pointermove="(ev) => emit('card-pointermove', ev)"
            @card-pointerup="emit('card-pointerup')"
            @card-touchstart="(ev, card, gid) => emit('card-touchstart', ev, card, gid)"
            @card-touchmove="(ev) => emit('card-touchmove', ev)"
            @card-touchend="emit('card-touchend')"
            @open-backup="(url) => emit('open-backup', url)"
          />

          <!-- Widget Content -->
          <CanvasWidgetRenderer
            v-else-if="item.kind === 'widget' && item.widget"
            :widget="item.widget"
            :is-edit-mode="isEditMode"
            :effective-is-lan="effectiveIsLan"
            :ip-info="ipInfo"
            :formatted-location="formattedLocation"
            :has-wan-ip="hasWanIp"
            :has-lan-ip="hasLanIp"
            :display-ip="displayIp"
            :copied-toast="copiedToast"
            :copy-to-clipboard="copyToClipboard"
            :fetch-ip="fetchIp"
          />

          <!-- Public / Private toggle badge in Edit Mode -->
          <button
            v-if="isEditMode"
            type="button"
            data-public-toggle="item"
            @pointerdown.stop
            @mousedown.stop
            @touchstart.stop
            @click.stop="onToggleItemPublic(item)"
            class="absolute top-1 left-1.5 text-[10px] font-medium px-1.5 py-0.5 rounded border z-[80] transition-all cursor-pointer select-none shadow-sm"
            :class="
              isGridItemPublic(item)
                ? 'bg-green-100/95 text-green-700 border-green-200 hover:bg-green-200'
                : 'bg-slate-700/90 text-white border-white/30 hover:bg-slate-600'
            "
            :title="
              isGridItemPublic(item)
                ? '公开（不登录可见），点击切换为不公开'
                : '不公开（仅登录后可见），点击切换为公开'
            "
          >
            {{ isGridItemPublic(item) ? "公开" : "不公开" }}
          </button>

          <!-- Remove / Delete button in Edit Mode (rendered after content with z-[80]) -->
          <button
            v-if="isEditMode"
            type="button"
            @pointerdown.stop
            @mousedown.stop
            @click.stop="onRemoveItemClick(item)"
            class="absolute -top-2 -right-2 w-6 h-6 bg-red-500 text-white rounded-full flex items-center justify-center shadow-lg z-[80] hover:bg-red-600 hover:scale-110 transition-all text-xs cursor-pointer"
            :title="
              item.kind === 'card'
                ? '删除卡片'
                : item.widget && isMultiWidgetType(item.widget.type)
                  ? '删除组件'
                  : '从画布移除组件'
            "
          >
            ✕
          </button>

          <!-- Resize / Handheld Drag Handle (rendered after content with z-[80]) -->
          <button
            v-if="isEditMode"
            type="button"
            @pointerdown.stop="onHandlePointerDown"
            @mousedown.stop
            @click.stop="(e) => onHandleClick(item, e)"
            @pointermove="onHandlePointerMove"
            @pointerup="onHandlePointerUp"
            @pointercancel="onHandlePointerUp"
            class="widget-drag-handle absolute bottom-2 right-2 w-8 h-8 bg-blue-500 text-white rounded-full flex items-center justify-center shadow-lg z-[80] hover:bg-blue-600 hover:scale-110 transition-all touch-none cursor-pointer"
            title="调整网格尺寸"
          >
            <svg class="w-4 h-4 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4"
              ></path>
            </svg>
          </button>

          <!-- SizeSelector -->
          <SizeSelector
            v-if="isEditMode && activeResizeKey === item.i"
            :current-col="item.w || 1"
            :current-row="item.h || 1"
            :min-cols="getItemMinSize(item).minCols"
            :min-rows="getItemMinSize(item).minRows"
            :max-cols="deviceKey === 'mobile' ? 1 : Math.min(4, effectiveColNum)"
            :max-rows="4"
            :anchor-rect="resizeAnchorRect"
            @select="(size: { colSpan: number; rowSpan: number }) => handleSizeSelect(item, size)"
          />
        </GridItem>
      </GridLayout>
      </div>
    </div>
  </section>
</template>

<style scoped>
.canvas-section--editing :deep(.vgl-layout) {
  --vgl-placeholder-bg: rgba(59, 130, 246, 0.35);
  --vgl-placeholder-opacity: 1;
}

.canvas-section--editing :deep(.vgl-item--placeholder) {
  border-radius: 1rem;
  border: 2px dashed rgba(96, 165, 250, 0.85);
}

.canvas-section--readonly :deep(.vgl-item--placeholder) {
  display: none !important;
}
</style>
