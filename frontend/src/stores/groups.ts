import { ref, computed } from "vue";
import { defineStore } from "pinia";
import type { NavItem, NavGroup } from "@/types";
import { FREE_CANVAS_GROUP_ID } from "@/utils/gridLayout";
import { ensureFreeCanvasGroup, isFreeCanvasGroup } from "@/utils/canvasMigration";

export const useGroupsStore = defineStore("groups", () => {
  const groups = ref<NavGroup[]>([]);
  const items = computed(() => groups.value.flatMap((g) => g.items));

  const cleanInvalidGroups = () => {
    const seen = new Set<string>();
    groups.value = groups.value
      .filter((g) => {
        const validId = typeof g.id === "string" && g.id.length > 0;
        const dup = validId && seen.has(g.id);
        if (validId) seen.add(g.id);
        const hasItems = Array.isArray(g.items) && g.items.length > 0;
        if (isFreeCanvasGroup(g)) {
          return validId && hasItems && !dup;
        }
        const hasTitle = typeof g.title === "string" && g.title.trim().length > 0;
        return validId && (hasTitle || hasItems) && !dup;
      })
      .map((g) =>
        isFreeCanvasGroup(g) || typeof g.isPublic === "boolean"
          ? g
          : { ...g, isPublic: true },
      );
  };

  const addGroup = (titleOverride?: string) => {
    try {
      const existingIds = new Set(groups.value.map((g) => g.id));
      let id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      while (existingIds.has(id)) {
        id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      }
      const namedCount = groups.value.filter((g) => !isFreeCanvasGroup(g)).length;
      const title = titleOverride?.trim() || `新建分组 ${namedCount + 1}`;
      groups.value.push({ id, title, items: [], isPublic: false });
      return id;
    } catch (e) {
      console.error(e);
      return "";
    }
  };

  const deleteGroup = (groupId: string, skipConfirm = false) => {
    if (!skipConfirm && !confirm("确定删除？")) return;
    groups.value = groups.value.filter((g) => g.id !== groupId);
  };

  const updateGroupTitle = (groupId: string, newTitle: string) => {
    const group = groups.value.find((g) => g.id === groupId);
    if (group) {
      group.title = newTitle;
    }
  };

  const updateGroup = (groupId: string, updates: Partial<NavGroup>) => {
    const group = groups.value.find((g) => g.id === groupId);
    if (group) {
      Object.assign(group, updates);
    }
  };

  const resolveTargetGroup = (groupId: string): NavGroup | undefined => {
    if (groupId === FREE_CANVAS_GROUP_ID) {
      return ensureFreeCanvasGroup(groups.value);
    }
    return groups.value.find((g) => g.id === groupId);
  };

  const addItem = (item: NavItem, groupId: string) => {
    const group = resolveTargetGroup(groupId);
    if (group) {
      group.items.push({ ...item, isPublic: item.isPublic ?? true });
    }
  };

  const updateItem = (updatedItem: NavItem) => {
    for (const group of groups.value) {
      const idx = group.items.findIndex((i) => i.id === updatedItem.id);
      if (idx !== -1) {
        group.items[idx] = { ...group.items[idx], ...updatedItem };
        return;
      }
    }
  };

  const deleteItem = (id: string) => {
    for (const group of groups.value) {
      const idx = group.items.findIndex((i) => i.id === id);
      if (idx !== -1) {
        group.items.splice(idx, 1);
        return;
      }
    }
  };

  const moveItemToGroup = (
    itemId: string,
    targetGroupId: string,
    coords?: {
      x?: number;
      y?: number;
      w?: number;
      h?: number;
      deviceKey?: "desktop" | "tablet" | "mobile";
    },
  ): NavItem | null => {
    const targetGroup = resolveTargetGroup(targetGroupId);
    if (!targetGroup) return null;

    let foundItem: NavItem | null = null;
    for (const group of groups.value) {
      const idx = group.items.findIndex((i) => i.id === itemId);
      if (idx !== -1) {
        const [removed] = group.items.splice(idx, 1);
        if (removed) foundItem = removed;
        break;
      }
    }
    if (!foundItem) return null;

    const nextItem: NavItem = { ...foundItem };
    if (coords) {
      const key = coords.deviceKey || "desktop";
      const nextW = coords.w ?? nextItem.layouts?.[key]?.w ?? nextItem.w ?? 0.5;
      const nextH = coords.h ?? nextItem.layouts?.[key]?.h ?? nextItem.h ?? 1;
      const nextX = coords.x;
      const nextY = coords.y;

      const layouts = { ...(nextItem.layouts || {}) };
      if (nextX !== undefined && nextY !== undefined) {
        layouts[key] = { x: nextX, y: nextY, w: nextW, h: nextH };
      } else {
        delete layouts[key];
      }
      nextItem.layouts = layouts;

      if (key === "desktop") {
        nextItem.x = nextX;
        nextItem.y = nextY;
        nextItem.w = nextW;
        nextItem.h = nextH;
      }
    } else {
      nextItem.x = undefined;
      nextItem.y = undefined;
      nextItem.layouts = undefined;
    }

    targetGroup.items.push(nextItem);
    return nextItem;
  };

  const reorderGroups = (fromIndex: number, toIndex: number) => {
    if (fromIndex < 0 || fromIndex >= groups.value.length) return;
    if (toIndex < 0 || toIndex >= groups.value.length) return;
    const [moved] = groups.value.splice(fromIndex, 1);
    if (!moved) return;
    groups.value.splice(toIndex, 0, moved);
  };

  const reorderNamedGroups = (fromNamedIndex: number, toNamedIndex: number) => {
    const named = groups.value.filter((g) => !isFreeCanvasGroup(g));
    if (fromNamedIndex < 0 || fromNamedIndex >= named.length) return;
    if (toNamedIndex < 0 || toNamedIndex >= named.length) return;
    const [moved] = named.splice(fromNamedIndex, 1);
    if (!moved) return;
    named.splice(toNamedIndex, 0, moved);
    const canvas = groups.value.filter((g) => isFreeCanvasGroup(g));
    groups.value = [...canvas, ...named];
  };

  return {
    groups,
    items,
    cleanInvalidGroups,
    addGroup,
    deleteGroup,
    updateGroupTitle,
    updateGroup,
    addItem,
    updateItem,
    deleteItem,
    moveItemToGroup,
    reorderGroups,
    reorderNamedGroups,
  };
});
