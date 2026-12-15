import { test, expect, library } from "./fixtures";

test("壁纸 API 地址跨刷新保留", async ({ page, db }) => {
  await library(page);
  const input = page.getByPlaceholder(/随机图片API/);
  const url = "https://example.com/wall?t=4&v=5";
  await input.fill(url);
  await page.locator("[data-role=auto-update]").check();
  await page.getByText("应用到 PC 壁纸", { exact: true }).click();
  await expect(page.getByText("已应用并保存")).toBeVisible();
  await expect.poll(() => db.uploads).toBe(1);
  await expect
    .poll(() => db.data.appConfig)
    .toMatchObject({ wallpaperConfig: { sourceUrl: url, enabled: true } });
  await page.reload();
  await library(page);
  await expect(input).toHaveValue(url);
});

test("配置提交被拒绝时保持原背景和已保存的来源", async ({ page, db }) => {
  await library(page);
  const input = page.getByPlaceholder(/随机图片API/);
  const apply = page.getByText("应用到 PC 壁纸", { exact: true });
  await input.fill("https://example.com/previous");
  await apply.click();
  await expect(page.getByText("已应用并保存")).toBeVisible();
  const previous = structuredClone(db.data.appConfig);
  await page.route("**/api/save", (r) => r.fulfill({ status: 409, json: { currentVersion: 20 } }));
  await input.fill("https://example.com/next");
  await apply.click();
  await expect(page.getByText(/设置已在其他设备更改/)).toBeVisible();
  await page.getByText(/PC · 自动更新/).click();
  await expect(input).toHaveValue("https://example.com/previous");
  expect(db.data.appConfig).toEqual(previous);
});
