import { gunzipSync } from "node:zlib";
import { test as base, expect, type Page, type Locator } from "@playwright/test";
export { expect };

const card = (id: string, x: number, y = 0) => ({
  id,
  title: id,
  url: "https://example.com/" + id,
  icon: "",
  isPublic: true,
  x,
  y,
  w: 0.5,
  h: 1,
});
export function seed() {
  return {
    username: "admin",
    version: 1,
    navVersion: 1,
    systemConfig: { authMode: "single" },
    rssFeeds: [],
    rssCategories: [],
    appConfig: { background: "/default-wallpaper.svg", cardSize: 120, gridGap: 24 },
    widgets: [],
    groups: [
      {
        id: "__canvas__",
        isFreeCanvas: true,
        title: "自由画布",
        items: [card("A", 0), card("B", 0.5)],
      },
      { id: "one", title: "常用", items: [card("C", 0), card("D", 0.5), card("E", 1)] },
      {
        id: "two",
        title: "收藏",
        cardSize: 120,
        gridGap: 8,
        cardLayout: "horizontal",
        items: [
          card("F", 0),
          ...["G", "H", "I", "J"].map((id, i) => ({ ...card(id, i + 1), w: 1 })),
        ],
      },
    ],
  };
}
export const pixel =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"><rect width="16" height="9" fill="blue"/></svg>';
export async function launch(page: Page, setup?: () => Promise<void>) {
  const db = {
    data: seed(),
    saves: 0,
    uploads: 0,
    deleted: [] as string[],
    errors: [] as string[],
  };
  page.on("pageerror", (err) => db.errors.push(err.message));
  await page.route("**/*", async (route) => {
    const req = route.request();
    const { origin, pathname } = new URL(req.url());
    if (origin !== "http://127.0.0.1:25317") return route.abort();
    if (/^\/(mobile_)?backgrounds\//.test(pathname))
      return route.fulfill({ body: pixel, contentType: "image/svg+xml" });
    if (!pathname.startsWith("/api/")) return route.continue();
    if (pathname === "/api/save") {
      const buf = req.postDataBuffer()!;
      const body = JSON.parse((buf[0] === 31 ? gunzipSync(buf) : buf).toString());
      db.saves++;
      db.data = {
        ...db.data,
        ...body,
        version: db.data.version + 1,
        navVersion: db.data.navVersion + 1,
      };
      return route.fulfill({ json: { version: db.data.version, navVersion: db.data.navVersion } });
    }
    if (pathname === "/api/data") return route.fulfill({ json: db.data });
    if (pathname === "/api/system-config") return route.fulfill({ json: db.data.systemConfig });
    if (pathname === "/api/sync/manifest") return route.fulfill({ status: 404, json: {} });
    if (pathname === "/api/wallpaper/proxy")
      return route.fulfill({ contentType: "image/svg+xml", body: pixel });
    if (pathname.endsWith("/upload")) {
      const filename = "test" + ++db.uploads + ".svg";
      const path = pathname.replace("/api", "").replace("upload", filename);
      return route.fulfill({ json: { success: true, files: [{ filename, path }] } });
    }
    if (req.method() === "DELETE") db.deleted.push(pathname.split("/").pop()!);
    if (pathname.endsWith("backgrounds")) {
      const names = Array.from(
        { length: pathname.includes("mobile") ? 7 : 8 },
        (_, i) => "wall" + i + ".svg",
      );
      return route.fulfill({ json: names.filter((name) => !db.deleted.includes(name)) });
    }
    return route.fulfill({ json: {} });
  });
  await page.addInitScript(() => {
    localStorage.setItem("flat-nas-token", "e2e-token");
    localStorage.setItem("flat-nas-username", "admin");
  });
  await setup?.();
  await page.goto("/");
  await expect(item(page, "A")).toBeVisible({ timeout: 15000 });
  return db;
}

export const test = base.extend<{ db: Awaited<ReturnType<typeof launch>> }>({
  db: [
    async ({ page }, use) => {
      const db = await launch(page);
      await use(db);
      expect(db.errors).toEqual([]);
    },
    { auto: true },
  ],
});
export const edit = async (page: Page) => {
  await page.locator('[data-testid="toggle-edit-mode"]:visible').click();
  await settle(page);
};
export async function settle(page: Page) {
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a instanceof CSSTransition)
        .map((a) => a.finished),
    );
  });
}
export const item = (page: Page, id: string) => page.locator('[data-grid-key="card:' + id + '"]');
export async function center(el: Locator) {
  const { x, y, width, height } = (await el.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
}
export async function drag(
  page: Page,
  id: string,
  target: { x: number; y: number },
  release = true,
) {
  const from = await center(item(page, id));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 4 });
  if (release) await page.mouse.up();
}
export async function library(page: Page) {
  await page.locator('[data-testid="settings"]:visible').click();
  await page.getByText("管理壁纸库", { exact: true }).click();
  await page.getByText("API 接口", { exact: true }).click();
}
