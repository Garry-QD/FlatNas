<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { CanvasGridItem } from "@/utils/gridLayout";

const props = defineProps<{
  item: CanvasGridItem;
  minCols: number;
  minRows: number;
  maxCols: number;
  isPublic: boolean;
  removeLabel: string;
}>();
const emit = defineEmits<{
  close: [];
  edit: [];
  remove: [];
  togglePublic: [];
  select: [size: { colSpan: number; rowSpan: number }];
}>();
const dialog = ref<HTMLDialogElement>();
const colSpan = ref(props.item.w);
const rowSpan = ref(props.item.h);
const choices = (min: number, max: number) =>
  Array.from({ length: (max - min) * 2 + 1 }, (_, i) => min + i / 2);
const widths = computed(() => choices(Math.min(props.minCols, props.maxCols), props.maxCols));
const heights = computed(() => choices(props.minRows, 4));
onMounted(() => dialog.value?.showModal());
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      data-size-selector-popover
      aria-labelledby="touch-editor-title"
      class="touch-editor rounded-t-3xl sm:rounded-3xl bg-white text-slate-800 shadow-2xl"
      @cancel.prevent="emit('close')"
      @click.self="emit('close')"
    >
      <div class="p-4 space-y-4 text-sm">
        <header class="flex items-center gap-3">
          <h3 id="touch-editor-title" class="flex-1 min-w-0 truncate text-lg font-bold">
            {{ item.card?.title || "编辑组件" }}
          </h3>
          <button class="px-3 text-slate-600" @click="emit('close')">取消</button>
          <button class="bg-blue-600 text-white px-4" @click="emit('select', { colSpan, rowSpan })">
            应用尺寸
          </button>
        </header>
        <fieldset>
          <legend>宽度</legend>
          <div class="choices">
            <button v-for="w in widths" :key="w" :aria-pressed="colSpan === w" @click="colSpan = w">
              {{ maxCols === 1 ? (w === 1 ? "整行" : "半行") : w }}
            </button>
          </div>
        </fieldset>
        <fieldset>
          <legend>高度（行）</legend>
          <div class="choices">
            <button v-for="h in heights" :key="h" :aria-pressed="rowSpan === h" @click="rowSpan = h">{{ h }}</button>
          </div>
        </fieldset>
        <footer class="flex gap-2 border-t border-slate-200 pt-3">
          <button v-if="item.card" @click="emit('edit')">编辑卡片</button>
          <button data-public-toggle="item" :aria-pressed="isPublic" @click="emit('togglePublic')">
            {{ isPublic ? "设为私有" : "设为公开" }}
          </button>
          <button class="text-red-600" @click="emit('remove')">{{ removeLabel }}</button>
        </footer>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.touch-editor {
  width: min(100%, 30rem);
  max-width: 100%;
  margin: auto auto 0;
  max-height: 94dvh;
  padding-bottom: env(safe-area-inset-bottom);
  overscroll-behavior: contain;
}
.touch-editor::backdrop { background: rgb(15 23 42 / 45%); }
@media (min-width: 640px) {
  .touch-editor { margin: auto; padding-bottom: 0; }
}
button { min-height: 44px; border-radius: 12px; font-weight: 600; }
legend { margin-bottom: 8px; color: #475569; }
.choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(21%, 1fr)); gap: 6px; }
.choices button, footer button { flex: 1; background: #f1f5f9; }
.choices button[aria-pressed="true"] { background: #dbeafe; color: #1d4ed8; box-shadow: inset 0 0 0 1px #60a5fa; }
</style>
