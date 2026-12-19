import type { AppConfig, NavGroup, NavItem, WidgetConfig } from "@/types";

export const FREE_CANVAS_GROUP_ID = "__canvas__";

export interface GridLayoutItem extends WidgetConfig {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CanvasGridItem {
  i: string;
  kind: "widget" | "card";
  entityId: string;
  sectionId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  widget?: WidgetConfig;
  card?: NavItem;
  group?: NavGroup;
}

const DEFAULT_SCALE = 2;

export const normalizeGridUnit = (value: number, scale = DEFAULT_SCALE) =>
  Math.round(value * scale) / scale;

export function getCardGridKey(cardId: string) {
  return `card:${cardId}`;
}

export function getWidgetGridKey(widgetId: string) {
  return `widget:${widgetId}`;
}

export const MIN_CARD_LENGTH = 0;
export const MAX_CARD_LENGTH = 640;

export function horizontalCardLength(length: number | undefined, size: number) {
  const pixels = length != null && Number.isFinite(length) ? length : Math.round(size * 2.5);
  return Math.max(MIN_CARD_LENGTH, Math.min(MAX_CARD_LENGTH, pixels));
}

/**
 * Resolve mobile card grid column count for a pure card group.
 * - Vertical mode: auto (3 cols <360px, 4 cols 360~430px, 5 cols >430px) or manual 2~5.
 * - Horizontal mode: auto (2 cols on mainstream phones) or manual 1~3.
 */
export function resolveMobileCardColumns(
  layoutMode: "vertical" | "horizontal" | string | undefined,
  viewportWidth: number,
  configuredColumns?: number,
): number {
  const isHorizontal = layoutMode === "horizontal";
  const minCols = isHorizontal ? 1 : 2;
  const maxCols = isHorizontal ? 3 : 5;
  if (
    typeof configuredColumns === "number" &&
    Number.isFinite(configuredColumns) &&
    configuredColumns > 0
  ) {
    return Math.min(maxCols, Math.max(minCols, Math.round(configuredColumns)));
  }
  if (isHorizontal) {
    return 2;
  }
  if (viewportWidth > 0 && viewportWidth < 360) return 3;
  if (viewportWidth > 430) return 5;
  return 4;
}

/**
 * Compact default gap (px) matching the resolved mobile column count.
 */
export function getAutoMobileCardGap(
  layoutMode: "vertical" | "horizontal" | string | undefined,
  cols: number,
): number {
  if (layoutMode === "horizontal") {
    return cols >= 3 ? 8 : 10;
  }
  if (cols >= 5) return 8;
  if (cols === 4) return 10;
  return 12;
}

/**
 * Default mobile card height/size (px) when user hasn't set mobileCardSize.
 */
export function getAutoMobileCardSize(
  layoutMode: "vertical" | "horizontal" | string | undefined,
  cols: number,
): number {
  if (layoutMode === "horizontal") {
    return cols === 1 ? 84 : cols === 3 ? 64 : 72;
  }
  return cols >= 5 ? 82 : cols === 4 ? 88 : cols === 3 ? 96 : 108;
}

export function getDefaultCardGridSize(
  group: NavGroup | undefined,
  appConfig: Partial<AppConfig> | undefined,
  colNum: number,
  deviceKey?: "desktop" | "tablet" | "mobile",
): { w: number; h: number } {
  const layoutMode = group?.cardLayout || appConfig?.cardLayout || "vertical";
  if (layoutMode === "horizontal" && deviceKey !== "mobile") {
    return { w: Math.min(colNum, 1), h: 1 };
  }
  return { w: Math.min(colNum, 0.5), h: 1 };
}

/**
 * Resolve collisions without vertically compacting blank spaces above items.
 * Preserves user-chosen (x, y) coordinates in empty canvas areas.
 */
export function resolveLayoutCollisions<
  T extends { i: string; x: number; y: number; w: number; h: number },
>(layout: T[], gridScale = DEFAULT_SCALE): T[] {
  const step = 1 / gridScale;
  const collides = (a: T, b: T) =>
    a.i !== b.i &&
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y;

  const canPlace = (item: T, placed: T[]) => !placed.some((p) => collides(item, p));

  const sorted = [...layout].sort((a, b) => (a.y || 0) - (b.y || 0) || (a.x || 0) - (b.x || 0));
  const placed: T[] = [];
  const resolved: T[] = [];

  for (const item of sorted) {
    let y = Math.max(0, normalizeGridUnit(item.y || 0, gridScale));
    let next = { ...item, y };
    let guard = 0;
    while (!canPlace(next, placed) && guard++ < 10000) {
      y = normalizeGridUnit(y + step, gridScale);
      next = { ...next, y };
    }
    placed.push(next);
    resolved.push(next);
  }

  const byId = new Map(resolved.map((it) => [it.i, it] as const));
  return layout.map((it) => byId.get(it.i) || it);
}

/**
 * Compact items vertically with 0.5-grid precision.
 */
export function compactVerticalLayout<
  T extends { i: string; x: number; y: number; w: number; h: number },
>(layout: T[], gridScale = DEFAULT_SCALE): T[] {
  const step = 1 / gridScale;
  const collides = (a: T, b: T) =>
    a.i !== b.i &&
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y;

  const canPlace = (item: T, placed: T[]) => !placed.some((p) => collides(item, p));

  const sorted = [...layout].sort((a, b) => (a.y || 0) - (b.y || 0) || (a.x || 0) - (b.x || 0));
  const placed: T[] = [];
  const compacted: T[] = [];

  for (const item of sorted) {
    const originalY = Math.max(0, normalizeGridUnit(item.y || 0, gridScale));
    let next = { ...item, y: originalY };

    let found = false;
    for (let y = 0; y < originalY; y = normalizeGridUnit(y + step, gridScale)) {
      const candidate = { ...next, y };
      if (canPlace(candidate, placed)) {
        next = candidate;
        found = true;
        break;
      }
    }

    if (!found) {
      let y = originalY;
      while (true) {
        const candidate = { ...next, y };
        if (canPlace(candidate, placed)) {
          next = candidate;
          break;
        }
        y = normalizeGridUnit(y + step, gridScale);
        if (y > 10000) {
          const maxBottom = placed.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
          next = { ...next, y: normalizeGridUnit(maxBottom, gridScale) };
          break;
        }
      }
    }

    placed.push(next);
    compacted.push(next);
  }

  const byId = new Map(compacted.map((it) => [it.i, it] as const));
  return layout.map((it) => byId.get(it.i) || it);
}

/**
 * Generic 0.5-step grid layout generator for mixed widgets and cards in a section.
 */
export function generateSectionLayout(
  items: Array<
    Omit<CanvasGridItem, "x" | "y" | "w" | "h"> & {
      x?: number;
      y?: number;
      w?: number;
      h?: number;
    }
  >,
  colNum: number,
  gridScale = DEFAULT_SCALE,
): CanvasGridItem[] {
  const layout: CanvasGridItem[] = [];
  const matrix: boolean[][] = [];
  const step = 1 / gridScale;
  const normalize = (value: number) => normalizeGridUnit(value, gridScale);
  const toScaled = (value: number) => Math.round(value * gridScale);

  const isOccupied = (x: number, y: number, w: number, h: number) => {
    const sx = toScaled(x);
    const sy = toScaled(y);
    const sw = Math.max(1, toScaled(w));
    const sh = Math.max(1, toScaled(h));
    for (let i = sx; i < sx + sw; i++) {
      for (let j = sy; j < sy + sh; j++) {
        if (matrix[j]?.[i]) return true;
      }
    }
    return false;
  };

  const occupy = (x: number, y: number, w: number, h: number) => {
    const sx = toScaled(x);
    const sy = toScaled(y);
    const sw = Math.max(1, toScaled(w));
    const sh = Math.max(1, toScaled(h));
    for (let i = sx; i < sx + sw; i++) {
      for (let j = sy; j < sy + sh; j++) {
        if (!matrix[j]) matrix[j] = [];
        matrix[j]![i] = true;
      }
    }
  };

  const safeColNum = Math.max(step, normalize(colNum));
  const positioned: typeof items = [];
  const unpositioned: typeof items = [];

  for (const item of items) {
    const width = Math.min(safeColNum, Math.max(step, normalize(item.w ?? 1)));
    const x = item.x !== undefined ? normalize(item.x) : undefined;
    const y = item.y !== undefined ? normalize(item.y) : undefined;
    if (x !== undefined && y !== undefined && x >= 0 && y >= 0 && x + width <= safeColNum + 1e-6) {
      positioned.push(item);
    } else {
      unpositioned.push(item);
    }
  }

  for (const item of positioned) {
    const width = Math.min(safeColNum, Math.max(step, normalize(item.w ?? 1)));
    const height = Math.max(step, normalize(item.h ?? 1));
    const x = normalize(item.x ?? 0);
    const y = normalize(item.y ?? 0);

    if (isOccupied(x, y, width, height)) {
      unpositioned.push(item);
      continue;
    }

    occupy(x, y, width, height);
    layout.push({ ...item, w: width, h: height, x, y });
  }

  for (const item of unpositioned) {
    const width = Math.min(safeColNum, Math.max(step, normalize(item.w ?? 1)));
    const height = Math.max(step, normalize(item.h ?? 1));

    let x = 0;
    let y = 0;
    let guard = 0;
    let inserted = false;
    while (guard++ < 50000) {
      if (x + width > safeColNum + 1e-6) {
        x = 0;
        y = normalize(y + step);
        continue;
      }
      if (!isOccupied(x, y, width, height)) {
        occupy(x, y, width, height);
        layout.push({ ...item, x, y, w: width, h: height });
        inserted = true;
        break;
      }
      x = normalize(x + step);
    }
    if (!inserted) {
      const maxBottom = layout.reduce((acc, placed) => Math.max(acc, placed.y + placed.h), 0);
      const fallbackY = normalize(maxBottom);
      occupy(0, fallbackY, width, height);
      layout.push({ ...item, x: 0, y: fallbackY, w: width, h: height });
    }
  }

  return layout;
}

/**
 * Pure view-layer compaction for guest/read-only mode.
 * Sorts visible items in original reading order (y, then x), clears coordinates
 * on shallow clones only, and tightly packs them to eliminate holes left by
 * hidden/private items without mutating source objects or persisting anything.
 */
export function compactReadingOrderLayout(
  items: Array<
    Omit<CanvasGridItem, "x" | "y" | "w" | "h"> & {
      x?: number;
      y?: number;
      w?: number;
      h?: number;
    }
  >,
  colNum: number,
  gridScale = DEFAULT_SCALE,
): CanvasGridItem[] {
  const ordered = [...items]
    .sort((a, b) => {
      const ay = a.y ?? Number.MAX_SAFE_INTEGER;
      const by = b.y ?? Number.MAX_SAFE_INTEGER;
      if (ay !== by) return ay - by;
      const ax = a.x ?? Number.MAX_SAFE_INTEGER;
      const bx = b.x ?? Number.MAX_SAFE_INTEGER;
      return ax - bx;
    })
    .map((item) => ({ ...item, x: undefined, y: undefined }));

  return generateSectionLayout(ordered, colNum, gridScale);
}

/**
 * Legacy helper preserved for backward compatibility.
 */
export function generateLayout(widgets: WidgetConfig[], colNum: number): GridLayoutItem[] {
  const mapped = generateSectionLayout(
    widgets.map((w) => ({
      i: w.id,
      kind: "widget",
      entityId: w.id,
      sectionId: w.groupId || FREE_CANVAS_GROUP_ID,
      x: w.x,
      y: w.y,
      w: w.w ?? w.colSpan ?? 1,
      h: w.h ?? w.rowSpan ?? 1,
      widget: w,
    })),
    colNum,
  );
  return mapped.map((item) => ({
    ...(item.widget as WidgetConfig),
    i: item.i,
    x: item.x,
    y: item.y,
    w: item.w,
    h: item.h,
  }));
}

/**
 * Convert pointer client coordinates inside a target section grid into snapped grid (x, y).
 */
export function calcGridDropCoords(
  clientX: number,
  clientY: number,
  containerRect: { left: number; top: number; width: number },
  colNum: number,
  rowHeight: number,
  margin: [number, number],
  itemW: number,
  gridScale = DEFAULT_SCALE,
): { x: number; y: number } {
  const step = 1 / gridScale;
  const safeWidth = Math.max(1, containerRect.width);
  const scaledCols = Math.max(1, Math.round(colNum * gridScale));
  const colWidth = (safeWidth - margin[0] * (scaledCols + 1)) / scaledCols;
  const unitSpanMargin = Math.max(0, gridScale - 1) * margin[1];
  const scaledRowH = Math.max(1, (rowHeight - unitSpanMargin) / gridScale);

  const relX = Math.max(0, clientX - containerRect.left);
  const relY = Math.max(0, clientY - containerRect.top);

  const rawScaledX = Math.round((relX - margin[0]) / Math.max(1, colWidth + margin[0]));
  const rawScaledY = Math.round((relY - margin[1]) / Math.max(1, scaledRowH + margin[1]));

  const maxX = Math.max(0, normalizeGridUnit(colNum - itemW, gridScale));
  const x = Math.min(maxX, Math.max(0, normalizeGridUnit(rawScaledX * step, gridScale)));
  const y = Math.max(0, normalizeGridUnit(rawScaledY * step, gridScale));
  return { x, y };
}
