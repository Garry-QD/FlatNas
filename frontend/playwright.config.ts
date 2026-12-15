import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  timeout: 45000,
  expect: { timeout: 5000 },
  use: {
    baseURL: "http://127.0.0.1:25317",
    locale: "zh-CN",
    serviceWorkers: "block",
    trace: "retain-on-failure",
  },
  webServer: {
    command:
      "node node_modules/vite/bin/vite.js --mode test --host 127.0.0.1 --port 25317 --strictPort",
    env: { VITE_BACKEND: "http://127.0.0.1:59999" },
    url: "http://127.0.0.1:25317",
    reuseExistingServer: false,
  },
  projects: [
    {
      name: "chrome",
      use: {
        ...devices["Desktop Chrome"],
        browserName: "chromium",
        channel: process.env.PW_CHROME_CHANNEL,
      },
    },
    { name: "edge", use: { ...devices["Desktop Edge"], channel: "msedge" } },
    { name: "safari", use: { ...devices["Desktop Safari"], browserName: "webkit" } },
  ],
});
