import { test, expect, item, edit, pixel } from "./fixtures";

test("侧栏添加收藏分组和切换模式后保留修改", async ({ page, db }) => {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => localStorage.setItem("flatnas-bookmark-backup-links",
    JSON.stringify([{ id: "old", title: "另一端已删除", children: [] }])));
  Object.assign(db.data, { widgets: [
    { id: "sidebar", type: "sidebar", enable: true, isPublic: true },
    { id: "links", type: "bookmarks", enable: true, isPublic: true, data: [] },
  ] });
  await page.reload();
  await expect(item(page, "A")).toBeVisible();
  await expect(page.getByText("暂无书签").first()).toBeAttached();
  await expect(page.getByText("另一端已删除")).toHaveCount(0);
  await page.keyboard.press("Control+b");
  await page.getByTitle("添加分组", { exact: true }).click();
  const input = page.getByPlaceholder("请输入分组名称");
  await input.fill("工作收藏");
  await input.press("Enter");
  await expect.poll(() => db.data.widgets).toContainEqual(expect.objectContaining({
    type: "bookmarks", data: [expect.objectContaining({ title: "工作收藏" })],
  }));
  await page.getByTitle("切换到分组导航").click();
  await expect.poll(() => db.data.appConfig).toMatchObject({ sidebarViewMode: "groups" });
  await page.reload();
  await expect(item(page, "A")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.keyboard.press("Control+b");
  await page.getByTitle("切换到书签").click();
  await expect(page.getByText("工作收藏", { exact: true }).first()).toBeVisible();
});

test("补齐图标和容器绑定后只保存变更，状态刷新不写布局", async ({ page, db }) => {
  await page.waitForLoadState("networkidle");
  Object.assign(db.data.groups[1]!.items[0]!, { icon: "https://example.com/c.png", containerName: "test" });
  Object.assign(db.data.systemConfig, { enableDocker: true });
  let polls = 0;
  await page.route("**/icon-cache/c.png", route => route.fulfill({ contentType: "image/svg+xml", body: pixel }));
  await page.route("**/api/icon-cache", route => route.fulfill({ json: { success: true, path: "/icon-cache/c.png" } }));
  await page.route("**/api/docker/containers", route => {
    polls++;
    return route.fulfill({ json: { success: true, data: [{ Id: "test-id", Names: ["/test"], State: "running" }] } });
  });
  await page.reload();
  await expect.poll(() => db.data.groups[1]?.items[0]).toMatchObject({ icon: "/icon-cache/c.png", containerId: "test-id" });
  const saved = db.saves;
  const previous = polls;
  await page.clock.install();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.clock.fastForward(16000);
  await expect.poll(() => polls).toBeGreaterThan(previous);
  await page.clock.fastForward(2000);
  expect(db.saves).toBe(saved);
});

test("搜索筛选、清空、引擎选择与设置面板导航", async ({ page }) => {
  const search = page.getByRole("searchbox", { name: "搜索框" });
  await search.fill("example.com/C");
  await expect(item(page, "C")).toHaveCount(1);
  await expect(item(page, "A")).toHaveCount(0);
  await search.clear();
  await expect(item(page, "A")).toHaveCount(1);
  const engine = page.getByRole("combobox", { name: "搜索引擎" });
  await engine.selectOption({ label: "Bing" });
  await expect(engine.locator("option:checked")).toHaveText("Bing");
  await page.evaluate(() => {
    window.open = () => {
      const root = document.documentElement;
      root.dataset.searches = String(Number(root.dataset.searches || 0) + 1);
      return null;
    };
  });
  await search.fill("test");
  await search.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-searches", "1");
  await search.clear();
  await page.locator('[data-testid="settings"]:visible').click();
  for (const tab of ["账户管理", "网络判定", "关于", "语言", "外观布局"]) {
    const button = page.locator("nav").getByText(tab, { exact: true });
    await button.click();
    await expect(button).toHaveClass(/selected-outline/);
  }
  await page.keyboard.press("Escape");
  await expect(page.getByText("管理壁纸库", { exact: true })).toHaveCount(0);
});

test("新建分组、添加卡片、切换公开、取消和确认删除", async ({ page, db }) => {
  await edit(page);
  await page.getByTestId("add-group-btn").click();
  const group = page.locator("[data-canvas-section-id]").last();
  await expect(group.locator("h2")).toContainText("新建分组");
  await group.getByTitle("添加卡片或组件到本分组").click();
  await page.getByText(/新建应用卡片/).click();
  await page.getByPlaceholder("例如：我的博客").fill("测试应用");
  await page
    .getByPlaceholder("https://example.com", { exact: true })
    .fill("https://example.com/sample");
  await page.getByText("确认添加", { exact: true }).click();
  const app = group.locator("[data-grid-key]");
  await expect(app).toHaveCount(1);
  await app.hover();
  const toggle = app.locator("[data-public-toggle]");
  const original = await toggle.innerText();
  await toggle.click();
  await expect(toggle).not.toHaveText(original);
  await app.hover();
  await app.getByTitle("删除卡片").click();
  await page.getByText("取消", { exact: true }).click();
  await expect(app).toHaveCount(1);
  await app.hover();
  await app.getByTitle("删除卡片").click();
  await page.getByRole("button", { name: /🗑️ 删除/ }).click();
  await expect(app).toHaveCount(0);
  await group.getByTitle("删除分组").click();
  await page.getByRole("button", { name: /🗑️ 删除/ }).click();
  await expect(page.locator("[data-canvas-section-id]")).toHaveCount(3);
  await expect.poll(() => db.data.groups.length).toBe(3);
});
