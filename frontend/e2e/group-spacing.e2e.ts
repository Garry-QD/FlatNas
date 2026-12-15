import { test, expect, edit, item, settle } from "./fixtures";

test("水平卡片三条滑块可调至零，自动长度和图标都能恢复", async ({ page, db }) => {
  await edit(page);
  const group = page.locator("#group-two");
  const slider = (name: string) => group.getByRole("slider", { name, exact: true });
  const card = item(page, "F");
  for (const [name, middle] of [["卡片大小", 60], ["卡片长度", 200], ["图标大小", 100]] as const) {
    const control = slider(name);
    await expect(control).toHaveAttribute("min", "0");
    await expect(control).toHaveAttribute("max", String(middle * 2));
    await control.fill(String(middle));
  }
  await expect(card).toHaveCSS("width", "200px");
  await expect(card).toHaveCSS("height", "60px");
  await slider("卡片大小").fill("6");
  await slider("卡片长度").fill("5");
  await expect(card).toHaveCSS("height", "6px");
  await expect(card).toHaveCSS("width", "5px");
  await slider("卡片长度").fill("0");
  await slider("卡片大小").fill("0");
  await slider("图标大小").fill("0");
  await expect(card).toBeHidden();
  await expect(card.locator(".card-icon")).toHaveCount(0);
  await expect.poll(() => db.data.groups[2]).toMatchObject({ cardSize: 0, cardLength: 0, iconSize: 0 });
  await page.reload();
  await edit(page);
  await expect(slider("卡片长度")).toHaveValue("0");
  await slider("卡片大小").fill("60");
  await group.getByLabel("自动调整卡片长度").click();
  await expect(card).toHaveCSS("width", "150px");
  await slider("图标大小").fill("200");
  await expect(card.locator(".card-item")).toHaveCSS("--icon-size", "200px");
  await slider("图标大小").fill("30");
  await expect(card.locator(".card-icon")).toHaveCSS("width", "30px");
});

test("水平卡片有足够空间时图标实际可放大到 200px", async ({ page, db }) => {
  db.data.groups[2]!.items[0]!.h = 2;
  await page.reload();
  await edit(page);
  const group = page.locator("#group-two");
  await group.getByRole("slider", { name: "卡片长度" }).fill("400");
  await group.getByRole("slider", { name: "图标大小" }).fill("200");
  const icon = item(page, "F").locator(".card-icon");
  await expect(icon).toHaveCSS("width", "200px");
  await expect(icon).toHaveCSS("height", "200px");
});

test("分组可独立调整宽距和行高，支持撤销、跨刷新和恢复统一间距", async ({ page, db }) => {
  await edit(page);
  const group = page.locator("#group-two");
  const select = group.getByLabel("间距调节方式");
  const grid = group.locator(".vgl-layout");
  await group.getByRole("slider", { name: "卡片间距" }).fill("14");
  await select.selectOption({ label: "卡片宽距" });
  await expect(group.getByRole("slider", { name: "卡片宽距" })).toHaveValue("14");
  await group.getByRole("slider", { name: "卡片宽距" }).fill("26");
  await expect(grid).toHaveCSS("row-gap", "14px");
  await select.selectOption({ label: "卡片行高" });
  await group.getByRole("slider", { name: "卡片行高" }).fill("3");
  await expect(grid).toHaveCSS("column-gap", "26px");
  await expect(grid).toHaveCSS("row-gap", "3px");
  await expect.poll(() => db.data.groups[2]).toMatchObject({ gridGap: 14, columnGap: 26, rowGap: 3 });
  await page.reload();
  await expect(grid).toHaveCSS("column-gap", "26px");
  await expect(grid).toHaveCSS("row-gap", "3px");
  await edit(page);
  await select.selectOption({ label: "卡片间距" });
  await expect(grid).toHaveCSS("column-gap", "14px");
  await expect(grid).toHaveCSS("row-gap", "14px");
  await select.blur();
  await page.keyboard.press("Control+z");
  await expect(grid).toHaveCSS("row-gap", "3px");
  await expect(grid).toHaveCSS("column-gap", "26px");
  await page.setViewportSize({ width: 320, height: 740 });
  await settle(page);
  await group.getByText("布局", { exact: true }).click();
  await select.selectOption({ label: "卡片行高" });
  await group.getByRole("slider", { name: "卡片行高" }).fill("0");
  await expect(grid).toHaveCSS("row-gap", "0px");
  await expect(grid).toHaveCSS("column-gap", "26px");
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
});
