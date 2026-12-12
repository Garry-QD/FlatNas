import { describe, expect, it } from "vitest";
import {
  MOCK_CONTAINERS,
  findBoundCardsForContainer,
  formatBytes,
  formatDockerErrorMessage,
  getContainerLanUrl,
  getPreferredPort,
  normalizeContainerName,
} from "../useDockerManager";
import type { NavGroup } from "@/types";

describe("useDockerManager helpers", () => {
  it("normalizes leading slash and whitespace from container names", () => {
    expect(normalizeContainerName("/nginx-proxy")).toBe("nginx-proxy");
    expect(normalizeContainerName("  portainer ")).toBe("portainer");
    expect(normalizeContainerName("")).toBe("");
  });

  it("picks preferred web port from container ports or inspectLite host ports", () => {
    const nginx = MOCK_CONTAINERS.find((c) => c.Id === "mock-1001")!;
    expect(getPreferredPort(nginx)).toBe(8080);

    const hostContainer = {
      Id: "host-1",
      Names: ["/homeassistant"],
      Image: "homeassistant/home-assistant:stable",
      State: "running",
      Status: "Up",
      Ports: [],
    };
    expect(getPreferredPort(hostContainer, { networkMode: "host", ports: [5353, 8000] })).toBe(8000);
  });

  it("builds LAN URL using configured widget lanHost", () => {
    const nginx = MOCK_CONTAINERS.find((c) => c.Id === "mock-1001")!;
    const url = getContainerLanUrl(nginx, {
      id: "docker",
      type: "docker",
      enable: true,
      isPublic: true,
      x: 0,
      y: 0,
      w: 2,
      h: 2,
      data: { lanHost: "https://192.168.50.10/" },
    });
    expect(url).toBe("http://192.168.50.10:8080");
  });

  it("finds bound cards across any group by containerId or normalized containerName", () => {
    const groups: NavGroup[] = [
      {
        id: "free-canvas",
        title: "自由画布",
        items: [
          {
            id: "card-1",
            title: "My Portainer",
            url: "http://localhost:9000",
            icon: "",
            isPublic: false,
            containerId: "old-recreated-id",
            containerName: "portainer",
          },
        ],
      },
      {
        id: "docker-group",
        title: "Docker",
        items: [
          {
            id: "card-2",
            title: "Nginx",
            url: "http://localhost:8080",
            icon: "",
            isPublic: false,
            containerId: "mock-1001",
          },
        ],
      },
    ];

    const portainer = MOCK_CONTAINERS.find((c) => c.Id === "mock-1002")!;
    const nginx = MOCK_CONTAINERS.find((c) => c.Id === "mock-1001")!;

    const pMatches = findBoundCardsForContainer(portainer, groups);
    expect(pMatches).toHaveLength(1);
    expect(pMatches[0]!.item.id).toBe("card-1");

    const nMatches = findBoundCardsForContainer(nginx, groups);
    expect(nMatches).toHaveLength(1);
    expect(nMatches[0]!.group.id).toBe("docker-group");
  });

  it("formats bytes and friendly error messages", () => {
    expect(formatBytes(1024 * 1024, 1)).toBe("1 MB");
    expect(formatDockerErrorMessage("Docker is disabled")).toContain("Docker Host");
  });
});
