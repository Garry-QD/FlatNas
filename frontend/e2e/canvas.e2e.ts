import { test, expect, edit, item, center, drag, settle } from "./fixtures";

test("画布交换位置，其他分组不变，撤销与重做，刷新恢复", async ({ page, db }) => {
  await edit(page);
  const to = await center(item(page, "B"));
  const before = db.saves;
  await drag(page, "A", to, false);
  await expect(page.locator("[data-drop-preview]")).toBeVisible();
  await page.mouse.up();
  await expect.poll(async () => (await center(item(page, "A"))).x).toBeCloseTo(to.x, 0);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await center(item(page, "B"))).x).toBeCloseTo(to.x, 0);
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(() => db.data.groups[0].items[0].x, { timeout: 3000 }).toBe(0.5);
  expect(db.saves).toBeGreaterThan(before);
  await expect(page.locator("[data-save-status]")).toHaveText("已保存");
  expect(db.data.groups[0].items[0].x).toBe(0.5);
  expect(db.data.groups[1].items.map((c) => c.x)).toEqual([0, 0.5, 1]);
  await page.reload();
  await expect(item(page, "A")).toBeVisible();
  await settle(page);
  await expect.poll(async () => (await center(item(page, "A"))).x).toBeCloseTo(to.x, 0);
});
