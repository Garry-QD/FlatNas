import { test, expect } from "./fixtures";

test("IP 组件使用城市字段，支持手动校正和恢复自动定位", async ({ page, db }) => {
  Object.assign(db.data, {
    widgets: [{ id: "ip", type: "ip", enable: true, colSpan: 1, rowSpan: 1, isPublic: true }],
  });
  await page.route("**/api/ip?*", route => route.fulfill({ json: {
    success: true, ip: "203.0.113.10", city: "杭州市", cityConfirmed: false,
    location: "中国 浙江省 杭州市 某网络公司",
  } }));
  await page.reload();
  await expect(page.getByText("≈ 杭州市", { exact: true })).toBeVisible();
  await page.locator('[data-testid="settings"]:visible').click();
  await page.locator(".preferences nav").getByText("网络判定").click();
  const field = page.getByPlaceholder("自动定位", { exact: true });
  await field.fill("宁波市");
  await field.blur();
  await expect(page.getByText("宁波市", { exact: true })).toBeAttached();
  await field.fill("");
  await field.blur();
  await expect(page.getByText("≈ 杭州市", { exact: true })).toBeAttached();
});
