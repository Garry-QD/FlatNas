import { onUnmounted, ref, shallowRef, watch, type Ref } from "vue";
import type CanvasSection from "@/components/CanvasSection.vue";
import type { CanvasGridItem } from "@/utils/gridLayout";
import { closeRow, placeDrop } from "@/utils/canvasDrop";
import { useMainStore } from "@/stores/main";

type Section = InstanceType<typeof CanvasSection>;
type Device = "desktop" | "tablet" | "mobile";
type Gesture = {
  item: CanvasGridItem;
  pointer: number;
  element: HTMLElement;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  ghost?: HTMLElement;
  hold?: number;
  held?: boolean;
  last: PointerEvent;
};

export function useCanvasDrag(
  editing: Ref<boolean>,
  resizeKey: Ref<string | null>,
  device: Ref<Device>,
  scale: number,
) {
  const store = useMainStore();
  const free = shallowRef<Section>();
  const named = shallowRef<Section[]>([]);
  const targetId = ref("");
  const draggingKey = ref("");
  const preview = shallowRef<{
    left: number;
    top: number;
    width: number;
    height: number;
    outside: boolean;
    hint: string;
  }>();
  let gesture: Gesture | undefined;
  let scrollFrame = 0;

  // Keep measuring against the stationary finger while the page moves underneath it.
  function scrollAtEdge() {
    scrollFrame = 0;
    if (!gesture?.ghost) return;
    const y = gesture.last.clientY;
    const edge = Math.min(80, window.innerHeight * 0.16);
    const distance = y < edge ? y - edge : Math.max(0, y - window.innerHeight + edge);
    if (!distance) return;
    const before = window.scrollY;
    window.scrollBy({ top: Math.sign(distance) * Math.ceil(14 * Math.min(1, Math.abs(distance) / edge)), behavior: "instant" });
    if (window.scrollY !== before) scrollFrame = requestAnimationFrame(scrollAtEdge);
  }

  function cancel() {
    clearTimeout(gesture?.hold);
    cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
    if (gesture?.element.hasPointerCapture(gesture.pointer))
      gesture.element.releasePointerCapture(gesture.pointer);
    gesture?.ghost?.remove();
    gesture = undefined;
    draggingKey.value = targetId.value = "";
    preview.value = undefined;
  }

  function start(e: PointerEvent, item: CanvasGridItem) {
    if (gesture || !editing.value || resizeKey.value || !e.isPrimary || e.button !== 0) return;
    const element = (e.target as HTMLElement).closest<HTMLElement>("[data-grid-key]");
    if (!element) return;
    const box = element.getBoundingClientRect();
    gesture = {
      item,
      element,
      pointer: e.pointerId,
      last: e,
      startX: e.clientX,
      startY: e.clientY,
      offsetX: (e.clientX - box.left) / box.width,
      offsetY: (e.clientY - box.top) / box.height,
    };
    if (e.pointerType === "touch" && (e.target as Element).closest("[data-touch-surface]")) {
      const pending = gesture;
      pending.hold = window.setTimeout(() => {
        pending.hold = undefined;
        pending.held = true;
        move(pending.last);
      }, 350);
    }
  }

  // The actual grid stays untouched, including its height, until pointerup.
  // Measure the target on every move so scrolling and custom group gaps work.
  function move(e: PointerEvent) {
    const drag = gesture;
    if (!drag || drag.pointer !== e.pointerId || !editing.value) return;
    drag.last = e;
    if (!drag.ghost && !drag.held) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) <= 6) return;
      if (drag.hold !== undefined) return cancel();
    }
    const sections = [...named.value, free.value].filter((s): s is Section => !!s?.gridWrapperRef);
    const source = sections.find((s) => s.sectionId === drag.item.sectionId);
    if (!source || !drag.element.isConnected) return cancel();
    const target =
      sections.find((s) => {
        if (s === source) return false;
        const rect = s.gridWrapperRef!.closest("section")!.getBoundingClientRect();
        return (
          rect.width > 0 &&
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= rect.top &&
          e.clientY <= rect.bottom
        );
      }) ?? source;
    const grid = target.gridWrapperRef!;
    const rect = grid.getBoundingClientRect();
    const cols = target.effectiveColNum;
    const [gapX, gapY] = target.effectiveMargin;
    const stepX = Math.max(1, (rect.width - gapX) / cols);
    const stepY = Math.max(1, target.rowPitch * scale);
    const minCols = drag.item.kind === "card" ? target.minCardCols : 0.5;
    const w = Math.min(cols, Math.max(minCols, drag.item.w));
    const h = drag.item.h;
    const width = Math.max(1, w * stepX - gapX);
    const height = Math.max(1, h * stepY - gapY);
    const left = rect.left + gapX;
    const top = rect.top + gapY;
    const dx = e.clientX - drag.offsetX * width - left;
    const dy = e.clientY - drag.offsetY * height - top;
    const maxX = (cols - w) * stepX;
    const boundedX = Math.max(0, Math.min(maxX, dx));
    const x = target.isCollapsed ? 0 : Math.round((boundedX / stepX) * scale) / scale;
    const wholeRow = drag.item.kind === "card" && Number.isInteger(h) && target !== free.value;
    const yScale = wholeRow ? 1 : scale;
    const y = target.isCollapsed
      ? Math.ceil(Math.max(0, ...target.layoutData.map((i) => i.y + i.h)))
      : Math.max(0, Math.round((dy / stepY) * yScale) / yScale);
    const drop = { ...drag.item, sectionId: target.sectionId, x, y, w, h };
    if (!drag.ghost) {
      const ghost = drag.element.cloneNode(true) as HTMLElement;
      ghost.removeAttribute("data-grid-key");
      ghost.setAttribute("aria-hidden", "true");
      ghost.inert = true;
      ghost.classList.add("vgl-item--dragging");
      document.body.appendChild(ghost);
      drag.ghost = ghost;
      draggingKey.value = drag.item.i;
      if (!drag.element.hasPointerCapture(e.pointerId) && e.buttons && e.isTrusted && e.type !== "pointerup")
        drag.element.setPointerCapture(e.pointerId);
    }
    if (e.pointerType === "touch" && !scrollFrame && e.type === "pointermove")
      scrollFrame = requestAnimationFrame(scrollAtEdge);
    targetId.value = target === source ? "" : target.sectionId;
    const px = target.isCollapsed ? e.clientX : left + boundedX;
    const py = target.isCollapsed ? e.clientY : top + Math.max(0, dy);
    Object.assign(drag.ghost.style, {
      position: "fixed",
      top: "0",
      left: "0",
      zIndex: "9998",
      pointerEvents: "none",
      opacity: "0.78",
      transition: "none",
      transform: "translate3d(" + px + "px," + py + "px,0)",
      width: width + "px",
      height: height + "px",
    });
    preview.value = target.isCollapsed
      ? undefined
      : {
          left: left + x * stepX,
          top: top + y * stepY,
          width,
          height,
          outside: e.pointerType === "touch" ? e.clientX < rect.left || e.clientX > rect.right : dx < -1 || dx > maxX + 1 || dy < -1,
          hint: e.altKey && source !== free.value ? "已留空" : "",
        };
    return { source, target, drop };
  }

  function finish(e: PointerEvent) {
    if (!gesture || gesture.pointer !== e.pointerId) return;
    const item = gesture.item;
    try {
      const result = move(e);
      if (!result) return;
      const { source, target, drop } = result;
      if (source === target && item.x === drop.x && item.y === drop.y) return;
      const layout = placeDrop(target.layoutData, drop, target.effectiveColNum, e.altKey);
      if (source !== target) {
        const remaining = closeRow(
          source.layoutData.filter((i) => i.i !== item.i),
          item,
          e.altKey,
        );
        if (target.isCollapsed) store.updateGroup(target.sectionId, { collapsed: false });
        const coords = { x: drop.x, y: drop.y, w: drop.w, h: drop.h, deviceKey: device.value };
        if (item.kind === "card") store.moveItemToGroup(item.entityId, target.sectionId, coords);
        else store.moveWidgetToGroup(item.entityId, target.sectionId, coords);
        source.persistSectionLayout(remaining);
      }
      target.persistSectionLayout(layout);
    } finally {
      cancel();
    }
  }
  const scroll = () => {
    if (gesture?.ghost) move(gesture.last);
  };
  watch([editing, resizeKey, device], cancel, { flush: "sync" });
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", finish, true);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("blur", cancel);
  window.addEventListener("resize", cancel);
  window.addEventListener("scroll", scroll, true);
  onUnmounted(() => {
    cancel();
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", finish, true);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("blur", cancel);
    window.removeEventListener("resize", cancel);
    window.removeEventListener("scroll", scroll, true);
  });
  return { free, named, start, cancel, targetId, draggingKey, preview };
}
