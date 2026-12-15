import { test, expect, item, settle, edit } from "./fixtures";

test("画布应用独立缩放形状，移回分组恢复背景和图片缩放", async ({ page, db }) => {
  const original = { backgroundImage: "/backgrounds/old.svg", icon: "/icon-cache/test.svg", iconSize: 45 };
  Object.assign(db.data.groups[1].items[0], original);
  Object.assign(db.data.groups[1], { iconSize: 24, iconShape: "square" });
  Object.assign(db.data.groups[0], { iconSize: 20, cardLayout: "horizontal", titleAnchor: "middle-left" });
  await page.route("**/icon-cache/test.svg*", r => r.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 60"><rect width="60" height="60" fill="#2674ec"/><circle cx="30" cy="30" r="17" fill="white"/></svg>',
  }));
  await page.reload();
  const card = item(page, "C");
  const icon = card.locator(".card-icon");
  const bg = card.locator('[style*="background-image"]');
  await expect(bg).toHaveCount(1);
  const open = async () => {
    await card.locator(".card-item").click({ button: "right" });
    await page.getByRole("menuitem", { name: "编辑卡片" }).click();
    await expect(page.getByText("修改项目")).toBeVisible();
  };
  const move = async (name: string) => {
    await page.getByTitle("切换分组").click();
    await page.getByRole("button", { name, exact: true }).filter({ visible: true }).last().click();
  };
  const save = async () => {
    await page.getByText("保存修改", { exact: true }).click();
    await expect(page.getByText("修改项目")).toHaveCount(0);
    await settle(page);
  };
  await open();
  await move("自由画布 (未分组)");
  await expect(page.getByPlaceholder("背景图 URL...")).toHaveCount(0);
  await page.getByLabel("画布图标形状").selectOption("circle");
  const slider = page.getByRole("slider", { name: "图标整体大小" });
  const preview = page.locator("[data-canvas-icon-preview]");
  const width = (el: typeof icon) => el.evaluate(e => e.getBoundingClientRect().width);
  await slider.press("Home");
  const small = await width(preview);
  await slider.press("End");
  expect(await width(preview)).toBeGreaterThan(small * 2.5);
  await save();
  await expect(bg).toHaveCount(0);
  await expect(card.locator(".card-item")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(icon.locator("mask path")).toHaveAttribute("d", /A50 50/);
  await expect(icon.locator("image")).toHaveAttribute("width", "100");
  const full = await width(icon);
  expect(full).toBeGreaterThan(52);
  await page.reload();
  await expect(icon.locator("mask path")).toHaveAttribute("d", /A50 50/);
  await open();
  await slider.press("Home");
  await save();
  await expect.poll(() => width(icon)).toBeLessThan(full * 0.4);
  await open();
  await move("常用");
  await expect(page.getByPlaceholder("背景图 URL...")).toHaveValue(original.backgroundImage);
  await save();
  await expect(bg).toHaveCount(1);
  await expect(icon.locator("image")).toHaveAttribute("width", "45");
});

test("手机和平板画布标题、图标和触摸编辑", async ({ page, db }) => {
  Object.assign(db.data.groups[0].items[0], { icon: "🌊", title: "我的应用", canvasIconScale: 100 });
  await page.reload();
  for (const width of [820, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await settle(page);
    const card = item(page, "A");
    await expect(card.locator("[data-card-title]")).toHaveText("我的应用");
    const rect = (await card.boundingBox())!;
    const icon = (await card.locator(".card-icon").boundingBox())!;
    const caption = (await card.locator("[data-card-title]").boundingBox())!;
    expect(icon.width).toBeCloseTo(icon.height, 0);
    expect(icon.width).toBeGreaterThan(32);
    expect(icon.y + icon.height).toBeLessThanOrEqual(caption.y);
    expect(caption.y + caption.height).toBeLessThanOrEqual(rect.y + rect.height + 1);
  }
  await edit(page);
  await item(page, "A").getByTitle("调整网格尺寸").click();
  await page.getByRole("dialog").getByText("编辑卡片").click();
  await expect(page.getByRole("slider", { name: "图标整体大小" })).toHaveValue("100");
});
