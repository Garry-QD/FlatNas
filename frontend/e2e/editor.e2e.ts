import { test, expect, edit, item, center, drag, settle } from "./fixtures";
import type { Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 1920 } });
const section = (page: Page, id: string) => page.locator('[data-canvas-section-id="' + id + '"]');
const preview = (page: Page) => page.locator("[data-drop-preview]");
const saved = (page: Page) => page.locator("[data-save-status]");

test("自由画布与命名分组双向拖放、自定义度量和折叠目标", async ({ page, db }) => {
  await edit(page);
  for (const [id, target, to] of [
    ["A", "one", "C"],
    ["A", "two", "F"],
    ["A", "__canvas__", "B"],
  ] as const) {
    const point = await center(item(page, to));
    const original = await section(page, target).boundingBox();
    await drag(page, id, point, false);
    await expect(preview(page)).toContainText("移动到");
    expect(await section(page, target).boundingBox()).toEqual(original);
    const box = (await preview(page).boundingBox())!;
    await page.mouse.up();
    await expect(section(page, target).locator('[data-grid-key="card:A"]')).toHaveCount(1);
    await settle(page);
    const after = (await item(page, id).boundingBox())!;
    expect(Math.abs(after.x - box.x)).toBeLessThan(2);
    expect(Math.abs(after.width - box.width)).toBeLessThan(2);
  }
  const two = section(page, "two");
  await two.getByTitle("折叠分组").click();
  await settle(page);
  await drag(page, "B", await center(two.getByTitle("展开分组")));
  await expect(two.getByTitle("折叠分组")).toBeVisible();
  await expect.poll(() => db.data.groups[2].items.find((c) => c.id === "B")?.y).toBeGreaterThan(0);
  await page.keyboard.press("Control+z");
  await expect(two.getByTitle("展开分组")).toBeVisible();
  await expect(section(page, "__canvas__").locator('[data-grid-key="card:B"]')).toHaveCount(1);
});

test("取消路径、越界指示、阈值、编辑态点击与删除保护", async ({ page, db }) => {
  await edit(page);
  const point = await center(item(page, "A"));
  await item(page, "A").click();
  expect(page.context().pages()).toHaveLength(1);
  await drag(page, "A", { x: point.x + 4, y: point.y }, false);
  await expect(preview(page)).toHaveCount(0);
  await page.mouse.up();
  await item(page, "A").hover();
  const remove = await center(item(page, "A").getByTitle("删除卡片"));
  await page.mouse.move(remove.x, remove.y);
  await page.mouse.down();
  await page.mouse.move(point.x, point.y);
  await page.mouse.up();
  await expect(page.getByText("确定", { exact: true })).toHaveCount(0);
  for (const action of ["escape", "blur", "cancel", "finish"]) {
    await drag(page, "A", { x: 1439, y: 10 }, false);
    await expect(preview(page)).toHaveClass(/border-red/);
    const rect = (await page.locator(".vgl-item--dragging").boundingBox())!;
    expect(rect.x + rect.width).toBeLessThanOrEqual(1440);
    if (action === "escape") await page.keyboard.press("Escape");
    if (action === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    if (action === "cancel")
      await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointercancel")));
    if (action === "finish")
      await page
        .locator('[data-testid="toggle-edit-mode"]:visible')
        .evaluate((el: HTMLElement) => el.click());
    await page.mouse.move(600, point.y);
    await page.mouse.up();
    await expect(preview(page)).toHaveCount(0);
    await expect(page.locator(".vgl-item--dragging")).toHaveCount(0);
    await settle(page);
    expect((await center(item(page, "A"))).x).toBeCloseTo(point.x, 0);
  }
  expect(db.data.groups[0].items[0].x).toBe(0);
});

test("补位、Alt 留空和一步撤销", async ({ page, db }) => {
  await edit(page);
  const point = await center(item(page, "D"));
  const to = { x: point.x + 300, y: point.y + 160 };
  await drag(page, "D", to);
  await expect.poll(() => db.data.groups[1].items[2].x).toBe(0.5);
  expect(db.data.groups[1].items[1].y).toBe(1);
  await page.keyboard.press("Control+z");
  await settle(page);
  await page.keyboard.down("Alt");
  await drag(page, "D", to, false);
  await expect(preview(page)).toHaveText("已留空");
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await expect(saved(page)).toHaveText("已保存");
  expect(db.data.groups[1].items[2].x).toBe(1);
  expect(db.data.groups[1].items[1].y).toBe(1);
});

test("平板和桌面编辑宽度一致，滑块预览、明确重排与撤销", async ({ page, db }) => {
  for (const [width, height] of [
    [870, 600],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await settle(page);
    const grid = page.locator('[data-canvas-grid-el="two"]');
    const positions = () =>
      grid.locator("[data-grid-key]").evaluateAll((elements) =>
        elements.map((el) => {
          const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = el as HTMLElement;
          return [offsetLeft, offsetTop, offsetWidth, offsetHeight];
        }),
      );
    const beforePositions = await positions();
    const before = await grid.boundingBox();
    const card = await item(page, "F").boundingBox();
    await edit(page);
    expect((await grid.boundingBox())?.width).toBe(before?.width);
    expect((await item(page, "F").boundingBox())?.width).toBe(card?.width);
    expect(await positions()).toEqual(beforePositions);
    if (width < 1000) await edit(page);
  }
  const group = section(page, "one");
  const slider = group.getByTestId("group-slider-cardSize");
  const initial = db.saves;
  await slider.evaluate((el: HTMLInputElement) => {
    el.value = "184";
    el.dispatchEvent(new Event("input"));
  });
  await page.waitForTimeout(650);
  expect(db.saves).toBe(initial);
  await slider.dispatchEvent("change");
  await group.getByText("保持原位").click();
  await expect(saved(page)).toHaveText("已保存");
  expect(db.data.groups[1].items.map((c) => c.x)).toEqual([0, 0.5, 1]);
  await slider.press("ArrowLeft");
  await group.getByText("重新排布").click();
  await page.keyboard.press("Control+z");
  await expect(saved(page)).toHaveText("已保存");
  expect(db.data.groups[1].items.map((c) => c.x)).toEqual([0, 0.5, 1]);
});

test("水平卡片长度只在编辑条出现，组标题和滑块同一行，支持输入、自动与重置", async ({ page, db }) => {
  const group = section(page, "one");
  const length = group.getByRole("slider", { name: "卡片长度" });
  await expect(page.getByTestId("group-slider-cardLength")).toHaveCount(0);
  await edit(page);
  await expect(length).toHaveCount(0);
  await group.getByTitle("分组设置").click();
  await page.getByRole("button", { name: "水平卡片" }).click();
  await expect(page.locator(".overlay-motion-panel").getByText("卡片长度")).toHaveCount(0);
  await page.getByLabel("关闭分组设置").click();
  await expect(length).toHaveValue("300");
  const title = group.locator(".group-header h2");
  const bar = group.locator("[data-group-sliders]");
  expect(Math.abs((await center(title)).y - (await center(bar)).y)).toBeLessThan(2);
  await length.fill("360");
  const c = item(page, "C");
  await expect(c).toHaveCSS("width", "360px");
  expect((await center(item(page, "D"))).x).toBeLessThan((await center(item(page, "E"))).x);
  expect(Math.abs((await center(title)).y - (await center(bar)).y)).toBeLessThan(2);
  await group.getByTestId("group-slider-value-cardLength").click();
  const input = group.getByTestId("group-slider-input-cardLength");
  await input.fill("217");
  await input.press("Enter");
  await expect(c).toHaveCSS("width", "217px");
  await expect.poll(() => db.data.groups[1]).toMatchObject({ cardLength: 217 });
  await group.getByLabel("自动调整卡片长度").click();
  await expect(length).toHaveValue("300");
  await expect(c).toHaveCSS("width", "300px");
  await length.fill("360");
  await group.getByTitle("分组设置").click();
  await page.getByRole("button", { name: "垂直" }).click();
  await expect(length).toHaveCount(0);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByText("恢复默认设置").click();
  await page.getByRole("button", { name: "水平卡片" }).click();
  await expect(length).toHaveValue("300");
});

test("九宫格移动卡片文字，组名不动", async ({ page }) => {
  const group = section(page, "one");
  await group.getByTitle("分组设置").click();
  await page.getByRole("button", { name: "水平卡片" }).click();
  await settle(page);
  const c = item(page, "C");
  const header = group.locator(".group-header h2");
  const original = await header.boundingBox();
  const anchors = page.locator("[data-title-anchor]");
  await expect(anchors).toHaveCount(9);
  for (const button of await anchors.all()) {
    await button.click();
    const [row, col] = (await button.getAttribute("data-title-anchor"))!.split("-");
    await expect(header).toHaveText("常用");
    expect(await header.boundingBox()).toEqual(original);
    const pos = await c.locator("[data-card-title]").evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const box = el.closest(".card-item")!.getBoundingClientRect();
      return {
        x: (text.x + text.width / 2 - box.x) / box.width,
        y: (text.y + text.height / 2 - box.y) / box.height,
      };
    });
    expect(Math.round(pos.x * 2)).toBe(["left", "center", "right"].indexOf(col!));
    expect(Math.round(pos.y * 2)).toBe(["top", "middle", "bottom"].indexOf(row!));
  }
  await page.getByRole("button", { name: "垂直" }).click();
  await expect(c.locator(".card-item")).toHaveAttribute("data-title-position", "bottom-right");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByText("恢复默认设置").click();
  await expect(c.locator(".card-item")).not.toHaveAttribute("data-title-position");
});

test("尺寸选择器阻止拖动，改尺寸后可撤销", async ({ page, db }) => {
  await edit(page);
  const popover = page.locator("[data-size-selector-popover]");
  await item(page, "A").hover();
  await item(page, "A").getByTitle("调整网格尺寸").click();
  await expect(popover).toBeVisible();
  await drag(page, "B", await center(item(page, "A")), false);
  await expect(preview(page)).toHaveCount(0);
  await page.mouse.up();
  await item(page, "A").hover();
  await item(page, "A").getByTitle("调整网格尺寸").click();
  await popover.locator(".grid > div").nth(9).click();
  await expect.poll(() => db.data.groups[0].items[0].w).toBe(1);
  await page.keyboard.press("Control+z");
  await expect.poll(() => db.data.groups[0].items[0].w).toBe(0.5);
});

test("连续拖动 60 次，五步撤销、重做、滚动和刷新", async ({ page, db }) => {
  test.setTimeout(60000);
  await edit(page);
  const start = await center(item(page, "A"));
  const next = {
    x: (await center(item(page, "B"))).x + ((await center(item(page, "B"))).x - start.x),
    y: start.y,
  };
  for (let i = 0; i < 60; i++) {
    const from = i % 2 ? next : start;
    const to = i % 2 ? start : next;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y);
    if (i === 0) {
      await page.mouse.wheel(0, 1);
      await expect(preview(page)).toBeVisible();
    }
    await page.mouse.up();
    await expect
      .poll(async () => Math.abs((await center(item(page, "A"))).x - to.x), { intervals: [20, 50] })
      .toBeLessThan(2);
  }
  for (let i = 0; i < 5; i++) await page.keyboard.press("Control+z");
  await expect.poll(() => db.data.groups[0].items[0].x).toBe(1);
  for (let i = 0; i < 5; i++) await page.keyboard.press("Control+y");
  await expect.poll(() => db.data.groups[0].items[0].x).toBe(0);
  await page.reload();
  await expect(item(page, "A")).toBeVisible();
  await settle(page);
  expect((await center(item(page, "A"))).x).toBeCloseTo(start.x, 0);
});
