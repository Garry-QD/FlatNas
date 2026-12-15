import { expect, it } from "vitest";
import { placeDrop, closeRow } from "./canvasDrop";
import type { CanvasGridItem } from "./gridLayout";

function item(i: string, x: number, y: number, w = 0.5, h = 1): CanvasGridItem {
  return { i, entityId: i, kind: "card", sectionId: "group", x, y, w, h };
}

it("only closes the continuous part of the source row and respects intentional gaps", () => {
  const source = item("0", 0, 0);
  const row = [item("1", 0.5, 0), item("2", 1, 0), item("3", 2, 0), item("4", 0, 1)];
  expect(closeRow(row, source, false).map((i) => i.x)).toEqual([0, 0.5, 2, 0]);
  expect(closeRow(row, source, true)).toEqual(row);
  expect(closeRow(row, { ...source, sectionId: "__canvas__" }, false)).toEqual(row);
});

it("a large widget landing on cards relocates only direct hits without overlaps", () => {
  const widget = { ...item("widget", 0, 0, 1, 2), kind: "widget" as const };
  const cards = Array.from({ length: 12 }, (_, i) =>
    item(String(i), 1 + (i % 4) * 0.5, Math.floor(i / 4)),
  );
  const drop = { ...widget, x: 1 };
  const result = placeDrop([widget, ...cards], drop, 3, false);
  expect(result).toHaveLength(13);
  expect(result).toContainEqual(drop);
  expect(result.every((c) => Number.isInteger(c.y))).toBe(true);
  for (const c of cards.filter((c) => c.x >= 2 || c.y >= 2)) expect(result).toContainEqual(c);
  for (const a of result)
    for (const b of result) {
      if (a.i === b.i) continue;
      expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(
        true,
      );
    }
});
