<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch } from "vue";
import { useMainStore } from "@/stores/main";
import type { NavItem, WidgetConfig } from "@/types";
import { useResumeRefresh } from "@/composables/useResumeRefresh";
import { findBoundCardsForContainer, type DockerContainer as SharedDockerContainer } from "@/composables/useDockerManager";
import DockerManageModal from "./DockerManageModal.vue";

const showManageModal = ref(false);

type DockerApiState = "disabled" | "unavailable" | "ready";

type DockerPort = {
  PublicPort?: number;
  PrivatePort?: number;
};

type DockerStats = {
  cpuPercent: number;
  memUsage: number;
  memLimit: number;
  memPercent: number;
  netIO?: { rx: number; tx: number };
  blockIO?: { read: number; write: number };
};

type InspectLite = {
  networkMode: string;
  ports: number[];
};

type DockerContainer = {
  Id: string;
  Names: string[];
  Image: string;
  State: string;
  Status: string;
  Ports: DockerPort[];
  hasUpdate?: boolean;
  stats?: DockerStats;
  mockStartAt?: number;
};

interface DockerInfo {
  OSType: string;
  Architecture: string;
  Containers: number;
  Name: string;
  Images: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

type DockerContainersResponse = {
  success: boolean;
  state?: DockerApiState;
  error?: string;
  data?: DockerContainer[];
  updateStatus?: UpdateCheckStatus;
};

type DockerInfoResponse = {
  success: boolean;
  state?: DockerApiState;
  error?: string;
  info?: DockerInfo;
  version?: { Version?: string };
  socketPath?: string;
};

const store = useMainStore();

// Polling intervals (ms)
const POLL_INTERVAL_MIN = 12000;
const POLL_INTERVAL_MAX = 17000;
const POLL_INTERVAL_ERROR = 36000;

const props = defineProps<{ widget?: WidgetConfig; compact?: boolean }>();

const MB = 1024 * 1024;
const dockerInfo = ref<DockerInfo | null>(null);
const unhealthyCount = computed(
  () =>
    containers.value.filter((c) => c.Status && c.Status.toLowerCase().includes("unhealthy")).length,
);

const MOCK_CONTAINERS: DockerContainer[] = [
  ...[
    {
      Id: "mock-1",
      Names: ["/nginx-proxy"],
      Image: "nginx:latest",
      State: "running",
      Status: "Up 2 hours",
      Ports: [{ PublicPort: 80, PrivatePort: 80 }],
      stats: {
        cpuPercent: 0.5,
        memUsage: 50 * 1024 * 1024,
        memLimit: 1024 * 1024 * 1024,
        memPercent: 4.8,
      },
    },
    {
      Id: "mock-2",
      Names: ["/redis-cache"],
      Image: "redis:alpine",
      State: "running",
      Status: "Up 5 days",
      Ports: [{ PublicPort: 6379, PrivatePort: 6379 }],
      stats: {
        cpuPercent: 0.1,
        memUsage: 20 * 1024 * 1024,
        memLimit: 1024 * 1024 * 1024,
        memPercent: 1.9,
      },
    },
    {
      Id: "mock-3",
      Names: ["/postgres-db"],
      Image: "postgres:15",
      State: "running",
      Status: "Up 12 hours",
      Ports: [{ PublicPort: 5432, PrivatePort: 5432 }],
      stats: {
        cpuPercent: 1.2,
        memUsage: 120 * 1024 * 1024,
        memLimit: 2048 * 1024 * 1024,
        memPercent: 5.8,
      },
    },
    {
      Id: "mock-4",
      Names: ["/stopped-service"],
      Image: "busybox:latest",
      State: "exited",
      Status: "Exited (0) 3 hours ago",
      Ports: [],
    },
    {
      Id: "mock-5",
      Names: ["/internal-worker"],
      Image: "python:3.9-slim",
      State: "running",
      Status: "Up 45 mins",
      Ports: [], // No public ports
      stats: {
        cpuPercent: 45.5,
        memUsage: 300 * 1024 * 1024,
        memLimit: 1024 * 1024 * 1024,
        memPercent: 29.3,
      },
    },
    {
      Id: "mock-6",
      Names: ["/very-long-container-name-for-testing-ui-layout-truncation"],
      Image: "node:18-alpine",
      State: "running",
      Status: "Up 1 day",
      Ports: [
        { PublicPort: 3000, PrivatePort: 3000 },
        { PublicPort: 8080, PrivatePort: 8080 },
      ],
      stats: {
        cpuPercent: 2.5,
        memUsage: 150 * 1024 * 1024,
        memLimit: 1024 * 1024 * 1024,
        memPercent: 14.6,
      },
    },
  ],
  ...Array.from({ length: 44 }, (_, i) => ({
    Id: `mock-extra-${i + 7}`,
    Names: [`/extra-container-${i + 7}`],
    Image: "alpine:latest",
    State: Math.random() > 0.2 ? "running" : "exited",
    Status: "Up 1 hour",
    Ports: [{ PublicPort: 9000 + i, PrivatePort: 80 }],
    stats: {
      cpuPercent: +(Math.random() * 5).toFixed(1),
      memUsage: Math.round((20 + Math.random() * 100) * 1024 * 1024),
      memLimit: 1024 * 1024 * 1024,
      memPercent: 5.0,
    },
  })),
];

const useMock = computed(() => Boolean(props.widget?.data?.useMock));
const autoUpdateEnabled = computed(() => Boolean(props.widget?.data?.autoUpdate));
const isDockerFeatureEnabled = computed(() => Boolean(store.systemConfig.enableDocker));
const containers = ref<DockerContainer[]>([]);
const error = ref("");
const dockerState = ref<DockerApiState>(isDockerFeatureEnabled.value ? "unavailable" : "disabled");
let pollTimer: ReturnType<typeof setInterval> | null = null;

const formatDockerError = (msg: string) => {
  if (!msg) return "";
  if (dockerState.value === "disabled") {
    return "Docker 服务已关闭，请在设置中开启“Docker 服务”总开关。";
  }
  const lower = msg.toLowerCase();
  if (lower.includes("docker is disabled")) {
    return "Docker 服务已关闭，请在设置中开启“Docker 服务”总开关。";
  }
  if (lower.includes("docker not available")) {
    return "Docker 未启用或未配置连接地址。容器部署请挂载 /var/run/docker.sock 并设置 dockerHost=unix:///var/run/docker.sock";
  }
  if (lower.includes("docker.sock") || lower.includes("unix:///var/run/docker.sock")) {
    return "无法连接 Docker Socket，请确认宿主机 Docker 已启动，并在容器中挂载 /var/run/docker.sock";
  }
  if (
    lower.includes("pipe/docker_engine") ||
    lower.includes("open //./pipe/docker_engine") ||
    lower.includes("system cannot find the file specified")
  ) {
    return "未检测到 Docker 引擎，请启动 Docker Desktop 或配置 dockerHost";
  }
  if (lower.includes("elevated privileges")) {
    return "Windows 需要管理员权限访问 Docker 引擎";
  }
  return msg;
};

const errorDisplay = computed(() => formatDockerError(error.value));

const formatDuration = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d} days`;
  if (h > 0) return `${h} hours`;
  if (m > 0) return `${m} mins`;
  return `${s}s`;
};

const formatBytes = (bytes: number) => {
  if (!bytes || bytes <= 0) return "0B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const rawIndex = Math.floor(Math.log(bytes) / Math.log(k));
  const i = Math.min(Math.max(rawIndex, 0), sizes.length - 1);
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + (sizes[i] ?? "B");
};

const performMockAction = (id: string, action: string) => {
  const idx = containers.value.findIndex((c) => c.Id === id);
  if (idx < 0) return;
  const c = containers.value[idx]!;
  if (action === "start") {
    c.State = "running";
    c.mockStartAt = Date.now();
    const memLimit = 1024 * MB;
    const memUsage = Math.round(20 * MB + Math.random() * 80 * MB);
    const cpuPercent = +(Math.random() * 2).toFixed(1);
    const memPercent = +((memUsage / memLimit) * 100).toFixed(1);
    c.stats = { cpuPercent, memUsage, memLimit, memPercent };
    c.Status = `Up ${formatDuration(0)}`;
  } else if (action === "stop") {
    c.State = "exited";
    c.stats = undefined;
    c.Status = "Exited";
  } else if (action === "restart") {
    c.State = "running";
    c.mockStartAt = Date.now();
    const memLimit = 1024 * MB;
    const memUsage = Math.round(20 * MB + Math.random() * 80 * MB);
    const cpuPercent = +(Math.random() * 2).toFixed(1);
    const memPercent = +((memUsage / memLimit) * 100).toFixed(1);
    c.stats = { cpuPercent, memUsage, memLimit, memPercent };
    c.Status = `Up ${formatDuration(0)}`;
  }
  containers.value = [...containers.value];
};

const errorCount = ref(0);
const lastMockUpdate = ref(0);

interface UpdateCheckStatus {
  lastCheck: number;
  isChecking: boolean;
  lastError: string | null;
  checkedCount: number;
  totalCount?: number;
  updateCount: number;
  failures?: { name: string; error: string }[];
}
const updateStatus = ref<UpdateCheckStatus | null>(null);
const isCheckingUpdate = ref(false);

const applyDockerDisabledState = () => {
  dockerState.value = "disabled";
  dockerInfo.value = null;
  updateStatus.value = null;
  containers.value = [];
  errorCount.value = 0;
  error.value = "Docker 服务已关闭";
  stopPolling();
};

const triggerUpdateCheck = async () => {
  if (isCheckingUpdate.value || updateStatus.value?.isChecking) return;
  if (!isDockerFeatureEnabled.value) {
    showToast("请先开启 Docker 服务");
    return;
  }
  if (!autoUpdateEnabled.value) {
    showToast("请先开启自动升级镜像");
    return;
  }
  try {
    isCheckingUpdate.value = true;
    const headers = store.getHeaders();
    await fetch("/api/docker/check-updates", { method: "POST", headers });
    // 立即刷新一次以获取最新状态（变为 isChecking=true）
    setTimeout(fetchContainers, 500);
  } catch (e) {
    console.error("Failed to trigger update check", e);
  } finally {
    isCheckingUpdate.value = false;
  }
};

const isLoading = ref(false);

const fetchContainers = async () => {
  if (!isDockerFeatureEnabled.value) {
    applyDockerDisabledState();
    return;
  }
  if (useMock.value) {
    dockerState.value = "ready";
    if (!containers.value.length) {
      containers.value = JSON.parse(JSON.stringify(MOCK_CONTAINERS)) as DockerContainer[];
      containers.value.forEach((c) => {
        if (c.State === "running") c.mockStartAt = Date.now();
      });
      lastMockUpdate.value = Date.now();
      // 模拟模式下也要触发 prefetch，确保逻辑一致性（虽然 mock 不发请求，但可能涉及状态处理）
      prefetchInspectForContainers(containers.value);
    } else {
      const now = Date.now();
      // Throttle mock updates to match real data frequency (5s)
      if (now - lastMockUpdate.value < 4500) {
        error.value = "";
        return;
      }
      lastMockUpdate.value = now;

      containers.value = containers.value.map((c) => {
        if (c.State === "running") {
          const memLimit = c.stats?.memLimit ?? 1024 * MB;
          const baseMem = c.stats?.memUsage ?? 50 * MB;
          const memUsage = Math.max(
            20 * MB,
            Math.min(memLimit * 0.8, Math.round(baseMem * (1 + (Math.random() - 0.5) * 0.1))),
          );
          const cpuBase = c.stats?.cpuPercent ?? 0.5;
          const cpuPercent = Math.max(
            0,
            Math.min(100, +(cpuBase * (1 + (Math.random() - 0.5) * 0.2)).toFixed(1)),
          );
          const memPercent = +((memUsage / memLimit) * 100).toFixed(1);
          const netIO = c.stats?.netIO || { rx: 0, tx: 0 };
          const blockIO = c.stats?.blockIO || { read: 0, write: 0 };
          // Randomly increase mock stats
          if (Math.random() > 0.5) {
            netIO.rx += Math.floor(Math.random() * 1024 * 10);
            netIO.tx += Math.floor(Math.random() * 1024 * 10);
            blockIO.read += Math.floor(Math.random() * 1024 * 10);
            blockIO.write += Math.floor(Math.random() * 1024 * 10);
          }

          c.stats = { cpuPercent, memUsage, memLimit, memPercent, netIO, blockIO };
          if (c.mockStartAt) c.Status = `Up ${formatDuration(Date.now() - c.mockStartAt)}`;
        }
        return c;
      });
    }
    error.value = "";
    return;
  }
  try {
    isLoading.value = true;
    const headers = store.getHeaders();
    const res = await fetch("/api/docker/containers", { headers });

    if (!res.ok) {
      // 网络请求失败，不停止轮询，只是记录错误
      // 也不清空现有数据，保持显示旧数据
      error.value = "连接异常，正在重试...";
      return;
    }

    const data = (await res.json()) as DockerContainersResponse;
    if (data.success) {
      dockerState.value = data.state || "ready";
      containers.value = (data.data || []) as DockerContainer[];
      if (data.updateStatus) {
        updateStatus.value = data.updateStatus;
      }
      prefetchInspectForContainers(containers.value);
      errorCount.value = 0;
      error.value = "";
    } else {
      if (data.state === "disabled") {
        applyDockerDisabledState();
        return;
      }
      dockerState.value = data.state || "unavailable";
      // 只有明确收到后端说 Docker 不可用时，才清空数据
      if (dockerState.value === "unavailable") {
        // 如果我们之前有数据，尽量保留，除非用户手动刷新或者真的长时间连不上
        // 这里稍微宽容一点：如果之前有数据，不轻易清空，只是标记错误
        // containers.value = []; // 移除这行，尽量保留数据
        error.value = data.error || "Docker 不可用";
        errorCount.value++;

        // 如果 Docker 明确不可用，为了节省资源，直接停止自动轮询
        // 但如果还在启动宽容期内（retryDeadline），则继续尝试
        if (Date.now() < retryDeadline.value) {
          error.value = (data.error || "Docker 不可用") + " (启动检测中...)";
          // 不调用 stopPolling，让 startPolling 继续调度
        } else {
          // 超过宽容期，停止轮询
          // 用户可以通过点击“重试连接”按钮手动重新开始
          stopPolling();
          return;
        }
      } else {
        // 其他业务错误，保留数据，显示错误
        error.value = data.error || "获取数据失败";
      }
    }
  } catch (e: unknown) {
    // 网络层错误（如断网、超时），保留数据，不停止轮询
    // containers.value = []; // 保持旧数据
    const msg = e instanceof Error ? e.message : String(e);
    error.value = "网络连接不稳定: " + msg;
    // 不停止轮询，内网穿透环境下允许失败
  } finally {
    isLoading.value = false;
  }
};

const toastMessage = ref("");
let toastTimer: ReturnType<typeof setTimeout> | null = null;

const showToast = (msg: string, duration = 2000) => {
  toastMessage.value = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastMessage.value = "";
    toastTimer = null;
  }, duration);
};

const fetchDockerInfo = async (silent = true) => {
  if (!isDockerFeatureEnabled.value) {
    applyDockerDisabledState();
    if (!silent) {
      showToast("Docker 服务已关闭");
    }
    return;
  }
  if (useMock.value) return;
  try {
    const headers = store.getHeaders();
    const res = await fetch("/api/docker/info", { headers });
    const data = (await res.json()) as DockerInfoResponse;
    if (data.success && data.state === "ready") {
      dockerState.value = "ready";
      dockerInfo.value = data.info;
      if (!silent) {
        showToast("✅ Docker 连接成功");
      }
    } else {
      dockerState.value = data.state || "unavailable";
      if (data.state === "disabled") {
        applyDockerDisabledState();
        if (!silent) showToast("Docker 服务已关闭");
        return;
      }
      if (!silent) showToast(`❌ 连接失败: ${data.error}`);
    }
  } catch (e: unknown) {
    if (!silent) {
      const msg = e instanceof Error ? e.message : String(e);
      showToast("❌ 网络错误: " + msg);
    }
  }
};

const retryDeadline = ref(0);
const RETRY_WINDOW = 3 * 60 * 1000; // 3分钟
const RETRY_INTERVAL = 10000; // 10秒

const checkConnection = (silent = false) => {
  if (!isDockerFeatureEnabled.value) {
    applyDockerDisabledState();
    return;
  }
  error.value = "";
  errorCount.value = 0;
  retryDeadline.value = Date.now() + RETRY_WINDOW; // 重置重试窗口
  fetchContainers();
  fetchDockerInfo(silent);
  startPolling();
};

const handleAction = async (id: string, action: string) => {
  if (!isDockerFeatureEnabled.value && !useMock.value) {
    showToast("Docker 服务已关闭");
    return;
  }
  if (useMock.value) {
    performMockAction(id, action);
    showToast("操作成功（模拟）");
    return;
  }
  try {
    const headers = store.getHeaders();
    const res = await fetch(`/api/docker/container/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.success !== false) {
      if (action === "update" && data?.newId) {
        const c = containers.value.find((x) => x.Id === id);
        if (c) {
          findBoundCardsForContainer(c as SharedDockerContainer, store.groups).forEach(({ item }) => {
            item.containerId = data.newId;
          });
          store.markDirty();
          void store.saveData(true);
        }
      }
      showToast(action === "update" ? "容器升级成功" : "操作成功");
      fetchContainers();
    } else {
      showToast(`操作失败: ${data?.error || res.status}`, 3500);
    }
  } catch (e) {
    console.error(e);
    showToast("网络请求失败");
  }
};

const startPolling = () => {
  if (!isDockerFeatureEnabled.value) return;
  if (pollTimer) clearTimeout(pollTimer);

  const poll = async () => {
    if (document.visibilityState === "hidden") return;

    // 如果之前被标记停止，这里可以根据需求决定是否继续
    // 但根据最新需求，我们尽量不停止，而是降频

    await fetchContainers();
    cleanupCache();

    // 动态频率算法：
    // 1. 错误状态：
    //    a. 启动宽容期内：10秒 (RETRY_INTERVAL)
    //    b. 超过宽容期：30秒 (降频避险)
    // 2. 正常状态：12-17秒随机
    let interval = POLL_INTERVAL_MIN + Math.random() * (POLL_INTERVAL_MAX - POLL_INTERVAL_MIN);

    if (useMock.value) {
      interval = 5000;
    } else if (errorCount.value > 0) {
      if (Date.now() < retryDeadline.value) {
        interval = RETRY_INTERVAL;
      } else {
        interval = POLL_INTERVAL_ERROR;
      }
    }

    // 重新调度下一次轮询
    // 注意：这里必须重新赋值 pollTimer，否则 stopPolling 无法清除新的定时器
    pollTimer = setTimeout(poll, interval);
  };

  // 首次启动给一个 0~2秒 的随机延迟，避免多个组件同时请求
  const initialDelay = Math.random() * 2000;
  pollTimer = setTimeout(poll, initialDelay);
};

const stopPolling = () => {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
};

useResumeRefresh({
  onHidden: () => {
    stopPolling();
  },
  onVisible: () => {
    if (isDockerFeatureEnabled.value) checkConnection(true);
  },
  onOnline: () => {
    if (isDockerFeatureEnabled.value) checkConnection(true);
  },
});

onMounted(() => {
  if (isDockerFeatureEnabled.value) {
    // 恢复自动加载，确保添加到桌面后能自动显示内容
    checkConnection();
  } else {
    applyDockerDisabledState();
  }
});

onUnmounted(() => {
  stopPolling();
});

watch(
  () => store.systemConfig.enableDocker,
  (enabled) => {
    if (enabled) {
      dockerState.value = "unavailable";
      error.value = "";
      checkConnection(true);
    } else {
      applyDockerDisabledState();
    }
  },
);

const inspectCache = ref<Record<string, { ts: number; data: InspectLite }>>({});
const INSPECT_TTL = 60_000;
const inflightInspect = new Set<string>();

const cleanupCache = () => {
  const now = Date.now();
  for (const key in inspectCache.value) {
    const entry = inspectCache.value[key];
    if (entry && now - entry.ts > INSPECT_TTL) {
      delete inspectCache.value[key];
    }
  }
};

const normalizeContainerName = (s: string) =>
  String(s || "")
    .replace(/^\//, "")
    .trim();

const fetchInspectLite = async (id: string): Promise<InspectLite | null> => {
  if (!isDockerFeatureEnabled.value) return null;
  const cached = inspectCache.value[id];
  const now = Date.now();
  if (cached && now - cached.ts < INSPECT_TTL) return cached.data;
  if (inflightInspect.has(id)) return cached ? cached.data : null;
  inflightInspect.add(id);
  try {
    const headers = store.getHeaders();
    const res = await fetch(`/api/docker/container/${encodeURIComponent(id)}/inspect-lite`, {
      headers,
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || !payload || !payload.success) return cached ? cached.data : null;
    const data = payload.data as InspectLite;
    if (!data || typeof data.networkMode !== "string" || !Array.isArray(data.ports)) {
      return cached ? cached.data : null;
    }
    inspectCache.value = { ...inspectCache.value, [id]: { ts: now, data } };
    return data;
  } catch {
    return cached ? cached.data : null;
  } finally {
    inflightInspect.delete(id);
  }
};

const getPublishedPorts = (c: DockerContainer): number[] =>
  (c.Ports || [])
    .map((p) => p.PublicPort)
    .filter((x): x is number => typeof x === "number" && Number.isFinite(x) && x > 0 && x <= 65535);

const getDetectedPorts = (c: DockerContainer): number[] => {
  const published = getPublishedPorts(c);
  if (published.length > 0) return published;
  const cached = inspectCache.value[c.Id]?.data;
  if (!cached) return [];
  if (cached.networkMode !== "host") return [];
  return (cached.ports || []).filter(
    (p) => typeof p === "number" && Number.isFinite(p) && p > 0 && p <= 65535,
  );
};

// 常见 Web 端口优先级列表
const PREFERRED_PRIVATE_PORTS = [
  80, 443, 8080, 8000, 8096, 3000, 5000, 5001, 5244, 5678, 9000, 9091,
];

const getPreferredPort = (c: DockerContainer): number | null => {
  // 1. 尝试从 Ports 映射中找到 PrivatePort 匹配的
  if (c.Ports && c.Ports.length > 0) {
    // 优先找 PrivatePort 在列表中的
    // 排序：优先列表中的 index 小的优先
    const sorted = [...c.Ports].sort((a, b) => {
      const idxA = a.PrivatePort ? PREFERRED_PRIVATE_PORTS.indexOf(a.PrivatePort) : -1;
      const idxB = b.PrivatePort ? PREFERRED_PRIVATE_PORTS.indexOf(b.PrivatePort) : -1;
      // 如果都在列表中，按列表顺序
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      // 如果有一个在列表中，它优先
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      // 都不在列表中，保持原样 (或者按 PublicPort 排序?)
      return 0;
    });

    const best = sorted.find(
      (p) => typeof p.PublicPort === "number" && p.PublicPort > 0 && p.PublicPort <= 65535,
    );
    if (best) return best.PublicPort!;
  }

  // 2. 如果没有 Ports (Host模式)，尝试从 inspectCache 获取
  const cached = inspectCache.value[c.Id]?.data;
  if (cached && cached.ports && cached.ports.length > 0) {
    const validPorts = cached.ports.filter(
      (p) => typeof p === "number" && Number.isFinite(p) && p > 0 && p <= 65535,
    );
    if (validPorts.length > 0) {
      // 同样尝试匹配优先级
      const sorted = validPorts.sort((a, b) => {
        const idxA = PREFERRED_PRIVATE_PORTS.indexOf(a);
        const idxB = PREFERRED_PRIVATE_PORTS.indexOf(b);
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return 0;
      });
      return sorted[0] ?? null;
    }
  }

  // 3. 最后尝试使用 PrivatePort
  // 有些容器只有 PrivatePort 没有 PublicPort (如 bridge 模式未映射)，
  // 但用户可能通过内网路由访问
  if (c.Ports && c.Ports.length > 0) {
    const sorted = [...c.Ports]
      .filter((p) => p.PrivatePort)
      .sort((a, b) => {
        const idxA = a.PrivatePort ? PREFERRED_PRIVATE_PORTS.indexOf(a.PrivatePort) : -1;
        const idxB = b.PrivatePort ? PREFERRED_PRIVATE_PORTS.indexOf(b.PrivatePort) : -1;
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return 0;
      });

    const first = sorted[0];
    if (first?.PrivatePort) return first.PrivatePort;
  }

  return null;
};

const prefetchInspectForContainers = (list: DockerContainer[]) => {
  if (useMock.value || !isDockerFeatureEnabled.value) return;

  // Cleanup cache: remove entries for containers that no longer exist
  const currentIds = new Set(list.map((c) => c.Id));
  const newCache = { ...inspectCache.value };
  let changed = false;
  for (const id in newCache) {
    if (!currentIds.has(id)) {
      delete newCache[id];
      changed = true;
    }
  }
  if (changed) {
    inspectCache.value = newCache;
  }

  // 找出需要 Inspect 的容器（没有 PublicPort 的容器）
  const targets = list.filter((c) => c && c.Id && getPublishedPorts(c).length === 0);

  // 批量处理策略：每 5 个一组，每组之间增加随机延迟
  // 避免一次性发起几十个请求导致浏览器或后端拥堵
  const CHUNK_SIZE = 5;

  for (let i = 0; i < targets.length; i += CHUNK_SIZE) {
    const chunk = targets.slice(i, i + CHUNK_SIZE);

    // 计算延迟：
    // 基础延迟：每组间隔 1000ms
    // 随机抖动：0~500ms
    // 第一组延迟很短，后续组逐渐推后
    const delay = i * 200 + Math.random() * 500;

    setTimeout(() => {
      chunk.forEach((c) => {
        void fetchInspectLite(c.Id);
      });
    }, delay);
  }
};

const cleanHost = (host: string) => {
  return host
    .replace(/^https?:\/\//i, "") // 移除协议头
    .replace(/\/+$/, "") // 移除尾部斜杠
    .trim();
};

const getContainerLanUrl = (c: DockerContainer): string => {
  const port = getPreferredPort(c);
  if (!port) return "";
  const lanHost =
    (props.widget?.data && typeof props.widget.data.lanHost === "string"
      ? props.widget.data.lanHost.trim()
      : "") || "";

  const host = cleanHost(lanHost) || window.location.hostname;
  const scheme = port === 443 ? "https" : "http";
  return `${scheme}://${host}:${port}`;
};

const getContainerPublicUrl = (c: DockerContainer): string => {
  const port = getPreferredPort(c);
  if (!port) return "";

  const map =
    (props.widget?.data &&
    typeof (props.widget.data as Record<string, unknown>).publicHosts === "object"
      ? ((props.widget!.data as Record<string, unknown>).publicHosts as Record<string, string>)
      : {}) || {};
  const mapped = map[c.Id]?.trim() || "";
  const globalPublic =
    (props.widget?.data && typeof props.widget.data.publicHost === "string"
      ? props.widget.data.publicHost.trim()
      : "") || "";

  // 1. 如果有单独映射的地址
  if (mapped) {
    // 如果 mapped 看起来像完整的 URL (包含协议或端口)，直接使用
    if (/^https?:\/\//i.test(mapped)) return mapped;
    // 否则假设是 hostname，拼接协议和端口
    const scheme = port === 443 ? "https" : "http";
    return `${scheme}://${cleanHost(mapped)}:${port}`;
  }

  // 2. 如果有全局公网 Host
  if (globalPublic) {
    const scheme = port === 443 ? "https" : "http";
    return `${scheme}://${cleanHost(globalPublic)}:${port}`;
  }

  // 3. 默认回退到当前 Host
  const host = window.location.hostname;
  const scheme = port === 443 ? "https" : "http";
  return `${scheme}://${host}:${port}`;
};

const getDisabledContainers = () => {
  if (!props.widget || !props.widget.data) return [];
  return (props.widget.data.disabledContainers as string[]) || [];
};

const isAutoUpdateDisabled = (id: string) => {
  const list = getDisabledContainers();
  return list.includes(id);
};

const toggleAutoUpdateDisabled = (id: string, disabled: boolean) => {
  if (!props.widget) return;

  const widgetInStore = store.widgets.find((w) => w.id === props.widget!.id);
  if (!widgetInStore) return;

  if (!widgetInStore.data) widgetInStore.data = {};

  const list = new Set(getDisabledContainers());
  if (disabled) {
    list.add(id);
  } else {
    list.delete(id);
  }

  widgetInStore.data.disabledContainers = Array.from(list);
  store.markDirty();

  showToast(disabled ? "已禁止该容器自动升级" : "已恢复该容器自动升级");
};

const openContainerUrl = (c: DockerContainer) => {
  const url = getContainerLanUrl(c);
  if (url) window.open(url, "_blank", "noopener,noreferrer");
};

const openContainerPublicUrl = (c: DockerContainer) => {
  const url = getContainerPublicUrl(c);
  if (url) window.open(url, "_blank", "noopener,noreferrer");
};

const addToHome = (c: DockerContainer) => {
  // 1. Find or create "Docker" group
  let dockerGroup = store.groups.find((g) => g.title === "Docker");
  if (!dockerGroup) {
    const newGroupId = Date.now().toString();
    store.groups.push({
      id: newGroupId,
      title: "Docker",
      items: [],
      // Default settings for Docker group
      cardLayout: "horizontal",
      gridGap: 8,
      cardSize: 120,
      iconSize: 48,
      showCardBackground: true,
    });
    dockerGroup = store.groups.find((g) => g.title === "Docker");
  }

  if (!dockerGroup) return; // Should not happen

  const addImpl = async () => {
    let lanUrl = getContainerLanUrl(c);
    let publicUrl = getContainerPublicUrl(c);

    if (!lanUrl && !publicUrl) {
      await fetchInspectLite(c.Id);
      lanUrl = getContainerLanUrl(c);
      publicUrl = getContainerPublicUrl(c);
    }

    if (!lanUrl && !publicUrl) {
      const port = prompt("未检测到端口映射/暴露端口，请手动输入端口号 (例如 8080):")?.trim();
      if (!port) return;
      const portNum = parseInt(port, 10);
      if (!Number.isFinite(portNum) || portNum <= 0 || portNum > 65535) return;
      const lanHost =
        (props.widget?.data && typeof props.widget.data.lanHost === "string"
          ? props.widget.data.lanHost.trim()
          : "") || "";
      const host = lanHost || window.location.hostname;
      lanUrl = `http://${host}:${portNum}`;
      publicUrl = `http://${window.location.hostname}:${portNum}`;
    }

    const title = normalizeContainerName(c.Names?.[0] || "Container");

    const allBound = findBoundCardsForContainer(c as SharedDockerContainer, store.groups);
    if (allBound.length > 0) {
      showToast(`容器 "${title}" 已绑定卡片 (${allBound[0]!.group.title})`);
      return;
    }

    const exists = dockerGroup.items.some((item) => {
      if (item.containerId && item.containerId === c.Id) return true;
      const n = normalizeContainerName(item.containerName || "");
      if (n && n === title) return true;
      return false;
    });
    if (exists) {
      showToast(`容器 "${title}" 已存在`);
      return;
    }

    const newItem: NavItem = {
      id: Date.now().toString(),
      title: title,
      url: publicUrl,
      lanUrl: lanUrl,
      icon: "",
      isPublic: false,
      containerId: c.Id,
      containerName: title,
      allowRestart: true,
      allowStop: true,
      description1: c.Image || "Docker Container",
    };

    store.addItem(newItem, dockerGroup.id);
    store.markDirty();
    void store.saveData(true);
    showToast(`已添加到「${dockerGroup.title}」`);
  };

  void addImpl();
};

const editingPublicId = ref<string | null>(null);
const publicHostTemp = ref("");
const promptPublicHost = (c: DockerContainer) => {
  const map =
    (props.widget?.data &&
    typeof (props.widget.data as Record<string, unknown>).publicHosts === "object"
      ? ((props.widget!.data as Record<string, unknown>).publicHosts as Record<string, string>)
      : {}) || {};
  publicHostTemp.value = map[c.Id] || "";
  editingPublicId.value = c.Id;
};
const savePublicHost = (c: DockerContainer) => {
  const w = store.widgets.find((x) => x.id === props.widget?.id);
  if (!w) return;
  if (!w.data) w.data = {};
  const map =
    typeof (w.data as Record<string, unknown>).publicHosts === "object"
      ? ((w.data as Record<string, unknown>).publicHosts as Record<string, string>)
      : {};
  map[c.Id] = publicHostTemp.value.trim();
  (w.data as Record<string, unknown>).publicHosts = map;
  store.markDirty();
  editingPublicId.value = null;
};
const cancelPublicHost = () => {
  editingPublicId.value = null;
};

const getStatusColor = (state: string) => {
  if (state === "running") return "bg-emerald-500";
  if (state === "exited") return "bg-gray-400";
  return "bg-amber-500";
};

const statusFilter = ref<"all" | "running" | "stopped" | "updatable">("all");
const widgetSearch = ref("");
const showWidgetSearch = ref(false);

const runningCount = computed(() => containers.value.filter((c) => c.State === "running").length);
const stoppedCount = computed(() => containers.value.filter((c) => c.State !== "running").length);
const updatableCount = computed(() => containers.value.filter((c) => c.hasUpdate).length);

const filteredContainers = computed(() => {
  const q = widgetSearch.value.trim().toLowerCase();
  return containers.value.filter((c) => {
    if (statusFilter.value === "running" && c.State !== "running") return false;
    if (statusFilter.value === "stopped" && c.State === "running") return false;
    if (statusFilter.value === "updatable" && !c.hasUpdate) return false;
    if (!q) return true;
    const name = normalizeContainerName(c.Names?.[0] || "").toLowerCase();
    const img = (c.Image || "").toLowerCase();
    return name.includes(q) || img.includes(q);
  });
});

const getPrimaryPort = (c: DockerContainer): number | null => getPreferredPort(c);
</script>

<template>
  <div
    :class="[
      'w-full h-full flex flex-col overflow-hidden select-none',
      props.compact
        ? ''
        : 'bg-white/85 dark:bg-slate-900/75 backdrop-blur-md rounded-2xl p-3 relative border border-white/40 dark:border-white/10 shadow-sm',
    ]"
  >
    <!-- Toast Notice inside Widget -->
    <div
      v-if="toastMessage"
      class="absolute bottom-2 left-2 right-2 z-20 px-2.5 py-1 rounded-lg bg-gray-900/90 text-white text-[11px] text-center shadow-lg truncate"
    >
      {{ toastMessage }}
    </div>

    <!-- Compact Header (1x2 friendly: never wraps text vertically) -->
    <div v-if="!props.compact" class="flex items-center justify-between gap-1.5 mb-1.5 shrink-0 min-w-0">
      <div class="flex items-center gap-1.5 min-w-0">
        <span class="text-base shrink-0">🐳</span>
        <span class="font-bold text-xs text-gray-800 dark:text-gray-100 truncate">Docker</span>
        <span
          v-if="containers.length"
          class="px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-mono font-semibold shrink-0 whitespace-nowrap"
        >
          {{ runningCount }}/{{ containers.length }}
        </span>
      </div>

      <div class="flex items-center gap-1 shrink-0">
        <button
          @click="showManageModal = true"
          class="px-2 py-0.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-semibold transition-colors whitespace-nowrap shrink-0"
          title="打开完整 Docker 管理控制台"
        >
          控制台
        </button>
        <button
          @click="showWidgetSearch = !showWidgetSearch"
          class="w-6 h-6 rounded-md bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-600 dark:text-gray-300 flex items-center justify-center transition-colors shrink-0"
          title="搜索容器"
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="w-3.5 h-3.5">
            <path fill-rule="evenodd" d="M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.452 4.391l3.328 3.329a.75.75 0 11-1.06 1.06l-3.329-3.328A7 7 0 012 9z" clip-rule="evenodd" />
          </svg>
        </button>
        <button
          @click="triggerUpdateCheck"
          :disabled="updateStatus?.isChecking || !autoUpdateEnabled || !isDockerFeatureEnabled"
          class="w-6 h-6 rounded-md bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-600 dark:text-gray-300 flex items-center justify-center transition-colors disabled:opacity-40 shrink-0 relative"
          :title="updateStatus?.isChecking ? `检测中 ${updateStatus.checkedCount}/${updateStatus.totalCount || '?'}` : '检测镜像更新'"
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" :class="['w-3.5 h-3.5', updateStatus?.isChecking ? 'animate-spin' : '']">
            <path fill-rule="evenodd" d="M10 17a.75.75 0 01-.75-.75V5.612L5.29 9.77a.75.75 0 01-1.08-1.04l5.25-5.5a.75.75 0 011.08 0l5.25 5.5a.75.75 0 11-1.08 1.04l-3.96-4.158V16.25A.75.75 0 0110 17z" clip-rule="evenodd" />
          </svg>
          <span
            v-if="updatableCount > 0"
            class="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-red-500"
          ></span>
        </button>
        <button
          @click="() => checkConnection(false)"
          :disabled="dockerState === 'disabled'"
          class="w-6 h-6 rounded-md bg-blue-50 dark:bg-blue-500/20 hover:bg-blue-100 text-blue-600 dark:text-blue-300 flex items-center justify-center transition-colors disabled:opacity-40 shrink-0"
          title="刷新容器状态"
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" :class="['w-3.5 h-3.5', isLoading ? 'animate-spin' : '']">
            <path fill-rule="evenodd" d="M15.312 11.424a5.5 5.5 0 01-9.201 2.466l-.312-.311h2.433a.75.75 0 000-1.5H3.989a.75.75 0 00-.75.75v4.242a.75.75 0 001.5 0v-2.43l.31.31a7 7 0 0011.712-3.138.75.75 0 00-1.449-.39zm1.23-3.723a.75.75 0 00.219-.53V2.929a.75.75 0 00-1.5 0V5.36l-.31-.31A7 7 0 003.239 8.188a.75.75 0 101.448.389A5.5 5.5 0 0113.89 6.11l.311.31h-2.432a.75.75 0 000 1.5h4.243a.75.75 0 00.53-.219z" clip-rule="evenodd" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Search Input (collapsible in 1x2) -->
    <div v-if="showWidgetSearch && !props.compact" class="mb-1.5 shrink-0">
      <input
        v-model="widgetSearch"
        type="text"
        placeholder="过滤容器名称或镜像..."
        class="w-full px-2 py-1 text-[11px] rounded-lg border border-gray-200 dark:border-white/15 bg-white/90 dark:bg-slate-800/80 text-gray-800 dark:text-slate-100 outline-none focus:border-blue-500"
      />
    </div>

    <!-- Quick Status Filter Strip -->
    <div
      v-if="containers.length"
      class="flex items-center gap-1 pb-1.5 mb-1 border-b border-gray-100 dark:border-white/10 shrink-0 overflow-x-auto no-scrollbar"
    >
      <button
        @click="statusFilter = 'all'"
        :class="[
          'px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap transition-colors',
          statusFilter === 'all'
            ? 'bg-gray-900 text-white dark:bg-blue-600'
            : 'bg-gray-100/80 dark:bg-slate-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200/70',
        ]"
      >
        全部 {{ containers.length }}
      </button>
      <button
        @click="statusFilter = 'running'"
        :class="[
          'px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap flex items-center gap-1 transition-colors',
          statusFilter === 'running'
            ? 'bg-emerald-600 text-white'
            : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20',
        ]"
      >
        <span class="w-1.5 h-1.5 rounded-full bg-current opacity-80"></span>
        {{ runningCount }}
      </button>
      <button
        @click="statusFilter = 'stopped'"
        :class="[
          'px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap flex items-center gap-1 transition-colors',
          statusFilter === 'stopped'
            ? 'bg-gray-700 text-white'
            : 'bg-gray-500/10 text-gray-600 dark:text-gray-300 hover:bg-gray-500/20',
        ]"
      >
        <span class="w-1.5 h-1.5 rounded-full bg-current opacity-60"></span>
        {{ stoppedCount }}
      </button>
      <button
        v-if="updatableCount > 0"
        @click="statusFilter = 'updatable'"
        :class="[
          'px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap transition-colors',
          statusFilter === 'updatable'
            ? 'bg-red-600 text-white'
            : 'bg-red-500/15 text-red-600 dark:text-red-300 hover:bg-red-500/25',
        ]"
      >
        升级 {{ updatableCount }}
      </button>
    </div>

    <!-- Error / Empty States -->
    <div
      v-if="error && !containers.length"
      class="flex-1 flex flex-col items-center justify-center text-red-500 text-xs text-center p-2 gap-2"
    >
      <span class="line-clamp-3">{{ errorDisplay }}</span>
      <button
        @click="() => checkConnection(false)"
        :disabled="dockerState === 'disabled'"
        class="px-3 py-1 bg-red-50 text-red-600 rounded-lg hover:bg-red-100 transition-colors text-xs"
      >
        {{ dockerState === "disabled" ? "已关闭" : "重新检测" }}
      </button>
    </div>

    <div
      v-else-if="!containers.length && !error"
      class="flex-1 flex flex-col items-center justify-center text-gray-400 text-xs text-center p-2 gap-2"
    >
      <span>{{ dockerState === "disabled" ? "Docker 服务已关闭" : "暂无容器或等待连接" }}</span>
      <button
        @click="() => checkConnection(false)"
        :disabled="dockerState === 'disabled'"
        class="px-3 py-1 bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-100 transition-colors text-xs"
      >
        {{ dockerState === "disabled" ? "已关闭" : "获取列表" }}
      </button>
    </div>

    <!-- Compact Adaptive Container Cards Feed (1x2 single col -> 2x2 multi-col) -->
    <div v-else class="flex-1 flex flex-col overflow-hidden relative min-h-0">
      <div
        v-if="error"
        class="mb-1 rounded-md bg-amber-50/90 text-amber-700 text-[10px] px-2 py-0.5 text-center truncate shrink-0"
      >
        {{ errorDisplay }}
      </div>

      <div class="flex-1 overflow-y-auto pr-0.5 custom-scrollbar min-h-0">
        <div
          v-if="!filteredContainers.length"
          class="py-6 text-center text-[11px] text-gray-400"
        >
          无匹配容器
        </div>

        <div class="docker-widget-grid gap-1.5">
          <div
            v-for="c in filteredContainers"
            :key="c.Id"
            class="flex flex-col gap-1.5 p-2 rounded-xl bg-white/85 dark:bg-slate-800/80 border border-gray-200/80 dark:border-white/10 hover:border-blue-300/80 transition-colors min-w-0"
          >
            <!-- Line 1: Status + Name + Quick Actions -->
            <div class="flex items-center justify-between gap-1.5 min-w-0">
              <div class="flex items-center gap-1.5 min-w-0 flex-1">
                <span :class="['w-2 h-2 rounded-full shrink-0', getStatusColor(c.State)]" :title="c.Status"></span>
                <button
                  v-if="c.State === 'running' && getContainerLanUrl(c)"
                  type="button"
                  @click="openContainerUrl(c)"
                  class="font-semibold text-xs text-gray-900 dark:text-slate-100 hover:text-blue-600 truncate text-left"
                  :title="`${(c.Names?.[0] || '').replace(/^\//, '')} · 点击打开 ${getContainerLanUrl(c)}`"
                >
                  {{ (c.Names?.[0] || "").replace(/^\//, "") }}
                </button>
                <span
                  v-else
                  class="font-semibold text-xs text-gray-900 dark:text-slate-100 truncate"
                  :title="(c.Names?.[0] || '').replace(/^\//, '')"
                >
                  {{ (c.Names?.[0] || "").replace(/^\//, "") }}
                </span>
                <span
                  v-if="c.hasUpdate"
                  class="px-1 py-0.5 rounded bg-red-500/15 text-red-600 dark:text-red-300 text-[9px] font-semibold shrink-0 leading-none"
                >
                  新
                </span>
              </div>

              <!-- Compact Inline Controls -->
              <div class="flex items-center gap-0.5 shrink-0">
                <button
                  v-if="c.hasUpdate"
                  @click="handleAction(c.Id, 'update')"
                  class="px-1.5 py-0.5 rounded bg-red-500 hover:bg-red-600 text-white text-[9px] font-semibold whitespace-nowrap"
                  title="升级重建"
                >
                  升
                </button>
                <button
                  v-if="c.State !== 'running'"
                  @click="handleAction(c.Id, 'start')"
                  class="w-5 h-5 rounded hover:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center text-[10px]"
                  title="启动容器"
                >
                  ▶
                </button>
                <button
                  v-else
                  @click="handleAction(c.Id, 'stop')"
                  class="w-5 h-5 rounded hover:bg-red-500/15 text-red-500 flex items-center justify-center text-[10px]"
                  title="停止容器"
                >
                  ■
                </button>
                <button
                  @click="handleAction(c.Id, 'restart')"
                  class="w-5 h-5 rounded hover:bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center text-[11px]"
                  title="重启容器"
                >
                  ↻
                </button>
                <button
                  v-if="findBoundCardsForContainer(c as SharedDockerContainer, store.groups).length === 0"
                  @click="addToHome(c)"
                  class="px-1.5 py-0.5 rounded bg-emerald-500 hover:bg-emerald-600 text-white text-[9px] font-semibold whitespace-nowrap"
                  title="添加到桌面卡片"
                >
                  +卡
                </button>
                <span
                  v-else
                  class="px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9px] font-semibold whitespace-nowrap"
                  title="已绑定桌面卡片"
                >
                  已绑
                </span>
              </div>
            </div>

            <!-- Line 2: Port pill + Image/Status -->
            <div class="flex items-center justify-between gap-1.5 text-[10px] text-gray-400 min-w-0">
              <span class="truncate font-mono" :title="`${c.Image} · ${c.Status}`">
                {{ c.State === "running" ? c.Status : c.Image }}
              </span>
              <button
                v-if="c.State === 'running' && getPrimaryPort(c)"
                type="button"
                @click="openContainerUrl(c)"
                class="px-1 py-0 rounded bg-sky-500/10 text-sky-600 dark:text-sky-300 font-mono text-[9px] hover:bg-sky-500/20 shrink-0"
                :title="getContainerLanUrl(c)"
              >
                :{{ getPrimaryPort(c) }}
              </button>
            </div>

            <!-- Line 3: Compact 2-Column CPU & MEM Bars (Running only) -->
            <div v-if="c.State === 'running' && c.stats" class="grid grid-cols-2 gap-2 pt-0.5">
              <div class="min-w-0">
                <div class="flex justify-between text-[9px] font-mono text-gray-500 dark:text-slate-400">
                  <span>CPU</span>
                  <span class="text-gray-700 dark:text-slate-200">{{ c.stats.cpuPercent.toFixed(1) }}%</span>
                </div>
                <div class="h-1 bg-gray-100 dark:bg-slate-700 rounded-full overflow-hidden mt-0.5">
                  <div
                    class="h-full bg-blue-500 rounded-full transition-all duration-500"
                    :style="{ width: Math.min(c.stats.cpuPercent, 100) + '%' }"
                  ></div>
                </div>
                <div v-if="c.stats.netIO" class="text-[9px] text-gray-400 font-mono truncate mt-0.5">
                  ↓{{ formatBytes(c.stats.netIO.rx) }}/s
                </div>
              </div>

              <div class="min-w-0">
                <div class="flex justify-between text-[9px] font-mono text-gray-500 dark:text-slate-400">
                  <span>MEM</span>
                  <span class="text-gray-700 dark:text-slate-200">{{ (c.stats.memUsage / 1024 / 1024).toFixed(0) }}M</span>
                </div>
                <div class="h-1 bg-gray-100 dark:bg-slate-700 rounded-full overflow-hidden mt-0.5">
                  <div
                    class="h-full bg-purple-500 rounded-full transition-all duration-500"
                    :style="{ width: Math.min(c.stats.memPercent, 100) + '%' }"
                  ></div>
                </div>
                <div v-if="c.stats.netIO" class="text-[9px] text-gray-400 font-mono truncate mt-0.5 text-right">
                  ↑{{ formatBytes(c.stats.netIO.tx) }}/s
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <DockerManageModal v-model:show="showManageModal" :widget="props.widget" />
  </div>
</template>

<style scoped>
.docker-widget-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(205px, 1fr));
}
.no-scrollbar::-webkit-scrollbar {
  display: none;
}
.no-scrollbar {
  -ms-overflow-style: none;
  scrollbar-width: none;
}
.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
}
.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background: rgba(148, 163, 184, 0.35);
  border-radius: 2px;
}
</style>
