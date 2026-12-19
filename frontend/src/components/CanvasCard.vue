<script setup lang="ts">
import { computed } from "vue";
import type { NavGroup, NavItem } from "@/types";
import { useMainStore } from "@/stores/main";
import IconShape from "./IconShape.vue";
import { canvasIconScale, canvasIconShape, canvasIconText } from "@/utils/canvasIcon";

export interface ContainerStatusInfo {
  state: string;
  hasUpdate?: boolean;
  stats?: {
    cpuPercent: number;
    memPercent: number;
    memUsage: number;
    netIO?: { rx: number; tx: number };
    blockIO?: { read: number; write: number };
  };
}

const props = defineProps<{
  item: NavItem;
  compact?: boolean;
  isFreeCanvas?: boolean;
  group?: NavGroup;
  isEditMode: boolean;
  mobileScale?: number;
  mobileCardMode?: "vertical" | "horizontal";
  iconSizeOverride?: number;
  containerStatus?: ContainerStatusInfo;
  isUpdating?: boolean;
  processIcon: (icon: string) => string;
  formatBytes: (bytes: number, decimals?: number) => string;
}>();

const emit = defineEmits<{
  (e: "card-click", item: NavItem): void;
  (e: "card-contextmenu", event: MouseEvent, item: NavItem, groupId?: string): void;
  (e: "card-contextmenu-pointerdown", event: MouseEvent, item: NavItem, groupId?: string): void;
  (e: "card-pointerdown", event: PointerEvent, item: NavItem, groupId?: string): void;
  (e: "card-pointermove", event: PointerEvent): void;
  (e: "card-pointerup"): void;
  (e: "card-touchstart", event: TouchEvent, item: NavItem, groupId?: string): void;
  (e: "card-touchmove", event: TouchEvent): void;
  (e: "card-touchend"): void;
  (e: "open-backup", url: string | { name?: string; url: string }): void;
}>();

const store = useMainStore();

const cardLayout = computed(
  () => props.isFreeCanvas ? "canvas" : props.group?.cardLayout || store.appConfig.cardLayout || "vertical",
);
const isHorizontal = computed(() => cardLayout.value === "horizontal");
const titleAnchor = computed(() => props.isFreeCanvas ? undefined : props.group?.titleAnchor);

const showCardBackground = computed(
  () => !props.isFreeCanvas && (props.group?.showCardBackground ?? store.appConfig.showCardBackground ?? true),
);

const iconShape = computed(() => props.isFreeCanvas
  ? canvasIconShape(props.item.canvasIconShape)
  : props.group?.iconShape || store.appConfig.iconShape || "rounded");

const effectiveIconSize = computed(() => {
  if (props.isFreeCanvas) return 100; // SVG viewBox units. Actual size follows the grid cell.
  if (typeof props.iconSizeOverride === "number") {
    return props.iconSizeOverride;
  }
  const base = props.group?.iconSize ?? store.appConfig.iconSize ?? 48;
  if (isHorizontal.value) return base;
  const modeScale = showCardBackground.value === false ? 0.85 : 1;
  return Math.round(base * modeScale);
});
const mobileHorizScaleStyle = computed(() => {
  if (props.mobileCardMode !== "horizontal" || props.mobileScale == null) return {};
  const s = props.mobileScale;
  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
  return {
    "--m-pad-x": `${Math.round(clamp(10 * s, 6, 20))}px`,
    "--m-pad-y": `${Math.round(clamp(7 * s, 4, 16))}px`,
    "--m-gap": `${Math.round(clamp(8 * s, 4, 16))}px`,
    "--m-title-size": `${Math.round(clamp(13 * s, 11, 19))}px`,
    "--m-sub-size": `${Math.round(clamp(10 * s, 9, 14))}px`,
  };
});
const showIcon = computed(() => iconShape.value !== "hidden" && effectiveIconSize.value > 0);

const shapeClass = computed(() => {
  const shape = iconShape.value;
  if (shape === "circle" || shape === "rounded") return "rounded-2xl";
  if (shape === "leaf") return "rounded-tl-3xl rounded-br-3xl rounded-tr-md rounded-bl-md";
  return "rounded-lg";
});

const hoverEffectClass = computed(() => {
  if (props.isEditMode) return "";
  const eff = store.appConfig.mouseHoverEffect;
  if (props.isFreeCanvas && eff === "lift") return "hover:-translate-y-1";
  if (props.isFreeCanvas && eff === "glow") return "canvas-glow";
  if (eff === "lift") return "hover:-translate-y-1 hover:shadow-lg";
  if (eff === "glow") return "hover:shadow-[0_0_15px_rgba(168,85,247,0.5)]";
  if (eff === "none") return "";
  return "hover:scale-[1.03] active:scale-[0.97]";
});

const resolvedBgImage = computed(() => props.isFreeCanvas ? undefined : props.item.backgroundImage || props.group?.backgroundImage);
const resolvedBgBlur = computed(() =>
  props.item.backgroundImage ? (props.item.backgroundBlur ?? 6) : (props.group?.backgroundBlur ?? 6),
);
const resolvedBgMask = computed(() =>
  props.item.backgroundImage ? (props.item.backgroundMask ?? 0.3) : (props.group?.backgroundMask ?? 0.3),
);

const primaryTitleColor = computed(() => {
  if (props.item.titleColor) return props.item.titleColor;
  if (props.isFreeCanvas) return "#ffffff";
  if (resolvedBgImage.value) return "#ffffff";
  if (props.group?.cardTitleColor) return props.group.cardTitleColor;
  if (showCardBackground.value === false && (store.appConfig.background || store.appConfig.solidBackgroundColor)) {
    return "#ffffff";
  }
  return store.appConfig.cardTitleColor || "#111827";
});

const secondaryTextColor = computed(() => {
  if (resolvedBgImage.value) return "#e5e7eb";
  return props.group?.cardTitleColor || store.appConfig.cardTitleColor || "#4b5563";
});

const cardBackgroundStyle = computed(() => {
  if (showCardBackground.value === false) return "transparent";
  return props.group?.cardBgColor || store.appConfig.cardBgColor || "var(--card-bg-color)";
});
</script>

<template>
  <div
    @click="emit('card-click', item)"
    @mousedown.right.prevent.stop="emit('card-contextmenu-pointerdown', $event, item, group?.id)"
    @contextmenu.prevent.stop="emit('card-contextmenu', $event, item, group?.id)"
    @pointerdown="emit('card-pointerdown', $event, item, group?.id)"
    @pointermove="emit('card-pointermove', $event)"
    @pointerup="emit('card-pointerup')"
    @pointercancel="emit('card-pointerup')"
    @touchstart="emit('card-touchstart', $event, item, group?.id)"
    @touchmove="emit('card-touchmove', $event)"
    @touchend="emit('card-touchend')"
    @touchcancel="emit('card-touchend')"
    class="card-item div-card-click-target w-full h-full flex items-center justify-center transition-all select-none relative group"
    :data-title-position="titleAnchor"
    :data-layout="compact && !isFreeCanvas ? 'compact' : cardLayout"
    :data-horizontal="isHorizontal || undefined"
    :data-mobile-card="mobileCardMode || undefined"
    :data-editing="isEditMode || undefined"
    :class="[
      isUpdating ? 'opacity-50 pointer-events-none !cursor-not-allowed animate-pulse ring-2 ring-yellow-400' : '',
      isEditMode ? 'cursor-move' : 'cursor-pointer hover:z-[20]',
      isFreeCanvas ? 'flex-col' : isHorizontal ? 'flex-row px-3.5 py-2.5 gap-3 justify-start' : 'flex-col justify-center p-2',
      !isFreeCanvas && shapeClass,
      showCardBackground === false ? '' : 'border backdrop-blur-sm',
      hoverEffectClass,
    ]"
    :style="{
      '--canvas-scale': isFreeCanvas ? canvasIconScale(item.canvasIconScale) / 100 : undefined,
      '--icon-size': showIcon ? effectiveIconSize + 'px' : '0px',
      '--icon-gap': showIcon ? '10px' : '0px',
      backgroundColor: cardBackgroundStyle,
      borderColor: showCardBackground === false ? 'transparent' : 'var(--card-border-color)',
      ...mobileHorizScaleStyle,
    }"
  >
    <!-- Background Layer -->
    <div
      v-if="resolvedBgImage"
      class="absolute inset-0 z-0 pointer-events-none overflow-hidden rounded-[inherit]"
    >
      <div
        class="absolute inset-0 bg-cover bg-center transition-all duration-300"
        :style="{
          backgroundImage: `url('${store.getAssetUrl(resolvedBgImage)}')`,
          filter: `blur(${resolvedBgBlur}px)`,
          transform: 'scale(1.1)',
        }"
      ></div>
      <div
        class="absolute inset-0"
        :style="{ backgroundColor: `rgba(0,0,0,${resolvedBgMask})` }"
      ></div>
    </div>

    <!-- Docker Stats Background Bars -->
    <div
      v-if="containerStatus && !isFreeCanvas"
      class="absolute inset-0 z-0 pointer-events-none overflow-hidden rounded-[inherit]"
    >
      <div
        v-if="containerStatus.hasUpdate && !isUpdating"
        class="absolute top-1.5 left-1.5 w-2.5 h-2.5 rounded-full bg-red-500 z-50 shadow-[0_0_4px_rgba(239,68,68,0.8)] border border-white/40 animate-pulse"
        title="Container Image Update Available"
      ></div>

      <div
        v-if="isUpdating"
        class="absolute inset-0 z-[60] flex items-center justify-center bg-black/10 backdrop-blur-[1px]"
      >
        <div class="animate-spin w-8 h-8 border-4 border-yellow-400 border-t-transparent rounded-full"></div>
      </div>

      <div class="absolute top-0 right-0 w-full h-1/2 bg-transparent opacity-20">
        <div
          class="absolute top-0 right-0 h-full bg-blue-500 transition-all duration-1000 ease-out"
          :style="{
            width: Math.min(100, Math.max(0, containerStatus.stats?.cpuPercent || 0)) + '%',
          }"
        ></div>
      </div>

      <div class="absolute bottom-0 left-0 w-full h-1/2 bg-transparent opacity-20">
        <div
          class="absolute top-0 left-0 h-full bg-green-500 transition-all duration-1000 ease-out"
          :style="{
            width: Math.min(100, Math.max(0, containerStatus.stats?.memPercent || 0)) + '%',
          }"
        ></div>
      </div>
    </div>

    <!-- Icon -->
    <div
      v-if="showIcon"
      class="card-icon relative flex items-center justify-center flex-shrink-0 transition-all duration-300 z-10"
      :class="!isFreeCanvas && !isHorizontal && !titleAnchor && !compact ? 'mb-1.5' : ''"
      :data-has-backups="isFreeCanvas && (item.backupUrls?.length || item.backupLanUrls?.length) ? '' : undefined"
    >
      <div class="absolute inset-0 overflow-hidden flex items-center justify-center rounded-[inherit]">
        <IconShape
          :shape="iconShape"
          :size="effectiveIconSize"
          :canvas="isFreeCanvas"
          :imgScale="isFreeCanvas ? 100 : item.iconSize"
          :bgClass="
            item.color &&
            !item.color.includes('sky') &&
            item.color !== '#000000' &&
            item.color !== 'bg-black'
              ? item.color
              : 'bg-white'
          "
          :icon="processIcon(item.icon || (isFreeCanvas ? canvasIconText(item.title) : ''))"
          class="transition-all duration-300 relative z-10 w-full h-full"
          :class="resolvedBgImage ? 'drop-shadow-lg' : ''"
        />
      </div>

      <!-- Container Status Dot -->
      <span v-if="isFreeCanvas && containerStatus?.hasUpdate && !isUpdating"
        class="absolute top-0 right-0 z-20 w-2.5 h-2.5 bg-red-500 rounded-full ring-1 ring-white" title="可更新镜像" />
      <div
        v-if="containerStatus"
        class="absolute -bottom-1 -right-1 w-3 h-3 rounded-full border-2 border-white z-20"
        :class="containerStatus.state === 'running' ? 'bg-green-500' : 'bg-gray-400'"
        :title="containerStatus.state"
      ></div>

      <!-- Backup WAN URLs -->
      <div
        v-if="item.backupUrls && item.backupUrls.length > 0"
        class="absolute -top-1 -left-3 z-20 flex flex-col gap-0.5 pointer-events-auto"
      >
        <div
          v-for="(url, idx) in item.backupUrls"
          :key="'wan-' + idx"
          @click.stop="emit('open-backup', url)"
          class="flex items-center justify-center rounded-full bg-blue-600 text-white font-sans font-bold cursor-pointer hover:scale-110 hover:bg-blue-500 transition-all shadow-sm border border-white/50"
          :style="{
            width: Math.max(16, effectiveIconSize * 0.22) + 'px',
            height: Math.max(16, effectiveIconSize * 0.22) + 'px',
            fontSize: Math.max(10, effectiveIconSize * 0.14) + 'px',
            lineHeight: 1,
          }"
          :title="typeof url === 'string' ? '外网: ' + url : url.name || '外网: ' + url.url"
        >
          {{ idx + 1 }}
        </div>
      </div>

      <!-- Backup LAN URLs -->
      <div
        v-if="item.backupLanUrls && item.backupLanUrls.length > 0"
        class="absolute -top-1 -right-3 z-20 flex flex-col gap-0.5 pointer-events-auto"
      >
        <div
          v-for="(url, idx) in item.backupLanUrls"
          :key="'lan-' + idx"
          @click.stop="emit('open-backup', url)"
          class="flex items-center justify-center rounded-full bg-green-600 text-white font-sans font-bold cursor-pointer hover:scale-110 hover:bg-green-500 transition-all shadow-sm border border-white/50"
          :style="{
            width: Math.max(16, effectiveIconSize * 0.22) + 'px',
            height: Math.max(16, effectiveIconSize * 0.22) + 'px',
            fontSize: Math.max(10, effectiveIconSize * 0.14) + 'px',
            lineHeight: 1,
          }"
          :title="typeof url === 'string' ? '内网: ' + url : url.name || '内网: ' + url.url"
        >
          {{ idx + 1 }}
        </div>
      </div>
    </div>

    <!-- Horizontal Mode Text -->
    <div
      v-if="isHorizontal"
      class="card-caption flex-1 flex flex-col h-full justify-center gap-0.5 overflow-hidden relative z-10 min-w-0"
    >
      <div
        :class="[
          item.description1 || item.description2 || item.description3 ? 'text-xs' : '',
          'truncate font-medium leading-tight flex justify-between items-center',
        ]"
        :style="{
          color: primaryTitleColor,
          fontSize: group?.cardTitleSize ? group.cardTitleSize + 'px' : undefined,
          textShadow: resolvedBgImage ? '0 1px 2px rgba(0,0,0,0.8)' : 'none',
          opacity: item.description1 || (!item.description2 && !item.description3) ? 1 : 0.5,
        }"
      >
        <span data-card-title class="truncate flex-1" :title="item.description1 || item.title">{{ item.description1 || item.title }}</span>
      </div>

      <div
        v-if="containerStatus"
        class="flex flex-col gap-0.5 text-[10px] mt-0.5 w-full opacity-90 leading-none font-mono"
        :style="{
          color: primaryTitleColor,
          textShadow: resolvedBgImage ? '0 1px 2px rgba(0,0,0,0.8)' : 'none',
        }"
      >
        <div class="flex justify-between items-center" title="Network I/O (RX/TX)">
          <span class="font-bold opacity-70">NET</span>
          <span class="font-mono truncate ml-1">
            <template v-if="containerStatus.stats">
              ↓{{ formatBytes(containerStatus.stats.netIO?.rx || 0, 0) }}/s
            </template>
            <template v-else>--</template>
          </span>
        </div>
        <div class="flex justify-between items-center" title="Block I/O (Read/Write)">
          <span class="font-bold opacity-70">IO</span>
          <span class="font-mono truncate ml-1">
            <template v-if="containerStatus.stats">
              R{{ formatBytes(containerStatus.stats.blockIO?.read || 0, 0) }}/s
            </template>
            <template v-else>--</template>
          </span>
        </div>
      </div>

      <div
        v-if="item.description2"
        class="text-[10px] truncate leading-tight opacity-80"
        :style="{
          color: secondaryTextColor,
          textShadow: resolvedBgImage ? '0 1px 2px rgba(0,0,0,0.8)' : 'none',
        }"
      >
        {{ item.description2 }}
      </div>
      <div
        v-if="item.description3"
        class="text-[10px] truncate leading-tight opacity-70"
        :style="{
          color: secondaryTextColor,
          textShadow: resolvedBgImage ? '0 1px 2px rgba(0,0,0,0.8)' : 'none',
        }"
      >
        {{ item.description3 }}
      </div>
    </div>

    <!-- Vertical Mode Text -->
    <span
      v-else
      data-card-title
      :title="item.title"
      class="card-caption font-medium truncate relative z-10 text-center px-1.5 w-full text-sm"
      :style="{
        color: primaryTitleColor,
        fontSize: !isFreeCanvas && group?.cardTitleSize ? group.cardTitleSize + 'px' : undefined,
        textShadow: isFreeCanvas ? undefined : resolvedBgImage ? '0 2px 4px rgba(0,0,0,0.8)' : 'none',
      }"
    >
      {{ item.title }}
    </span>
  </div>
</template>

<style scoped>
.card-item { container-type: size; }
.card-item[data-layout="compact"] {
  flex-direction: row;
  padding: 4px 8px;
  gap: 4px;
}
[data-layout="compact"]:not([data-title-position]) > span.card-caption { width: auto; }
.card-icon, .card-caption {
  --fitted-icon: min(var(--icon-size), 100cqh, 32cqw);
  --icon-space: calc(var(--fitted-icon) + var(--icon-gap));
  min-width: 0;
}
[data-horizontal] > :is(.card-icon, .card-caption) {
  --fitted-icon: min(var(--icon-size), 100cqh, 62cqw);
}
[data-title-position$="-center"] > :is(.card-icon, .card-caption) {
  --fitted-icon: min(var(--icon-size), 100cqh, 23cqw);
}
.card-icon {
  width: var(--fitted-icon);
  height: var(--fitted-icon);
}
/* Size the complete mask and icon from the available cell, reserving one title line. */
[data-layout="canvas"] > .card-icon {
  --fitted-icon: calc(min(var(--canvas-width, 94cqw), max(0px, 100cqh - 27px)) * var(--canvas-scale));
  margin-bottom: 5px;
  filter: drop-shadow(0 2px 4px rgb(0 0 0 / .24));
}
[data-layout="canvas"] > .card-icon[data-has-backups] {
  --canvas-width: max(16px, 100cqw - 24px);
}
[data-layout="canvas"] > .card-caption {
  flex: none;
  font-size: clamp(12px, 12cqmin, 16px);
  line-height: 18px;
  font-weight: 600;
  text-shadow: 0 1px 3px rgb(0 0 0 / .85), 0 0 8px rgb(0 0 0 / .45);
}
.canvas-glow:hover > .card-icon {
  filter: drop-shadow(0 0 8px rgb(168 85 247 / .75));
}
@container (max-height: 70px) and (min-aspect-ratio: 3/2) {
  [data-layout="canvas"] > .card-icon {
    --fitted-icon: calc(min(88cqh, 46cqw) * var(--canvas-scale));
    position: absolute;
    left: 3cqw;
    margin: 0;
  }
  [data-layout="canvas"] > .card-caption {
    padding-left: calc(3cqw + min(88cqh, 46cqw) * var(--canvas-scale) + 5px);
  }
}
.card-icon :deep(.relative.overflow-hidden), .card-icon :deep(svg) {
  width: 100% !important;
  height: 100% !important;
}
.card-item[data-layout="vertical"]:not([data-title-position]) .card-icon {
  --fitted-icon: min(var(--icon-size), max(0px, 100cqh - 28px), 100cqw);
}
/* An explicit title position uses the card's entire content box as its reference. */
.card-item[data-title-position] {
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  gap: 0;
}
[data-title-position] > :is(.card-icon, .card-caption) { grid-area: 1 / 1; }
[data-title-position] > .card-icon { place-self: center start; }
[data-title-position] > .card-caption {
  height: auto;
  max-height: 100%;
  width: calc(100% - var(--icon-space));
  place-self: center end;
  text-align: right;
}
[data-title-position$="-left"] > .card-icon { justify-self: end; }
[data-title-position$="-left"] > .card-caption { justify-self: start; text-align: left; }
[data-title-position$="-center"] > .card-caption {
  width: calc(100% - 2 * var(--icon-space));
  justify-self: center;
  text-align: center;
}
[data-title-position^="top-"] > .card-caption { align-self: start; }
[data-title-position^="bottom-"] > .card-caption { align-self: end; }
[data-layout="vertical"][data-title-position]:not([data-title-position^="middle-"]) > .card-caption {
  width: 100%;
}
[data-layout="vertical"][data-title-position]:not([data-title-position^="middle-"]) > .card-icon {
  --fitted-icon: min(var(--icon-size), max(0px, 100cqh - 26px), 100cqw);
  justify-self: center;
}
[data-layout="vertical"][data-title-position^="top-"] > .card-icon { margin-top: 26px; }
[data-layout="vertical"][data-title-position^="bottom-"] > .card-icon { margin-bottom: 26px; }
[data-editing][data-title-position="bottom-right"] > .card-caption { padding-right: 36px; }
@container (max-height: 66px) {
  .card-caption { font-size: 13px; }
}
/* Mobile pure-card layout: dynamic clamping only (never hardcode a small pixel ceiling on icons). */
.card-item[data-mobile-card="vertical"] {
  padding: 6px 4px;
  gap: 2px;
}
.card-item[data-mobile-card="vertical"] > .card-icon {
  margin-bottom: 4px;
  --fitted-icon: min(var(--icon-size), max(0px, 100cqh - 28px), max(0px, 100cqw - 8px));
}
.card-item[data-mobile-card="vertical"] > .card-caption {
  font-size: 12px;
  line-height: 1.25;
  padding-inline: 2px;
  flex-shrink: 0;
}
.card-item[data-mobile-card="horizontal"]:not([data-title-position]) {
  padding: var(--m-pad-y, 7px) var(--m-pad-x, 10px);
  gap: var(--m-gap, 8px);
}
.card-item[data-mobile-card="horizontal"] > .card-icon {
  --fitted-icon: min(var(--icon-size), max(0px, 100cqh - 10px), 48cqw);
}
.card-item[data-mobile-card="horizontal"] .card-caption [data-card-title] {
  font-size: var(--m-title-size, 13px);
}
.card-item[data-mobile-card="horizontal"] .card-caption > div:not(:first-child) {
  font-size: var(--m-sub-size, 10px);
}
/* Keep fallback safe clamping for narrow cards outside mobile pure-card mode (without freezing icons at 36px). */
@container (max-width: 200px) {
  .card-item[data-horizontal]:not([data-title-position]):not([data-mobile-card]) > .card-icon {
    --fitted-icon: min(var(--icon-size), max(0px, 100cqh - 10px), 48cqw);
  }
}
.card-item {
  box-sizing: border-box;
  max-width: 100%;
}
.card-item[data-horizontal] {
  overflow: hidden;
}
</style>
