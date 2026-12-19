// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import {
  WIDGET_CATALOG,
  MULTI_OPEN_WIDGET_TYPES,
  KNOWN_WIDGET_TYPES,
  isMultiOpenWidgetType,
  isSingleOpenWidgetType,
  isUnknownWidgetType,
  createCanvasWidgetConfig,
  getMultiOpenInstanceIndex,
  getWidgetShortBadge,
  getWidgetInstanceLabel,
} from "../widgetRegistry";
import { normalizeIncomingWidgets } from "../widgetUtils";
import { FREE_CANVAS_GROUP_ID } from "../gridLayout";

describe("widgetRegistry SSOT", () => {
  it("derives multi-open and known types dynamically from WIDGET_CATALOG and converges music to single-open", () => {
    expect(MULTI_OPEN_WIDGET_TYPES).toEqual([
      "iframe",
      "countdown",
      "countup",
      "amap-weather",
      "custom-css",
    ]);
    expect(isMultiOpenWidgetType("music")).toBe(false);
    expect(isSingleOpenWidgetType("music")).toBe(true);
    expect(isSingleOpenWidgetType("custom-css")).toBe(false);
    expect(KNOWN_WIDGET_TYPES).toContain("custom-css");
    expect(KNOWN_WIDGET_TYPES).toContain("system-status");
    expect(isUnknownWidgetType("custom-css")).toBe(false);
    expect(isUnknownWidgetType("system-status")).toBe(false);
    expect(isUnknownWidgetType("legacy-nonexistent")).toBe(true);

    const countupCatalog = WIDGET_CATALOG.find((c) => c.type === "countup");
    expect(countupCatalog?.defaultData).toHaveProperty("startTime");
    expect(countupCatalog?.defaultData).not.toHaveProperty("startDate");
  });

  it("creates widgets with complete w/h/colSpan/rowSpan/groupId, unified defaults, and non-overlapping coordinates", () => {
    const existing: any[] = [];
    const first = createCanvasWidgetConfig({
      type: "iframe",
      sectionId: FREE_CANVAS_GROUP_ID,
      existingWidgets: existing,
      colNum: 4,
    });
    expect(first.w).toBe(2);
    expect(first.h).toBe(2);
    expect(first.colSpan).toBe(2);
    expect(first.rowSpan).toBe(2);
    expect(first.groupId).toBeUndefined();
    expect(first.x).toBe(0);
    expect(first.y).toBe(0);
    expect(first.data?.title).toBe("内嵌网页");
    existing.push(first);

    const second = createCanvasWidgetConfig({
      type: "countup",
      sectionId: FREE_CANVAS_GROUP_ID,
      existingWidgets: existing,
      colNum: 4,
    });
    expect(second.w).toBe(1);
    expect(second.h).toBe(1);
    expect(second.colSpan).toBe(1);
    expect(second.rowSpan).toBe(1);
    // Should not overlap first (which occupies x: 0..2, y: 0..2)
    expect(second.x).toBe(2);
    expect(second.y).toBe(0);
    expect(typeof second.data?.startTime).toBe("string");
    expect(String(second.data?.startTime)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(second.data?.style).toBe("card");
  });

  it("normalizes legacy dirty iframe widget without w/h/x/y (w-1767524251605)", () => {
    const dirtyWidgets = [
      {
        colSpan: 2,
        data: {
          lanUrl: "https://www.baidu.com/",
          scaled: true,
          url: "https://www.baidu.com/",
        },
        enable: false,
        hideOnMobile: true,
        id: "w-1767524251605",
        isPublic: false,
        rowSpan: 2,
        type: "iframe",
      } as any,
    ];

    const normalized = normalizeIncomingWidgets(dirtyWidgets, true);
    const fixed = normalized.find((w) => w.id === "w-1767524251605");
    expect(fixed).toBeTruthy();
    expect(fixed?.w).toBe(2);
    expect(fixed?.h).toBe(2);
    expect(fixed?.colSpan).toBe(2);
    expect(fixed?.rowSpan).toBe(2);
  });

  it("preserves auto-filled countup startTime even when catalog.defaultData overrides with empty startTime (BUG-A)", () => {
    const countupCatalog = WIDGET_CATALOG.find((c) => c.type === "countup");
    const widget = createCanvasWidgetConfig({
      type: "countup",
      sectionId: FREE_CANVAS_GROUP_ID,
      existingWidgets: [],
      colNum: 4,
      dataOverrides: countupCatalog?.defaultData,
    });
    expect(typeof widget.data?.startTime).toBe("string");
    expect(String(widget.data?.startTime)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });

  it("does not resurrect intentionally deleted widgets and keeps colSpan/rowSpan synced with w/h (BUG-K, BUG-L)", () => {
    const incoming = [
      { id: "w1", type: "clock", enable: true, isPublic: true, w: 2, h: 1, colSpan: 1, rowSpan: 2 },
    ] as any[];
    const normalized = normalizeIncomingWidgets(incoming, true);
    expect(normalized.some((w) => w.type === "hot")).toBe(false);
    expect(normalized.some((w) => w.type === "calculator")).toBe(false);
    const clock = normalized.find((w) => w.id === "w1");
    expect(clock).toMatchObject({ w: 2, h: 1, colSpan: 2, rowSpan: 1 });
  });

  it("generates fallback instance indexes/labels and respects custom multi-open aliases", () => {
    const widgets: any[] = [
      { id: "w-a", type: "iframe", enable: true, isPublic: true, data: { url: "https://nas.example.com:8080" } },
      { id: "w-b", type: "iframe", alias: "路由器后台", enable: true, isPublic: true, data: { url: "http://192.168.1.1" } },
      { id: "w-c", type: "countdown", enable: true, isPublic: true, data: { title: "春节" } },
    ];
    expect(getMultiOpenInstanceIndex(widgets[0], widgets)).toBe(1);
    expect(getMultiOpenInstanceIndex(widgets[1], widgets)).toBe(2);
    expect(getWidgetShortBadge(widgets[0], widgets)).toBe("#1");
    expect(getWidgetShortBadge(widgets[1], widgets)).toBe("路由器后台");
    expect(getWidgetInstanceLabel(widgets[0], widgets)).toBe("#1 · nas.example.com");
    expect(getWidgetInstanceLabel(widgets[1], widgets)).toBe("路由器后台 (#2)");
    expect(getWidgetInstanceLabel(widgets[2], widgets)).toBe("#1 · 春节");
  });
});
