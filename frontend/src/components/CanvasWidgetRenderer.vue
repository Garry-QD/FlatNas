<script setup lang="ts">
import { defineAsyncComponent, type Component, type AsyncComponentLoader } from "vue";
import type { WidgetConfig } from "@/types";

const loadAsync = <T extends Component>(loader: AsyncComponentLoader<T>) =>
  defineAsyncComponent({ loader });

const BookmarkWidget = loadAsync(() => import("./BookmarkWidget.vue"));
const MemoWidget = loadAsync(() => import("./MemoWidget.vue"));
const TodoWidget = loadAsync(() => import("./TodoWidget.vue"));
const CalculatorWidget = loadAsync(() => import("./CalculatorWidget.vue"));
const MusicWidget = loadAsync(() => import("./MusicWidget.vue"));
const HotWidget = loadAsync(() => import("./HotWidget.vue"));
const ClockWeatherWidget = loadAsync(() => import("./ClockWeatherWidget.vue"));
const RssWidget = loadAsync(() => import("./RssWidget.vue"));
const IframeWidget = loadAsync(() => import("./IframeWidget.vue"));
const SimpleWeatherWidget = loadAsync(() => import("./SimpleWeatherWidget.vue"));
const CalendarWidget = loadAsync(() => import("./CalendarWidget.vue"));
const ClockWidget = loadAsync(() => import("./ClockWidget.vue"));
const CountdownWidget = loadAsync(() => import("./CountdownWidget.vue"));
const CountUpWidget = loadAsync(() => import("./CountUpWidget.vue"));
const DockerWidget = loadAsync(() => import("./DockerWidget.vue"));
const SystemStatusWidget = loadAsync(() => import("./SystemStatusWidget.vue"));
const CustomCssWidget = loadAsync(() => import("./CustomCssWidget.vue"));
const AmapWeatherWidget = loadAsync(() => import("./AmapWeatherWidget.vue"));
const FileTransferWidget = loadAsync(() => import("./FileTransferWidget.vue"));

export interface IpInfoState {
  wanIp: string;
  lanIp: string;
  location: string;
  clientIp: string;
  clientIpSource: string;
  baiduLatency: string;
}

defineProps<{
  widget: WidgetConfig;
  isEditMode: boolean;
  effectiveIsLan: boolean;
  ipInfo: IpInfoState;
  formattedLocation: string;
  hasWanIp: boolean;
  hasLanIp: boolean;
  displayIp: string;
  copiedToast: string;
  copyToClipboard: (text: string) => void;
  fetchIp: (force?: boolean) => void;
}>();
</script>

<template>
  <ClockWidget v-if="widget.type === 'clock'" :widget="widget" />
  <SimpleWeatherWidget v-else-if="widget.type === 'weather'" :widget="widget" />
  <CalendarWidget v-else-if="widget.type === 'calendar'" :widget="widget" />
  <MemoWidget v-else-if="widget.type === 'memo'" :widget="widget" />
  <TodoWidget v-else-if="widget.type === 'todo'" :widget="widget" />
  <MusicWidget v-else-if="widget.type === 'music'" :widget="widget" />
  <CalculatorWidget v-else-if="widget.type === 'calculator'" />
  <div
    v-else-if="widget.type === 'ip'"
    class="w-full h-full p-3 rounded-2xl backdrop-blur border border-white/10 flex flex-col items-center transition-colors text-center text-white"
    :style="{
      backgroundColor: `rgba(0,0,0,${Math.min(0.85, Math.max(0.15, widget.opacity ?? 0.35))})`,
      color: '#fff',
    }"
  >
    <div
      v-if="formattedLocation"
      class="text-[19px] font-medium sm:font-bold w-full truncate flex-1 flex items-center justify-center -mt-px"
      :title="ipInfo.location ? '服务器公网出口（估算） · ' + ipInfo.location : formattedLocation"
    >
      {{ formattedLocation }}
    </div>
    <div v-if="hasWanIp" class="flex items-center justify-center gap-2 w-full flex-1">
      <span class="text-[12px] opacity-70 uppercase">外网</span>
      <button
        class="max-w-full font-mono font-medium sm:font-bold leading-tight text-center select-text break-all hover:opacity-90 transition-opacity text-xl"
        type="button"
        title="点击复制外网 IP"
        @click.stop="copyToClipboard(ipInfo.wanIp)"
      >
        {{ ipInfo.wanIp }}
      </button>
    </div>
    <div v-if="hasLanIp" class="flex items-center justify-center gap-2 w-full flex-1">
      <span class="text-[10px] opacity-50 uppercase">内网</span>
      <button
        class="max-w-full font-mono font-medium leading-tight text-center select-text break-all opacity-70 hover:opacity-90 transition-opacity text-sm"
        type="button"
        title="点击复制内网 IP"
        @click.stop="copyToClipboard(ipInfo.lanIp)"
      >
        {{ ipInfo.lanIp }}
      </button>
    </div>
    <div v-if="!hasWanIp && !hasLanIp" class="flex items-center justify-center gap-2 w-full flex-1">
      <span class="text-2xl font-mono opacity-60">{{ displayIp }}</span>
    </div>

    <div class="flex items-center justify-center gap-2 w-full flex-1">
      <span class="text-[12px] opacity-70 uppercase">PING测试</span>
      <div
        class="text-base font-mono font-medium text-white/90 bg-white/20 backdrop-blur-sm border border-white/20 px-2 py-0.5 rounded"
      >
        {{ ipInfo.baiduLatency }}
      </div>
      <button
        @click.stop="fetchIp(true)"
        class="text-[12px] text-white/80 bg-white/20 px-2.5 py-0.5 rounded hover:bg-white/30 transition-colors"
      >
        刷新
      </button>
    </div>

    <div v-if="copiedToast" class="text-[11px] opacity-80 -mt-1">
      {{ copiedToast }}
    </div>
  </div>
  <CountdownWidget v-else-if="widget.type === 'countdown'" :widget="widget" />
  <CountUpWidget v-else-if="widget.type === 'countup'" :widget="widget" />
  <IframeWidget
    v-else-if="widget.type === 'iframe'"
    :widget="widget"
    :is-lan-mode="effectiveIsLan"
    :is-edit-mode="isEditMode"
  />
  <BookmarkWidget v-else-if="widget.type === 'bookmarks'" :widget="widget" />
  <HotWidget v-else-if="widget.type === 'hot'" :widget="widget" :is-edit-mode="isEditMode" />
  <ClockWeatherWidget v-else-if="widget.type === 'clockweather'" :widget="widget" />
  <AmapWeatherWidget v-else-if="widget.type === 'amap-weather'" :widget="widget" />
  <RssWidget v-else-if="widget.type === 'rss'" :widget="widget" />
  <DockerWidget v-else-if="widget.type === 'docker'" :widget="widget" />
  <SystemStatusWidget v-else-if="widget.type === 'system-status'" :widget="widget" />
  <CustomCssWidget v-else-if="widget.type === 'custom-css'" :widget="widget" />
  <FileTransferWidget v-else-if="widget.type === 'file-transfer'" :widget="widget" />
</template>
