<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useMainStore } from "@/stores/main";
import type { WidgetConfig } from "@/types";
import OverlayMotion from "@/components/base/OverlayMotion.vue";
import DockerManagePanel from "./DockerManagePanel.vue";

const props = defineProps<{
  show: boolean;
  widget?: WidgetConfig;
}>();

const emit = defineEmits<{
  (e: "update:show", val: boolean): void;
}>();

const store = useMainStore();
const currentHour = ref(new Date().getHours());
let hourTimer: number | null = null;

onMounted(() => {
  hourTimer = window.setInterval(() => {
    currentHour.value = new Date().getHours();
  }, 60000);
});

onUnmounted(() => {
  if (hourTimer) clearInterval(hourTimer);
});

const isNightDaylightMode = computed(() => {
  const isNight = currentHour.value >= 18 || currentHour.value < 6;
  return Boolean(store.appConfig.daylightModeEnabled && isNight);
});

const close = () => emit("update:show", false);
</script>

<template>
  <OverlayMotion
    :show="show"
    :z-index="85"
    close-on-overlay
    overlay-class="bg-black/45 backdrop-blur-sm p-3 sm:p-5"
    panel-class="w-full max-w-[95vw] xl:max-w-[1240px]"
    @close="close"
  >
    <div
      class="w-full h-[86vh] max-h-[860px] rounded-2xl shadow-2xl overflow-hidden flex flex-col border"
      :class="
        isNightDaylightMode
          ? 'bg-slate-900/90 backdrop-blur-xl border-white/15 text-slate-100'
          : 'bg-white border-gray-200/80 text-gray-900'
      "
    >
      <!-- Modal Header -->
      <div
        class="px-5 py-3.5 border-b flex items-center justify-between shrink-0"
        :class="isNightDaylightMode ? 'border-white/10 bg-slate-900/60' : 'border-gray-100 bg-gray-50/70'"
      >
        <div class="flex items-center gap-2.5">
          <span class="text-xl">🐳</span>
          <div>
            <h3 class="text-base font-bold leading-tight">Docker 容器管理中心</h3>
            <p class="text-[11px] opacity-65">
              管理容器生命周期、实时资源、日志详情、镜像网络与桌面容器卡片绑定
            </p>
          </div>
        </div>
        <button
          type="button"
          @click="close"
          aria-label="关闭 Docker 管理台"
          class="w-8 h-8 rounded-full flex items-center justify-center transition-colors text-lg"
          :class="
            isNightDaylightMode
              ? 'bg-white/10 hover:bg-red-500/80 text-slate-200 hover:text-white'
              : 'bg-gray-100 hover:bg-red-50 text-gray-500 hover:text-red-500'
          "
        >
          &times;
        </button>
      </div>

      <!-- Full Spacious Body -->
      <div class="flex-1 min-h-0 p-4 sm:p-5 flex flex-col overflow-hidden">
        <DockerManagePanel
          v-if="show"
          :widget="widget"
          :is-night="isNightDaylightMode"
          class="flex-1 min-h-0"
        />
      </div>
    </div>
  </OverlayMotion>
</template>
