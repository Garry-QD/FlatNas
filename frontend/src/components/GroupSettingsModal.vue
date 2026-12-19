<script setup lang="ts">
import { computed } from "vue";
import { useMainStore } from "../stores/main";
import type { NavGroup } from "../types";
import { horizontalCardLength } from "@/utils/gridLayout";
import IconShape from "./IconShape.vue";
import CanvasCard from "./CanvasCard.vue";
import IconUploader from "./IconUploader.vue";
import OverlayMotion from "@/components/base/OverlayMotion.vue";

const props = defineProps<{
  show: boolean;
  groupId: string | null;
  processIcon: (icon: string) => string;
  formatBytes: (bytes: number, decimals?: number) => string;
}>();

const emit = defineEmits(["update:show"]);
const store = useMainStore();
const anchors = [
  "top-left", "top-center", "top-right", "middle-left", "middle-center",
  "middle-right", "bottom-left", "bottom-center", "bottom-right",
] as const;
const anchorLabels = ["左上", "上方居中", "右上", "左侧", "正中", "右侧", "左下", "下方居中", "右下"];
const group = computed(() => {
  return store.groups.find((g) => g.id === props.groupId);
});
const layout = computed(() => group.value?.cardLayout || store.appConfig.cardLayout || "vertical");
const mobileColumnOptions = computed(() =>
  layout.value === "horizontal"
    ? [
        { label: "自动", value: 0 },
        { label: "1 栏", value: 1 },
        { label: "2 栏", value: 2 },
        { label: "3 栏", value: 3 },
      ]
    : [
        { label: "自动", value: 0 },
        { label: "2 栏", value: 2 },
        { label: "3 栏", value: 3 },
        { label: "4 栏", value: 4 },
        { label: "5 栏", value: 5 },
      ],
);
const currentMobileColumns = computed(() => {
  const raw = group.value?.mobileColumns;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
  const min = layout.value === "horizontal" ? 1 : 2;
  const max = layout.value === "horizontal" ? 3 : 5;
  return Math.min(max, Math.max(min, Math.round(raw)));
});
const setMobileColumns = (cols: number) => {
  updateGroup({ mobileColumns: cols > 0 ? cols : undefined });
};
const cardLength = computed(() => horizontalCardLength(
  group.value?.cardLength, group.value?.cardSize ?? store.appConfig.cardSize ?? 120,
));

const close = () => emit("update:show", false);

const updateGroup = (updates: Partial<NavGroup>) => {
  if (props.groupId) {
    store.updateGroup(props.groupId, updates);
  }
};

const handleDeleteGroup = () => {
  if (!group.value) return;
  if (confirm(`确定要删除分组 "${group.value.title}" 及其所有内容吗？`)) {
    store.deleteGroup(group.value.id, true);
    close();
  }
};

const handleReset = () => {
  if (!group.value) return;
  if (confirm("确定要重置此分组的所有设置，恢复为全局默认吗？")) {
    // Keep title and id, reset others
    const { id } = group.value;
    // We need to remove the optional properties from the group object in the store
    // Since we can't easily "delete" properties via partial update, we might need to manually handle this in store
    // Or just set them to undefined if the store handles it.
    // Let's try setting them to undefined.
    store.updateGroup(id, {
      titleColor: undefined,
      titleAnchor: undefined,
      cardLength: undefined,
      iconSize: undefined,
      cardLayout: undefined,
      cardSize: undefined,
      gridGap: undefined,
      columnGap: undefined,
      rowGap: undefined,
      cardBgColor: undefined,
      showCardBackground: undefined,
      iconShape: undefined,
      backgroundImage: undefined,
      backgroundBlur: undefined,
      backgroundMask: undefined,
      autoHideTitle: undefined,
      mobileColumns: undefined,
      mobileGridGap: undefined,
      mobileCardSize: undefined,
      mobileIconSize: undefined,
    });
  }
};

// --- Color Helper ---
const currentBgColor = computed(
  () => group.value?.cardBgColor || store.appConfig.cardBgColor || "#ffffff",
);

const bgHex = computed({
  get: () => {
    const c = currentBgColor.value;
    if (c.startsWith("#")) return c.substring(0, 7);
    if (c.startsWith("rgba") || c.startsWith("rgb")) {
      const rgb = c.match(/\d+/g);
      if (rgb && rgb.length >= 3) {
        const r = parseInt(rgb[0]).toString(16).padStart(2, "0");
        const g = parseInt(rgb[1]!).toString(16).padStart(2, "0");
        const b = parseInt(rgb[2]!).toString(16).padStart(2, "0");
        return `#${r}${g}${b}`;
      }
    }
    return "#ffffff";
  },
  set: (val) => {
    const alpha = bgAlpha.value;
    const r = parseInt(val.slice(1, 3), 16);
    const g = parseInt(val.slice(3, 5), 16);
    const b = parseInt(val.slice(5, 7), 16);
    updateGroup({ cardBgColor: `rgba(${r}, ${g}, ${b}, ${alpha})` });
  },
});

const bgAlpha = computed({
  get: () => {
    const c = currentBgColor.value;
    if (c.startsWith("rgba")) {
      const parts = c.match(/[\d\.]+/g);
      if (parts && parts.length >= 4) {
        return parseFloat(parts[3]!);
      }
    }
    return 1;
  },
  set: (val) => {
    const hex = bgHex.value;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    updateGroup({ cardBgColor: `rgba(${r}, ${g}, ${b}, ${val})` });
  },
});
</script>

<template>
  <OverlayMotion
    :show="show && !!group"
    :z-index="50"
    close-on-overlay
    overlay-class="bg-black/40 backdrop-blur-sm p-4"
    panel-class="max-w-md"
    @close="close"
  >
    <div class="bg-white rounded-2xl shadow-2xl w-full overflow-hidden flex flex-col max-h-[calc(100dvh-2rem)]">
      <!-- Header -->
      <div
        class="px-6 py-4 border-b border-gray-100 flex justify-between items-center bg-gray-50/50"
      >
        <h3 class="text-lg font-bold text-gray-800">分组设置</h3>
        <button aria-label="关闭分组设置" @click="close" class="w-10 h-10 text-gray-400 hover:text-gray-600 text-2xl leading-none">
          &times;
        </button>
      </div>

      <!-- Body -->
      <div class="p-3 sm:p-6 space-y-6 max-h-[70vh] overflow-y-auto overscroll-contain">
        <!-- Group Title -->
        <div>
          <label class="block text-sm font-bold text-gray-600 mb-2">分组标题</label>
          <div class="flex gap-3 mb-3">
            <input
              :value="group.title"
              @input="(e) => updateGroup({ title: (e.target as HTMLInputElement).value })"
              type="text"
              class="flex-1 min-w-0 px-4 py-2 rounded-lg border border-gray-200 focus:border-blue-500 outline-none transition-colors"
            />
            <input
              type="color"
              :value="group.titleColor || store.appConfig.titleColor || '#374151'"
              @input="(e) => updateGroup({ titleColor: (e.target as HTMLInputElement).value })"
              class="w-10 h-10 rounded cursor-pointer border-0 p-0"
              title="标题颜色"
            />
          </div>
          <!-- Auto Hide Title Toggle -->
          <div
            class="flex items-center justify-between bg-gray-50 p-3 rounded-lg border border-gray-100"
          >
            <div class="flex flex-col">
              <span class="text-xs font-bold text-gray-700">自动隐藏分组标题</span>
              <span class="text-[10px] text-gray-400">鼠标悬停时才显示组名和操作按钮</span>
            </div>
            <label class="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                :checked="!!group.autoHideTitle"
                @change="
                  (e) => updateGroup({ autoHideTitle: (e.target as HTMLInputElement).checked })
                "
                class="sr-only peer"
              />
              <div
                class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-500"
              ></div>
            </label>
          </div>
        </div>

        <div class="border-t border-gray-100"></div>

        <!-- Layout -->
        <div>
          <h4 class="text-sm font-bold text-gray-800 mb-4 flex items-center gap-2">
            <span>📐 布局设置</span>
            <span
              v-if="group.cardLayout || group.titleAnchor || group.cardLength != null"
              class="text-[10px] px-2 py-0.5 bg-blue-100 text-blue-600 rounded-full"
              >已自定义</span
            >
          </h4>

          <div class="space-y-4">
            <!-- Card Layout -->
            <div>
              <label class="text-xs font-bold text-gray-500 mb-2 block">卡片布局</label>
              <div class="flex gap-2 bg-gray-100 p-1 rounded-lg">
                <button
                  @click="updateGroup({ cardLayout: 'vertical' })"
                  :aria-pressed="layout === 'vertical'"
                  class="flex-1 min-h-10 text-sm rounded-md transition-all flex items-center justify-center gap-1"
                  :class="
                    layout === 'vertical'
                      ? 'bg-white shadow-sm text-blue-600 font-bold'
                      : 'text-gray-500 hover:text-gray-700'
                  "
                >
                  <span aria-hidden="true" class="text-base">📱</span> 垂直
                </button>
                <button
                  @click="updateGroup({ cardLayout: 'horizontal' })"
                  :aria-pressed="layout === 'horizontal'"
                  class="flex-1 min-h-10 text-sm rounded-md transition-all flex items-center justify-center gap-1"
                  :class="
                    layout === 'horizontal'
                      ? 'bg-white shadow-sm text-blue-600 font-bold'
                      : 'text-gray-500 hover:text-gray-700'
                  "
                >
                  <span aria-hidden="true" class="text-base">💳</span> 水平卡片
                </button>
              </div>
            </div>
            <!-- Mobile Columns Override -->
            <div>
              <label class="text-xs font-bold text-gray-500 mb-2 block">
                移动端分栏
                <span class="font-normal text-gray-400 ml-1">
                  {{ layout === 'horizontal' ? '（仅影响手机端，自动默认 2 栏）' : '（仅影响手机端，主流手机自动 4 栏）' }}
                </span>
              </label>
              <div class="flex gap-1.5 bg-gray-100 p-1 rounded-lg">
                <button
                  v-for="opt in mobileColumnOptions"
                  :key="opt.value"
                  type="button"
                  @click="setMobileColumns(opt.value)"
                  :aria-pressed="currentMobileColumns === opt.value"
                  class="flex-1 min-h-9 text-xs rounded-md transition-all"
                  :class="
                    currentMobileColumns === opt.value
                      ? 'bg-white shadow-sm text-blue-600 font-bold'
                      : 'text-gray-500 hover:text-gray-700'
                  "
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
            <div>
              <div class="flex items-center justify-between mb-2">
                <div class="text-xs font-bold text-gray-600">卡片标题位置</div>
                <button type="button" class="px-2 min-h-10 rounded-lg text-xs bg-gray-100 aria-pressed:bg-blue-50 aria-pressed:text-blue-700"
                  :aria-pressed="!group.titleAnchor" @click="updateGroup({ titleAnchor: undefined })">跟随布局</button>
              </div>
              <div class="flex items-center justify-between gap-2">
                <div class="flex-1 min-w-0 h-32 rounded-xl bg-slate-100 grid grid-cols-1 place-items-center overflow-hidden" inert>
                  <div v-if="group.items[0]" class="title-preview pointer-events-none"
                    :style="layout === 'horizontal' ? { width: cardLength + 'px', aspectRatio: '2.4' } : { width: '148px', height: '144px' }">
                    <CanvasCard :item="group.items[0]" :group="group" :is-edit-mode="false"
                      :process-icon="processIcon" :format-bytes="formatBytes" />
                  </div>
                  <span v-else class="text-xs text-gray-500">暂无卡片</span>
                </div>
                <div role="group" aria-label="卡片标题位置" class="grid grid-cols-3 gap-1 shrink-0">
                  <button v-for="(value, index) in anchors" :key="value" type="button"
                    :title="anchorLabels[index]" :aria-label="anchorLabels[index]" :data-title-anchor="value"
                    :aria-pressed="group.titleAnchor === value"
                    class="h-10 w-11 rounded-lg text-xs bg-gray-100 text-gray-400 hover:bg-blue-100 aria-pressed:bg-blue-600 aria-pressed:text-white"
                    @click="updateGroup({ titleAnchor: value })">●</button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="border-t border-gray-100"></div>

        <!-- Card Style -->
        <div>
          <h4 class="text-sm font-bold text-gray-800 mb-4 flex items-center gap-2">
            <span>🎨 卡片样式</span>
            <span
              v-if="group.cardBgColor || group.showCardBackground !== undefined || group.iconShape"
              class="text-[10px] px-2 py-0.5 bg-purple-100 text-purple-600 rounded-full"
              >已自定义</span
            >
          </h4>

          <div class="space-y-4">
            <!-- Background Toggle & Color & Title Color -->
            <div class="flex items-center justify-between">
              <div>
                <div class="text-xs font-bold text-gray-600">卡片外观</div>
                <div class="text-[10px] text-gray-400">背景色 / 字体颜色</div>
              </div>
              <div class="flex items-center gap-3">
                <!-- Card Title Color -->
                <div class="flex flex-col items-center gap-1" title="卡片标题颜色">
                  <span class="text-[10px] text-gray-400">文字</span>
                  <input
                    type="color"
                    :value="group.cardTitleColor || store.appConfig.cardTitleColor || '#111827'"
                    @input="
                      (e) => updateGroup({ cardTitleColor: (e.target as HTMLInputElement).value })
                    "
                    class="w-6 h-6 rounded-full cursor-pointer border-0 p-0 overflow-hidden shadow-sm"
                  />
                </div>

                <div class="w-px h-8 bg-gray-200 mx-1"></div>

                <!-- Card Background Color -->
                <div class="flex flex-col items-center gap-1" title="卡片背景颜色">
                  <span class="text-[10px] text-gray-400">背景</span>
                  <input
                    v-if="group.showCardBackground ?? store.appConfig.showCardBackground"
                    type="color"
                    v-model="bgHex"
                    class="w-6 h-6 rounded-full cursor-pointer border-0 p-0 overflow-hidden shadow-sm"
                  />
                </div>

                <!-- Opacity Slider -->
                <div
                  class="flex flex-col items-center gap-1 w-16"
                  v-if="group.showCardBackground ?? store.appConfig.showCardBackground"
                >
                  <span class="text-[10px] text-gray-400"
                    >透明度 {{ Math.round(bgAlpha * 100) }}%</span
                  >
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    v-model.number="bgAlpha"
                    class="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-blue-400"
                  />
                </div>

                <!-- Show Background Toggle -->
                <div class="flex flex-col items-center gap-1">
                  <span class="text-[10px] text-gray-400">显示</span>
                  <label class="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      :checked="group.showCardBackground ?? store.appConfig.showCardBackground"
                      @change="
                        (e) =>
                          updateGroup({
                            showCardBackground: (e.target as HTMLInputElement).checked,
                          })
                      "
                      class="sr-only peer"
                    />
                    <div
                      class="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-500"
                    ></div>
                  </label>
                </div>
              </div>
            </div>

            <!-- Group Card Background Image -->
            <div class="border-t border-gray-100 pt-4">
              <label class="text-xs font-bold text-gray-500 mb-2 block">
                卡片背景图
                <span class="text-[10px] font-normal text-gray-400">(应用到组内所有卡片)</span>
              </label>
              <div class="space-y-3">
                <div class="flex items-center gap-2">
                  <input
                    :value="group.backgroundImage"
                    @input="
                      (e) => updateGroup({ backgroundImage: (e.target as HTMLInputElement).value })
                    "
                    type="text"
                    placeholder="背景图 URL..."
                    class="flex-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm outline-none focus:border-blue-500"
                  />
                  <button
                    v-if="group.backgroundImage"
                    @click="updateGroup({ backgroundImage: '' })"
                    class="text-gray-400 hover:text-red-500 px-2"
                    title="清除背景"
                  >
                    ✕
                  </button>
                </div>

                <IconUploader
                  :modelValue="group.backgroundImage"
                  @update:modelValue="(val) => updateGroup({ backgroundImage: val })"
                  :crop="false"
                  :uploadOnly="true"
                  :previewStyle="{
                    filter: `blur(${group.backgroundBlur ?? 6}px)`,
                    transform: 'scale(1.1)',
                  }"
                  :overlayStyle="{
                    backgroundColor: `rgba(0,0,0,${group.backgroundMask ?? 0.3})`,
                  }"
                />

                <div
                  v-if="group.backgroundImage"
                  class="grid grid-cols-2 gap-4 mt-2 p-3 bg-gray-50 rounded-lg"
                >
                  <div>
                    <label class="block text-[10px] text-gray-400 mb-1 flex justify-between">
                      <span>模糊半径</span>
                      <span>{{ group.backgroundBlur ?? 6 }}px</span>
                    </label>
                    <input
                      type="range"
                      :value="group.backgroundBlur ?? 6"
                      @input="
                        (e) =>
                          updateGroup({
                            backgroundBlur: parseInt((e.target as HTMLInputElement).value),
                          })
                      "
                      min="0"
                      max="20"
                      step="1"
                      class="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-blue-400"
                    />
                  </div>
                  <div>
                    <label class="block text-[10px] text-gray-400 mb-1 flex justify-between">
                      <span>遮罩浓度</span>
                      <span>{{ Math.round((group.backgroundMask ?? 0.3) * 100) }}%</span>
                    </label>
                    <input
                      type="range"
                      :value="group.backgroundMask ?? 0.3"
                      @input="
                        (e) =>
                          updateGroup({
                            backgroundMask: parseFloat((e.target as HTMLInputElement).value),
                          })
                      "
                      min="0"
                      max="1"
                      step="0.1"
                      class="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-blue-400"
                    />
                  </div>
                </div>
              </div>
            </div>

            <!-- Icon Shape -->
            <div>
              <label class="text-xs font-bold text-gray-500 mb-2 block">图标形状</label>
              <div class="flex gap-3 items-center">
                <select
                  :value="group.iconShape || store.appConfig.iconShape"
                  @change="(e) => updateGroup({ iconShape: (e.target as HTMLInputElement).value })"
                  class="flex-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm outline-none focus:border-blue-500"
                >
                  <option value="none">无形状</option>
                  <option value="hidden">不使用图标</option>
                  <option value="rounded">圆角矩形</option>
                  <option value="square">方形</option>
                  <option value="circle">圆形</option>
                  <option value="leaf">叶形</option>
                  <option value="diamond">菱形</option>
                  <option value="pentagon">五角形</option>
                  <option value="hexagon">六边形</option>
                  <option value="octagon">八边形</option>
                </select>
                <div class="w-10 h-10 flex items-center justify-center bg-gray-100 rounded-lg">
                  <IconShape
                    :shape="group.iconShape || store.appConfig.iconShape"
                    :size="24"
                    bgClass="fill-blue-500"
                    icon=""
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="border-t border-gray-100"></div>

        <!-- Actions -->
        <div class="space-y-3">
          <button
            @click="handleReset"
            class="w-full py-2.5 rounded-xl text-sm font-bold text-gray-600 bg-gray-100 hover:bg-gray-200 transition-colors flex items-center justify-center gap-2"
          >
            <span>🔄</span> 恢复默认设置
          </button>

          <button
            @click="handleDeleteGroup"
            class="w-full py-2.5 rounded-xl text-sm font-bold text-red-600 bg-red-50 hover:bg-red-100 transition-colors flex items-center justify-center gap-2"
          >
            <span>🗑️</span> 删除此分组
          </button>
        </div>
      </div>
    </div>
  </OverlayMotion>
</template>

<style scoped>
.title-preview {
  zoom: 0.65;
  min-width: 0;
  max-width: 94%;
  --card-bg-color: white;
  --card-border-color: #e2e8f0;
}
input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  height: 16px;
  width: 16px;
  border-radius: 50%;
  background: #3b82f6;
  cursor: pointer;
  margin-top: -6px;
}
input[type="range"]::-webkit-slider-runnable-track {
  width: 100%;
  height: 4px;
  cursor: pointer;
  background: #e5e7eb;
  border-radius: 2px;
}
</style>
