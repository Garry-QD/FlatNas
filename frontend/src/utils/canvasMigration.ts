import type { NavGroup, NavItem, WidgetConfig } from "@/types";
import { FREE_CANVAS_GROUP_ID } from "@/utils/gridLayout";

/**
 * Migrate legacy `div-card` widgets into first-class NavItem cards inside the Free Canvas group (`__canvas__`).
 * Returns whether any migration occurred.
 */
export function migrateDivCardsToCanvas(
  widgets: WidgetConfig[],
  groups: NavGroup[],
): boolean {
  const divCards = widgets.filter((w) => w.type === "div-card");
  if (divCards.length === 0) return false;

  let canvasGroup = groups.find((g) => g.id === FREE_CANVAS_GROUP_ID || g.isFreeCanvas);
  if (!canvasGroup) {
    canvasGroup = {
      id: FREE_CANVAS_GROUP_ID,
      title: "自由画布",
      items: [],
      isPublic: true,
      isFreeCanvas: true,
    };
    groups.unshift(canvasGroup);
  } else {
    canvasGroup.id = FREE_CANVAS_GROUP_ID;
    canvasGroup.isFreeCanvas = true;
    if (!Array.isArray(canvasGroup.items)) canvasGroup.items = [];
  }

  const existingIds = new Set(canvasGroup.items.map((item) => item.id));

  for (const w of divCards) {
    const data = (w.data && typeof w.data === "object" ? w.data : {}) as Record<string, unknown>;
    if (!existingIds.has(w.id)) {
      const migratedItem: NavItem = {
        id: w.id,
        title: typeof data.title === "string" && data.title ? data.title : "快捷卡片",
        url: typeof data.url === "string" ? data.url : "",
        lanUrl: typeof data.lanUrl === "string" ? data.lanUrl : undefined,
        backupUrls: Array.isArray(data.backupUrls) ? data.backupUrls : undefined,
        backupLanUrls: Array.isArray(data.backupLanUrls) ? data.backupLanUrls : undefined,
        icon: typeof data.icon === "string" ? data.icon : "",
        description1: typeof data.description1 === "string" ? data.description1 : undefined,
        description2: typeof data.description2 === "string" ? data.description2 : undefined,
        description3: typeof data.description3 === "string" ? data.description3 : undefined,
        color: typeof data.color === "string" ? data.color : undefined,
        titleColor: typeof data.titleColor === "string" ? data.titleColor : undefined,
        isPublic: w.isPublic ?? true,
        backgroundImage: typeof data.backgroundImage === "string" ? data.backgroundImage : undefined,
        backgroundBlur: typeof data.backgroundBlur === "number" ? data.backgroundBlur : undefined,
        backgroundMask: typeof data.backgroundMask === "number" ? data.backgroundMask : undefined,
        iconSize: typeof data.iconSize === "number" ? data.iconSize : undefined,
        containerId: typeof data.containerId === "string" ? data.containerId : undefined,
        containerName: typeof data.containerName === "string" ? data.containerName : undefined,
        allowRestart: typeof data.allowRestart === "boolean" ? data.allowRestart : undefined,
        allowStop: typeof data.allowStop === "boolean" ? data.allowStop : undefined,
        x: w.x,
        y: w.y,
        w: w.w ?? w.colSpan ?? 0.5,
        h: w.h ?? w.rowSpan ?? 1,
        layouts: w.layouts ? JSON.parse(JSON.stringify(w.layouts)) : undefined,
      };
      canvasGroup.items.push(migratedItem);
      existingIds.add(w.id);
    }
  }

  for (let i = widgets.length - 1; i >= 0; i--) {
    if (widgets[i]?.type === "div-card") {
      widgets.splice(i, 1);
    }
  }

  return true;
}

/**
 * Ensure the Free Canvas group exists in `groups` when needed (e.g., dropping or adding a card into Free Canvas).
 */
export function ensureFreeCanvasGroup(groups: NavGroup[]): NavGroup {
  let canvasGroup = groups.find((g) => g.id === FREE_CANVAS_GROUP_ID || g.isFreeCanvas);
  if (!canvasGroup) {
    canvasGroup = {
      id: FREE_CANVAS_GROUP_ID,
      title: "自由画布",
      items: [],
      isPublic: true,
      isFreeCanvas: true,
    };
    groups.unshift(canvasGroup);
  }
  return canvasGroup;
}

export function isFreeCanvasGroup(group: Pick<NavGroup, "id" | "isFreeCanvas">): boolean {
  return group.id === FREE_CANVAS_GROUP_ID || !!group.isFreeCanvas;
}
