import { test, expect, item, center, settle } from "./fixtures";
import type { Page } from "@playwright/test";

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

async function startEditing(page: Page) {
  // Wait for the responsive toolbar to switch after a viewport rotation.
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(page.viewportSize()!.width);
  await settle(page);
  await page.locator('[data-testid="toggle-edit-mode"]:visible').tap();
  await settle(page);
}

async function focusCard(page: Page, id: string) {
  const card = item(page, id);
  await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await settle(page);
  return card;
}

test("窄屏添加、分组布局、尺寸、撤销和完成", async ({ page, db }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await startEditing(page);
  const bar = page.locator(".touch-toolbar");
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
  await bar.getByText("＋ 添加").tap();
  await expect(page.getByText("新建应用卡片", { exact: false })).toBeInViewport();
  await page.getByLabel("关闭添加面板").tap();
  const c = await focusCard(page, "C");
  const group = page.locator("#group-one");
  await group.getByText("布局", { exact: true }).tap();
  await expect(group.locator("[data-group-sliders]")).toBeVisible();
  await group.getByText("收起", { exact: true }).tap();
  const before = await c.boundingBox();
  await c.locator("[data-touch-surface]").tap();
  const sheet = page.getByRole("dialog");
  await sheet.getByText("整行").tap();
  await sheet.getByText("应用尺寸").tap();
  await expect.poll(async () => (await c.boundingBox())!.width).toBeGreaterThan(before!.width * 1.8);
  await bar.getByTitle("撤销 (Ctrl+Z)").tap();
  await expect.poll(async () => (await c.boundingBox())!.width).toEqual(before!.width);
  await bar.getByTitle("重做 (Ctrl+Shift+Z)").tap();
  await bar.getByText("完成").tap();
  await expect(bar).toHaveCount(0);
  await expect.poll(() => db.data.groups[1].items[0]).toMatchObject({
    w: 0.5, layouts: { mobile: { w: 1 } },
  });
  await page.reload();
  await expect(c).toBeVisible();
  expect((await c.boundingBox())!.width).toBeGreaterThan(before!.width * 1.8);
});

test("大卡片切换水平布局，长度和标题位置跨刷新保留且手机不溢出", async ({ page, db }) => {
  // Let WebKit finish loading the initial async widgets before replacing the fixture.
  await page.waitForLoadState("networkidle");
  Object.assign(db.data.groups[1], { cardSize: 216, iconSize: 88, gridGap: 20 });
  await page.reload();
  await startEditing(page);
  const c = await focusCard(page, "C");
  const group = page.locator("#group-one");
  await group.getByTitle("分组设置").tap();
  await page.getByRole("button", { name: "水平卡片" }).tap();
  await page.getByRole("button", { name: "下方居中" }).tap();
  await page.getByLabel("关闭分组设置").tap();
  await group.getByText("布局", { exact: true }).tap();
  await group.getByRole("slider", { name: "卡片长度" }).fill("320");
  await expect(c).toHaveCSS("width", "320px");
  await page.locator(".touch-toolbar").getByText("完成").tap();
  await expect.poll(() => db.data.groups[1]).toMatchObject({
    cardLayout: "horizontal", titleAnchor: "bottom-center", cardLength: 320,
  });
  await page.waitForLoadState("networkidle");
  await page.reload();
  await expect(c).toHaveCSS("width", "320px");
  await expect(c.locator(".card-item")).toHaveAttribute("data-title-position", "bottom-center");
  for (const [width, height] of [[320, 640], [820, 1180]]) {
    await page.setViewportSize({ width, height });
    await settle(page);
    await focusCard(page, "C");
    const box = (await c.boundingBox())!;
    expect(box.width).toBeGreaterThan(box.height * 2);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
    const title = await center(c.locator("[data-card-title]"));
    expect(title.x).toBeCloseTo(box.x + box.width / 2, 0);
    expect(title.y).toBeGreaterThan(box.y + box.height * 0.7);
  }
});

test("大屏平板横屏可进入编辑并添加卡片", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 1024 });
  await startEditing(page);
  await page.locator(".touch-toolbar").getByText("＋ 添加").tap();
  await page.getByText("新建应用卡片", { exact: false }).tap();
  await expect(page.getByText("添加新项目")).toBeInViewport();
  await page.getByLabel("关闭卡片编辑").tap();
  await expect(page.locator(".touch-toolbar")).toBeVisible();
});

test("平板旋转后沿用平板布局，编辑不影响桌面坐标", async ({ page, db }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await startEditing(page);
  const c = await focusCard(page, "C");
  await c.locator(".widget-drag-handle").tap();
  const sheet = page.getByRole("dialog");
  await sheet.getByText("1.5", { exact: true }).first().tap();
  await sheet.getByText("应用尺寸").tap();
  await expect.poll(() => db.data.groups[1].items[0]).toMatchObject({
    w: 0.5, layouts: { tablet: { w: 1.5 } },
  });
  await page.setViewportSize({ width: 1366, height: 1024 });
  await settle(page);
  await focusCard(page, "C");
  await c.locator("[data-touch-surface]").tap();
  await expect(sheet.getByText("1.5", { exact: true }).first()).toHaveAttribute("aria-pressed", "true");
  await sheet.getByText("设为私有").tap();
  await expect(sheet.getByText("设为公开")).toBeVisible();
  await sheet.getByText("编辑卡片").tap();
  await expect(page.getByText("修改项目", { exact: true })).toBeVisible();
});

// Playwright exposes touch taps on all engines and multi-step native touch input on Chromium.
test.describe("连续触摸手势", () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== "chromium", "连续手势使用 Chromium 触摸输入");
  });
  async function finger(page: Page) {
    const session = await page.context().newCDPSession(page);
    return (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", point?: { x: number; y: number }) =>
      session.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
  }

  test("轻扫滚动，长按换位，手柄跨组", async ({ page }) => {
    await startEditing(page);
    const touch = await finger(page);
    const c = await focusCard(page, "C");
    const from = await center(c);
    const y = await page.evaluate(() => window.scrollY);
    await touch("touchStart", from);
    await touch("touchMove", { x: from.x, y: from.y - 100 });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(y);
    await touch("touchEnd");
    await expect(page.locator("[data-drop-preview]")).toHaveCount(0);
    await focusCard(page, "C");
    const to = await center(item(page, "D"));
    await touch("touchStart", await center(c));
    await expect(page.locator("[data-drop-preview]")).toBeVisible();
    await touch("touchMove", to);
    await touch("touchEnd");
    await expect.poll(async () => (await center(c)).x).toBeCloseTo(to.x, 0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await touch("touchStart", await center(c.locator(".widget-drag-handle")));
    await touch("touchMove", await center(item(page, "A")));
    await expect(page.locator("[data-drop-preview]")).toContainText("移动到");
    await touch("touchEnd");
    await expect(page.locator('#canvas-free-section [data-grid-key="card:C"]')).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("拖到边缘自动滚动，取消手势不写布局", async ({ page, db }) => {
    await startEditing(page);
    const touch = await finger(page);
    const handle = page.locator(".widget-drag-handle").first();
    await touch("touchStart", await center(handle));
    await touch("touchMove", { x: 180, y: 829 });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
    await touch("touchCancel");
    await expect(page.locator("[data-drop-preview]")).toHaveCount(0);
    const y = await page.evaluate(() => window.scrollY);
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => window.scrollY)).toBe(y);
    expect(db.saves).toBe(0);
  });
});
