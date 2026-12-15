import { test, expect, edit, center, drag, item, settle } from "./fixtures";

test("刚松手便请求刷新会立即保存，取消离开后能继续编辑", async ({ page, db }) => {
  await edit(page);
  const a = await center(item(page, "A"));
  const b = await center(item(page, "B"));
  await drag(page, "A", b);
  const prevented = await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(true);
  await expect.poll(() => db.data.groups[0].items[0].x).toBe(0.5);
  await drag(page, "A", a);
  await expect.poll(() => db.data.groups[0].items[0].x).toBe(0);
});

test("保存尚未返回时继续拖动，保存最后一次结果", async ({ page, db }) => {
  await edit(page);
  let unblock!: () => void;
  const wait = new Promise<void>((done) => {
    unblock = done;
  });
  await page.route(
    "**/api/save",
    async (r) => {
      await wait;
      await r.fallback();
    },
    { times: 1 },
  );
  const a = await center(item(page, "A"));
  const b = await center(item(page, "B"));
  const request = page.waitForRequest("**/api/save");
  await drag(page, "A", b);
  await request;
  await drag(page, "A", { x: b.x + (b.x - a.x), y: b.y });
  unblock();
  await expect.poll(() => db.data.groups[0].items[0].x).toBe(1);
  await expect(page.locator("[data-save-status]")).toHaveText("已保存");
});

test("真实滚动后跨区移动组件，撤销后恢复", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await edit(page);
  const widget = page.locator('#canvas-free-section [data-grid-key^="widget:"]').first();
  const key = await widget.getAttribute("data-grid-key");
  await widget.scrollIntoViewIfNeeded();
  const p = await center(widget);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 30, p.y);
  await expect(page.locator("[data-drop-preview]")).toBeVisible();
  await page.mouse.wheel(0, 650);
  await expect(item(page, "C")).toBeInViewport();
  const to = await center(item(page, "C"));
  await page.mouse.move(to.x, to.y);
  await expect(page.locator("[data-drop-preview]")).toContainText("移动到");
  await page.mouse.up();
  await expect(page.locator('#group-one [data-grid-key="' + key + '"]')).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(page.locator('#canvas-free-section [data-grid-key="' + key + '"]')).toHaveCount(1);
});

test("手机宽度下用手柄拖动，保持桌面坐标", async ({ page, db }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await settle(page);
  await edit(page);
  await item(page, "A").scrollIntoViewIfNeeded();
  await item(page, "A").hover();
  const grid = (await page.locator('[data-canvas-grid-el="__canvas__"]').boundingBox())!;
  const box = (await item(page, "A").boundingBox())!;
  const originalRow = Math.round((box.y - grid.y - 12) / (box.height + 12));
  const point = await center(item(page, "A").getByTitle("调整网格尺寸"));
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x, point.y + 135, { steps: 5 });
  await expect(page.locator("[data-drop-preview]")).toBeVisible();
  await page.mouse.up();
  await expect
    .poll(() => db.data.groups[0].items[0])
    .toMatchObject({ x: 0, y: 0, layouts: { mobile: { y: originalRow + 1 } } });
  await expect(page.locator("[data-size-selector-popover]")).toHaveCount(0);
});
