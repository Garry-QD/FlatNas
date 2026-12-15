<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useMainStore } from "@/stores/main";

const active = defineModel<string>({ required: true });
const emit = defineEmits<{ close: []; drag: [event: MouseEvent]; sectionChange: [section: string] }>();
const { t } = useI18n();
const store = useMainStore();
const props = defineProps<{ night: boolean; manageUsers: boolean }>();

const categories = computed(() => [
  { id: "style", label: t("settings.tabs.style"), icon: "M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM2 13l5-5 5 5 3-3 7 6M8 21h8M12 18v3M16 7h.01" },
  { id: "docker", label: t("settings.tabs.docker"), icon: "M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5" },
  { id: "account", label: t("settings.tabs.account"), icon: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2" },
  { id: "network", label: t("settings.tabs.network"), icon: "M9 3h6v6H9zM2 16h6v5H2zM16 16h6v5h-6zM12 9v3M5 16v-4h14v4" },
  { id: "port-scan", label: "端口扫描", icon: "M3 9V5a2 2 0 0 1 2-2h4m6 0h4a2 2 0 0 1 2 2v4m0 6v4a2 2 0 0 1-2 2h-4m-6 0H5a2 2 0 0 1-2-2v-4M2 12h20" },
  { id: "lucky-stun", label: t("settings.tabs.luckyStun"), icon: "M3 3h7v7H3zM14 14h7v7h-7zM3 14h7v7H3zM14 6.5h7M17.5 3v7" },
  { id: "language", label: t("settings.tabs.language"), icon: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2c-6 6-6 14 0 20 6-6 6-14 0-20Z" },
  { id: "about", label: t("settings.tabs.about"), icon: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v6M12 7.5v.1" },
]);
const heading = computed(() => categories.value.find(item => item.id === active.value)?.label);
const pages = computed(() => {
  switch (active.value) {
    case "style":
      return [
        { id: "basic", label: t("settings.sections.basicInfo") },
        { id: "layout", label: t("settings.sections.layout") },
        { id: "footer", label: t("settings.sections.footerSettings") },
      ];
    case "docker":
      return [
        { id: "service", label: t("settings.sections.dockerConnection") },
        { id: "policy", label: t("settings.sections.autoUpdate") },
        { id: "host", label: t("settings.sections.hostStatusWidget") },
      ];
    case "account":
      return store.isLogged ? [
        { id: "profile", label: t("common.settings.tabs.security") },
        { id: "backup", label: t("settings.extraSections.backupRestore") },
        { id: "versions", label: t("settings.extraSections.configVersions") },
        ...(props.manageUsers ? [{ id: "users", label: t("settings.sections.userList") }] : []),
      ] : [];
    case "lucky-stun":
      return [
        { id: "helper", label: t("settings.sections.browserHelper") },
        { id: "music", label: t("settings.sections.musicPlayer") },
        { id: "weather", label: t("settings.sections.weatherConfig") },
        { id: "scripts", label: "CSS / JS" },
        { id: "webhook", label: "Webhook" },
      ];
    default: return [];
  }
});
const choices = ref<Record<string, string>>({});
const section = computed(() => {
  const current = choices.value[active.value];
  return pages.value.find(p => p.id === current)?.id ?? pages.value[0]?.id ?? "";
});
const body = ref<HTMLElement>();
const subnav = ref<HTMLElement>();
const nav = ref<HTMLElement>();
const reveal = (parent?: HTMLElement) => {
  parent?.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
};
watch([active, section], () => {
  emit("sectionChange", section.value);
  if (body.value) body.value.scrollTop = 0;
  reveal(subnav.value);
  reveal(nav.value);
}, { flush: "post" });

const move = (event: KeyboardEvent) => {
  const group = event.currentTarget as HTMLElement;
  const buttons = Array.from(group.querySelectorAll("button"));
  const i = buttons.indexOf(event.target as HTMLButtonElement);
  const offset = ["ArrowDown", "ArrowRight"].includes(event.key) ? 1 :
    ["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 0;
  if (i < 0 || !offset) return;
  event.preventDefault();
  const target = buttons[(i + offset + buttons.length) % buttons.length];
  target?.focus({ preventScroll: true });
  target?.click();
};
const scrollHorizontally = (event: WheelEvent) => {
  const el = event.currentTarget as HTMLElement;
  if (el.scrollWidth > el.clientWidth && !event.deltaX) el.scrollLeft += event.deltaY;
};
</script>

<template>
  <div
    role="dialog" aria-modal="true" aria-labelledby="preferences-heading"
    class="preferences" :class="{ 'night-settings': night }" @wheel.stop
  >
    <aside class="pref-rail">
      <div class="pref-brand" @mousedown="emit('drag', $event)">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11" />
          <circle cx="10" cy="6" r="2" /><circle cx="16" cy="12" r="2" /><circle cx="8" cy="18" r="2" />
        </svg>
        {{ t('settings.title') }}
      </div>
      <nav ref="nav" :aria-label="t('settings.title')" @keydown="move" @wheel.passive="scrollHorizontally">
        <button
          v-for="item in categories" :key="item.id" type="button"
          :aria-current="active === item.id" :class="{ 'selected-outline': active === item.id }"
          @click="active = item.id"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="item.icon" /></svg>
          {{ item.label }}
          <svg v-if="active === item.id" class="pref-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
        </button>
      </nav>
      <div v-if="store.isLogged" class="pref-user">
        <span>{{ store.username?.charAt(0).toUpperCase() }}</span>
        <strong>{{ store.username }}</strong>
      </div>
    </aside>
    <div class="pref-main">
      <header class="pref-header" @mousedown="emit('drag', $event)">
        <h3 id="preferences-heading">{{ heading }}</h3>
        <button class="pref-close" type="button" @click="emit('close')" :aria-label="t('common.common.close')">
          <kbd>Esc</kbd>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </header>
      <div v-if="pages.length" ref="subnav" class="pref-tabs" @keydown="move" @wheel.passive="scrollHorizontally">
        <button
          v-for="page in pages" :key="page.id" type="button"
          :aria-current="section === page.id" @click="choices[active] = page.id"
        >{{ page.label }}</button>
      </div>
      <div ref="body" class="pref-body" :data-category="active" :data-section="section">
        <slot :section="section" />
      </div>
    </div>
  </div>
</template>

<style src="./settings.css"></style>
