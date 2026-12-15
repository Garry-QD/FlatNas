import { test, expect, settle } from "./fixtures";

const endpoint = "**/api/amap/weather**";
for (const [width, height, weather, effect] of [
  [1366, 820, "雷阵雨", "rain"],
  [390, 844, "大雪", "snow"],
  [820, 960, "浓雾", "fog"],
] as const) {
  test("环境天气全屏与开关 " + weather, async ({ page, db }) => {
    await page.setViewportSize({ width, height });
    const requests: string[] = [];
    await page.route(endpoint, route => {
      requests.push(new URL(route.request().url()).search);
      return route.fulfill({
        headers: { "X-Weather-Location": "egress" },
        json: { status: "1", lives: [{ city: "杭州市", weather }] },
      });
    });
    const open = page.locator('[data-testid="settings"]:visible');
    const toggle = page.getByRole("checkbox", { name: "环境天气效果" });
    const layer = page.locator("canvas[data-weather-effect]");
    await open.click();
    await expect(toggle).not.toBeChecked();
    expect(requests).toEqual([]);
    await toggle.check();
    await expect(page.locator(".weather-status")).toHaveText("按服务器网络出口定位 · 杭州市 · " + weather);
    await expect(page.locator("#weather-effect-description")).toContainText("CPU");
    await expect(layer).toHaveAttribute("data-weather-effect", effect);
    await expect(layer).toHaveCSS("pointer-events", "none");
    await expect.poll(() => db.data.appConfig).toMatchObject({ weatherEffectEnabled: true });
    await page.locator(".pref-close").click();
    await settle(page);
    await expect.poll(() => layer.boundingBox()).toEqual({ x: 0, y: 0, width, height });
    await expect.poll(() => layer.evaluate((el: HTMLCanvasElement) => {
      const ctx = el.getContext("2d")!;
      return ctx.getImageData(0, 0, el.width, el.height).data.some((v, i) => i % 4 === 3 && v > 0);
    })).toBe(true);
    if (process.env.FLATNAS_CAPTURE) await page.screenshot({ path: "test-results/" + effect + ".png" });
    await page.setViewportSize({ width: height, height: width });
    await expect.poll(() => layer.boundingBox()).toEqual({ x: 0, y: 0, width: height, height: width });
    await open.click();
    await toggle.uncheck();
    await expect(layer).toHaveCount(0);
    await expect(page.locator(".weather-status")).toHaveCount(0);
    expect(requests).toEqual(["?location=ip&extensions=base"]);
  });
}

test("实况每小时更新，晴天和不可用时不显示，关闭后停止", async ({ page }) => {
  await page.clock.install();
  const replies = [
    { status: "1", lives: [{ city: "南京市", weather: "晴" }] },
    { status: "1", lives: [{ city: "南京市", weather: "雨夹雪" }] },
    { status: "0", info: "IP_LOCATION_FAILED" },
    { status: "0", info: "AMAP_NOT_CONFIGURED" },
  ];
  let calls = 0;
  await page.route(endpoint, route => route.fulfill({ json: replies[calls++] ?? {} }));
  await page.locator('[data-testid="settings"]:visible').click();
  const toggle = page.getByRole("checkbox", { name: "环境天气效果" });
  const status = page.locator(".weather-status");
  const layer = page.locator("canvas[data-weather-effect]");
  await toggle.check();
  await expect(status).toHaveText("南京市 · 晴");
  await expect(layer).toHaveCount(0);
  await page.clock.fastForward(59 * 60_000);
  expect(calls).toBe(1);
  await page.clock.fastForward(60_000);
  await expect(layer).toHaveAttribute("data-weather-effect", "snow");
  await page.clock.fastForward(3600_000);
  await expect(status).toContainText("暂时无法");
  await expect(layer).toHaveCount(0);
  await page.clock.fastForward(3600_000);
  await expect(status).toContainText("天气配置");
  await toggle.uncheck();
  await page.clock.fastForward(3600_000);
  expect(calls).toBe(4);
});

test("已保存的开关在刷新后生效，关闭时丢弃延迟返回的实况", async ({ page, db }) => {
  let count = 0;
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint, async route => {
    if (++count === 1) await delayed;
    await route.fulfill({ json: { status: "1", lives: [{ city: "苏州市", weather: "小雨" }] } });
  });
  const toggle = page.getByRole("checkbox", { name: "环境天气效果" });
  const layer = page.locator("canvas[data-weather-effect]");
  await page.locator('[data-testid="settings"]:visible').click();
  await toggle.check();
  await expect.poll(() => count).toBe(1);
  await toggle.uncheck();
  release();
  await settle(page);
  await expect(layer).toHaveCount(0);
  await toggle.check();
  await expect(layer).toHaveAttribute("data-weather-effect", "rain");
  await expect.poll(() => db.data.appConfig).toMatchObject({ weatherEffectEnabled: true });
  // Let the settings save (including its follow-up requests) finish before navigation.
  await page.locator(".pref-close").click();
  await page.waitForLoadState("networkidle");
  await page.reload();
  await expect(layer).toHaveAttribute("data-weather-effect", "rain");
  expect(count).toBe(3);
});

test("切到后台暂停，回到前台仅在实况过期时刷新", async ({ page }) => {
  await page.clock.install();
  let calls = 0;
  await page.route(endpoint, route => route.fulfill({
    json: { status: "1", lives: [{ city: "北京市", weather: ++calls === 1 ? "雾" : "霾" }] },
  }));
  const hidden = (value: boolean) => page.evaluate(flag => {
    Object.defineProperty(document, "hidden", { configurable: true, value: flag });
    document.dispatchEvent(new Event("visibilitychange"));
  }, value);
  await page.locator('[data-testid="settings"]:visible').click();
  await page.getByRole("checkbox", { name: "环境天气效果" }).check();
  const layer = page.locator("canvas[data-weather-effect]");
  await expect(layer).toHaveAttribute("data-weather-effect", "fog");
  await hidden(true);
  await expect(layer).toHaveCount(0);
  await hidden(false);
  await expect(layer).toHaveAttribute("data-weather-effect", "fog");
  await hidden(true);
  await page.clock.fastForward(7200_000);
  expect(calls).toBe(1);
  await hidden(false);
  await expect(page.locator(".weather-status")).toHaveText("北京市 · 霾");
  await expect(layer).toHaveCount(0);
  expect(calls).toBe(2);
});
