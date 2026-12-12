// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useAuthStore } from "../auth";

if (typeof globalThis.localStorage === "undefined" || typeof globalThis.localStorage.getItem !== "function") {
  const storeMap = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => storeMap.set(k, String(v)),
      removeItem: (k: string) => storeMap.delete(k),
      clear: () => storeMap.clear(),
    },
    configurable: true,
  });
}

describe("useAuthStore", () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    vi.restoreAllMocks();
  });

  it("submitPasswordChange calls /api/change-password and refreshes local token", async () => {
    localStorage.setItem("flat-nas-token", "old-jwt-token");
    localStorage.setItem("flat-nas-username", "admin");

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        token: "new-jwt-token-v2",
        tokenVersion: 1,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const auth = useAuthStore();
    expect(auth.token).toBe("old-jwt-token");

    const ok = await auth.submitPasswordChange("new-password-123");
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/change-password",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer old-jwt-token",
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({ password: "new-password-123" }),
      }),
    );
    expect(auth.token).toBe("new-jwt-token-v2");
    expect(localStorage.getItem("flat-nas-token")).toBe("new-jwt-token-v2");
  });
});
