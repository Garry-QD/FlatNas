<script setup lang="ts">
import type { SearchEngine } from "@/types";

defineProps<{
  modelValue: string;
  engine: string;
  engines: SearchEngine[];
  bgAlpha: number;
  textColor: string;
  placeholderColor: string;
  autofocus?: boolean;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: string): void;
  (e: "update:engine", value: string): void;
  (e: "submit"): void;
}>();
</script>

<template>
  <form
    class="mx-auto shadow-lg hover:shadow-xl transition-shadow rounded-full bg-white/90 backdrop-blur-md border border-white/40 flex items-center p-1 flatnas-search-form"
    :style="{
      width: '100%',
      height: '41px',
      backgroundColor: `rgba(255, 255, 255, ${bgAlpha})`,
      '--flatnas-search-text-color': textColor,
      '--flatnas-search-placeholder-color': placeholderColor,
    }"
    @submit.prevent="emit('submit')"
    action="."
  >
    <input
      id="main-search-input"
      name="q"
      :value="modelValue"
      @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
      @keyup.enter="emit('submit')"
      @mousedown.stop
      type="search"
      role="searchbox"
      aria-label="搜索框"
      autocomplete="off"
      :autofocus="autofocus"
      class="h-full pl-6 pr-4 rounded-full bg-transparent border-0 outline-none flatnas-search-input"
      :style="{ width: 'calc(100% - 33.75%)' }"
      :placeholder="(engines.find((e) => e.key === engine)?.label || '搜索') + ' 搜索...'"
    />
    <div class="flex items-center justify-end" :style="{ width: '33.75%' }">
      <select
        :value="engine"
        @change="emit('update:engine', ($event.target as HTMLSelectElement).value)"
        aria-label="搜索引擎"
        class="h-[34px] px-3 py-0 bg-transparent rounded-full border border-gray-200 focus:border-blue-400 outline-none flatnas-search-select"
        :style="{ width: 'calc(100%)', fontSize: '15px' }"
        @click.stop
      >
        <option v-for="e in engines" :key="e.key" :value="e.key">{{ e.label }}</option>
      </select>
    </div>
  </form>
</template>

<style scoped>
.flatnas-search-input,
.flatnas-search-select {
  color: var(--flatnas-search-text-color, #111827);
}
.flatnas-search-input::placeholder {
  color: var(--flatnas-search-placeholder-color, rgba(107, 114, 128, 1));
}
.flatnas-search-input {
  min-width: 0;
}
.flatnas-search-select {
  max-width: 100%;
}
@media (max-width: 1024px) {
  .flatnas-search-input {
    padding-inline: 14px 6px;
    font-size: 16px;
  }
  .flatnas-search-select {
    padding-inline: 8px;
  }
}
</style>
