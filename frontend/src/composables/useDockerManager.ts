import type { NavGroup, NavItem, WidgetConfig } from "@/types";
import { useMainStore } from "@/stores/main";

export interface DockerPort {
  IP?: string;
  PrivatePort?: number;
  PublicPort?: number;
  Type?: string;
}

export interface DockerStatsLite {
  cpuPercent: number;
  memUsage: number;
  memLimit: number;
  memPercent: number;
  netIO?: { rx: number; tx: number };
  blockIO?: { read: number; write: number };
}

export interface DockerContainer {
  Id: string;
  Names: string[];
  Image: string;
  ImageID?: string;
  State: string;
  Status: string;
  Created?: number;
  Ports?: DockerPort[];
  Labels?: Record<string, string>;
  hasUpdate?: boolean;
  stats?: DockerStatsLite;
  mockStartAt?: number;
}

export interface UpdateFailure {
  name: string;
  error: string;
}

export interface UpdateCheckStatus {
  isChecking: boolean;
  lastCheck: number;
  checkedCount: number;
  totalCount: number;
  updateCount: number;
  lastError?: string;
  failures?: UpdateFailure[];
}

export interface DockerInfoData {
  Name?: string;
  OperatingSystem?: string;
  NCPU?: number;
  MemTotal?: number;
  ServerVersion?: string;
  Containers?: number;
  ContainersRunning?: number;
  ContainersPaused?: number;
  ContainersStopped?: number;
  Images?: number;
}

export interface ContainerInspectLite {
  networkMode: string;
  ports: number[];
}

export interface ContainerMountDetail {
  type: string;
  source: string;
  destination: string;
  mode: string;
  rw: boolean;
}

export interface ContainerNetworkDetail {
  name: string;
  ipAddress: string;
  gateway: string;
  macAddress: string;
}

export interface ContainerInspectDetail {
  id: string;
  name: string;
  image: string;
  created: string;
  state: string;
  status: string;
  startedAt: string;
  restartCount: number;
  restartPolicy: string;
  networkMode: string;
  ports: number[];
  portMappings: string[];
  mounts: ContainerMountDetail[];
  networks: ContainerNetworkDetail[];
  env: string[];
  cmd: string[];
  entrypoint: string[];
  labels: Record<string, string>;
  composeProject?: string;
  composeService?: string;
}

export interface DockerImageItem {
  id: string;
  repoTags: string[];
  size: number;
  created: number;
  containers: number;
  inUse: boolean;
}

export interface DockerNetworkItem {
  id: string;
  name: string;
  driver: string;
  scope: string;
  internal: boolean;
  subnets: string[];
  containers: number;
}

export interface BoundCardRef {
  group: NavGroup;
  item: NavItem;
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

export const PREFERRED_WEB_PORTS = [
  80, 443, 8080, 8000, 8096, 3000, 5000, 5001, 5244, 5678, 9000, 9091,
];

export const MOCK_CONTAINERS: DockerContainer[] = [
  {
    Id: "mock-1001",
    Names: ["/nginx-proxy"],
    Image: "nginx:alpine",
    State: "running",
    Status: "Up 2 days (healthy)",
    Created: Math.floor(Date.now() / 1000) - 86400 * 14,
    Ports: [
      { PrivatePort: 80, PublicPort: 8080, Type: "tcp" },
      { PrivatePort: 443, PublicPort: 8443, Type: "tcp" },
    ],
    Labels: { "com.docker.compose.project": "gateway", "com.docker.compose.service": "nginx-proxy" },
    hasUpdate: false,
    stats: {
      cpuPercent: 0.4,
      memUsage: 24 * MB,
      memLimit: 1024 * MB,
      memPercent: 2.3,
      netIO: { rx: 1024 * 15, tx: 1024 * 40 },
      blockIO: { read: 1024 * 5, tx: 1024 * 2, write: 1024 * 2 } as unknown as { read: number; write: number },
    },
  },
  {
    Id: "mock-1002",
    Names: ["/portainer"],
    Image: "portainer/portainer-ce:latest",
    State: "running",
    Status: "Up 5 days",
    Created: Math.floor(Date.now() / 1000) - 86400 * 30,
    Ports: [{ PrivatePort: 9000, PublicPort: 9000, Type: "tcp" }],
    hasUpdate: true,
    stats: {
      cpuPercent: 1.8,
      memUsage: 145 * MB,
      memLimit: 2048 * MB,
      memPercent: 7.1,
      netIO: { rx: 1024 * 120, tx: 1024 * 80 },
      blockIO: { read: 1024 * 200, write: 1024 * 50 },
    },
  },
  {
    Id: "mock-1003",
    Names: ["/jellyfin"],
    Image: "jellyfin/jellyfin:latest",
    State: "running",
    Status: "Up 4 hours (unhealthy)",
    Created: Math.floor(Date.now() / 1000) - 86400 * 7,
    Ports: [{ PrivatePort: 8096, PublicPort: 8096, Type: "tcp" }],
    Labels: { "com.docker.compose.project": "media", "com.docker.compose.service": "jellyfin" },
    hasUpdate: false,
    stats: {
      cpuPercent: 18.5,
      memUsage: 860 * MB,
      memLimit: 4096 * MB,
      memPercent: 21.0,
      netIO: { rx: 1024 * 540, tx: 1024 * 2500 },
      blockIO: { read: 1024 * 1500, write: 1024 * 100 },
    },
  },
  {
    Id: "mock-1004",
    Names: ["/redis-cache"],
    Image: "redis:7-alpine",
    State: "exited",
    Status: "Exited (0) 3 hours ago",
    Created: Math.floor(Date.now() / 1000) - 86400 * 10,
    Ports: [{ PrivatePort: 6379, PublicPort: 6379, Type: "tcp" }],
    hasUpdate: false,
  },
  {
    Id: "mock-1005",
    Names: ["/alist"],
    Image: "xhofe/alist:latest",
    State: "running",
    Status: "Up 12 hours",
    Created: Math.floor(Date.now() / 1000) - 86400 * 20,
    Ports: [{ PrivatePort: 5244, PublicPort: 5244, Type: "tcp" }],
    hasUpdate: true,
    stats: {
      cpuPercent: 2.1,
      memUsage: 112 * MB,
      memLimit: 1024 * MB,
      memPercent: 10.9,
      netIO: { rx: 1024 * 320, tx: 1024 * 640 },
      blockIO: { read: 1024 * 600, write: 1024 * 120 },
    },
  },
  {
    Id: "mock-1006",
    Names: ["/postgres-db"],
    Image: "postgres:16",
    State: "paused",
    Status: "Up 2 weeks (Paused)",
    Created: Math.floor(Date.now() / 1000) - 86400 * 45,
    Ports: [{ PrivatePort: 5432, PublicPort: 5432, Type: "tcp" }],
    hasUpdate: false,
  },
];

export const MOCK_IMAGES: DockerImageItem[] = [
  {
    id: "sha256:9f8e7d6c5b4a3210",
    repoTags: ["nginx:alpine"],
    size: 42 * MB,
    created: Math.floor(Date.now() / 1000) - 86400 * 14,
    containers: 1,
    inUse: true,
  },
  {
    id: "sha256:1a2b3c4d5e6f7890",
    repoTags: ["portainer/portainer-ce:latest"],
    size: 288 * MB,
    created: Math.floor(Date.now() / 1000) - 86400 * 30,
    containers: 1,
    inUse: true,
  },
  {
    id: "sha256:445566778899aabb",
    repoTags: ["jellyfin/jellyfin:latest"],
    size: 1.05 * GB,
    created: Math.floor(Date.now() / 1000) - 86400 * 7,
    containers: 1,
    inUse: true,
  },
  {
    id: "sha256:dangling11223344",
    repoTags: ["<none>:<none>"],
    size: 165 * MB,
    created: Math.floor(Date.now() / 1000) - 86400 * 40,
    containers: 0,
    inUse: false,
  },
];

export const MOCK_NETWORKS: DockerNetworkItem[] = [
  { id: "net-bridge", name: "bridge", driver: "bridge", scope: "local", internal: false, subnets: ["172.17.0.0/16"], containers: 3 },
  { id: "net-host", name: "host", driver: "host", scope: "local", internal: false, subnets: [], containers: 1 },
  { id: "net-media", name: "media_default", driver: "bridge", scope: "local", internal: false, subnets: ["172.19.0.0/16"], containers: 2 },
];

export const normalizeContainerName = (s: string): string =>
  String(s || "")
    .replace(/^\//, "")
    .trim();

export const getContainerDisplayName = (c: DockerContainer): string =>
  normalizeContainerName(c.Names?.[0] || "") || c.Id.slice(0, 12);

export const cleanHost = (host: string): string =>
  host
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .trim();

export const formatBytes = (bytes: number, decimals = 1): string => {
  if (!bytes || !Number.isFinite(bytes)) return "0 B";
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + " " + sizes[i];
};

export const formatUnixTime = (ts?: number): string => {
  if (!ts) return "-";
  return new Date(ts * 1000).toLocaleString();
};

export const getPublishedPorts = (c: DockerContainer): number[] =>
  Array.from(
    new Set(
      (c.Ports || [])
        .map((p) => p.PublicPort)
        .filter((x): x is number => typeof x === "number" && Number.isFinite(x) && x > 0 && x <= 65535),
    ),
  );

export const getPreferredPort = (
  c: DockerContainer,
  inspectLite?: ContainerInspectLite | null,
): number | null => {
  if (c.Ports && c.Ports.length > 0) {
    const sorted = [...c.Ports].sort((a, b) => {
      const idxA = a.PrivatePort ? PREFERRED_WEB_PORTS.indexOf(a.PrivatePort) : -1;
      const idxB = b.PrivatePort ? PREFERRED_WEB_PORTS.indexOf(b.PrivatePort) : -1;
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return 0;
    });
    const best = sorted.find(
      (p) => typeof p.PublicPort === "number" && p.PublicPort > 0 && p.PublicPort <= 65535,
    );
    if (best?.PublicPort) return best.PublicPort;
  }

  if (inspectLite?.ports && inspectLite.ports.length > 0) {
    const valid = [...inspectLite.ports]
      .filter((p) => typeof p === "number" && Number.isFinite(p) && p > 0 && p <= 65535)
      .sort((a, b) => {
        const idxA = PREFERRED_WEB_PORTS.indexOf(a);
        const idxB = PREFERRED_WEB_PORTS.indexOf(b);
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return 0;
      });
    if (valid[0]) return valid[0];
  }

  if (c.Ports && c.Ports.length > 0) {
    const sortedPrivate = [...c.Ports]
      .filter((p) => p.PrivatePort && p.PrivatePort > 0 && p.PrivatePort <= 65535)
      .sort((a, b) => {
        const idxA = a.PrivatePort ? PREFERRED_WEB_PORTS.indexOf(a.PrivatePort) : -1;
        const idxB = b.PrivatePort ? PREFERRED_WEB_PORTS.indexOf(b.PrivatePort) : -1;
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return 0;
      });
    if (sortedPrivate[0]?.PrivatePort) return sortedPrivate[0].PrivatePort;
  }

  return null;
};

export const buildPortUrl = (host: string, port: number): string => {
  const cleaned = cleanHost(host) || (typeof window !== "undefined" ? window.location.hostname : "localhost");
  const scheme = port === 443 || port === 8443 ? "https" : "http";
  return `${scheme}://${cleaned}:${port}`;
};

export const getContainerLanUrl = (
  c: DockerContainer,
  widget?: WidgetConfig,
  inspectLite?: ContainerInspectLite | null,
): string => {
  const port = getPreferredPort(c, inspectLite);
  if (!port) return "";
  const lanHost =
    widget?.data && typeof widget.data.lanHost === "string" ? widget.data.lanHost.trim() : "";
  return buildPortUrl(lanHost || (typeof window !== "undefined" ? window.location.hostname : "localhost"), port);
};

export const getContainerPublicUrl = (
  c: DockerContainer,
  widget?: WidgetConfig,
  inspectLite?: ContainerInspectLite | null,
): string => {
  const port = getPreferredPort(c, inspectLite);
  if (!port) return "";

  const data = widget?.data as Record<string, unknown> | undefined;
  const publicHosts =
    data && typeof data.publicHosts === "object" && data.publicHosts
      ? (data.publicHosts as Record<string, string>)
      : {};
  const mapped = publicHosts[c.Id]?.trim() || "";
  const globalPublic = data && typeof data.publicHost === "string" ? data.publicHost.trim() : "";

  if (mapped) {
    if (/^https?:\/\//i.test(mapped)) return mapped;
    return buildPortUrl(mapped, port);
  }
  if (globalPublic) {
    return buildPortUrl(globalPublic, port);
  }
  return buildPortUrl(typeof window !== "undefined" ? window.location.hostname : "localhost", port);
};

export const findBoundCardsForContainer = (
  c: DockerContainer,
  groups: NavGroup[],
): BoundCardRef[] => {
  const cName = getContainerDisplayName(c);
  const allNames = new Set((c.Names || []).map((n) => normalizeContainerName(n)).filter(Boolean));
  if (cName) allNames.add(cName);

  const matches: BoundCardRef[] = [];
  for (const group of groups) {
    for (const item of group.items || []) {
      const byId = Boolean(item.containerId && item.containerId === c.Id);
      const itemCName = normalizeContainerName(item.containerName || "");
      const byName = Boolean(itemCName && allNames.has(itemCName));
      if (byId || byName) {
        matches.push({ group, item });
      }
    }
  }
  return matches;
};

export const formatDockerErrorMessage = (raw?: string): string => {
  const msg = String(raw || "").trim();
  const lower = msg.toLowerCase();
  if (
    lower.includes("docker is disabled") ||
    lower.includes("docker client not initialized") ||
    lower.includes("not configured")
  ) {
    return "Docker 未启用或未配置连接地址，请在上方检查 Docker 服务开关或填写正确的 Docker Host。";
  }
  if (
    lower.includes("docker_engine") ||
    lower.includes("docker.sock") ||
    lower.includes("cannot connect") ||
    lower.includes("connection refused")
  ) {
    return "未连接到 Docker 引擎，请确认 Docker 正在运行或 Docker Host 地址正确。";
  }
  return msg;
};

export function useDockerApi() {
  const store = useMainStore();

  const headers = () => store.getHeaders();

  const fetchInspectLite = async (id: string): Promise<ContainerInspectLite | null> => {
    try {
      const res = await fetch(`/api/docker/container/${encodeURIComponent(id)}/inspect-lite`, {
        headers: headers(),
      });
      const data = await res.json().catch(() => null);
      if (data?.success && data.data) return data.data as ContainerInspectLite;
    } catch {
      // ignore
    }
    return null;
  };

  const fetchContainerInspect = async (
    id: string,
    useMock = false,
  ): Promise<{ success: boolean; data?: ContainerInspectDetail; error?: string }> => {
    if (useMock) {
      const mock = MOCK_CONTAINERS.find((c) => c.Id === id) || MOCK_CONTAINERS[0]!;
      return {
        success: true,
        data: {
          id: mock.Id,
          name: getContainerDisplayName(mock),
          image: mock.Image,
          created: new Date((mock.Created || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
          state: mock.State,
          status: mock.Status,
          startedAt: new Date(Date.now() - 3600_000 * 6).toISOString(),
          restartCount: 0,
          restartPolicy: "unless-stopped",
          networkMode: "bridge",
          ports: getPublishedPorts(mock),
          portMappings: (mock.Ports || []).map(
            (p) => `0.0.0.0:${p.PublicPort || "-"} -> ${p.PrivatePort || "-"}/${p.Type || "tcp"}`,
          ),
          mounts: [
            {
              type: "bind",
              source: `/appdata/${getContainerDisplayName(mock)}/config`,
              destination: "/config",
              mode: "rw",
              rw: true,
            },
          ],
          networks: [
            {
              name: "bridge",
              ipAddress: "172.17.0.5",
              gateway: "172.17.0.1",
              macAddress: "02:42:ac:11:00:05",
            },
          ],
          env: ["TZ=Asia/Shanghai", "PUID=1000", "PGID=1000", "API_TOKEN=mock-secret-value"],
          cmd: ["--port", String(mock.Ports?.[0]?.PrivatePort || 80)],
          entrypoint: ["/docker-entrypoint.sh"],
          labels: mock.Labels || {},
          composeProject: mock.Labels?.["com.docker.compose.project"],
          composeService: mock.Labels?.["com.docker.compose.service"],
        },
      };
    }

    try {
      const res = await fetch(`/api/docker/container/${encodeURIComponent(id)}/inspect`, {
        headers: headers(),
      });
      const payload = await res.json().catch(() => ({}));
      return payload;
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  const fetchContainerLogs = async (
    id: string,
    tail = 200,
    timestamps = true,
    useMock = false,
  ): Promise<{ success: boolean; logs?: string; error?: string }> => {
    if (useMock) {
      const mock = MOCK_CONTAINERS.find((c) => c.Id === id);
      const name = mock ? getContainerDisplayName(mock) : id;
      const now = new Date();
      const lines = [
        `${new Date(now.getTime() - 120000).toISOString()} [INFO] Starting ${name} (${mock?.Image || "image"})`,
        `${new Date(now.getTime() - 90000).toISOString()} [INFO] Configuration loaded from /config`,
        `${new Date(now.getTime() - 60000).toISOString()} [INFO] Listening on port ${mock?.Ports?.[0]?.PrivatePort || 80}`,
        `${new Date(now.getTime() - 15000).toISOString()} [INFO] Healthcheck passed (200 OK)`,
      ];
      return { success: true, logs: lines.join("\n") };
    }
    try {
      const res = await fetch(
        `/api/docker/container/${encodeURIComponent(id)}/logs?tail=${tail}&timestamps=${timestamps}`,
        { headers: headers() },
      );
      return await res.json();
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  const execContainerAction = async (
    id: string,
    action: "start" | "stop" | "restart" | "pause" | "unpause" | "remove" | "update",
    force = false,
  ): Promise<{ success: boolean; error?: string; newId?: string; image?: string }> => {
    try {
      const url = `/api/docker/container/${encodeURIComponent(id)}/${action}${force ? "?force=true" : ""}`;
      const res = await fetch(url, { method: "POST", headers: headers() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        return { success: false, error: data?.error || `HTTP ${res.status}` };
      }
      return { success: true, newId: data?.newId, image: data?.image };
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  const resolveContainerByName = async (
    name: string,
  ): Promise<{ success: boolean; data?: DockerContainer; error?: string }> => {
    try {
      const res = await fetch("/api/docker/container/by-name", {
        method: "POST",
        headers: { ...headers(), "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      return await res.json();
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  const fetchImagesList = async (
    useMock = false,
  ): Promise<{ success: boolean; data?: DockerImageItem[]; error?: string }> => {
    if (useMock) return { success: true, data: MOCK_IMAGES };
    try {
      const res = await fetch("/api/docker/images", { headers: headers() });
      return await res.json();
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  const removeDockerImage = async (
    id: string,
    force = false,
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      const res = await fetch(
        `/api/docker/images/${encodeURIComponent(id)}${force ? "?force=true" : ""}`,
        { method: "DELETE", headers: headers() },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        return { success: false, error: data?.error || `HTTP ${res.status}` };
      }
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  const pruneDockerImages = async (
    all = false,
  ): Promise<{ success: boolean; deletedCount?: number; spaceReclaimed?: number; error?: string }> => {
    try {
      const res = await fetch(`/api/docker/images/prune${all ? "?all=true" : ""}`, {
        method: "POST",
        headers: headers(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        return { success: false, error: data?.error || `HTTP ${res.status}` };
      }
      return data;
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  const fetchNetworksList = async (
    useMock = false,
  ): Promise<{ success: boolean; data?: DockerNetworkItem[]; error?: string }> => {
    if (useMock) return { success: true, data: MOCK_NETWORKS };
    try {
      const res = await fetch("/api/docker/networks", { headers: headers() });
      return await res.json();
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  return {
    fetchInspectLite,
    fetchContainerInspect,
    fetchContainerLogs,
    execContainerAction,
    resolveContainerByName,
    fetchImagesList,
    removeDockerImage,
    pruneDockerImages,
    fetchNetworksList,
  };
}
