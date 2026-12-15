import { test, expect, library, pixel } from "./fixtures";

test("壁纸 API 网络、权限、无效响应及上传失败的重试不写配置", async ({ page, db }) => {
  await library(page);
  const original = structuredClone(db.data.appConfig);
  const saves = db.saves;
  const input = page.getByPlaceholder(/随机图片API/);
  const apply = page.getByText("应用到 PC 壁纸", { exact: true });
  for (const [status, message] of [
    [502, "域名"],
    [404, "404"],
    [403, "403"],
    [200, "返回的不是图片"],
    [0, "网络错误"],
    [0, "网络错误"],
  ] as const) {
    await page.route("**/api/wallpaper/proxy**", (r) =>
      status ? r.fulfill({ status, contentType: "text/plain", body: "no image" }) : r.abort(),
    );
    await input.fill("https://bad.invalid/" + status);
    await apply.click();
    await expect(page.getByRole("status").filter({ hasText: message })).toBeVisible();
    expect(db.data.appConfig).toEqual(original);
    expect(db.uploads).toBe(0);
    expect(db.saves).toBe(saves);
  }
  await page.route("**/api/wallpaper/proxy**", (r) =>
    r.fulfill({ contentType: "image/svg+xml", body: pixel }),
  );
  await page.route("**/api/backgrounds/upload", (r) => r.fulfill({ status: 500 }));
  await apply.click();
  await expect(page.getByText(/上传失败/)).toBeVisible();
  expect(db.saves).toBe(saves);
});

test("四个预设遵循开关，重复应用去重，手机和 PC 独立", async ({ page, db }) => {
  await library(page);
  const input = page.getByPlaceholder(/随机图片API/);
  const auto = page.locator("[data-role=auto-update]");
  const apply = page.getByText("应用到 PC 壁纸", { exact: true });
  for (const name of ["Bing 每日壁纸", "随机风景 (Picsum)", "随机二次元 (PC)", "随机二次元 (PE)"]) {
    await page.getByText(name, { exact: true }).click();
    await expect(page.locator('img[src^="blob:"]')).toHaveCount(2);
    await auto.check();
    const sourceUrl = await input.inputValue();
    await apply.click();
    await expect
      .poll(() => db.data.appConfig)
      .toMatchObject({ wallpaperConfig: { sourceUrl, enabled: true } });
  }
  const pc = await input.inputValue();
  const background = db.data.appConfig.background;
  await auto.uncheck();
  for (let i = 0; i < 5; i++) await apply.click();
  await expect
    .poll(() => db.data.appConfig)
    .toMatchObject({ wallpaperConfig: { enabled: false, sourceUrl: pc }, background });
  expect(db.uploads).toBe(1);
  await input.fill("https://example.com/mobile");
  await page.getByText("应用到 手机壁纸", { exact: true }).click();
  await expect
    .poll(() => db.data.appConfig)
    .toMatchObject({
      mobileWallpaperConfig: { sourceUrl: "https://example.com/mobile", enabled: false },
    });
  await expect(page.getByText("已应用并保存")).toBeVisible();
  await page.reload();
  await library(page);
  await expect(input).toHaveValue("https://example.com/mobile");
  await page.getByText(/PC · 自动更新/).click();
  await expect(input).toHaveValue(pc);
  await page.getByTitle("清空地址").click();
  await expect(input).toHaveValue("");
  await expect(page.getByTitle("请先输入 API 地址")).toBeDisabled();
});

test("失效图片只有在确认清理后才删除", async ({ page, db }) => {
  await page.route(/^http:\/\/127\.0\.0\.1:25317\/backgrounds\/wall[123]\.svg/, (r) =>
    r.fulfill({ status: 404 }),
  );
  await page.locator('[data-testid="settings"]:visible').click();
  await page.getByText("管理壁纸库", { exact: true }).click();
  await expect(page.getByText("图片已失效")).toHaveCount(3);
  await page.waitForTimeout(1200);
  expect(db.deleted).toEqual([]);
  await expect(page.getByText("图片已失效")).toHaveCount(3);
  await page.getByText(/清理失效壁纸/).click();
  await page.getByText("确定", { exact: true }).click();
  await expect.poll(() => db.deleted.length).toBe(3);
  await expect(page.getByText("图片已失效")).toHaveCount(0);
  expect(db.deleted.sort()).toEqual(["wall1.svg", "wall2.svg", "wall3.svg"]);
});

test("PC/手机壁纸加载、播放和锁定、刷新预览、下载到两端", async ({ page, db }) => {
  await library(page);
  for (const [title, count] of [
    [/^PC 壁纸/, 9],
    [/^手机壁纸/, 8],
  ] as const) {
    await page.getByRole("button", { name: title }).click();
    const images = page.locator("div.cursor-grab > img");
    await expect(images).toHaveCount(count);
    await expect
      .poll(() =>
        images.evaluateAll((list) => list.every((i) => (i as HTMLImageElement).naturalWidth > 0)),
      )
      .toBe(true);
    for (const label of ["模糊半径", "遮罩浓度"]) {
      const control = page.getByTitle(label, { exact: true }).last();
      const before = await control.inputValue();
      await control.press("Home");
      await control.press(before === "0" ? "End" : "Home");
      expect(await control.inputValue()).not.toBe(before);
    }
    const play = page.getByTitle(/^播放方式/);
    const text = await play.textContent();
    await play.click();
    await expect(play).not.toHaveText(text!);
    await page.getByText("开启轮播", { exact: true }).click();
    await expect(page.getByText("轮播中", { exact: true })).toBeVisible();
    await page.getByTitle(/^锁定当前壁纸/).click();
    await expect(page.getByText("开启轮播", { exact: true })).toBeVisible();
  }
  await page.route("**/api/wallpaper/proxy**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.fulfill({ contentType: "image/svg+xml", body: pixel });
  });
  for (const device of ["PC", "手机"]) {
    await page.getByText("API 接口", { exact: true }).click();
    await page.getByPlaceholder(/随机图片API/).fill("https://example.com/photo");
    await page.getByTitle("刷新预览").click();
    await expect(page.getByText("正在获取壁纸…")).toBeVisible();
    await expect(page.getByText("正在获取壁纸…")).toHaveCount(0);
    await page.getByTitle(device === "PC" ? "下载到 PC 壁纸库" : "下载到 手机壁纸库").click();
    await expect.poll(() => db.uploads).toBe(device === "PC" ? 1 : 2);
  }
});
