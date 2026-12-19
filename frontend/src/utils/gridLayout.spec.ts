import { describe, it, expect } from "vitest";
import {
  FREE_CANVAS_GROUP_ID,
  calcGridDropCoords,
  compactVerticalLayout,
  compactReadingOrderLayout,
  getDefaultCardGridSize,
  resolveMobileCardColumns,
  getAutoMobileCardGap,
  getAutoMobileCardSize,
  resolveLayoutCollisions,
  generateSectionLayout,
} from "./gridLayout";
import { migrateDivCardsToCanvas, isFreeCanvasGroup } from "./canvasMigration";
import type { NavGroup, WidgetConfig } from "@/types";

describe("unified canvas gridLayout", () => {
  it("packs mixed widgets and cards in the same section with 0.5-unit precision", () => {
    const layout = generateSectionLayout(
      [
        { i: "widget:clock", kind: "widget", entityId: "clock", sectionId: "g1", x: 0, y: 0, w: 1, h: 1 },
        { i: "card:nas", kind: "card", entityId: "nas", sectionId: "g1", x: 1, y: 0, w: 0.5, h: 1 },
        { i: "card:plex", kind: "card", entityId: "plex", sectionId: "g1", w: 0.5, h: 1 },
        { i: "widget:weather", kind: "widget", entityId: "weather", sectionId: "g1", w: 2, h: 1 },
      ],
      4,
    );

    expect(layout.find((x) => x.i === "card:plex")).toMatchObject({ x: 1.5, y: 0, w: 0.5, h: 1 });
    expect(layout.find((x) => x.i === "widget:weather")).toMatchObject({ x: 2, y: 0, w: 2, h: 1 });
  });

  it("compacts vertically across 0.5-height gaps", () => {
    const compacted = compactVerticalLayout([
      { i: "a", x: 0, y: 0, w: 1, h: 0.5 },
      { i: "b", x: 0, y: 2, w: 1, h: 1 },
    ]);

    expect(compacted.find((x) => x.i === "b")?.y).toBe(0.5);
  });

  it("preserves user-chosen blank spaces in resolveLayoutCollisions while resolving overlaps", () => {
    const resolved = resolveLayoutCollisions([
      { i: "a", x: 0, y: 0, w: 1, h: 1 },
      { i: "b", x: 2, y: 2.5, w: 1, h: 1 },
      { i: "c", x: 2, y: 2.5, w: 1, h: 1 },
    ]);

    expect(resolved.find((x) => x.i === "b")).toMatchObject({ x: 2, y: 2.5 });
    expect(resolved.find((x) => x.i === "c")).toMatchObject({ x: 2, y: 3.5 });
  });

  it("computes snapped drop coordinates for cross-section drops", () => {
    const coords = calcGridDropCoords(
      620,
      310,
      { left: 100, top: 100, width: 1000 },
      4,
      140,
      [24, 24],
      1,
      2,
    );
    expect(coords.x).toBeGreaterThanOrEqual(0);
    expect(coords.x).toBeLessThanOrEqual(3);
    expect(coords.y).toBeGreaterThanOrEqual(0);
  });

  it("aligns Y drop coordinates with unitSpanMargin across grid scales (BUG-M)", () => {
    const coordsScale1 = calcGridDropCoords(120, 124, { left: 100, top: 100, width: 1000 }, 4, 140, [24, 24], 1, 1);
    const coordsScale4 = calcGridDropCoords(120, 124, { left: 100, top: 100, width: 1000 }, 4, 140, [24, 24], 1, 4);
    expect(coordsScale1.y).toBe(0);
    expect(coordsScale4.y).toBe(0);
  });

  it("compacts guest layout purely in reading order without mutating source items", () => {
    const source = [
      { i: "card:c3", kind: "card" as const, entityId: "c3", sectionId: "g1", x: 3, y: 2, w: 0.5, h: 1 },
      { i: "card:c1", kind: "card" as const, entityId: "c1", sectionId: "g1", x: 0.5, y: 0, w: 0.5, h: 1 },
      { i: "card:c2", kind: "card" as const, entityId: "c2", sectionId: "g1", x: 2, y: 0, w: 1, h: 1 },
    ];
    const snapshot = JSON.stringify(source);

    const compacted = compactReadingOrderLayout(source, 4);
    expect(compacted.find((x) => x.i === "card:c1")).toMatchObject({ x: 0, y: 0, w: 0.5, h: 1 });
    expect(compacted.find((x) => x.i === "card:c2")).toMatchObject({ x: 0.5, y: 0, w: 1, h: 1 });
    expect(compacted.find((x) => x.i === "card:c3")).toMatchObject({ x: 1.5, y: 0, w: 0.5, h: 1 });
    // Source objects and coordinates must remain completely untouched
    expect(JSON.stringify(source)).toBe(snapshot);
  });

  it("defaults horizontal cards to half-width (2 columns) on mobile and full-width on desktop", () => {
    const group: NavGroup = { id: "g1", title: "Horizontal", cardLayout: "horizontal", items: [] };
    expect(getDefaultCardGridSize(group, undefined, 1, "mobile")).toEqual({ w: 0.5, h: 1 });
    expect(getDefaultCardGridSize(group, undefined, 4, "desktop")).toEqual({ w: 1, h: 1 });
  });

  it("resolves mobile card columns automatically by viewport width and clamps manual overrides", () => {
    // Vertical auto strategy
    expect(resolveMobileCardColumns("vertical", 320)).toBe(3);
    expect(resolveMobileCardColumns("vertical", 360)).toBe(4);
    expect(resolveMobileCardColumns("vertical", 390)).toBe(4);
    expect(resolveMobileCardColumns("vertical", 430)).toBe(4);
    expect(resolveMobileCardColumns("vertical", 460)).toBe(5);
    // Vertical manual overrides (2~5)
    expect(resolveMobileCardColumns("vertical", 390, 2)).toBe(2);
    expect(resolveMobileCardColumns("vertical", 390, 3)).toBe(3);
    expect(resolveMobileCardColumns("vertical", 390, 5)).toBe(5);
    expect(resolveMobileCardColumns("vertical", 390, 1)).toBe(2);
    expect(resolveMobileCardColumns("vertical", 390, 9)).toBe(5);
    // Horizontal auto & manual (1~3)
    expect(resolveMobileCardColumns("horizontal", 360)).toBe(2);
    expect(resolveMobileCardColumns("horizontal", 430)).toBe(2);
    expect(resolveMobileCardColumns("horizontal", 390, 1)).toBe(1);
    expect(resolveMobileCardColumns("horizontal", 390, 2)).toBe(2);
    expect(resolveMobileCardColumns("horizontal", 390, 3)).toBe(3);
    expect(resolveMobileCardColumns("horizontal", 390, 5)).toBe(3);
    // Auto gap & size helpers
    expect(getAutoMobileCardGap("vertical", 4)).toBe(10);
    expect(getAutoMobileCardGap("vertical", 5)).toBe(8);
    expect(getAutoMobileCardGap("horizontal", 2)).toBe(10);
    expect(getAutoMobileCardSize("vertical", 4)).toBe(88);
    expect(getAutoMobileCardSize("horizontal", 2)).toBe(72);
  });
});

describe("div-card migration to unified free canvas", () => {
  it("migrates legacy div-card widgets into NavItems in __canvas__ while preserving positions and data", () => {
    const widgets: WidgetConfig[] = [
      { id: "w1", type: "clock", enable: true, isPublic: true, x: 0, y: 0, w: 1, h: 1 },
      {
        id: "div-card-1",
        type: "div-card",
        enable: true,
        isPublic: true,
        x: 1,
        y: 0,
        w: 0.5,
        h: 1,
        data: {
          title: "Portainer",
          url: "https://portainer.example.com",
          lanUrl: "http://192.168.1.2:9000",
          icon: "portainer.png",
          containerName: "portainer",
        },
      },
    ];
    const groups: NavGroup[] = [{ id: "g1", title: "常用", items: [] }];

    const migrated = migrateDivCardsToCanvas(widgets, groups);
    expect(migrated).toBe(true);
    expect(widgets.some((w) => w.type === "div-card")).toBe(false);
    expect(widgets.length).toBe(1);

    const canvasGroup = groups.find((g) => g.id === FREE_CANVAS_GROUP_ID);
    expect(canvasGroup).toBeDefined();
    expect(isFreeCanvasGroup(canvasGroup!)).toBe(true);
    expect(canvasGroup!.items).toHaveLength(1);
    expect(canvasGroup!.items[0]).toMatchObject({
      id: "div-card-1",
      title: "Portainer",
      url: "https://portainer.example.com",
      lanUrl: "http://192.168.1.2:9000",
      containerName: "portainer",
      x: 1,
      y: 0,
      w: 0.5,
      h: 1,
    });
  });
});
