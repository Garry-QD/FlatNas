<template>
  <Teleport to="body">
    <div
      ref="popoverRef"
      data-size-selector-popover
      class="bg-white rounded-xl shadow-2xl border border-gray-200 p-3 z-[9999] w-56 overlay-motion-static-popover"
      :style="popoverStyle"
      @click.stop
      @mousedown.stop
      @touchstart.stop
      @pointerdown.stop
    >
      <div class="mb-2 text-xs font-bold text-gray-500 flex justify-between items-center">
        <span>调整尺寸</span>
        <span class="text-blue-600">{{ formatSize(currentCols) }} x {{ formatSize(currentRows) }}</span>
      </div>
      <div class="grid grid-cols-8 gap-1.5" @mouseleave="hoverIndex = null">
        <div
          v-for="i in 64"
          :key="i"
          class="w-5 h-5 rounded-md border-2 transition-all"
          :class="[
            isDisabled(i) ? 'opacity-25 cursor-not-allowed bg-gray-100 border-gray-200' : 'cursor-pointer',
            !isDisabled(i) ? getCellClass(i) : '',
          ]"
          @mouseenter="!isDisabled(i) && (hoverIndex = i)"
          @click.stop="!isDisabled(i) && selectSize(i)"
        ></div>
      </div>
      <div class="mt-2 text-[10px] text-gray-400 text-center">
        点击选择网格大小（支持 0.5 步进）
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed } from "vue";

export interface AnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

const props = defineProps<{
  currentCol?: number;
  currentRow?: number;
  minCols?: number;
  minRows?: number;
  maxCols?: number;
  maxRows?: number;
  anchorRect?: AnchorRect | null;
}>();

const emit = defineEmits(["select"]);

const hoverIndex = ref<number | null>(null);
const popoverRef = ref<HTMLElement | null>(null);

const popoverStyle = computed(() => {
  if (!props.anchorRect || typeof window === "undefined") {
    return {
      position: "fixed" as const,
      top: "50%",
      left: "50%",
      transform: "translate(-50%, -50%)",
    };
  }
  const popWidth = 224;
  const popHeight = 278;
  const gap = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let top = props.anchorRect.top - popHeight - gap;
  if (top < 8) {
    top = props.anchorRect.bottom + gap;
  }
  top = Math.max(8, Math.min(top, vh - popHeight - 8));

  let left = props.anchorRect.right - popWidth;
  left = Math.max(8, Math.min(left, vw - popWidth - 8));

  return {
    position: "fixed" as const,
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
  };
});

const getSize = (i: number) => {
  const r = Math.ceil(i / 8);
  const c = ((i - 1) % 8) + 1;
  return { c: c / 2, r: r / 2 };
};

const isDisabled = (i: number) => {
  const { c, r } = getSize(i);
  if (props.minCols !== undefined && c < props.minCols - 1e-6) return true;
  if (props.minRows !== undefined && r < props.minRows - 1e-6) return true;
  if (props.maxCols !== undefined && c > props.maxCols + 1e-6) return true;
  if (props.maxRows !== undefined && r > props.maxRows + 1e-6) return true;
  return false;
};

const currentCols = computed(() => {
  if (hoverIndex.value !== null) {
    return getSize(hoverIndex.value).c;
  }
  return props.currentCol || 1;
});

const currentRows = computed(() => {
  if (hoverIndex.value !== null) {
    return getSize(hoverIndex.value).r;
  }
  return props.currentRow || 1;
});

const getCellClass = (i: number) => {
  const { c, r } = getSize(i);
  const targetC = currentCols.value;
  const targetR = currentRows.value;

  if (c <= targetC && r <= targetR) {
    return "bg-blue-500 border-blue-600 scale-105";
  }
  return "bg-gray-50 border-gray-200 hover:bg-blue-50 hover:border-blue-200";
};

const selectSize = (i: number) => {
  const { c, r } = getSize(i);
  emit("select", { colSpan: c, rowSpan: r });
};

const formatSize = (value: number) => {
  if (Number.isInteger(value)) return value.toString();
  return value.toFixed(1);
};
</script>
