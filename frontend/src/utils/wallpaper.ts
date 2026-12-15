import { ref } from "vue";

export const wallpaperPaused = ref(false);

export async function wallpaperHash(blob: Blob) {
  if (!globalThis.crypto?.subtle) return "";
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function readWallpaper(response: Response) {
  if (!response.ok) {
    if (response.status === 502) throw new Error("无法连接壁纸源，请检查域名或网络 (502)");
    throw new Error("壁纸请求失败 (HTTP " + response.status + ")");
  }
  const blob = await response.blob();
  if (!blob.type.startsWith("image/") || !blob.size) throw new Error("返回的不是图片");
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
  } catch {
    throw new Error("图片损坏或格式不受支持");
  } finally {
    URL.revokeObjectURL(url);
  }
  return blob;
}
