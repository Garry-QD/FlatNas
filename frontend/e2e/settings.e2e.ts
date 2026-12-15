import { test, expect, settle } from "./fixtures";

test("备份导入后立即显示新配置，导出不会阻止后续同步", async ({ page, db }) => {
  await page.route("**/api/data/import", route => {
    expect(route.request().postDataJSON().version).toBe(db.data.version);
    db.data = { ...db.data, ...route.request().postDataJSON(), version: 2, navVersion: 2 };
    return route.fulfill({ json: { success: true, version: 2, navVersion: 2 } });
  });
  await page.route("**/api/sync/manifest", route => route.fulfill({
    json: { success: true, version: db.data.version, navVersion: db.data.navVersion, widgets: {} },
  }));
  await page.locator('[data-testid="settings"]:visible').click();
  await page.locator(".preferences nav").getByText("账户管理").click();
  await page.locator(".pref-tabs").getByText("备份与恢复").click();
  const imported = structuredClone(db.data.groups);
  imported[1]!.items[0]!.title = "从备份恢复";
  await page.locator('.pref-body input[type="file"]').setInputFiles({
    name: "test.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ groups: imported })),
  });
  await expect(page.getByText("从备份恢复", { exact: true }).first()).toBeAttached();
  const download = page.waitForEvent("download");
  await page.locator(".pref-body").getByText("导出配置").click();
  expect((await download).suggestedFilename()).toMatch(/flat-nas-backup-.*\.json/);
  await page.locator(".pref-close").click();
  db.data.groups[1]!.items[0]!.title = "导出后其他端更新";
  db.data.version++;
  db.data.navVersion++;
  await page.evaluate(version => {
    const channel = new BroadcastChannel("flatnas-sync");
    channel.postMessage({ type: "saved", username: "admin", version });
    channel.close();
  }, db.data.version);
  await expect(page.getByText("导出后其他端更新", { exact: true }).first()).toBeVisible();
  expect(db.saves).toBe(0);
});

test("浏览模式折叠分组只保存布局，不重复提交自定义脚本", async ({ page, db }) => {
  let writes = 0;
  await page.route("**/api/custom-scripts", route => {
    if (route.request().method() === "POST") writes++;
    return route.fallback();
  });
  await page.locator("#group-one").getByTitle("折叠分组").click();
  await expect.poll(() => db.data.groups[1]).toMatchObject({ collapsed: true });
  await page.locator("#group-one").getByTitle("展开分组").click();
  await expect.poll(() => db.data.groups[1]).toMatchObject({ collapsed: false });
  expect(writes).toBe(0);
});

test("CSS 编辑会单独保存，其他设置不重复写脚本", async ({ page, db }) => {
  const writes: string[] = [];
  await page.route("**/api/custom-scripts", route => {
    if (route.request().method() === "POST") writes.push(route.request().postDataJSON().css[0].content);
    return route.fulfill({ json: { success: true } });
  });
  await page.locator('[data-testid="settings"]:visible').click();
  await page.locator(".preferences nav").getByText("开放中心").click();
  await page.locator(".pref-tabs").getByText("CSS / JS").click();
  const editor = page.locator('[data-drag-scope="script-manager"]').first();
  await editor.getByText("添加新脚本").click();
  await expect.poll(() => writes.length).toBe(1);
  const code = "/* test */";
  await editor.locator("textarea").fill(code);
  await editor.locator("textarea").blur();
  await expect.poll(() => writes).toEqual(["", code]);
  await page.locator(".preferences nav").getByText("外观布局").click();
  await page.getByLabel("网站标题").fill("修改外观");
  await expect.poll(() => db.data.appConfig).toMatchObject({ customTitle: "修改外观" });
  expect(writes).toEqual(["", code]);
});

for (const width of [1366, 820, 390]) {
  test("设置菜单与功能分页 " + width, async ({ page, db }) => {
    await page.setViewportSize({ width, height: width === 820 ? 960 : 820 });
    if (width === 820) await page.clock.setFixedTime(new Date(2026, 11, 16, 22));
    await page.locator('[data-testid="settings"]:visible').click();
    const panel = page.locator(".preferences");
    const body = panel.locator(".pref-body");
    const navigate = async (tab: string) => {
      await panel.locator("nav").getByText(tab, { exact: true }).click();
      await expect(panel.locator("h3#preferences-heading")).toHaveText(tab);
    };
    const open = async (label: string, section: string) => {
      await panel.locator(".pref-tabs").getByText(label, { exact: true }).click();
      await check(section);
    };
    const check = async (section: string) => {
      await expect(body).toHaveAttribute("data-section", section);
      await settle(page);
      if (process.env.FLATNAS_CAPTURE) await panel.screenshot({ path: `test-results/pref-${width}-${section}.png` });
      expect(await body.evaluate(el => el.scrollWidth - el.clientWidth), section).toBeLessThanOrEqual(1);
      await expect(panel.locator(".pref-close")).toBeInViewport();
    };

    if (width === 820) {
      await body.getByLabel("白昼模式").check();
      await expect(panel).toHaveClass(/night-settings/);
    }
    await check("basic");
    const name = body.getByLabel("网站标题");
    await name.fill("我的桌面");
    await open("布局与排版", "layout");
    await body.getByText("按组分页", { exact: true }).click();
    await expect(body.getByLabel("禁止翻页")).toBeVisible();
    await body.getByText("一栏页", { exact: true }).click();
    await open("页脚设置", "footer");
    await navigate("Docker 管理");
    await check("service");
    await expect(body.getByText("打开管理控制台")).toHaveCount(1);
    await open("自动升级", "policy");
    await expect(body.getByRole("spinbutton").first()).toBeDisabled();
    await open("宿主机状态组件", "host");
    await navigate("账户管理");
    await check("profile");
    await open("备份与恢复", "backup");
    await expect(page.getByTestId("clean-icon-cache-btn")).toBeVisible();
    await open("配置版本", "versions");
    await navigate("开放中心");
    await check("helper");
    await open("天气配置", "weather");
    await open("CSS / JS", "scripts");
    await open("Webhook", "webhook");
    await navigate("外观布局");
    await expect(body).toHaveAttribute("data-section", "footer");
    await open("基础信息", "basic");
    await expect(name).toHaveValue("我的桌面");
    await expect.poll(() => db.data.appConfig).toMatchObject({ customTitle: "我的桌面" });
    await panel.locator(".pref-close").click();
    await expect(panel).toHaveCount(0);
  });
}
