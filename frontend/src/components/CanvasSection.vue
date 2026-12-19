<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from "vue";
import type { NavGroup, NavItem, WidgetConfig } from "@/types";
import { useMainStore } from "@/stores/main";
import {
  type CanvasGridItem,
  resolveLayoutCollisions,
  generateSectionLayout,
  compactReadingOrderLayout,
  getCardGridKey,
  getWidgetGridKey,
  getDefaultCardGridSize,
  horizontalCardLength,
  resolveMobileCardColumns,
  getAutoMobileCardGap,
  getAutoMobileCardSize,
  MIN_CARD_LENGTH,
  MAX_CARD_LENGTH,
  FREE_CANVAS_GROUP_ID,
} from "@/utils/gridLayout";
import { getWidgetShortBadge, isMultiOpenWidgetType } from "@/utils/widgetRegistry";
import CanvasCard, { type ContainerStatusInfo } from "./CanvasCard.vue";
import CanvasWidgetRenderer, { type IpInfoState } from "./CanvasWidgetRenderer.vue";
import SizeSelector, { type AnchorRect } from "./SizeSelector.vue";
import TouchItemEditor from "./TouchItemEditor.vue";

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
  highlightedWidgetId?: string | null;
  isDropTarget?: boolean;
  draggedItemKey?: string | null;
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
  (e: "edit-card", item: NavItem, sectionId: string): void;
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
}>();

const store = useMainStore();
const gridWrapperRef = ref<HTMLElement | null>(null);
const outerGridMeasureRef = ref<HTMLElement | null>(null);
const outerGridWidth = ref(0);
let outerGridResizeObserver: ResizeObserver | null = null;
const resizeAnchorRect = ref<AnchorRect | null>(null);
const preview = ref<Partial<Record<GroupSliderField, number>>>({});
const showReflow = ref(false);
const showTools = ref(false);
const horizontal = computed(() => !props.isFreeCanvas &&
  (props.group?.cardLayout || store.appConfig.cardLayout) === "horizontal");
const isMobilePureCardGroup = computed(
  () => props.deviceKey === "mobile" && !props.isFreeCanvas && !!props.group && props.widgets.length === 0,
);
const mobileViewportWidth = computed(() => {
  if (outerGridWidth.value > 0) return outerGridWidth.value + 20;
  return typeof window !== "undefined" ? window.innerWidth : 390;
});
const mobileColumnOptions = computed(() =>
  horizontal.value
    ? [
        { label: "自动", value: 0 },
        { label: "1栏", value: 1 },
        { label: "2栏", value: 2 },
        { label: "3栏", value: 3 },
      ]
    : [
        { label: "自动", value: 0 },
        { label: "2栏", value: 2 },
        { label: "3栏", value: 3 },
        { label: "4栏", value: 4 },
        { label: "5栏", value: 5 },
      ],
);
const activeMobileColumnSetting = computed(() => {
  const raw = props.group?.mobileColumns;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
  return resolveMobileCardColumns(horizontal.value ? "horizontal" : "vertical", mobileViewportWidth.value, raw);
});
const mobileCardColumns = computed(() =>
  resolveMobileCardColumns(
    horizontal.value ? "horizontal" : "vertical",
    mobileViewportWidth.value,
    props.group?.mobileColumns,
  ),
);
const mobileGap = computed(
  () =>
    preview.value.mobileGridGap ??
    props.group?.mobileGridGap ??
    getAutoMobileCardGap(horizontal.value ? "horizontal" : "vertical", mobileCardColumns.value),
);
const mobileCardSize = computed(
  () =>
    preview.value.mobileCardSize ??
    props.group?.mobileCardSize ??
    getAutoMobileCardSize(horizontal.value ? "horizontal" : "vertical", mobileCardColumns.value),
);
const mobileHorizScale = computed(() =>
  horizontal.value ? Math.max(0.66, Math.min(1.75, mobileCardSize.value / 72)) : 1,
);
const mobileEffectiveIconSize = computed(() => {
  if (preview.value.mobileIconSize !== undefined) return preview.value.mobileIconSize;
  if (props.group?.mobileIconSize !== undefined) return props.group.mobileIconSize;
  if (horizontal.value) return Math.round(36 * mobileHorizScale.value);
  return props.group?.iconSize ?? store.appConfig.iconSize ?? (mobileCardColumns.value >= 5 ? 38 : 42);
});
const setMobileLayoutMode = (mode: "vertical" | "horizontal") => {
  if (!props.group) return;
  const currentCols = props.group.mobileColumns;
  // Clamp existing manual column setting when switching layout direction (or keep 0/undefined for auto)
  const nextCols =
    typeof currentCols === "number" && currentCols > 0
      ? resolveMobileCardColumns(mode, mobileViewportWidth.value, currentCols)
      : undefined;
  store.updateGroup(props.sectionId, {
    cardLayout: mode,
    mobileColumns: nextCols,
    // Reset mobileCardSize override only if switching mode leaves extreme value; keep it intuitive
    mobileCardSize: undefined,
    mobileIconSize: undefined,
  });
};
const setMobileColumns = (value: number) => {
  if (!props.group) return;
  store.updateGroup(props.sectionId, { mobileColumns: value > 0 ? value : undefined });
};
const minCardCols = computed(() => (horizontal.value && props.deviceKey !== "mobile") ? 1 : 0.5);
const isCollapsed = computed(() => !props.isFreeCanvas && !!props.group?.collapsed);

const effectiveGridGap = computed(() =>
  preview.value.gridGap ?? props.group?.gridGap ?? (props.isHandheld ? props.gridMargin[0] : store.appConfig.gridGap) ?? props.gridMargin[0],
);

const hasCustomGroupMetrics = computed(
  () =>
    !props.isFreeCanvas &&
    !!props.group &&
    (preview.value.cardSize !== undefined || props.group.cardSize !== undefined),
);

const gapLabels = { gridGap: "卡片间距", columnGap: "卡片宽距", rowGap: "卡片行高" } as const;
type GapField = keyof typeof gapLabels;
const gapField = ref<GapField>("gridGap");
watch([() => props.group?.columnGap, () => props.group?.rowGap], ([x, y]) => {
  if (x == null && y == null) gapField.value = "gridGap";
  else if (gapField.value === "gridGap") gapField.value = x != null ? "columnGap" : "rowGap";
}, { immediate: true });

const selectGap = (event: Event) => {
  gapField.value = (event.target as HTMLSelectElement).value as GapField;
  if (gapField.value === "gridGap" && props.group && (props.group.columnGap != null || props.group.rowGap != null)) {
    store.updateGroup(props.sectionId, {
      gridGap: effectiveGridGap.value, columnGap: undefined, rowGap: undefined,
    });
    showReflow.value = true;
  }
};

const effectiveMargin = computed<[number, number]>(() => {
  if (isMobilePureCardGroup.value) return [mobileGap.value, mobileGap.value];
  if (props.isFreeCanvas || !props.group) return props.gridMargin;
  const x = preview.value.columnGap ?? props.group.columnGap;
  const y = preview.value.rowGap ?? props.group.rowGap;
  if (x == null && y == null && effectiveGridGap.value === props.gridMargin[0] &&
      effectiveGridGap.value === props.gridMargin[1]) return props.gridMargin;
  return [x ?? effectiveGridGap.value, y ?? effectiveGridGap.value];
});

const effectiveCardSize = computed(() =>
  preview.value.cardSize ?? props.group?.cardSize ?? store.appConfig.cardSize ?? 120,
);

const effectiveIconSize = computed(() =>
  preview.value.iconSize ?? props.group?.iconSize ?? store.appConfig.iconSize ?? 48,
);

const cardScaleFactor = computed(() => {
  if (!hasCustomGroupMetrics.value) return 1;
  const baseCardSize = store.appConfig.cardSize || 120;
  return effectiveCardSize.value / baseCardSize;
});

const customCardLength = computed(() => preview.value.cardLength ?? props.group?.cardLength);
const targetCardLength = computed(() => horizontalCardLength(customCardLength.value, effectiveCardSize.value));
const effectiveRowHeight = computed(() => {
  if (horizontal.value && props.deviceKey === "mobile" && !props.widgets.length) {
    return effectiveCardSize.value <= 0 ? 0 : Math.min(effectiveCardSize.value, 80);
  }
  if (horizontal.value && effectiveCardSize.value <= 120) return effectiveCardSize.value;
  const height = Math.max(48, Math.round(props.rowHeight * cardScaleFactor.value));
  // Keep large card sizes from turning a single row into a square on narrow screens.
  if (horizontal.value && !props.widgets.length) {
    const width = Math.min(targetCardLength.value, (outerGridWidth.value || 1280) - 2 * effectiveMargin.value[0]);
    return Math.min(height, Math.max(80, Math.round(width / 2.4)));
  }
  return height;
});

// A full cell spans two half-tracks. For cells smaller than the gutter,
// reserve the gutter at the trailing edge instead of forcing a minimum size.
const trailingGapX = computed(() =>
  horizontal.value && targetCardLength.value < effectiveMargin.value[0] ? effectiveMargin.value[0] : 0);
const trailingGapY = computed(() =>
  horizontal.value && effectiveRowHeight.value < effectiveMargin.value[1] ? effectiveMargin.value[1] : 0);
const rowPitch = computed(() => (effectiveRowHeight.value + effectiveMargin.value[1]) / props.gridScale);
const gridStyle = computed(() => {
  if (isMobilePureCardGroup.value) {
    const gap = mobileGap.value;
    return {
      gridAutoRows: mobileCardSize.value + "px",
      columnGap: gap + "px",
      rowGap: gap + "px",
      padding: Math.min(gap, 8) + "px 0",
    };
  }
  const [x, y] = effectiveMargin.value;
  const columnGap = x - trailingGapX.value;
  const rowGap = y - trailingGapY.value;
  return {
    gridAutoRows: (rowPitch.value - rowGap) + "px",
    columnGap: columnGap + "px",
    rowGap: rowGap + "px",
    padding: [y, columnGap, rowGap, x].map(n => n + "px").join(" "),
  };
});

const getSlotMetrics = () => {
  const baseSubCols = Math.max(1, Math.round(props.colNum * props.gridScale));
  const baseWidth = outerGridWidth.value > 0 ? outerGridWidth.value : 1280;
  const defaultGap = props.gridMargin[0];
  const naturalSlotW = Math.max(24, (baseWidth - defaultGap * (baseSubCols + 1)) / baseSubCols);
  const gap = effectiveMargin.value[0];
  const targetSlotW = Math.max(24, naturalSlotW * cardScaleFactor.value);
  return { baseSubCols, baseWidth, targetSlotW, gap };
};

const effectiveSubCols = computed<number>(() => {
  if (isMobilePureCardGroup.value) {
    return mobileCardColumns.value;
  }
  const { baseSubCols, baseWidth, targetSlotW, gap } = getSlotMetrics();
  if (horizontal.value) {
    const pitch = targetCardLength.value + gap;
    const count = pitch > 0 ? Math.floor((baseWidth - gap) / pitch) : 1;
    return (props.deviceKey === "mobile" ? 1 : Math.max(1, count)) * props.gridScale;
  }
  if (!hasCustomGroupMetrics.value || props.deviceKey === "mobile") {
    return baseSubCols;
  }
  return Math.max(1, Math.floor((baseWidth - gap + 1e-6) / (targetSlotW + gap)));
});

const effectiveColNum = computed<number>(() =>
  isMobilePureCardGroup.value ? mobileCardColumns.value : effectiveSubCols.value / props.gridScale,
);

const gridLayoutWidth = computed<number | undefined>(() => {
  if (isMobilePureCardGroup.value) return undefined;
  if (horizontal.value) {
    if (props.deviceKey === "mobile" && customCardLength.value == null && targetCardLength.value > 0) return undefined;
    const gap = effectiveMargin.value[0];
    return Math.min(outerGridWidth.value || 1280, effectiveColNum.value * (targetCardLength.value + gap) + gap);
  }
  if (props.deviceKey === "mobile" || (!hasCustomGroupMetrics.value && effectiveMargin.value === props.gridMargin)) {
    return undefined;
  }
  const { targetSlotW, gap } = getSlotMetrics();
  const cols = effectiveSubCols.value;
  return Math.min(outerGridWidth.value || 1280, Math.round(targetSlotW * cols + gap * (cols + 1)));
});

type GroupSliderField =
  | GapField
  | "cardSize"
  | "cardLength"
  | "iconSize"
  | "mobileGridGap"
  | "mobileCardSize"
  | "mobileIconSize";

const onGroupSliderInput = (field: GroupSliderField, event: Event) => {
  if (!props.group || props.isFreeCanvas) return;
  const val = parseInt((event.target as HTMLInputElement).value, 10);
  if (!Number.isFinite(val)) return;
  preview.value[field] = val;
};

const onGroupSliderCommit = (field: GroupSliderField) => {
  const val = preview.value[field];
  if (val === undefined) return;
  store.updateGroup(props.sectionId, { [field]: val });
  delete preview.value[field];
  if (
    field !== "iconSize" &&
    field !== "mobileGridGap" &&
    field !== "mobileCardSize" &&
    field !== "mobileIconSize"
  ) {
    showReflow.value = true;
  }
};

const resetCardLength = () => {
  if (customCardLength.value == null) return;
  delete preview.value.cardLength;
  store.updateGroup(props.sectionId, { cardLength: undefined });
  showReflow.value = true;
};

type GroupSlider = {
  field: GroupSliderField;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  widthClass: string;
  inputMax?: number;
};

const groupSliderConfigs = computed<GroupSlider[]>(() => {
  if (isMobilePureCardGroup.value) {
    return [
      {
        field: "mobileGridGap",
        label: "卡片间距",
        min: 0,
        max: 24,
        step: 1,
        value: mobileGap.value,
        widthClass: "w-10",
      },
      {
        field: "mobileCardSize",
        label: horizontal.value ? "卡片大小" : "卡片高度",
        min: horizontal.value ? 48 : 60,
        max: horizontal.value ? 140 : 180,
        inputMax: 200,
        step: 2,
        value: mobileCardSize.value,
        widthClass: "w-11",
      },
      {
        field: "mobileIconSize",
        label: "图标大小",
        min: 16,
        max: 100,
        step: 2,
        value: mobileEffectiveIconSize.value,
        widthClass: "w-10",
      },
    ];
  }
  return ([
    {
      field: gapField.value,
      label: gapLabels[gapField.value],
      min: 0,
      max: 32,
      step: 1,
      value: gapField.value === "gridGap" ? effectiveGridGap.value
        : preview.value[gapField.value] ?? props.group?.[gapField.value] ?? effectiveGridGap.value,
      widthClass: "w-10",
    },
    {
      field: "cardSize",
      label: "卡片大小",
      min: horizontal.value ? 0 : 60,
      max: horizontal.value ? 120 : 216,
      inputMax: 216,
      step: horizontal.value ? 1 : 4,
      value: effectiveCardSize.value,
      widthClass: "w-11",
    },
    {
      field: "cardLength",
      label: "卡片长度",
      min: MIN_CARD_LENGTH,
      max: 400,
      inputMax: MAX_CARD_LENGTH,
      step: 1,
      value: targetCardLength.value,
      widthClass: "w-11",
    },
    {
      field: "iconSize",
      label: "图标大小",
      min: horizontal.value ? 0 : 20,
      max: horizontal.value ? 200 : 100,
      step: horizontal.value ? 1 : 2,
      value: effectiveIconSize.value,
      widthClass: "w-10",
    },
  ] satisfies GroupSlider[]).filter(slider => slider.field !== "cardLength" || horizontal.value);
});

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
  preview.value[field] = clamped;
  onGroupSliderCommit(field);
};

const cancelSliderNumberEdit = () => {
  editingSliderField.value = null;
};

const scaleGridValue = (value: number) => Math.round(value * props.gridScale);

const fullWidthOnPhone = new Set(["clockweather", "calendar", "rss", "iframe", "todo", "memo", "bookmarks", "hot"]);
const getItemMinSize = (item: { kind?: "widget" | "card"; widget?: WidgetConfig }) => {
  if (item.kind === "card") return { minCols: minCardCols.value, minRows: 0.5 };
  if (item.kind === "widget" && item.widget?.type === "docker") {
    return { minCols: 1, minRows: 2 };
  }
  if (props.isHandheld && item.widget?.type === "calculator") {
    return { minCols: 1, minRows: 2 };
  }
  const fullWidth = props.deviceKey === "mobile" && item.widget && fullWidthOnPhone.has(item.widget.type);
  return { minCols: fullWidth ? 1 : 0.5, minRows: 0.5 };
};

const buildLayoutFromProps = (forceReflow = false): CanvasGridItem[] => {
  const key = props.deviceKey;
  const colNum = effectiveColNum.value;

  if (isMobilePureCardGroup.value) {
    const ordered = [...props.cards].sort((a, b) => {
      const ay = a.layouts?.mobile?.y ?? Number.MAX_SAFE_INTEGER;
      const by = b.layouts?.mobile?.y ?? Number.MAX_SAFE_INTEGER;
      if (ay !== by) return ay - by;
      const ax = a.layouts?.mobile?.x ?? Number.MAX_SAFE_INTEGER;
      const bx = b.layouts?.mobile?.x ?? Number.MAX_SAFE_INTEGER;
      return ax - bx;
    });
    const cols = mobileCardColumns.value;
    return ordered.map((card, idx) => ({
      i: getCardGridKey(card.id),
      kind: "card" as const,
      entityId: card.id,
      sectionId: props.sectionId,
      x: idx % cols,
      y: Math.floor(idx / cols),
      w: 1,
      h: 1,
      card,
      group: props.group,
    }));
  }

  const widgetInputs = props.widgets.map((w) => {
    const spec = w.layouts?.[key];
    const minSize = getItemMinSize({ kind: "widget", widget: w });
    let width = Math.max(minSize.minCols, spec?.w ?? (key === "desktop" ? w.w : undefined) ?? w.colSpan ?? 1);
    const height = Math.max(minSize.minRows, spec?.h ?? (key === "desktop" ? w.h : undefined) ?? w.rowSpan ?? 1);
    const x = spec?.x ?? (key === "desktop" ? w.x : undefined);
    const y = spec?.y ?? (key === "desktop" ? w.y : undefined);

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

  const hasExplicitMobileHalfCard =
    key === "mobile" &&
    horizontal.value &&
    props.cards.some((c) => {
      const mw = c.layouts?.mobile?.w;
      return typeof mw === "number" && mw < 1;
    });
  let repackCards = false;
  const cardInputs = props.cards.map((card) => {
    const spec = card.layouts?.[key];
    const defaults = getDefaultCardGridSize(props.group, store.appConfig, colNum, key);
    const savedWidth = spec?.w ?? (key === "desktop" ? card.w : undefined) ?? defaults.w;
    const isLegacyMobileFullCard =
      key === "mobile" && horizontal.value && !hasExplicitMobileHalfCard && savedWidth >= 1;
    const width = isLegacyMobileFullCard
      ? Math.min(colNum, 0.5)
      : Math.min(colNum, Math.max(minCardCols.value, savedWidth));
    const height = spec?.h ?? (key === "desktop" ? card.h : undefined) ?? defaults.h;
    const x = spec?.x ?? (key === "desktop" ? card.x : undefined);
    const y = spec?.y ?? (key === "desktop" ? card.y : undefined);
    // Project old half-width cards (desktop) or legacy forced full-width mobile horizontal cards
    // in reading order without mutating persisted coordinates.
    if (horizontal.value && (isLegacyMobileFullCard || savedWidth < minCardCols.value || (x ?? 0) + width > colNum)) {
      repackCards = true;
    }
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

  // Pure view-layer compaction for guest/read-only mode: eliminates gaps from hidden items
  // strictly in memory without mutating source objects or persisting anything.
  if (!store.isLogged) {
    return compactReadingOrderLayout([...widgetInputs, ...cardInputs], colNum, props.gridScale);
  }

  // Sort combined items by reading order (y, then x) before layout generation
  const combined = [...widgetInputs, ...cardInputs].sort((a, b) => {
    const ay = a.y ?? Number.MAX_SAFE_INTEGER;
    const by = b.y ?? Number.MAX_SAFE_INTEGER;
    if (ay !== by) return ay - by;
    const ax = a.x ?? Number.MAX_SAFE_INTEGER;
    const bx = b.x ?? Number.MAX_SAFE_INTEGER;
    return ax - bx;
  });

  const layoutInputs = combined.map(item =>
    forceReflow || (repackCards && item.kind === "card")
      ? { ...item, x: undefined, y: undefined }
      : item,
  );
  return generateSectionLayout(layoutInputs, colNum, props.gridScale);
};

// Resizing the viewport or opening the editor may
// change this projection, but only an explicit user action writes coordinates.
const layoutData = computed(() => buildLayoutFromProps());

const persistSectionLayout = (items: CanvasGridItem[]) => {
  const key = props.deviceKey;
  const group = store.groups.find(g => g.id === props.sectionId);
  for (const item of items) {
    const { x, y, w, h } = item;
    const widget = item.kind === "widget" ? store.widgets.find(w => w.id === item.entityId) : undefined;
    const entity = item.kind === "widget" ? widget : group?.items.find(c => c.id === item.entityId);
    if (!entity) continue;
    const pos = { x, y, w, h };
    entity.layouts = { ...entity.layouts, [key]: pos };
    if (key === "desktop") {
      Object.assign(entity, pos);
      if (widget) Object.assign(widget, { colSpan: w, rowSpan: h });
    }
  }
  store.markDirty();
};

const reflow = () => {
  persistSectionLayout(buildLayoutFromProps(true));
  showReflow.value = false;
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
  if (dx * dx + dy * dy > 36) suppressNextHandleClick.value = true;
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
  persistSectionLayout(resolved);
  resizeAnchorRect.value = null;
  emit("close-resize");
};

const onGridItemPointerDown = (e: PointerEvent, item: CanvasGridItem) => {
  if (!props.isEditMode || props.activeResizeKey) return;
  if (e.button !== 0 && e.pointerType === "mouse") return;
  const target = e.target as HTMLElement | null;
  if (target?.closest?.("button, input, select, textarea, [data-size-selector-popover]")) return;
  emit("item-drag-pointerdown", e, item);
};

// Native scrolling wins until a long press has actually lifted this item.
const onSurfaceMove = (event: TouchEvent) => {
  if (props.draggedItemKey && event.cancelable) event.preventDefault();
};

const isEmpireCloudWidget = (type: string) =>
  ["bookmarks", "countdown", "rss", "todo", "calendar", "hot"].includes(type);

const isMultiWidgetType = (type: string) => isMultiOpenWidgetType(type);

const editingAliasWidgetId = ref<string | null>(null);
const editingAliasDraft = ref("");
const aliasInputRef = ref<HTMLInputElement | HTMLInputElement[] | null>(null);

const getMultiWidgetBadge = (widget: WidgetConfig) => getWidgetShortBadge(widget, store.widgets);

const startAliasEdit = (widget: WidgetConfig) => {
  editingAliasWidgetId.value = widget.id;
  editingAliasDraft.value = typeof widget.alias === "string" ? widget.alias : "";
  nextTick(() => {
    const raw = aliasInputRef.value;
    const el = Array.isArray(raw) ? raw[0] : raw;
    if (el) {
      el.focus();
      el.select();
    }
  });
};

const commitAliasEdit = (widget: WidgetConfig) => {
  if (editingAliasWidgetId.value !== widget.id) return;
  const trimmed = editingAliasDraft.value.trim();
  const nextAlias = trimmed || undefined;
  editingAliasWidgetId.value = null;
  const target = store.widgets.find((w) => w.id === widget.id);
  if (!target || target.alias === nextAlias) return;
  target.alias = nextAlias;
  store.markDirty();
};

const cancelAliasEdit = () => {
  editingAliasWidgetId.value = null;
};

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

watch(() => props.isEditMode, editing => {
  if (!editing) {
    showTools.value = false;
    cancelSliderNumberEdit();
    showReflow.value = false;
    preview.value = {};
  }
});

onMounted(() => {
  const syncOuterWidth = () => {
    const w = outerGridMeasureRef.value?.clientWidth || 0;
    if (w > 0) {
      outerGridWidth.value = w;
    }
  };
  syncOuterWidth();
  if (typeof ResizeObserver !== "undefined" && outerGridMeasureRef.value) {
    outerGridResizeObserver = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width ?? outerGridMeasureRef.value?.clientWidth ?? 0;
      if (w > 0) {
        outerGridWidth.value = w;
      }
    });
    outerGridResizeObserver.observe(outerGridMeasureRef.value);
  }
});

onUnmounted(() => outerGridResizeObserver?.disconnect());

defineExpose({
  sectionId: props.sectionId, layoutData, persistSectionLayout, gridWrapperRef,
  effectiveColNum, effectiveMargin, rowPitch, isCollapsed, minCardCols,
});
</script>

<template>
  <section
    :data-canvas-section-id="sectionId"
    :id="isFreeCanvas ? 'canvas-free-section' : 'group-' + sectionId"
    class="group-container relative rounded-2xl transition-colors duration-200"
    :data-handheld="isHandheld || undefined"
    :class="[
      isDropTarget
        ? 'ring-2 ring-blue-400 bg-blue-500/15 shadow-[0_0_24px_rgba(59,130,246,0.28)]'
        : isEditMode
          ? 'bg-white/[0.04] outline outline-dashed outline-white/20'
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
      :class="{ 'opacity-0 hover:opacity-100': group.autoHideTitle && !isEditMode && !isHandheld }"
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
        :title="group.title"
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

      <button
        v-if="isEditMode && isHandheld"
        type="button"
        class="rounded-full px-3 text-sm text-white bg-white/15"
        :aria-expanded="showTools"
        @click="showTools = !showTools"
      >{{ showTools ? "收起" : "布局" }}</button>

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
          v-if="store.isLogged && isEditMode && (!isHandheld || showTools)"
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
        v-if="isEditMode && (!isHandheld || showTools)"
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

      <div v-if="showReflow && isEditMode && (!isHandheld || showTools)" class="reflow-actions flex gap-3 text-xs text-white rounded-xl bg-slate-900/70 px-3 py-2">
        <button type="button" @click="showReflow = false">保持原位</button>
        <button type="button" class="text-blue-200" @click="reflow">重新排布</button>
      </div>
      <div
        v-if="isEditMode && (!isHandheld || showTools)"
        data-group-sliders
        :class="{ 'with-length': horizontal && !isMobilePureCardGroup, 'mobile-group-tools': isMobilePureCardGroup }"
        @pointerdown.stop
        @mousedown.stop
        @touchstart.stop
        @click.stop
        class="group-tools ml-auto flex items-center gap-3 px-3 py-1.5 rounded-xl bg-black/25 backdrop-blur-md border border-white/15 text-xs text-white/90 shadow-sm"
      >
        <!-- Mobile-exclusive intuitive controls: Layout direction -> Mobile columns -->
        <template v-if="isMobilePureCardGroup">
          <div class="flex items-center justify-between gap-2 min-w-0">
            <span class="text-[11px] text-white/80 whitespace-nowrap select-none">布局方向</span>
            <div class="flex gap-1 bg-white/10 p-0.5 rounded-lg" role="group" aria-label="布局方向">
              <button
                type="button"
                data-testid="mobile-layout-vertical"
                :aria-pressed="!horizontal"
                @click="setMobileLayoutMode('vertical')"
                class="px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors"
                :class="!horizontal ? 'bg-blue-500 text-white' : 'text-white/75 hover:text-white'"
              >垂直</button>
              <button
                type="button"
                data-testid="mobile-layout-horizontal"
                :aria-pressed="horizontal"
                @click="setMobileLayoutMode('horizontal')"
                class="px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors"
                :class="horizontal ? 'bg-blue-500 text-white' : 'text-white/75 hover:text-white'"
              >水平</button>
            </div>
          </div>
          <div class="flex items-center justify-between gap-2 min-w-0">
            <span class="text-[11px] text-white/80 whitespace-nowrap select-none">移动端分栏</span>
            <div class="flex gap-1 bg-white/10 p-0.5 rounded-lg flex-wrap" role="group" aria-label="移动端分栏">
              <button
                v-for="opt in mobileColumnOptions"
                :key="opt.value"
                type="button"
                :data-testid="`mobile-cols-${opt.value}`"
                :aria-pressed="activeMobileColumnSetting === opt.value"
                @click="setMobileColumns(opt.value)"
                class="px-2 py-1 rounded-md text-[11px] font-medium transition-colors"
                :class="activeMobileColumnSetting === opt.value ? 'bg-blue-500 text-white' : 'text-white/75 hover:text-white'"
              >{{ opt.label }}</button>
            </div>
          </div>
        </template>
        <div
          v-for="slider in groupSliderConfigs"
          :key="slider.field"
          class="flex items-center gap-1.5 min-w-0"
        >
          <select
            v-if="!isMobilePureCardGroup && slider.field === gapField"
            aria-label="间距调节方式"
            :value="gapField"
            title="卡片间距同时调整横纵间隔，宽距和行高分别调整列间距和行间距"
            class="gap-select shrink-0 bg-transparent text-[11px] text-white/90 cursor-pointer"
            @change="selectGap"
          >
            <option v-for="(label, field) in gapLabels" :key="field" :value="field">{{ label }}</option>
          </select>
          <span v-else class="text-[11px] text-white/80 whitespace-nowrap select-none">{{ slider.label }}</span>
          <input
            type="range"
            :aria-label="slider.label"
            :min="slider.min"
            :max="slider.max"
            :step="slider.step"
            :value="slider.value"
            :data-testid="`group-slider-${slider.field}`"
            @input="(e) => onGroupSliderInput(slider.field, e)"
            @change="onGroupSliderCommit(slider.field)"
            class="w-24 min-w-0 h-1.5 bg-white/25 rounded-lg appearance-none cursor-pointer accent-blue-400"
          />
          <input
            v-if="editingSliderField === slider.field"
            ref="sliderNumberInputRef"
            v-model="editingSliderDraft"
            type="number"
            :aria-label="slider.label + '像素值'"
            :min="slider.min"
            :max="slider.inputMax ?? slider.max"
            :data-testid="`group-slider-input-${slider.field}`"
            @keydown.enter.prevent="commitSliderNumberEdit(slider.field, slider.min, slider.inputMax ?? slider.max)"
            @keydown.escape.prevent="cancelSliderNumberEdit"
            @blur="commitSliderNumberEdit(slider.field, slider.min, slider.inputMax ?? slider.max)"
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
              'shrink-0 text-[11px] font-mono text-blue-200 hover:text-white hover:bg-white/15 px-1 py-0.5 rounded text-center transition-colors cursor-text',
            ]"
          >
            {{ slider.value }}px
          </button>
          <button
            v-if="slider.field === 'cardLength'"
            type="button"
            title="根据卡片大小自动计算长度"
            aria-label="自动调整卡片长度"
            :aria-pressed="customCardLength == null"
            class="shrink-0 rounded px-1.5 py-0.5 text-[11px] bg-white/10 hover:bg-white/20 aria-pressed:bg-blue-500 aria-pressed:text-white"
            @click.stop="resetCardLength"
          >自动</button>
        </div>
      </div>
    </div>

    <!-- Free Canvas Header (Edit Mode only) -->
    <div v-else-if="isFreeCanvas && isEditMode" class="flex items-center justify-between mb-2 px-1">
      <div class="flex items-center gap-2 text-xs font-semibold text-white/80">
        <span class="px-2 py-0.5 rounded-full bg-white/15 border border-white/15">自由画布</span>
        <span v-if="isHandheld" class="text-white/90">轻点编辑 · 长按移动</span>
        <span v-else class="text-white/55 hidden sm:inline">卡片与组件可在此混排，也可直接拖入下方任意分组</span>
      </div>
      <button
        v-if="store.isLogged && !isHandheld"
        type="button"
        @click.stop="emit('open-add', FREE_CANVAS_GROUP_ID)"
        class="px-3 py-1 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs font-bold border border-white/15 transition-colors flex items-center gap-1"
      >
        <span>➕</span> 添加到此画布
      </button>
    </div>

    <!-- Section Grid Canvas -->
    <div v-show="!isCollapsed" ref="outerGridMeasureRef" class="section-body min-w-0 w-full overflow-x-auto">
      <div
        ref="gridWrapperRef"
        :data-canvas-grid-el="sectionId"
        :class="[isEditMode ? 'canvas-section--editing pb-12' : 'canvas-section--readonly', { 'mx-auto': horizontal && isHandheld }]"
        class="relative transition-[min-height] duration-150"
        :style="{
          width: gridLayoutWidth != null ? gridLayoutWidth + 'px' : undefined,
          minHeight: minHeightPx && (isEditMode || layoutData.length > 0) ? minHeightPx + 'px' : undefined,
        }"
      >
      <!-- Subtle edit-mode column guides so blank cells are easy to target -->
      <div
        v-if="isEditMode && effectiveSubCols >= 1 && !trailingGapX && (isMobilePureCardGroup || !horizontal || targetCardLength > 0)"
        class="pointer-events-none absolute inset-0 grid opacity-35"
        :style="{
          gridTemplateColumns: `repeat(${Math.max(1, Math.floor(effectiveSubCols))}, minmax(0, 1fr))`,
          columnGap: effectiveMargin[0] + 'px',
          rowGap: effectiveMargin[1] + 'px',
          padding: isMobilePureCardGroup ? `${Math.min(effectiveMargin[1], 8)}px 0` : `${effectiveMargin[1]}px ${effectiveMargin[0]}px`,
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

      <div
        v-if="layoutData.length > 0"
        :key="isMobilePureCardGroup ? `mobile-${mobileCardColumns}-${horizontal ? 'h' : 'v'}` : deviceKey"
        class="vgl-layout text-white select-none"
        :data-mobile-columns="isMobilePureCardGroup ? mobileCardColumns : undefined"
        :style="{
          gridTemplateColumns: 'repeat(' + effectiveSubCols + ', minmax(0, 1fr))',
          ...gridStyle,
        }"
      >
        <div
          v-for="item in layoutData"
          :key="item.i"
          :style="
            isMobilePureCardGroup
              ? undefined
              : {
                  gridColumnStart: 1 + scaleGridValue(item.x),
                  gridRowStart: 1 + scaleGridValue(item.y),
                  gridColumnEnd: 'span ' + scaleGridValue(item.w),
                  gridRowEnd: 'span ' + scaleGridValue(item.h),
                  marginRight: trailingGapX + 'px',
                  marginBottom: trailingGapY + 'px',
                  overflow: horizontal && item.kind === 'card' && (targetCardLength < 72 || effectiveCardSize < 40) ? 'clip' : undefined,
                  visibility: horizontal && item.kind === 'card' && (!targetCardLength || !effectiveCardSize) ? 'hidden' : undefined,
                }
          "
          :data-grid-key="item.i"
          @dragstart="isEditMode && !($event.target as HTMLElement).closest('[draggable=true]') && $event.preventDefault()"
          @pointerdown="(e: PointerEvent) => onGridItemPointerDown(e, item)"
          class="vgl-item transition-opacity"
          :class="[
            isEditMode
              ? 'ring-2 ring-blue-400/50 rounded-2xl cursor-move hover:ring-blue-500'
              : '',
            item.kind === 'widget' && item.widget?.hideOnMobile ? 'hidden md:block' : '',
            activeResizeKey === item.i ? '!z-[1000]' : '',
            draggedItemKey === item.i ? 'opacity-60' : '',
            item.kind === 'widget' && highlightedWidgetId === item.entityId
              ? 'widget-locate-highlight rounded-2xl'
              : '',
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
            :is-free-canvas="isFreeCanvas"
            :compact="!isMobilePureCardGroup && item.h * gridScale * rowPitch - effectiveMargin[1] < 80"
            :mobile-card-mode="isMobilePureCardGroup ? (horizontal ? 'horizontal' : 'vertical') : undefined"
            :mobile-scale="isMobilePureCardGroup && horizontal ? mobileHorizScale : undefined"
            :icon-size-override="isMobilePureCardGroup ? mobileEffectiveIconSize : undefined"
            :group="preview.iconSize != null && group ? { ...group, iconSize: preview.iconSize } : group"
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

          <button
            v-if="isEditMode && isHandheld"
            type="button"
            data-touch-surface
            :aria-label="item.card ? '编辑 ' + item.card.title : '编辑组件'"
            class="absolute inset-0 z-[79] rounded-2xl select-none cursor-grab"
            @contextmenu.prevent
            @touchmove="onSurfaceMove"
            @pointerdown.stop="(e) => { onHandlePointerDown(e); emit('item-drag-pointerdown', e, item); }"
            @pointermove="onHandlePointerMove"
            @pointerup="onHandlePointerUp"
            @pointercancel="onHandlePointerUp"
            @click.stop="(e) => onHandleClick(item, e)"
          />

          <!-- Public / Private toggle badge in Edit Mode -->
          <button
            v-if="isEditMode && !isHandheld"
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
            v-if="isEditMode && !isHandheld"
            type="button"
            @pointerdown.stop
            @mousedown.stop
            @click.stop="onRemoveItemClick(item)"
            class="canvas-remove absolute top-1 right-1 w-6 h-6 bg-red-500 text-white rounded-full flex items-center justify-center shadow-lg z-[80] hover:bg-red-600 transition-all text-xs cursor-pointer"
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

          <!-- Multi-open widget instance alias badge (Edit Mode only) -->
          <template v-if="isEditMode && item.kind === 'widget' && item.widget && isMultiWidgetType(item.widget.type)">
            <div
              v-if="editingAliasWidgetId === item.widget.id"
              data-widget-alias-editor
              @pointerdown.stop
              @mousedown.stop
              @touchstart.stop
              @click.stop
              class="absolute bottom-1.5 left-1.5 z-[85] flex items-center"
            >
              <input
                ref="aliasInputRef"
                v-model="editingAliasDraft"
                type="text"
                maxlength="32"
                placeholder="输入实例标记"
                @keydown.enter.prevent="commitAliasEdit(item.widget)"
                @keydown.escape.prevent="cancelAliasEdit"
                @blur="commitAliasEdit(item.widget)"
                class="w-28 px-2 py-0.5 rounded-md bg-slate-900/90 text-white text-[11px] font-medium border border-blue-400 outline-none shadow-lg"
              />
            </div>
            <button
              v-else
              type="button"
              data-widget-alias-badge
              @pointerdown.stop
              @mousedown.stop
              @touchstart.stop
              @click.stop="!isHandheld && startAliasEdit(item.widget)"
              class="absolute bottom-1.5 left-1.5 z-[80] max-w-[calc(100%-3.5rem)] truncate px-2 py-0.5 rounded-md bg-indigo-600/90 hover:bg-indigo-500 text-white text-[11px] font-semibold border border-white/25 shadow-md backdrop-blur-sm transition-colors select-none"
              :class="isHandheld ? 'pointer-events-none' : 'cursor-pointer'"
              :title="isHandheld ? getMultiWidgetBadge(item.widget) : `${getMultiWidgetBadge(item.widget)}（点击修改实例标记）`"
            >
              {{ getMultiWidgetBadge(item.widget) }}
            </button>
          </template>

          <!-- Resize / Handheld Drag Handle (rendered after content with z-[80]) -->
          <button
            v-if="isEditMode && !(isMobilePureCardGroup && item.kind === 'card')"
            type="button"
            @pointerdown.stop="(e) => { onHandlePointerDown(e); if (isHandheld && !activeResizeKey) emit('item-drag-pointerdown', e, item); }"
            @mousedown.stop
            @click.stop="(e) => onHandleClick(item, e)"
            @pointermove="onHandlePointerMove"
            @pointerup="onHandlePointerUp"
            @pointercancel="onHandlePointerUp"
            class="widget-drag-handle absolute bottom-1 right-1 w-7 h-7 bg-blue-500 text-white rounded-lg flex items-center justify-center shadow-lg z-[80] hover:bg-blue-600 transition-all touch-none cursor-pointer"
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

          <TouchItemEditor
            v-if="isHandheld && isEditMode && activeResizeKey === item.i"
            :item="item"
            :min-cols="getItemMinSize(item).minCols"
            :min-rows="getItemMinSize(item).minRows"
            :max-cols="Math.min(4, effectiveColNum)"
            :is-public="isGridItemPublic(item)"
            :remove-label="item.card ? '删除卡片' : item.widget && isMultiWidgetType(item.widget.type) ? '删除组件' : '移除组件'"
            @close="emit('close-resize')"
            @select="handleSizeSelect(item, $event)"
            @toggle-public="onToggleItemPublic(item)"
            @edit="emit('close-resize'); item.card && emit('edit-card', item.card, sectionId)"
            @remove="emit('close-resize'); onRemoveItemClick(item)"
          />
          <SizeSelector
            v-else-if="isEditMode && activeResizeKey === item.i"
            :current-col="item.w || 1"
            :current-row="item.h || 1"
            :min-cols="getItemMinSize(item).minCols"
            :min-rows="getItemMinSize(item).minRows"
            :max-cols="deviceKey === 'mobile' ? 1 : Math.min(4, effectiveColNum)"
            :max-rows="4"
            :anchor-rect="resizeAnchorRect"
            @select="(size: { colSpan: number; rowSpan: number }) => handleSizeSelect(item, size)"
          />
        </div>
      </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.group-header { container-type: inline-size; }
.group-header:has(.group-tools) h2 {
  max-width: clamp(6rem, 13%, 16rem);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.group-tools {
  flex: 1 1 460px;
  min-width: 0;
  max-width: max-content;
}
.group-tools.with-length { flex-basis: 650px; }
.group-tools.mobile-group-tools {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  flex: 1 1 100%;
  max-width: 100%;
  gap: 8px;
  padding: 10px 12px;
}
.group-tools.mobile-group-tools input[type=range] {
  flex: 1;
  min-width: 0;
}
[data-handheld] .group-tools.mobile-group-tools button {
  min-width: 0;
  min-height: 32px;
  height: 32px;
  padding-inline: 8px;
  font-size: 12px;
}
[data-handheld] .group-tools.mobile-group-tools > div {
  gap: 8px;
}
.gap-select { color-scheme: dark; border-radius: 4px; }
.gap-select:hover { background: rgb(255 255 255 / .1); }
.gap-select option { color: white; background: #1e293b; }
[data-handheld] .gap-select { min-height: 40px; font-size: 13px; }
.group-tools input[type=range] { min-width: 50px; }
.group-tools input[type=number] { flex-shrink: 0; }
.reflow-actions { white-space: nowrap; }
@container (max-width: 1350px) {
  .reflow-actions { order: 1; margin-left: auto; }
}
@container (max-width: 1250px) {
  .group-tools { gap: 8px; padding-inline: 8px; }
  .group-tools > div { gap: 4px; }
}
@container (max-width: 1050px) {
  .group-tools.with-length {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    max-width: 35rem;
    flex-basis: min(100%, 25rem);
    gap: 4px 12px;
  }
  .group-tools.with-length input[type=range] { flex: 1; min-width: 0; }
}
@container (max-width: 750px) {
  .group-tools, .group-tools.with-length { flex-basis: 100%; max-width: 100%; }
  .group-tools input[type=range] { flex: 1; min-width: 0; }
}
@container (max-width: 480px) {
  .group-tools, .group-tools.with-length { display: grid; grid-template-columns: minmax(0, 1fr); }
}
[data-handheld] .group-header { gap: 6px; }
[data-handheld] .group-header h2 { font-size: 1rem; min-width: 0; overflow-wrap: anywhere; }
[data-handheld] .group-header button, [data-handheld] .group-handle {
  min-width: 38px;
  min-height: 40px;
}
[data-handheld] .group-handle { touch-action: none; display: grid; place-content: center; }
[data-handheld] [data-group-sliders] input[type=range] {
  appearance: auto;
  height: 40px;
}
[data-handheld] .group-tools button { width: auto; font-size: 13px; }
[data-handheld] .group-tools input[type=number] { min-height: 40px; font-size: 16px; }
[data-handheld] [data-touch-surface], [data-handheld] .widget-drag-handle { -webkit-touch-callout: none; }
[data-handheld] .widget-drag-handle {
  width: 42px;
  height: 42px;
  bottom: 0;
  right: 0;
  border: 5px solid transparent;
  background-clip: padding-box;
  border-radius: 16px;
  box-shadow: none;
  opacity: 1;
}
.widget-locate-highlight {
  animation: flatnas-widget-locate-pulse 0.8s ease-in-out 3;
  z-index: 45;
}
@keyframes flatnas-widget-locate-pulse {
  0%, 100% {
    box-shadow: 0 0 0 0 rgba(99, 102, 241, 0), 0 0 0 2px rgba(99, 102, 241, 0.9);
  }
  50% {
    box-shadow: 0 0 0 8px rgba(99, 102, 241, 0.35), 0 0 24px 4px rgba(59, 130, 246, 0.65);
  }
}
</style>
