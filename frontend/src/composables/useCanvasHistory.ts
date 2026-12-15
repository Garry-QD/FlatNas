import { computed, onUnmounted, ref, shallowRef, watch, type Ref } from "vue";
import { useMainStore } from "@/stores/main";
import { useSaveStore } from "@/stores/save";
import { FREE_CANVAS_GROUP_ID } from "@/utils/gridLayout";
import { ensureFreeCanvasGroup } from "@/utils/canvasMigration";
import type { NavItem, WidgetConfig } from "@/types";

// Do not snapshot live widget contents, URLs or other settings. Group membership,
// sizes and coordinates from one pointer release form a single history entry.
const position = ({ id, layouts, x, y, w, h }: NavItem | WidgetConfig) => ({
  id,
  layouts: layouts && { ...layouts },
  x,
  y,
  w,
  h,
});

export function useCanvasHistory(editing: Ref<boolean>) {
  const store = useMainStore();
  const saves = useSaveStore();
  const snapshot = () => ({
    groups: store.groups.map(
      ({ id, items, collapsed, cardSize, cardLength, gridGap, columnGap, rowGap, iconSize, titleAnchor, cardLayout }) => ({
        id,
        collapsed,
        cardSize,
        cardLength,
        gridGap,
        columnGap,
        rowGap,
        iconSize,
        titleAnchor,
        cardLayout,
        items: items.map(position),
      }),
    ),
    widgets: store.widgets.map((widget) => ({
      ...position(widget),
      groupId: widget.groupId,
      colSpan: widget.colSpan,
      rowSpan: widget.rowSpan,
    })),
  });
  type Snapshot = ReturnType<typeof snapshot>;
  const undo = shallowRef<Snapshot[]>([]);
  const redo = shallowRef<Snapshot[]>([]);
  const failed = ref(false);
  const pending = ref(false);
  watch(
    () => saves.hasUnsavedChanges,
    (dirty) => {
      if (!dirty) pending.value = false;
    },
  );
  const status = computed(() =>
    failed.value
      ? "保存失败，点击重试"
      : saves.isSaving || saves.saveTimer
        ? "保存中…"
        : pending.value && saves.hasUnsavedChanges
          ? "待保存"
          : "已保存",
  );

  async function save(immediate = false) {
    failed.value = false;
    pending.value = true;
    store.markDirty();
    try {
      const result = await store.saveData(immediate);
      if (result === "unauthorized" || result === "conflict") failed.value = true;
    } catch {
      failed.value = true;
    }
  }

  let restoring = false;
  const identity = (state: Snapshot) =>
    JSON.stringify([
      // The first drop into an empty free canvas creates its backing group.
      state.groups
        .map((g) => g.id)
        .filter((id) => id !== FREE_CANVAS_GROUP_ID)
        .sort(),
      state.groups.flatMap((g) => g.items.map((c) => c.id)).sort(),
      state.widgets.map((w) => w.id).sort(),
    ]);
  watch(editing, () => {
    undo.value = [];
    redo.value = [];
    restoring = false;
  });
  watch(
    () => (editing.value ? snapshot() : null),
    (now, before) => {
      if (!now || !before || !store.isLogged) return;
      if (restoring) {
        restoring = false;
      } else {
        if (JSON.stringify(now) === JSON.stringify(before)) return;
        redo.value = [];
        // Don't resurrect deleted entities or discard newly created ones.
        undo.value = identity(before) === identity(now) ? [...undo.value.slice(-49), before] : [];
      }
      void save();
    },
  );

  function travel(forward = false) {
    const from = forward ? redo : undo;
    const to = forward ? undo : redo;
    const state = from.value.at(-1);
    if (!editing.value || !state || restoring) return;
    const current = snapshot();
    if (identity(current) !== identity(state)) return;
    restoring = true;
    to.value = [...to.value, current];
    from.value = from.value.slice(0, -1);
    const cards = new Map(store.groups.flatMap((g) => g.items.map((c) => [c.id, c] as const)));
    const groups = new Map(store.groups.map((g) => [g.id, g]));
    const ordered = state.groups.map(({ items, ...fields }) => {
      const group =
        fields.id === FREE_CANVAS_GROUP_ID
          ? ensureFreeCanvasGroup(store.groups)
          : groups.get(fields.id)!;
      Object.assign(group, fields);
      group.items = items.map((item) => Object.assign(cards.get(item.id)!, item));
      return group;
    });
    store.groups.splice(0, store.groups.length, ...ordered);
    for (const item of state.widgets) {
      Object.assign(store.widgets.find((w) => w.id === item.id)!, item);
    }
  }

  const flush = () => {
    if (pending.value && saves.hasUnsavedChanges && !saves.isSaving) void save(true);
  };
  const onHide = () => {
    if (document.hidden) flush();
  };
  const onUnload = (event: BeforeUnloadEvent) => {
    if (!pending.value || !(saves.hasUnsavedChanges || saves.isSaving || saves.saveTimer)) return;
    flush();
    event.preventDefault();
    event.returnValue = true;
  };
  window.addEventListener("beforeunload", onUnload, true);
  document.addEventListener("visibilitychange", onHide);
  onUnmounted(() => {
    window.removeEventListener("beforeunload", onUnload, true);
    document.removeEventListener("visibilitychange", onHide);
  });
  return { undo, redo, travel, status, save, failed };
}
