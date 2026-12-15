import type { CanvasGridItem } from "./gridLayout";
import { FREE_CANVAS_GROUP_ID } from "./gridLayout";

const overlaps = (a: CanvasGridItem, b: CanvasGridItem) =>
  a.i !== b.i && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

// Only close a contiguous run in the vacated row. Never compact across widgets or intentional gaps.
export function closeRow(items: CanvasGridItem[], source: CanvasGridItem, keepGap: boolean) {
  if (keepGap || source.sectionId === FREE_CANVAS_GROUP_ID || source.kind !== "card") return items;
  const result = [...items];
  let x = source.x;
  while (true) {
    const index = result.findIndex(
      (item) =>
        item.x === x + source.w &&
        item.y === source.y &&
        item.kind === "card" &&
        item.i !== source.i &&
        item.h === source.h,
    );
    const item = result[index];
    if (!item) break;
    const shifted = { ...item, x };
    if (result.some((other) => overlaps(shifted, other))) break;
    result[index] = shifted;
    x += item.w;
  }
  return result;
}

export function placeDrop(
  items: CanvasGridItem[],
  drop: CanvasGridItem,
  cols: number,
  keepGap: boolean,
) {
  const source = items.find((item) => item.i === drop.i);
  const hits = items.filter((item) => overlaps(item, drop));
  if (!hits.length) {
    const result = [...items.filter((item) => item !== source), drop];
    return source ? closeRow(result, source, keepGap) : result;
  }
  // Keep unaffected items fixed. Prefer exchange, then search outwards for the
  // nearest free slot. Whole-height cards should never be pushed down half a row.
  const fixed = items.filter((item) => item !== source && !hits.includes(item));
  fixed.push(drop);
  for (const hit of hits) {
    const fits = (item: CanvasGridItem) =>
      item.x >= 0 &&
      item.x + item.w <= cols &&
      item.y >= 0 &&
      !fixed.some((other) => overlaps(item, other));
    const swap = source && { ...hit, x: source.x + hit.x - drop.x, y: source.y + hit.y - drop.y };
    if (
      source &&
      swap &&
      hit.x + hit.w <= drop.x + source.w &&
      hit.y + hit.h <= drop.y + source.h &&
      hit.x >= drop.x &&
      hit.y >= drop.y &&
      fits(swap)
    ) {
      fixed.push(swap);
      continue;
    }
    const dy = hit.kind === "card" && Number.isInteger(hit.h) ? 1 : 0.5;
    // Only the starting row and obstacle edges can be closest to the original position.
    const rows = new Set([hit.y, 0]);
    for (const other of fixed) {
      rows.add(Math.ceil((other.y + other.h) / dy) * dy);
      rows.add(Math.floor((other.y - hit.h) / dy) * dy);
    }
    const candidates = [...rows].flatMap((y) => {
      const row = [];
      for (let x = 0; x + hit.w <= cols; x += 0.5)
        row.push({ ...hit, x, y, cost: Math.abs(hit.x - x) + Math.abs(hit.y - y) });
      return row;
    });
    const next = candidates.sort((a, b) => a.cost - b.cost).find(fits);
    if (next) fixed.push(next);
  }
  return fixed;
}
