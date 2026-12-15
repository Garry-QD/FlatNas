<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import type { WeatherEffect } from "@/composables/useAmbientWeather";

const props = defineProps<{ effect: WeatherEffect }>();
const canvas = ref<HTMLCanvasElement>();
let frame = 0;
let resize: ResizeObserver | undefined;

// Paint a small, seamless bank of mist once. Only its position changes per frame.
function createMist() {
  const tile = document.createElement("canvas");
  tile.width = 512;
  tile.height = 256;
  const ctx = tile.getContext("2d")!;
  for (let i = 0; i < 120; i++) {
    const x = Math.random() * tile.width;
    const y = Math.random() * tile.height;
    const r = 18 + Math.random() * 110;
    const flatness = 0.15 + Math.random() * 0.2;
    for (const offset of [-tile.width, 0, tile.width]) {
      ctx.save();
      ctx.translate(x + offset, y);
      ctx.scale(1, flatness);
      const cloud = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
      cloud.addColorStop(0, "rgba(229,241,250,.24)");
      cloud.addColorStop(1, "rgba(229,241,250,0)");
      ctx.fillStyle = cloud;
      ctx.fillRect(-r, -r, r * 2, r * 2);
      ctx.restore();
    }
  }
  return tile;
}

onMounted(() => {
  const el = canvas.value!;
  const ctx = el.getContext("2d");
  if (!ctx) return;
  const rain = props.effect === "rain";
  const mist = props.effect === "fog" ? createMist() : null;
  const particles: { x: number; y: number; depth: number; phase: number }[] = [];
  let width = 0, height = 0;
  const fit = () => {
    width = Math.max(1, el.clientWidth);
    height = Math.max(1, el.clientHeight);
    const scale = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(2500000 / (width * height)));
    el.width = Math.round(width * scale);
    el.height = Math.round(height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    if (mist) return;
    const count = Math.min(550, Math.max(60, Math.round(width * height / (rain ? 3200 : 4900))));
    particles.length = Math.min(particles.length, count);
    while (particles.length < count) {
      particles.push({ x: Math.random(), y: Math.random(), depth: Math.random(), phase: Math.random() * 6.28 });
    }
  };
  fit();
  resize = new ResizeObserver(fit);
  resize.observe(el);
  let last = 0;
  const draw = (now: number) => {
    frame = requestAnimationFrame(draw);
    if (now - last < (mist ? 60 : 30)) return;
    const dt = Math.min(0.06, (now - last) / 1000);
    last = now;
    const time = now / 1000;
    ctx.clearRect(0, 0, width, height);
    if (mist) {
      for (let layer = 0; layer < 2; layer++) {
        const span = Math.max(width, height * 1.35);
        const x = (time * (layer ? 11 : -7)) % span;
        const y = height * (-0.12 + 0.08 * Math.sin(time * 0.18 + layer));
        ctx.globalAlpha = layer ? 0.27 : 0.4;
        for (const dx of [x, x < 0 ? x + span : x - span]) {
          ctx.drawImage(mist, dx, y, span, height * 1.25);
        }
      }
      return;
    }
    const wind = Math.sin(time * 0.55);
    ctx.strokeStyle = "#c6e7ff";
    ctx.fillStyle = "#f4fbff";
    ctx.lineCap = "round";
    for (const p of particles) {
      const d = p.depth;
      const speed = rain ? 480 + 660 * d : 20 + 58 * d;
      const drift = rain ? -speed * (0.16 + wind * 0.025) : 10 + wind * 12 + 24 * Math.sin(p.phase + time * 0.85);
      p.x = (p.x + drift * dt / (width + 32) + 1) % 1;
      p.y = (p.y + speed * dt / (height + 64)) % 1;
      const x = p.x * (width + 32) - 16;
      const y = p.y * (height + 64) - 32;
      ctx.beginPath();
      if (rain) {
        ctx.globalAlpha = 0.14 + d * 0.34;
        ctx.lineWidth = 0.65 + d * 0.65;
        ctx.moveTo(x, y);
        ctx.lineTo(x + drift * 0.021, y + speed * 0.021);
        ctx.stroke();
      } else {
        ctx.globalAlpha = 0.38 + d * 0.4 + Math.sin(p.phase + time * 2) * 0.1;
        ctx.arc(x, y, 0.8 + d * d * 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  };
  frame = requestAnimationFrame(draw);
});

onUnmounted(() => {
  cancelAnimationFrame(frame);
  resize?.disconnect();
});
</script>

<template>
  <canvas ref="canvas" :data-weather-effect="effect" aria-hidden="true" class="ambient-weather" />
</template>

<style scoped>
.ambient-weather {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 20;
  pointer-events: none;
  user-select: none;
}
.ambient-weather[data-weather-effect="fog"] {
  background: linear-gradient(180deg, #d3e0ee10, #d3e0ee05 44%, #d3e0ee24);
}
</style>
