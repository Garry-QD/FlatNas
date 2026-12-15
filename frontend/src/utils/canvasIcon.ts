export const canvasShapes = [
  ["rounded", "圆角矩形"], ["circle", "圆形"], ["square", "方形"],
  ["diamond", "菱形"], ["pentagon", "五边形"], ["hexagon", "六边形"],
  ["octagon", "八边形"], ["leaf", "叶形"], ["none", "原图"],
] as const;

export const canvasIconScale = (value?: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(35, Math.min(100, value)) : 85;

export const canvasIconShape = (value?: string) =>
  canvasShapes.find(([key]) => key === value)?.[0] ?? "rounded";

export const canvasIconText = (title = "") => Array.from(title.trim())[0] || "⋯";
