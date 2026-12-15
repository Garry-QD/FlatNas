import { test, expect, type Page, type WebSocketRoute } from "@playwright/test";
import { launch, seed, edit } from "./fixtures";

test("two devices coalesce pushes, keep heartbeats local and recover missed changes", async ({ browser, page }) => {
  const second = await browser.newPage();
  const widget = {
    id: "todo", type: "todo", groupId: "one", enable: true, isPublic: true,
    w: 2, h: 2, x: 0, y: 2, widgetVersion: 1, data: [] as { text: string; done: boolean }[],
  };
  // A second, initially unconfigured clock must not leave the todo editor dirty.
  const clock = { id: "w1", type: "clock", enable: true, isPublic: true };
  const data = { ...seed(), widgets: [widget, clock] };
  const sockets = new Map<Page, WebSocketRoute>();
  const counts = { full: 0, batch: 0, saves: 0, checks: 0 };
  const notify = () => {
    for (const ws of sockets.values()) {
      for (let i = 0; i < 6; i++) ws.send(JSON.stringify({
        type: "data_updated", payload: { username: "admin", version: data.version, changedWidgets: ["todo"] },
      }));
    }
  };
  async function open(client: Page) {
    await client.routeWebSocket("**/ws", ws => {
      sockets.set(client, ws);
      ws.onMessage(raw => {
        const { type } = JSON.parse(String(raw));
        if (type === "auth") ws.send(JSON.stringify({ type: "auth_success" }));
        if (type === "network_heartbeat") ws.send(String(raw));
      });
    });
    return launch(client, () => client.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/data") {
        counts.full++;
        return route.fulfill({ json: data });
      }
      if (path === "/api/sync/manifest") {
        counts.checks++;
        return route.fulfill({ json: {
          success: true, version: data.version, navVersion: data.navVersion, widgets: { todo: widget.widgetVersion, w1: 0 },
        } });
      }
      if (path === "/api/widgets/batch") {
        counts.batch++;
        expect(route.request().postDataJSON().ids).toEqual(["todo"]);
        return route.fulfill({ json: { success: true, widgets: [widget] } });
      }
      if (path === "/api/widgets/todo" && route.request().method() === "PUT") {
        const body = route.request().postDataJSON();
        expect(body.version).toEqual(data.version);
        expect(body.widgetVersion).toEqual(widget.widgetVersion);
        counts.saves++;
        widget.data = body.data;
        widget.widgetVersion++;
        data.version++;
        notify();
        return route.fulfill({ json: {
          success: true, version: data.version, navVersion: data.navVersion, widgetVersion: widget.widgetVersion,
        } });
      }
      return route.fallback();
    }));
  }
  try {
    const firstDb = await open(page);
    const secondDb = await open(second);
    const input = (p: Page) => p.getByPlaceholder("添加待办...");
    await expect(input(page)).toBeVisible();
    await expect(input(second)).toBeVisible();
    await expect.poll(() => sockets.size).toBe(2);
    await second.waitForTimeout(500);
    const before = { ...counts };
    for (const ws of sockets.values()) {
      for (let i = 0; i < 60; i++) ws.send(JSON.stringify({ type: "ping", payload: { ts: i } }));
    }
    await second.waitForTimeout(400);
    expect(counts).toEqual(before);
    await input(page).fill("测试跨端");
    await input(page).press("Enter");
    await expect(second.getByText("测试跨端")).toBeVisible();
    await second.waitForTimeout(350);
    expect(counts).toEqual({ ...before, checks: before.checks + 1, batch: 1, saves: 1 });
    await second.getByRole("checkbox").first().check();
    await expect(page.getByText("测试跨端")).toHaveClass(/line-through/);
    await edit(page);
    widget.data[0]!.text = "编辑时收到推送";
    widget.widgetVersion++;
    data.version++;
    notify();
    await expect(second.getByText("编辑时收到推送")).toBeVisible();
    await expect(page.getByText("编辑时收到推送")).toHaveCount(0);
    await edit(page);
    await expect(page.getByText("编辑时收到推送")).toBeVisible();
    await sockets.get(second)!.close();
    widget.data[0]!.text = "恢复后更新";
    widget.widgetVersion++;
    data.version++;
    await expect(second.getByText("恢复后更新")).toBeVisible({ timeout: 8000 });
    expect(counts.full).toEqual(before.full);
    expect(firstDb.errors.concat(secondDb.errors)).toEqual([]);
  } finally {
    await second.close();
  }
});

test("HTTP fallback shares one manifest when the socket is unavailable", async ({ page }) => {
  let full = 0, checks = 0, batch = 0;
  // A relay accepts the upgrade, then drops the connection before auth.
  // Each retry must leave the common polling timer running.
  let attempts = 0;
  await page.routeWebSocket("**/ws", ws => {
    attempts++;
    ws.onMessage(() => void ws.close());
  });
  await page.clock.install();
  const db = await launch(page, () => page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/data") full++;
    if (path === "/api/widgets/batch") batch++;
    if (path === "/api/sync/manifest") {
      checks++;
      return route.fulfill({ json: { success: true, version: db.data.version, navVersion: db.data.navVersion, widgets: {} } });
    }
    return route.fallback();
  }));
  await expect(page.getByText("HTTP 同步", { exact: true })).toBeAttached();
  const initial = full;
  for (let i = 0; i < 3; i++) {
    await page.clock.fastForward(12000);
    await expect.poll(() => checks).toBeGreaterThanOrEqual(i + 1);
  }
  expect(full).toBe(initial);
  expect(batch).toBe(0);
  expect(attempts).toBeGreaterThan(1);
  db.data.groups[1]!.items[0]!.title = "转发端变更";
  db.data.version++;
  db.data.navVersion++;
  await page.clock.fastForward(12000);
  await expect(page.getByText("转发端变更", { exact: true }).first()).toBeVisible();
  expect(full).toBe(initial + 1);
  expect(db.saves).toBe(0);
  expect(db.errors).toEqual([]);
});
