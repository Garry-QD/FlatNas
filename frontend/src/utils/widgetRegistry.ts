import type { AppConfig, NavGroup, NavItem, WidgetConfig } from "@/types";
import {
  FREE_CANVAS_GROUP_ID,
  generateSectionLayout,
  getCardGridKey,
  getDefaultCardGridSize,
  getWidgetGridKey,
} from "@/utils/gridLayout";

export interface WidgetCatalogItem {
  type: string;
  name: string;
  desc: string;
  icon: string;
  multi?: boolean;
  defaultW: number;
  defaultH: number;
  defaultData?: Record<string, unknown>;
}

export function formatLocalDateTimeInput(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export const WIDGET_CATALOG: WidgetCatalogItem[] = [
  { type: "clock", name: "时钟", desc: "数字时钟与日期显示", icon: "🕒", defaultW: 1, defaultH: 1 },
  { type: "weather", name: "天气", desc: "实时天气与预报", icon: "🌤️", defaultW: 1, defaultH: 1 },
  { type: "clockweather", name: "时钟天气", desc: "时钟与天气二合一", icon: "⛅", defaultW: 1, defaultH: 1 },
  { type: "calendar", name: "日历", desc: "公历/农历与日程月历", icon: "📅", defaultW: 1, defaultH: 1 },
  { type: "memo", name: "备忘录", desc: "富文本随手记", icon: "📝", defaultW: 1, defaultH: 1 },
  { type: "todo", name: "待办清单", desc: "轻量任务打卡列表", icon: "✅", defaultW: 1, defaultH: 1 },
  { type: "bookmarks", name: "书签夹", desc: "分类书签导入与整理", icon: "🔖", defaultW: 1, defaultH: 2 },
  { type: "hot", name: "今日热榜", desc: "各大平台热搜聚合", icon: "🔥", defaultW: 1, defaultH: 1 },
  { type: "rss", name: "RSS 订阅", desc: "新闻源聚合阅读", icon: "📰", defaultW: 2, defaultH: 2 },
  { type: "ip", name: "IP 探针", desc: "内外网 IP 与延迟测试", icon: "🌐", defaultW: 1, defaultH: 1 },
  { type: "calculator", name: "计算器", desc: "桌面快捷计算器", icon: "🧮", defaultW: 1, defaultH: 1 },
  { type: "docker", name: "Docker 管理", desc: "容器状态与快捷操作（最小 1×2）", icon: "🐳", defaultW: 1, defaultH: 2 },
  {
    type: "system-status",
    name: "系统状态",
    desc: "CPU/内存/磁盘监控",
    icon: "📊",
    defaultW: 1,
    defaultH: 1,
    defaultData: { useMock: false },
  },
  { type: "file-transfer", name: "文件互传", desc: "局域网剪贴板与文件快传", icon: "📤", defaultW: 2, defaultH: 2 },
  {
    type: "music",
    name: "道理鱼音乐",
    desc: "道理鱼 / Navidrome 在线音乐",
    icon: "🎵",
    multi: false,
    defaultW: 2,
    defaultH: 2,
    defaultData: { title: "音乐", apiUrl: "", username: "", password: "" },
  },
  {
    type: "iframe",
    name: "内嵌网页",
    desc: "嵌入任意监控/WebUI 页面",
    icon: "🖼️",
    multi: true,
    defaultW: 2,
    defaultH: 2,
    defaultData: { title: "内嵌网页", url: "" },
  },
  {
    type: "countdown",
    name: "倒计时",
    desc: "纪念日或截止日倒数",
    icon: "⏳",
    multi: true,
    defaultW: 1,
    defaultH: 1,
    defaultData: { title: "倒计时", targetDate: "", style: "card" },
  },
  {
    type: "countup",
    name: "正计时",
    desc: "累计天数记录卡片",
    icon: "⏱️",
    multi: true,
    defaultW: 1,
    defaultH: 1,
    defaultData: {
      title: "正计时",
      startTime: "",
      style: "card",
      displayFormat: "d-hms",
      isRunning: false,
      totalPauseDuration: 0,
      pauseStartTime: null,
    },
  },
  {
    type: "amap-weather",
    name: "高德天气",
    desc: "指定城市高德天气卡片",
    icon: "🗺️",
    multi: true,
    defaultW: 1,
    defaultH: 1,
    defaultData: { city: "110101", apiKey: "" },
  },
  {
    type: "custom-css",
    name: "自定义 HTML/CSS",
    desc: "自由编写 HTML 与样式块",
    icon: "🎨",
    multi: true,
    defaultW: 1,
    defaultH: 1,
    defaultData: {
      title: "自定义组件",
      html: '<div class="my-custom-component"><h3>自定义块</h3><p>右键或设置编辑</p></div>',
      css: ".my-custom-component { padding: 12px; border-radius: 12px; background: rgba(255,255,255,0.14); height: 100%; display: flex; flex-direction: column; justify-content: center; text-align: center; }",
    },
  },
];

// Built-in non-catalog system/layout widgets recognized by management views
const SYSTEM_BUILTIN_WIDGET_TYPES = ["search", "quote", "sidebar", "player", "status-monitor"] as const;
const DEDICATED_WIDGET_TYPES = ["docker"] as const;

export const MULTI_OPEN_WIDGET_TYPES: string[] = WIDGET_CATALOG.filter((item) => item.multi === true).map(
  (item) => item.type,
);

const MULTI_OPEN_TYPE_SET = new Set(MULTI_OPEN_WIDGET_TYPES);
const DEDICATED_TYPE_SET = new Set<string>(DEDICATED_WIDGET_TYPES);

export const KNOWN_WIDGET_TYPES: string[] = Array.from(
  new Set([...WIDGET_CATALOG.map((item) => item.type), ...SYSTEM_BUILTIN_WIDGET_TYPES]),
);

const KNOWN_TYPE_SET = new Set(KNOWN_WIDGET_TYPES);

export const GRID_WIDGET_TYPE_SET = new Set<string>([
  ...WIDGET_CATALOG.map((item) => item.type),
  "div-card",
]);

export function getWidgetCatalogItem(type: string): WidgetCatalogItem | undefined {
  return WIDGET_CATALOG.find((item) => item.type === type);
}

export function getWidgetDefaultSize(type: string): { w: number; h: number } {
  const item = getWidgetCatalogItem(type);
  return {
    w: item?.defaultW || 1,
    h: item?.defaultH || 1,
  };
}

export function isMultiOpenWidgetType(type: string): boolean {
  return MULTI_OPEN_TYPE_SET.has(type);
}

export function isSingleOpenWidgetType(type: string): boolean {
  return !MULTI_OPEN_TYPE_SET.has(type) && !DEDICATED_TYPE_SET.has(type);
}

export function isUnknownWidgetType(type: string): boolean {
  return !KNOWN_TYPE_SET.has(type);
}

/**
 * Returns 1-based instance order (#1, #2, ...) among widgets sharing the same type.
 */
export function getMultiOpenInstanceIndex(
  widget: Pick<WidgetConfig, "id" | "type">,
  allWidgets: WidgetConfig[],
): number {
  const peers = allWidgets.filter((item) => item.type === widget.type);
  const idx = peers.findIndex((item) => item.id === widget.id);
  return idx >= 0 ? idx + 1 : 1;
}

/**
 * Short human-friendly badge label for a multi-open widget instance.
 * Uses user-defined alias if present, otherwise falls back to "#1", "#2", ...
 */
export function getWidgetShortBadge(
  widget: WidgetConfig,
  allWidgets: WidgetConfig[],
): string {
  const alias = typeof widget.alias === "string" ? widget.alias.trim() : "";
  if (alias) return alias;
  return `#${getMultiOpenInstanceIndex(widget, allWidgets)}`;
}

/**
 * Extracts a concise summary from widget data to help identify unnamed instances.
 */
export function getWidgetFallbackSummary(widget: WidgetConfig): string {
  const data = (widget.data || {}) as Record<string, unknown>;
  if (widget.type === "iframe") {
    const rawUrl = String(data.lanUrl || data.url || data.wanUrl || "").trim();
    if (rawUrl) {
      try {
        return new URL(rawUrl).hostname;
      } catch {
        return rawUrl.slice(0, 24);
      }
    }
  }
  if (widget.type === "amap-weather") {
    const city = String(data.city || "").trim();
    if (city) return city;
  }
  const title = typeof data.title === "string" ? data.title.trim() : "";
  if (title) return title.slice(0, 20);
  return "";
}

/**
 * Full distinguishing label used in management lists.
 */
export function getWidgetInstanceLabel(
  widget: WidgetConfig,
  allWidgets: WidgetConfig[],
): string {
  const idx = getMultiOpenInstanceIndex(widget, allWidgets);
  const alias = typeof widget.alias === "string" ? widget.alias.trim() : "";
  if (alias) return `${alias} (#${idx})`;
  const summary = getWidgetFallbackSummary(widget);
  return summary ? `#${idx} · ${summary}` : `#${idx}`;
}

export function createWidgetDefaultData(
  type: string,
  overrides?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const catalog = getWidgetCatalogItem(type);
  const base = catalog?.defaultData
    ? (JSON.parse(JSON.stringify(catalog.defaultData)) as Record<string, unknown>)
    : undefined;

  let resolved = overrides
    ? { ...(base || {}), ...(JSON.parse(JSON.stringify(overrides)) as Record<string, unknown>) }
    : base;
  if (type === "countup") {
    resolved = {
      title: "正计时",
      style: "card",
      displayFormat: "d-hms",
      isRunning: false,
      totalPauseDuration: 0,
      pauseStartTime: null,
      ...(resolved || {}),
    };
    if (typeof resolved.startTime !== "string" || !resolved.startTime.trim()) {
      resolved.startTime = formatLocalDateTimeInput();
    }
  }

  return resolved;
}

export interface CreateCanvasWidgetOptions {
  type: string;
  sectionId?: string;
  existingWidgets?: WidgetConfig[];
  existingCards?: NavItem[];
  group?: NavGroup;
  appConfig?: Partial<AppConfig>;
  colNum?: number;
  deviceKey?: "desktop" | "tablet" | "mobile";
  dataOverrides?: Record<string, unknown>;
  isPublic?: boolean;
  enable?: boolean;
  id?: string;
}

/**
 * Single factory for creating widgets from both "添加到画布" and "多开元件" paths.
 * Ensures consistent w/h/colSpan/rowSpan/groupId, default data, and non-overlapping (x, y).
 */
export function createCanvasWidgetConfig(options: CreateCanvasWidgetOptions): WidgetConfig {
  const {
    type,
    sectionId = FREE_CANVAS_GROUP_ID,
    existingWidgets = [],
    existingCards = [],
    group,
    appConfig,
    colNum = 4,
    deviceKey = "desktop",
    dataOverrides,
    isPublic = true,
    enable = true,
    id,
  } = options;

  const { w, h } = getWidgetDefaultSize(type);
  const normalizedGroupId =
    sectionId && sectionId !== FREE_CANVAS_GROUP_ID ? sectionId : undefined;
  const newId =
    id || `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  const newWidget: WidgetConfig = {
    id: newId,
    type,
    enable,
    isPublic,
    groupId: normalizedGroupId,
    w,
    h,
    colSpan: w,
    rowSpan: h,
    data: createWidgetDefaultData(type, dataOverrides),
  };

  // Compute collision-free coordinates against existing section items
  const sectionWidgets = existingWidgets.filter((item) => {
    if (!item.enable || !GRID_WIDGET_TYPE_SET.has(item.type)) return false;
    const itemSectionId = item.groupId || FREE_CANVAS_GROUP_ID;
    const targetSection = normalizedGroupId || FREE_CANVAS_GROUP_ID;
    return itemSectionId === targetSection;
  });

  const targetSection = normalizedGroupId || FREE_CANVAS_GROUP_ID;
  const safeCols = Math.max(1, colNum);
  const layoutInputs = [
    ...sectionWidgets.map((sw) => {
      const spec = sw.layouts?.[deviceKey];
      return {
        i: getWidgetGridKey(sw.id),
        kind: "widget" as const,
        entityId: sw.id,
        sectionId: targetSection,
        x: spec?.x ?? (deviceKey === "desktop" ? sw.x : undefined),
        y: spec?.y ?? (deviceKey === "desktop" ? sw.y : undefined),
        w: spec?.w ?? (deviceKey === "desktop" ? sw.w : undefined) ?? sw.colSpan ?? 1,
        h: spec?.h ?? (deviceKey === "desktop" ? sw.h : undefined) ?? sw.rowSpan ?? 1,
        widget: sw,
      };
    }),
    ...existingCards.map((card) => {
      const spec = card.layouts?.[deviceKey];
      const defaults = getDefaultCardGridSize(group, appConfig, safeCols);
      return {
        i: getCardGridKey(card.id),
        kind: "card" as const,
        entityId: card.id,
        sectionId: targetSection,
        x: spec?.x ?? (deviceKey === "desktop" ? card.x : undefined),
        y: spec?.y ?? (deviceKey === "desktop" ? card.y : undefined),
        w: spec?.w ?? (deviceKey === "desktop" ? card.w : undefined) ?? defaults.w,
        h: spec?.h ?? (deviceKey === "desktop" ? card.h : undefined) ?? defaults.h,
        card,
      };
    }),
    {
      i: getWidgetGridKey(newId),
      kind: "widget" as const,
      entityId: newId,
      sectionId: targetSection,
      x: undefined,
      y: undefined,
      w: Math.min(safeCols, w),
      h,
      widget: newWidget,
    },
  ];

  const placed = generateSectionLayout(layoutInputs, safeCols);
  const createdLayout = placed.find((item) => item.i === getWidgetGridKey(newId));
  if (createdLayout) {
    newWidget.x = createdLayout.x;
    newWidget.y = createdLayout.y;
    newWidget.layouts = {
      [deviceKey]: {
        x: createdLayout.x,
        y: createdLayout.y,
        w: newWidget.w!,
        h: newWidget.h!,
      },
    };
  }

  return newWidget;
}
