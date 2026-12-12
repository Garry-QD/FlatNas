<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useMainStore } from "@/stores/main";
import type { NavItem, WidgetConfig } from "@/types";
import EditModal from "./EditModal.vue";
import { useResumeRefresh } from "@/composables/useResumeRefresh";
import {
  type BoundCardRef,
  type ContainerInspectDetail,
  type ContainerInspectLite,
  type DockerContainer,
  type DockerImageItem,
  type DockerInfoData,
  type DockerNetworkItem,
  type UpdateCheckStatus,
  MOCK_CONTAINERS,
  findBoundCardsForContainer,
  formatBytes,
  formatDockerErrorMessage,
  formatUnixTime,
  getContainerDisplayName,
  getContainerLanUrl,
  getContainerPublicUrl,
  getPublishedPorts,
  normalizeContainerName,
  useDockerApi,
} from "@/composables/useDockerManager";

const props = defineProps<{
  widget?: WidgetConfig;
  isNight?: boolean;
}>();

const store = useMainStore();
const dockerApi = useDockerApi();

type ActiveTab = "containers" | "images" | "networks" | "cards";
type ContainerFilter = "all" | "running" | "stopped" | "updatable" | "bound";

const activeTab = ref<ActiveTab>("containers");
const containerFilter = ref<ContainerFilter>("all");
const searchQuery = ref("");

const containers = ref<DockerContainer[]>([]);
const images = ref<DockerImageItem[]>([]);
const networks = ref<DockerNetworkItem[]>([]);
const dockerInfo = ref<DockerInfoData | null>(null);
const socketPath = ref("");
const serverVersion = ref("");
const dockerState = ref<"disabled" | "unavailable" | "ready">("ready");
const updateStatus = ref<UpdateCheckStatus | null>(null);

const isLoading = ref(false);
const isImagesLoading = ref(false);
const isNetworksLoading = ref(false);
const error = ref("");
const actionLoadingMap = ref<Record<string, boolean>>({});
const batchUpdateChecking = ref(false);

// Docker Host configuration bar
const dockerHostInput = ref(store.systemConfig.dockerHost || "");
const isSavingHost = ref(false);

watch(
  () => store.systemConfig.dockerHost,
  (val) => {
    dockerHostInput.value = val || "";
  },
);

const isDockerEnabled = computed(() => Boolean(store.systemConfig.enableDocker));
const useMock = computed(() => Boolean(props.widget?.data?.useMock));
const autoUpdateEnabled = computed(() => Boolean(props.widget?.data?.autoUpdate));
const isEffectiveActive = computed(() => isDockerEnabled.value || useMock.value);

// Toast notification
const toastMsg = ref("");
const toastType = ref<"info" | "success" | "error">("info");
let toastTimer: ReturnType<typeof setTimeout> | null = null;
const showToast = (msg: string, type: "info" | "success" | "error" = "info", duration = 2600) => {
  toastMsg.value = msg;
  toastType.value = type;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastMsg.value = "";
    toastTimer = null;
  }, duration);
};

// Inspect Lite cache (for Host network ports detection)
const inspectLiteCache = ref<Record<string, ContainerInspectLite>>({});
const inflightLite = new Set<string>();

const prefetchInspectLite = (list: DockerContainer[]) => {
  if (useMock.value || !isDockerEnabled.value) return;
  const targets = list.filter((c) => c.Id && getPublishedPorts(c).length === 0 && !inspectLiteCache.value[c.Id]);
  targets.slice(0, 10).forEach((c) => {
    if (inflightLite.has(c.Id)) return;
    inflightLite.add(c.Id);
    void dockerApi
      .fetchInspectLite(c.Id)
      .then((res) => {
        if (res) {
          inspectLiteCache.value = { ...inspectLiteCache.value, [c.Id]: res };
        }
      })
      .finally(() => inflightLite.delete(c.Id));
  });
};

// Data loading
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let lastMockTick = 0;

const refreshContainers = async (silent = true) => {
  if (!isEffectiveActive.value) {
    dockerState.value = "disabled";
    containers.value = [];
    error.value = "";
    return;
  }

  if (useMock.value) {
    dockerState.value = "ready";
    error.value = "";
    const now = Date.now();
    if (!containers.value.length) {
      containers.value = JSON.parse(JSON.stringify(MOCK_CONTAINERS)) as DockerContainer[];
      lastMockTick = now;
    } else if (now - lastMockTick > 4000) {
      lastMockTick = now;
      containers.value = containers.value.map((c) => {
        if (c.State !== "running" || !c.stats) return c;
        const cpu = Math.max(0.1, Math.min(95, +(c.stats.cpuPercent * (0.9 + Math.random() * 0.2)).toFixed(1)));
        const memUsage = Math.max(
          16 * 1024 * 1024,
          Math.min(c.stats.memLimit * 0.85, Math.round(c.stats.memUsage * (0.95 + Math.random() * 0.1))),
        );
        return {
          ...c,
          stats: {
            ...c.stats,
            cpuPercent: cpu,
            memUsage,
            memPercent: +((memUsage / c.stats.memLimit) * 100).toFixed(1),
          },
        };
      });
    }
    return;
  }

  try {
    if (!silent) isLoading.value = true;
    const res = await fetch("/api/docker/containers", { headers: store.getHeaders() });
    const data = await res.json().catch(() => ({}));
    if (data.success) {
      dockerState.value = data.state || "ready";
      containers.value = (data.data || []) as DockerContainer[];
      if (data.updateStatus) updateStatus.value = data.updateStatus;
      error.value = "";
      prefetchInspectLite(containers.value);
    } else {
      dockerState.value = data.state || "unavailable";
      error.value = formatDockerErrorMessage(data.error || "Docker 不可用");
    }
  } catch (e: unknown) {
    error.value = "网络请求失败: " + (e instanceof Error ? e.message : String(e));
  } finally {
    isLoading.value = false;
  }
};

const refreshDockerInfo = async (showFeedback = false) => {
  if (!isDockerEnabled.value) {
    dockerState.value = useMock.value ? "ready" : "disabled";
    dockerInfo.value = null;
    if (showFeedback) showToast("请先开启 Docker 服务总开关", "info");
    return;
  }
  try {
    const res = await fetch("/api/docker/info", { headers: store.getHeaders() });
    const data = await res.json().catch(() => ({}));
    socketPath.value = data.socketPath || "";
    if (data.success && data.state === "ready") {
      dockerState.value = "ready";
      dockerInfo.value = data.info || null;
      serverVersion.value = data.version?.Version || data.info?.ServerVersion || "";
      error.value = "";
      if (showFeedback) showToast(`连接成功 · Docker ${serverVersion.value || "Ready"}`, "success");
    } else {
      dockerState.value = data.state || "unavailable";
      dockerInfo.value = null;
      const msg = formatDockerErrorMessage(data.error || "连接失败");
      error.value = msg;
      if (showFeedback) showToast(msg, "error", 4000);
    }
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (showFeedback) showToast("网络错误: " + msg, "error");
  }
};

const refreshImages = async () => {
  if (!isEffectiveActive.value) return;
  isImagesLoading.value = true;
  const res = await dockerApi.fetchImagesList(useMock.value);
  if (res.success && res.data) {
    images.value = res.data;
  } else if (res.error) {
    showToast("获取镜像失败: " + res.error, "error");
  }
  isImagesLoading.value = false;
};

const refreshNetworks = async () => {
  if (!isEffectiveActive.value) return;
  isNetworksLoading.value = true;
  const res = await dockerApi.fetchNetworksList(useMock.value);
  if (res.success && res.data) {
    networks.value = res.data;
  } else if (res.error) {
    showToast("获取网络失败: " + res.error, "error");
  }
  isNetworksLoading.value = false;
};

const saveDockerHost = async (preset?: string) => {
  if (typeof preset === "string") {
    dockerHostInput.value = preset;
  }
  isSavingHost.value = true;
  try {
    const ok = await store.updateSystemConfig({ dockerHost: dockerHostInput.value.trim() });
    if (ok) {
      await refreshDockerInfo(true);
      await refreshContainers(false);
    } else {
      showToast("保存 Docker Host 失败（需要管理员权限）", "error");
    }
  } finally {
    isSavingHost.value = false;
  }
};

const schedulePoll = () => {
  if (pollTimer) clearTimeout(pollTimer);
  if (!isEffectiveActive.value) return;
  const poll = async () => {
    if (document.visibilityState !== "hidden" && activeTab.value === "containers") {
      await refreshContainers(true);
    }
    pollTimer = setTimeout(poll, useMock.value ? 5000 : 10000);
  };
  pollTimer = setTimeout(poll, useMock.value ? 5000 : 10000);
};

onMounted(async () => {
  await Promise.all([refreshDockerInfo(false), refreshContainers(false)]);
  schedulePoll();
});

onUnmounted(() => {
  if (pollTimer) clearTimeout(pollTimer);
  if (logPollTimer) clearInterval(logPollTimer);
  if (toastTimer) clearTimeout(toastTimer);
});

watch(
  () => [isDockerEnabled.value, useMock.value],
  async () => {
    await Promise.all([refreshDockerInfo(false), refreshContainers(false)]);
    if (activeTab.value === "images") await refreshImages();
    if (activeTab.value === "networks") await refreshNetworks();
    schedulePoll();
  },
);

watch(activeTab, async (tab) => {
  if (tab === "images") await refreshImages();
  if (tab === "networks") await refreshNetworks();
  if (tab === "containers") await refreshContainers(true);
});

useResumeRefresh({
  onHidden: () => {
    if (pollTimer) clearTimeout(pollTimer);
  },
  onVisible: () => {
    if (isEffectiveActive.value) {
      void refreshContainers(true);
      schedulePoll();
    }
  },
});

// Container counts & filtering
const counts = computed(() => {
  const all = containers.value.length;
  const running = containers.value.filter((c) => c.State === "running").length;
  const stopped = containers.value.filter((c) => c.State !== "running").length;
  const updatable = containers.value.filter((c) => c.hasUpdate).length;
  const bound = containers.value.filter((c) => findBoundCardsForContainer(c, store.groups).length > 0).length;
  return { all, running, stopped, updatable, bound };
});

const filteredContainers = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return containers.value.filter((c) => {
    if (containerFilter.value === "running" && c.State !== "running") return false;
    if (containerFilter.value === "stopped" && c.State === "running") return false;
    if (containerFilter.value === "updatable" && !c.hasUpdate) return false;
    if (containerFilter.value === "bound" && findBoundCardsForContainer(c, store.groups).length === 0) {
      return false;
    }
    if (!q) return true;
    const name = getContainerDisplayName(c).toLowerCase();
    const img = (c.Image || "").toLowerCase();
    const project = (c.Labels?.["com.docker.compose.project"] || "").toLowerCase();
    const portsStr = getPublishedPorts(c).join(",");
    return name.includes(q) || img.includes(q) || project.includes(q) || portsStr.includes(q);
  });
});

// Auto-update exclusion helpers
const disabledAutoUpdateIds = computed<string[]>(() => {
  return Array.isArray(props.widget?.data?.disabledContainers)
    ? (props.widget!.data!.disabledContainers as string[])
    : [];
});

const isAutoUpdateDisabled = (id: string) => disabledAutoUpdateIds.value.includes(id);

const toggleAutoUpdateDisabled = (id: string) => {
  if (!props.widget) return;
  const target = store.widgets.find((w) => w.id === props.widget!.id);
  if (!target) return;
  if (!target.data) target.data = {};
  const next = new Set<string>(
    Array.isArray(target.data.disabledContainers) ? (target.data.disabledContainers as string[]) : [],
  );
  if (next.has(id)) {
    next.delete(id);
    showToast("已恢复该容器自动升级", "info");
  } else {
    next.add(id);
    showToast("已将该容器加入免升级列表", "info");
  }
  target.data.disabledContainers = Array.from(next);
  store.markDirty();
};

const triggerUpdateCheck = async () => {
  if (!isDockerEnabled.value) {
    showToast("请先开启 Docker 服务", "info");
    return;
  }
  if (useMock.value) {
    showToast("模拟模式下已展示更新标记", "info");
    return;
  }
  batchUpdateChecking.value = true;
  try {
    const res = await fetch("/api/docker/check-updates", {
      method: "POST",
      headers: store.getHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (data.success) {
      showToast("已触发镜像更新检测", "success");
      setTimeout(() => void refreshContainers(true), 800);
    } else {
      showToast(data.error || "触发检测失败", "error");
    }
  } finally {
    batchUpdateChecking.value = false;
  }
};

// Container actions (Start / Stop / Restart / Pause / Unpause / Update / Remove)
const performAction = async (
  c: DockerContainer,
  action: "start" | "stop" | "restart" | "pause" | "unpause" | "remove" | "update",
  force = false,
) => {
  const name = getContainerDisplayName(c);
  if (action === "remove") {
    const ok = window.confirm(
      `确定删除容器 "${name}"？${c.State === "running" ? "\n当前容器正在运行，将强制停止并移除。" : ""}`,
    );
    if (!ok) return;
    force = force || c.State === "running";
  }
  if (action === "update") {
    const ok = window.confirm(
      `确定拉取最新镜像并重建容器 "${name}"？\n将保留原有端口映射、卷挂载、环境变量与网络配置。`,
    );
    if (!ok) return;
  }

  actionLoadingMap.value = { ...actionLoadingMap.value, [c.Id]: true };
  try {
    if (useMock.value) {
      await new Promise((r) => setTimeout(r, 400));
      if (action === "remove") {
        containers.value = containers.value.filter((x) => x.Id !== c.Id);
      } else {
        containers.value = containers.value.map((x) => {
          if (x.Id !== c.Id) return x;
          if (action === "stop") return { ...x, State: "exited", Status: "Exited (0) just now", stats: undefined };
          if (action === "pause") return { ...x, State: "paused", Status: "Up (Paused)" };
          if (action === "update") return { ...x, State: "running", Status: "Up 1 second", hasUpdate: false };
          return {
            ...x,
            State: "running",
            Status: "Up 1 second",
            stats: x.stats || { cpuPercent: 1.2, memUsage: 48 * 1024 * 1024, memLimit: 1024 * 1024 * 1024, memPercent: 4.7 },
          };
        });
      }
      showToast(`${name}: 操作完成（模拟）`, "success");
      return;
    }

    const res = await dockerApi.execContainerAction(c.Id, action, force);
    if (!res.success) {
      showToast(`${name} 操作失败: ${res.error || "未知错误"}`, "error", 4000);
      return;
    }

    // If updated & got a new container ID, auto-sync all bound FlatNas cards!
    if (action === "update" && res.newId) {
      const boundCards = findBoundCardsForContainer(c, store.groups);
      if (boundCards.length > 0) {
        boundCards.forEach(({ item }) => {
          item.containerId = res.newId;
          item.containerName = name;
        });
        store.markDirty();
        void store.saveData(true);
      }
    }

    const actionLabels: Record<string, string> = {
      start: "已启动",
      stop: "已停止",
      restart: "已重启",
      pause: "已暂停",
      unpause: "已恢复",
      remove: "已删除",
      update: "已重建更新",
    };
    showToast(`${name} ${actionLabels[action] || "操作成功"}`, "success");
    await refreshContainers(true);
  } finally {
    const next = { ...actionLoadingMap.value };
    delete next[c.Id];
    actionLoadingMap.value = next;
  }
};

const handleSwitchToggle = (c: DockerContainer) => {
  const action = c.State === "running" ? "stop" : c.State === "paused" ? "unpause" : "start";
  void performAction(c, action);
};

// State badge styling (Sun-Panel inspired)
const getStateMeta = (c: DockerContainer) => {
  switch (c.State) {
    case "running":
      return { label: "运行中", cls: "bg-emerald-50 text-emerald-700 border-emerald-200", dot: "bg-emerald-500" };
    case "paused":
      return { label: "已暂停", cls: "bg-amber-50 text-amber-700 border-amber-200", dot: "bg-amber-500" };
    case "restarting":
      return { label: "重启中", cls: "bg-blue-50 text-blue-700 border-blue-200", dot: "bg-blue-500 animate-pulse" };
    case "created":
      return { label: "已创建", cls: "bg-sky-50 text-sky-700 border-sky-200", dot: "bg-sky-500" };
    case "dead":
      return { label: "异常", cls: "bg-red-50 text-red-700 border-red-200", dot: "bg-red-500" };
    default:
      return { label: "已停止", cls: "bg-gray-100 text-gray-600 border-gray-200", dot: "bg-gray-400" };
  }
};

// Container Card Binding via EditModal (Sun-Panel Add/Edit integration)
const cardModalShow = ref(false);
const cardModalData = ref<NavItem | null>(null);
const cardModalGroupId = ref<string>("");

const getDefaultDockerGroupId = (): string => {
  const existing = store.groups.find((g) => g.title === "Docker" || g.isFreeCanvas);
  if (existing) return existing.id;
  return store.groups[0]?.id || "";
};

const openBindCardModal = async (c: DockerContainer, existing?: BoundCardRef) => {
  if (existing) {
    cardModalData.value = { ...existing.item };
    cardModalGroupId.value = existing.group.id;
    cardModalShow.value = true;
    return;
  }

  let inspectLite = inspectLiteCache.value[c.Id] || null;
  if (!inspectLite && !useMock.value && getPublishedPorts(c).length === 0) {
    inspectLite = await dockerApi.fetchInspectLite(c.Id);
    if (inspectLite) {
      inspectLiteCache.value = { ...inspectLiteCache.value, [c.Id]: inspectLite };
    }
  }

  const name = getContainerDisplayName(c);
  const lanUrl = getContainerLanUrl(c, props.widget, inspectLite);
  const publicUrl = getContainerPublicUrl(c, props.widget, inspectLite);

  cardModalData.value = {
    id: "",
    title: name,
    url: publicUrl || lanUrl || `http://${window.location.hostname}`,
    lanUrl: lanUrl || "",
    icon: "",
    description1: c.Image || "",
    isPublic: false,
    containerId: c.Id,
    containerName: name,
    allowRestart: true,
    allowStop: true,
  };
  cardModalGroupId.value = getDefaultDockerGroupId();
  cardModalShow.value = true;
};

const handleSaveCard = async (payload: { item: NavItem; groupId?: string }) => {
  let targetGroupId = payload.groupId || cardModalGroupId.value;
  if (!targetGroupId) {
    const newId = Date.now().toString();
    store.groups.push({
      id: newId,
      title: "Docker",
      items: [],
      cardLayout: "horizontal",
      gridGap: 8,
      cardSize: 120,
      iconSize: 48,
      showCardBackground: true,
    });
    targetGroupId = newId;
  }

  if (payload.item.id) {
    store.updateItem(payload.item);
    showToast(`已更新容器卡片 "${payload.item.title}"`, "success");
  } else {
    store.addItem(
      {
        ...payload.item,
        id: Date.now().toString(),
      },
      targetGroupId,
    );
    showToast(`已将 "${payload.item.title}" 添加到桌面卡片`, "success");
  }
  store.markDirty();
  await store.saveData(true);
};

// Bound cards tab helpers
const allBoundCards = computed(() => {
  const list: Array<{
    groupId: string;
    groupTitle: string;
    item: NavItem;
    matchedContainer?: DockerContainer;
    idMismatch: boolean;
  }> = [];

  for (const group of store.groups) {
    for (const item of group.items || []) {
      if (!item.containerId && !item.containerName) continue;
      const byId = item.containerId
        ? containers.value.find((c) => c.Id === item.containerId)
        : undefined;
      const itemName = normalizeContainerName(item.containerName || "");
      const byName = !byId && itemName
        ? containers.value.find((c) =>
            (c.Names || []).some((n) => normalizeContainerName(n) === itemName),
          )
        : undefined;

      list.push({
        groupId: group.id,
        groupTitle: group.title || "未命名分组",
        item,
        matchedContainer: byId || byName,
        idMismatch: Boolean(!byId && byName),
      });
    }
  }
  return list;
});

const repairCardBinding = async (entry: { item: NavItem; matchedContainer?: DockerContainer }) => {
  if (entry.matchedContainer) {
    entry.item.containerId = entry.matchedContainer.Id;
    entry.item.containerName = getContainerDisplayName(entry.matchedContainer);
    store.markDirty();
    await store.saveData(true);
    showToast(`已修复 "${entry.item.title}" 的容器 ID 绑定`, "success");
    return;
  }
  if (entry.item.containerName && !useMock.value) {
    const res = await dockerApi.resolveContainerByName(entry.item.containerName);
    if (res.success && res.data?.Id) {
      entry.item.containerId = res.data.Id;
      store.markDirty();
      await store.saveData(true);
      showToast(`已按名称重绑 "${entry.item.title}"`, "success");
      return;
    }
  }
  showToast("未在当前运行引擎中找到同名容器", "error");
};

const unbindCard = (item: NavItem) => {
  if (!window.confirm(`确定解除卡片 "${item.title}" 的容器绑定？（不会删除卡片和容器）`)) return;
  delete item.containerId;
  delete item.containerName;
  delete item.allowRestart;
  delete item.allowStop;
  store.markDirty();
  void store.saveData(true);
  showToast(`已解除 "${item.title}" 的容器绑定`, "info");
};

const openPortUrl = (c: DockerContainer, port: number) => {
  const lanHost =
    (props.widget?.data && typeof props.widget.data.lanHost === "string"
      ? props.widget.data.lanHost.trim()
      : "") || window.location.hostname;
  const scheme = port === 443 || port === 8443 ? "https" : "http";
  window.open(`${scheme}://${lanHost.replace(/^https?:\/\//i, "").replace(/\/+$/, "")}:${port}`, "_blank", "noopener,noreferrer");
};

// Logs Viewer Modal
const logsModalOpen = ref(false);
const logsContainer = ref<DockerContainer | null>(null);
const logsContent = ref("");
const logsTail = ref(200);
const logsFilter = ref("");
const logsAutoRefresh = ref(false);
const logsLoading = ref(false);
let logPollTimer: ReturnType<typeof setInterval> | null = null;

const loadLogs = async () => {
  if (!logsContainer.value) return;
  logsLoading.value = true;
  const res = await dockerApi.fetchContainerLogs(
    logsContainer.value.Id,
    logsTail.value,
    true,
    useMock.value,
  );
  logsContent.value = res.success ? res.logs || "(暂无日志输出)" : `读取失败: ${res.error}`;
  logsLoading.value = false;
};

const openLogsModal = async (c: DockerContainer) => {
  logsContainer.value = c;
  logsFilter.value = "";
  logsModalOpen.value = true;
  await loadLogs();
};

const closeLogsModal = () => {
  logsModalOpen.value = false;
  logsAutoRefresh.value = false;
  if (logPollTimer) {
    clearInterval(logPollTimer);
    logPollTimer = null;
  }
};

watch(logsAutoRefresh, (val) => {
  if (logPollTimer) {
    clearInterval(logPollTimer);
    logPollTimer = null;
  }
  if (val && logsModalOpen.value) {
    logPollTimer = setInterval(() => void loadLogs(), 3000);
  }
});

const filteredLogsText = computed(() => {
  if (!logsFilter.value.trim()) return logsContent.value;
  const q = logsFilter.value.trim().toLowerCase();
  return logsContent.value
    .split("\n")
    .filter((line) => line.toLowerCase().includes(q))
    .join("\n");
});

const copyLogs = async () => {
  try {
    await navigator.clipboard.writeText(filteredLogsText.value);
    showToast("日志已复制到剪贴板", "success");
  } catch {
    showToast("复制失败", "error");
  }
};

// Inspect Detail Modal
const inspectModalOpen = ref(false);
const inspectDetail = ref<ContainerInspectDetail | null>(null);
const inspectLoading = ref(false);
const revealEnvValues = ref(false);

const openInspectModal = async (c: DockerContainer) => {
  inspectModalOpen.value = true;
  inspectLoading.value = true;
  revealEnvValues.value = false;
  const res = await dockerApi.fetchContainerInspect(c.Id, useMock.value);
  if (res.success && res.data) {
    inspectDetail.value = res.data;
  } else {
    inspectDetail.value = null;
    showToast("获取容器详情失败: " + (res.error || "未知错误"), "error");
  }
  inspectLoading.value = false;
};

const formatEnvLine = (line: string) => {
  const eq = line.indexOf("=");
  if (eq === -1) return { key: line, val: "" };
  const key = line.slice(0, eq);
  const val = line.slice(eq + 1);
  const sensitive = /pass|secret|token|key|pwd/i.test(key);
  return {
    key,
    val: sensitive && !revealEnvValues.value ? "••••••••" : val,
  };
};

// Image actions
const handleRemoveImage = async (img: DockerImageItem) => {
  const label = img.repoTags?.[0] || img.id.slice(0, 12);
  if (!window.confirm(`确定删除镜像 "${label}"？`)) return;
  if (useMock.value) {
    images.value = images.value.filter((x) => x.id !== img.id);
    showToast(`已删除镜像 ${label}（模拟）`, "success");
    return;
  }
  const res = await dockerApi.removeDockerImage(img.id, img.inUse);
  if (res.success) {
    showToast(`已删除镜像 ${label}`, "success");
    await refreshImages();
  } else {
    showToast("删除镜像失败: " + res.error, "error", 4000);
  }
};

const handlePruneImages = async (all: boolean) => {
  const label = all ? "所有未使用的镜像" : "悬空镜像 (<none>)";
  if (!window.confirm(`确定清理 ${label}？`)) return;
  if (useMock.value) {
    images.value = images.value.filter((x) => x.inUse);
    showToast("清理完成（模拟）", "success");
    return;
  }
  const res = await dockerApi.pruneDockerImages(all);
  if (res.success) {
    showToast(
      `清理完成：删除 ${res.deletedCount || 0} 个镜像，释放 ${formatBytes(res.spaceReclaimed || 0)}`,
      "success",
      4000,
    );
    await refreshImages();
  } else {
    showToast("清理失败: " + res.error, "error");
  }
};
</script>

<template>
  <div
    :class="[
      'flex flex-col gap-3 w-full h-full min-h-0 relative',
      props.isNight ? 'night-docker text-slate-100' : 'text-gray-800',
    ]"
  >
    <!-- Toast Banner -->
    <Teleport to="body">
      <div
        v-if="toastMsg"
        :class="[
          'fixed bottom-6 right-6 z-[130] px-4 py-2 rounded-xl shadow-lg text-xs font-medium backdrop-blur-md transition-all border',
          toastType === 'error'
            ? 'bg-red-600/95 text-white border-red-400/50'
            : toastType === 'success'
              ? 'bg-emerald-600/95 text-white border-emerald-400/50'
              : 'bg-gray-900/90 text-white border-white/15',
        ]"
      >
        {{ toastMsg }}
      </div>
    </Teleport>

    <!-- Top Connection & Docker Host Configuration Bar -->
    <div class="rounded-xl border border-gray-200/80 bg-gray-50/80 p-3 flex flex-col gap-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <span
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border"
            :class="
              useMock
                ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                : dockerState === 'ready'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : dockerState === 'disabled'
                    ? 'bg-gray-100 text-gray-500 border-gray-200'
                    : 'bg-red-50 text-red-700 border-red-200'
            "
          >
            <span
              class="w-2 h-2 rounded-full"
              :class="
                useMock
                  ? 'bg-indigo-500'
                  : dockerState === 'ready'
                    ? 'bg-emerald-500'
                    : dockerState === 'disabled'
                      ? 'bg-gray-400'
                      : 'bg-red-500'
              "
            ></span>
            {{
              useMock
                ? "模拟模式"
                : dockerState === "ready"
                  ? `已连接${serverVersion ? " · v" + serverVersion : ""}`
                  : dockerState === "disabled"
                    ? "Docker 总开关已关闭"
                    : "未连接"
            }}
          </span>

          <div v-if="dockerInfo && !useMock" class="hidden sm:flex items-center gap-2 text-xs text-gray-500">
            <span>{{ dockerInfo.Name || "Docker" }}</span>
            <span>·</span>
            <span>{{ dockerInfo.NCPU || "-" }}C / {{ dockerInfo.MemTotal ? formatBytes(dockerInfo.MemTotal, 1) : "-" }}</span>
            <span>·</span>
            <span>{{ dockerInfo.Images ?? 0 }} 镜像</span>
          </div>
          <span v-else-if="socketPath && !useMock" class="text-xs text-gray-400 font-mono truncate max-w-[240px]">
            {{ socketPath }}
          </span>
        </div>

        <div class="flex items-center gap-1.5">
          <button
            @click="triggerUpdateCheck"
            :disabled="batchUpdateChecking || updateStatus?.isChecking || !isDockerEnabled"
            class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white border border-gray-200 text-gray-700 hover:bg-gray-100 disabled:opacity-50 transition-colors"
            :title="autoUpdateEnabled ? '检查所有运行中容器镜像更新' : '点击手动检测镜像更新'"
          >
            {{ updateStatus?.isChecking ? `检测中 ${updateStatus.checkedCount}/${updateStatus.totalCount || "?"}` : "查更新" }}
          </button>
          <button
            @click="() => { void refreshDockerInfo(true); void refreshContainers(false); }"
            :disabled="!isEffectiveActive || isLoading"
            class="px-2.5 py-1 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
          >
            {{ isLoading ? "刷新中..." : "刷新" }}
          </button>
        </div>
      </div>

      <!-- Editable Docker Host Bar -->
      <div class="flex flex-wrap items-center gap-2 pt-2 border-t border-gray-200/70">
        <span class="text-xs font-medium text-gray-600 shrink-0">Docker Host:</span>
        <input
          v-model="dockerHostInput"
          type="text"
          placeholder="留空自动探测 (如 unix:///var/run/docker.sock 或 npipe:////./pipe/docker_engine)"
          class="flex-1 min-w-[220px] px-2.5 py-1 text-xs font-mono bg-white border border-gray-200 rounded-lg focus:border-blue-500 outline-none"
          @keydown.enter="saveDockerHost()"
        />
        <div class="flex items-center gap-1 flex-wrap">
          <button
            type="button"
            @click="saveDockerHost('')"
            class="px-2 py-1 text-[11px] rounded bg-white border border-gray-200 hover:bg-gray-100 text-gray-600"
            title="清空以使用系统自动默认连接"
          >
            自动
          </button>
          <button
            type="button"
            @click="saveDockerHost('unix:///var/run/docker.sock')"
            class="px-2 py-1 text-[11px] rounded bg-white border border-gray-200 hover:bg-gray-100 text-gray-600"
          >
            Linux Sock
          </button>
          <button
            type="button"
            @click="saveDockerHost('npipe:////./pipe/docker_engine')"
            class="px-2 py-1 text-[11px] rounded bg-white border border-gray-200 hover:bg-gray-100 text-gray-600"
          >
            Win Pipe
          </button>
          <button
            type="button"
            @click="saveDockerHost()"
            :disabled="isSavingHost"
            class="px-2.5 py-1 text-xs font-medium rounded-lg bg-gray-900 text-white hover:bg-black disabled:opacity-50"
          >
            {{ isSavingHost ? "应用中..." : "保存并连接" }}
          </button>
        </div>
      </div>
    </div>

    <!-- Sun-Panel style Sub-navigation Tabs -->
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-2">
      <div class="flex items-center gap-1">
        <button
          @click="activeTab = 'containers'"
          :class="[
            'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors',
            activeTab === 'containers'
              ? 'bg-gray-900 text-white shadow-sm'
              : 'text-gray-600 hover:bg-gray-100',
          ]"
        >
          容器 ({{ containers.length }})
        </button>
        <button
          @click="activeTab = 'images'"
          :class="[
            'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors',
            activeTab === 'images'
              ? 'bg-gray-900 text-white shadow-sm'
              : 'text-gray-600 hover:bg-gray-100',
          ]"
        >
          镜像 {{ images.length ? `(${images.length})` : "" }}
        </button>
        <button
          @click="activeTab = 'networks'"
          :class="[
            'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors',
            activeTab === 'networks'
              ? 'bg-gray-900 text-white shadow-sm'
              : 'text-gray-600 hover:bg-gray-100',
          ]"
        >
          网络 {{ networks.length ? `(${networks.length})` : "" }}
        </button>
        <button
          @click="activeTab = 'cards'"
          :class="[
            'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1',
            activeTab === 'cards'
              ? 'bg-blue-600 text-white shadow-sm'
              : 'text-blue-700 bg-blue-50/70 hover:bg-blue-100/80',
          ]"
        >
          卡片绑定 ({{ allBoundCards.length }})
        </button>
      </div>

      <!-- Search + Filter Pills (Containers Tab) -->
      <div v-if="activeTab === 'containers'" class="flex flex-wrap items-center gap-1.5">
        <div class="flex items-center bg-gray-100 rounded-lg p-0.5 text-[11px]">
          <button
            v-for="pill in [
              { id: 'all', label: `全部 ${counts.all}` },
              { id: 'running', label: `运行 ${counts.running}` },
              { id: 'stopped', label: `停止 ${counts.stopped}` },
              { id: 'updatable', label: `更新 ${counts.updatable}` },
              { id: 'bound', label: `已绑卡片 ${counts.bound}` },
            ] as const"
            :key="pill.id"
            @click="containerFilter = pill.id"
            :class="[
              'px-2 py-0.5 rounded-md font-medium transition-colors',
              containerFilter === pill.id
                ? 'bg-white text-gray-900 shadow-xs'
                : 'text-gray-500 hover:text-gray-800',
            ]"
          >
            {{ pill.label }}
          </button>
        </div>
        <input
          v-model="searchQuery"
          type="text"
          placeholder="搜索容器 / 镜像 / 端口..."
          class="px-2.5 py-1 text-xs bg-white border border-gray-200 rounded-lg focus:border-blue-500 outline-none w-44"
        />
      </div>
    </div>

    <!-- Error / Disabled Empty State -->
    <div
      v-if="!isEffectiveActive"
      class="rounded-xl border border-dashed border-gray-200 bg-gray-50/70 py-10 px-6 text-center text-xs text-gray-500 space-y-2"
    >
      <div class="text-sm font-semibold text-gray-700">Docker 服务当前未开启</div>
      <p>请在上方打开“Docker 服务”总开关，或开启“模拟数据”预览容器面板与卡片绑定效果。</p>
    </div>

    <div
      v-else-if="error && !containers.length && activeTab === 'containers'"
      class="rounded-xl border border-red-200 bg-red-50/70 py-8 px-6 text-center space-y-2"
    >
      <div class="text-xs font-medium text-red-700">{{ error }}</div>
      <button
        @click="() => { void refreshDockerInfo(true); void refreshContainers(false); }"
        class="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-600 text-xs font-medium hover:bg-red-50"
      >
        重试连接
      </button>
    </div>

    <!-- TAB 1: CONTAINERS (Sun-Panel Style Data Table) -->
    <div
      v-else-if="activeTab === 'containers'"
      class="flex-1 min-h-0 flex flex-col border border-gray-200 rounded-xl bg-white overflow-hidden"
    >
      <div v-if="error" class="bg-amber-50 border-b border-amber-200 px-3 py-1.5 text-xs text-amber-700 shrink-0">
        {{ error }}
      </div>

      <div class="flex-1 min-h-0 overflow-auto">
        <table class="w-full text-left border-collapse text-xs">
          <thead class="bg-gray-50 text-gray-500 sticky top-0 z-10 border-b border-gray-200">
            <tr>
              <th class="py-2.5 px-3 font-semibold min-w-[200px]">容器名称 / 镜像</th>
              <th class="py-2.5 px-2.5 font-semibold whitespace-nowrap">状态</th>
              <th class="py-2.5 px-2.5 font-semibold min-w-[140px]">资源监控</th>
              <th class="py-2.5 px-2.5 font-semibold min-w-[120px]">端口映射</th>
              <th class="py-2.5 px-2.5 font-semibold text-center whitespace-nowrap">启停</th>
              <th class="py-2.5 px-2.5 font-semibold whitespace-nowrap">桌面卡片</th>
              <th class="py-2.5 px-3 font-semibold text-right whitespace-nowrap">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <tr v-if="!filteredContainers.length">
              <td colspan="7" class="py-10 text-center text-gray-400">
                {{ containers.length ? "没有符合筛选条件的容器" : "暂无容器数据" }}
              </td>
            </tr>
            <tr
              v-for="c in filteredContainers"
              :key="c.Id"
              class="hover:bg-gray-50/80 transition-colors group"
            >
              <!-- Name & Image -->
              <td class="py-2.5 px-3 align-middle">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="font-semibold text-gray-900 truncate max-w-[180px]" :title="getContainerDisplayName(c)">
                    {{ getContainerDisplayName(c) }}
                  </span>
                  <span
                    v-if="c.Labels?.['com.docker.compose.project']"
                    class="px-1.5 py-0.5 rounded text-[10px] bg-slate-100 text-slate-600 font-medium"
                    title="Docker Compose Stack"
                  >
                    {{ c.Labels['com.docker.compose.project'] }}
                  </span>
                  <span
                    v-if="c.hasUpdate"
                    class="px-1.5 py-0.5 rounded text-[10px] bg-red-50 text-red-600 border border-red-200 font-semibold"
                    title="发现新版本镜像"
                  >
                    可升级
                  </span>
                </div>
                <div class="text-[11px] text-gray-400 truncate max-w-[230px] mt-0.5 font-mono" :title="c.Image">
                  {{ c.Image }}
                </div>
              </td>

              <!-- Status -->
              <td class="py-2.5 px-2.5 align-middle whitespace-nowrap">
                <span
                  :class="[
                    'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border',
                    getStateMeta(c).cls,
                  ]"
                  :title="c.Status"
                >
                  <span :class="['w-1.5 h-1.5 rounded-full', getStateMeta(c).dot]"></span>
                  {{ getStateMeta(c).label }}
                </span>
                <div class="text-[10px] text-gray-400 mt-0.5 truncate max-w-[110px]" :title="c.Status">
                  {{ c.Status }}
                </div>
              </td>

              <!-- Resource Stats -->
              <td class="py-2.5 px-2.5 align-middle">
                <template v-if="c.State === 'running' && c.stats">
                  <div class="space-y-1">
                    <div class="flex items-center justify-between text-[10px] font-mono">
                      <span class="text-gray-500">CPU</span>
                      <span class="text-gray-800">{{ c.stats.cpuPercent.toFixed(1) }}%</span>
                    </div>
                    <div class="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                      <div
                        class="h-full bg-blue-500 rounded-full transition-all"
                        :style="{ width: `${Math.min(100, c.stats.cpuPercent)}%` }"
                      ></div>
                    </div>
                    <div class="flex items-center justify-between text-[10px] font-mono">
                      <span class="text-gray-500">MEM</span>
                      <span class="text-gray-800">{{ (c.stats.memUsage / 1024 / 1024).toFixed(0) }}MB</span>
                    </div>
                    <div class="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                      <div
                        class="h-full bg-purple-500 rounded-full transition-all"
                        :style="{ width: `${Math.min(100, c.stats.memPercent)}%` }"
                      ></div>
                    </div>
                  </div>
                </template>
                <span v-else class="text-[11px] text-gray-300">--</span>
              </td>

              <!-- Ports -->
              <td class="py-2.5 px-2.5 align-middle">
                <div class="flex flex-wrap gap-1 max-w-[160px]">
                  <button
                    v-for="port in getPublishedPorts(c)"
                    :key="port"
                    type="button"
                    @click="openPortUrl(c, port)"
                    class="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200/70 hover:bg-sky-100 font-mono text-[10px] transition-colors"
                    :title="`打开内网地址端口 ${port}`"
                  >
                    :{{ port }}
                  </button>
                  <template v-if="getPublishedPorts(c).length === 0 && inspectLiteCache[c.Id]?.ports?.length">
                    <button
                      v-for="port in inspectLiteCache[c.Id]!.ports"
                      :key="port"
                      type="button"
                      @click="openPortUrl(c, port)"
                      class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/70 hover:bg-indigo-100 font-mono text-[10px]"
                      :title="`Host 模式探测端口 ${port}`"
                    >
                      host:{{ port }}
                    </button>
                  </template>
                  <span
                    v-if="getPublishedPorts(c).length === 0 && !inspectLiteCache[c.Id]?.ports?.length"
                    class="text-[11px] text-gray-300"
                  >
                    -
                  </span>
                </div>
              </td>

              <!-- Sun-Panel Switch Toggle -->
              <td class="py-2.5 px-2.5 align-middle text-center">
                <button
                  type="button"
                  role="switch"
                  :aria-checked="c.State === 'running'"
                  :disabled="!!actionLoadingMap[c.Id]"
                  @click="handleSwitchToggle(c)"
                  :class="[
                    'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 disabled:opacity-50',
                    c.State === 'running' ? 'bg-emerald-500' : 'bg-gray-300',
                  ]"
                  :title="c.State === 'running' ? '点击停止容器' : '点击启动容器'"
                >
                  <span
                    :class="[
                      'pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition duration-200',
                      c.State === 'running' ? 'translate-x-4' : 'translate-x-0',
                    ]"
                  ></span>
                </button>
              </td>

              <!-- Bound FlatNas Cards (Match Container Card Mechanism) -->
              <td class="py-2.5 px-2.5 align-middle whitespace-nowrap">
                <template v-if="findBoundCardsForContainer(c, store.groups).length > 0">
                  <div class="flex flex-col gap-1">
                    <button
                      v-for="binding in findBoundCardsForContainer(c, store.groups)"
                      :key="binding.item.id"
                      type="button"
                      @click="openBindCardModal(c, binding)"
                      class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 text-[11px] font-medium max-w-[130px]"
                      :title="`点击编辑卡片「${binding.item.title}」(分组: ${binding.group.title})`"
                    >
                      <span class="truncate">{{ binding.item.title }}</span>
                      <span class="text-[9px] opacity-70 shrink-0">编辑</span>
                    </button>
                  </div>
                </template>
                <button
                  v-else
                  type="button"
                  @click="openBindCardModal(c)"
                  class="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-blue-50 text-blue-600 border border-blue-200/80 hover:bg-blue-100 text-[11px] font-medium transition-colors"
                  title="添加到桌面分组/自由画布，同步容器状态与右键控制"
                >
                  + 卡片
                </button>
              </td>

              <!-- Actions -->
              <td class="py-2.5 px-3 align-middle text-right whitespace-nowrap">
                <div class="inline-flex items-center gap-1">
                  <button
                    v-if="c.hasUpdate"
                    type="button"
                    :disabled="!!actionLoadingMap[c.Id]"
                    @click="performAction(c, 'update')"
                    class="px-2 py-1 rounded bg-red-500 text-white hover:bg-red-600 text-[11px] font-medium disabled:opacity-50"
                    title="拉取最新镜像并重建容器"
                  >
                    升级
                  </button>
                  <button
                    type="button"
                    :disabled="!!actionLoadingMap[c.Id]"
                    @click="performAction(c, 'restart')"
                    class="px-2 py-1 rounded bg-gray-100 hover:bg-gray-200 text-gray-700 text-[11px] font-medium disabled:opacity-50"
                    title="重启容器"
                  >
                    重启
                  </button>
                  <button
                    v-if="c.State === 'running' || c.State === 'paused'"
                    type="button"
                    :disabled="!!actionLoadingMap[c.Id]"
                    @click="performAction(c, c.State === 'paused' ? 'unpause' : 'pause')"
                    class="px-2 py-1 rounded bg-gray-100 hover:bg-gray-200 text-gray-700 text-[11px] font-medium disabled:opacity-50"
                    :title="c.State === 'paused' ? '恢复容器' : '暂停容器'"
                  >
                    {{ c.State === 'paused' ? "恢复" : "暂停" }}
                  </button>
                  <button
                    type="button"
                    @click="openLogsModal(c)"
                    class="px-2 py-1 rounded bg-gray-100 hover:bg-gray-200 text-gray-700 text-[11px] font-medium"
                    title="查看容器日志"
                  >
                    日志
                  </button>
                  <button
                    type="button"
                    @click="openInspectModal(c)"
                    class="px-2 py-1 rounded bg-gray-100 hover:bg-gray-200 text-gray-700 text-[11px] font-medium"
                    title="查看环境变量 / 挂载卷 / 网络详情"
                  >
                    详情
                  </button>
                  <button
                    v-if="autoUpdateEnabled"
                    type="button"
                    @click="toggleAutoUpdateDisabled(c.Id)"
                    :class="[
                      'px-2 py-1 rounded text-[11px] font-medium border transition-colors',
                      isAutoUpdateDisabled(c.Id)
                        ? 'bg-amber-50 text-amber-700 border-amber-200'
                        : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50',
                    ]"
                    :title="isAutoUpdateDisabled(c.Id) ? '已排除自动升级（点击恢复）' : '点击禁止此容器自动升级'"
                  >
                    {{ isAutoUpdateDisabled(c.Id) ? "免升" : "自升" }}
                  </button>
                  <button
                    type="button"
                    :disabled="!!actionLoadingMap[c.Id]"
                    @click="performAction(c, 'remove')"
                    class="px-2 py-1 rounded text-red-600 hover:bg-red-50 text-[11px] font-medium disabled:opacity-50"
                    title="删除容器"
                  >
                    删除
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- TAB 2: IMAGES -->
    <div v-else-if="activeTab === 'images'" class="flex-1 min-h-0 flex flex-col gap-2.5">
      <div class="flex items-center justify-between shrink-0">
        <div class="text-xs text-gray-500">
          共 {{ images.length }} 个本地镜像，占用 {{ formatBytes(images.reduce((sum, i) => sum + i.size, 0), 1) }}
        </div>
        <div class="flex items-center gap-2">
          <button
            @click="handlePruneImages(false)"
            class="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 text-xs font-medium"
          >
            清理悬空镜像
          </button>
          <button
            @click="handlePruneImages(true)"
            class="px-2.5 py-1 rounded-lg bg-red-50 text-red-600 border border-red-200 hover:bg-red-100 text-xs font-medium"
          >
            清理全部未使用
          </button>
          <button
            @click="refreshImages"
            :disabled="isImagesLoading"
            class="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-xs font-medium"
          >
            {{ isImagesLoading ? "加载中..." : "刷新" }}
          </button>
        </div>
      </div>

      <div class="flex-1 min-h-0 border border-gray-200 rounded-xl bg-white overflow-auto">
        <table class="w-full text-left border-collapse text-xs">
          <thead class="bg-gray-50 text-gray-500 sticky top-0 border-b border-gray-200">
            <tr>
              <th class="py-2 px-3 font-semibold">镜像标签 (Repo:Tag)</th>
              <th class="py-2 px-3 font-semibold">镜像 ID</th>
              <th class="py-2 px-3 font-semibold">大小</th>
              <th class="py-2 px-3 font-semibold">状态</th>
              <th class="py-2 px-3 font-semibold">创建时间</th>
              <th class="py-2 px-3 font-semibold text-right">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <tr v-if="!images.length">
              <td colspan="6" class="py-8 text-center text-gray-400">暂无镜像数据</td>
            </tr>
            <tr v-for="img in images" :key="img.id" class="hover:bg-gray-50">
              <td class="py-2 px-3 font-mono text-gray-900">
                <div v-for="tag in img.repoTags" :key="tag">{{ tag }}</div>
              </td>
              <td class="py-2 px-3 font-mono text-gray-500">{{ img.id.replace("sha256:", "").slice(0, 12) }}</td>
              <td class="py-2 px-3 font-mono text-gray-700">{{ formatBytes(img.size, 1) }}</td>
              <td class="py-2 px-3">
                <span
                  :class="[
                    'px-2 py-0.5 rounded-full text-[11px] font-medium border',
                    img.inUse
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-gray-100 text-gray-600 border-gray-200',
                  ]"
                >
                  {{ img.inUse ? `使用中 (${img.containers})` : "未使用" }}
                </span>
              </td>
              <td class="py-2 px-3 text-gray-500">{{ formatUnixTime(img.created) }}</td>
              <td class="py-2 px-3 text-right">
                <button
                  @click="handleRemoveImage(img)"
                  class="px-2 py-1 rounded text-red-600 hover:bg-red-50 text-[11px] font-medium"
                >
                  删除
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- TAB 3: NETWORKS -->
    <div v-else-if="activeTab === 'networks'" class="flex-1 min-h-0 flex flex-col gap-2.5">
      <div class="flex items-center justify-between shrink-0">
        <span class="text-xs text-gray-500">共 {{ networks.length }} 个 Docker 网络</span>
        <button
          @click="refreshNetworks"
          :disabled="isNetworksLoading"
          class="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-xs font-medium"
        >
          {{ isNetworksLoading ? "加载中..." : "刷新" }}
        </button>
      </div>
      <div class="flex-1 min-h-0 border border-gray-200 rounded-xl bg-white overflow-auto">
        <table class="w-full text-left border-collapse text-xs">
          <thead class="bg-gray-50 text-gray-500 sticky top-0 border-b border-gray-200">
            <tr>
              <th class="py-2 px-3 font-semibold">名称</th>
              <th class="py-2 px-3 font-semibold">驱动</th>
              <th class="py-2 px-3 font-semibold">子网 (Subnet)</th>
              <th class="py-2 px-3 font-semibold">连接容器数</th>
              <th class="py-2 px-3 font-semibold">作用域</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <tr v-if="!networks.length">
              <td colspan="5" class="py-8 text-center text-gray-400">暂无网络数据</td>
            </tr>
            <tr v-for="net in networks" :key="net.id" class="hover:bg-gray-50">
              <td class="py-2 px-3 font-semibold text-gray-900">
                {{ net.name }}
                <span v-if="net.internal" class="ml-1 px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 text-[10px]">internal</span>
              </td>
              <td class="py-2 px-3 font-mono text-gray-600">{{ net.driver }}</td>
              <td class="py-2 px-3 font-mono text-gray-500">{{ net.subnets?.length ? net.subnets.join(", ") : "-" }}</td>
              <td class="py-2 px-3">{{ net.containers }}</td>
              <td class="py-2 px-3 text-gray-500">{{ net.scope }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- TAB 4: BOUND CONTAINER CARDS OVERVIEW -->
    <div v-else-if="activeTab === 'cards'" class="flex-1 min-h-0 flex flex-col gap-2.5">
      <div class="flex items-center justify-between text-xs text-gray-500 shrink-0">
        <span>
          管理首页所有已绑定 Docker 容器的快捷卡片。支持状态同步、ID 自动自愈与右键启停权限。
        </span>
      </div>
      <div class="flex-1 min-h-0 border border-gray-200 rounded-xl bg-white overflow-auto">
        <table class="w-full text-left border-collapse text-xs">
          <thead class="bg-gray-50 text-gray-500 sticky top-0 border-b border-gray-200">
            <tr>
              <th class="py-2 px-3 font-semibold">桌面卡片</th>
              <th class="py-2 px-3 font-semibold">所属分组</th>
              <th class="py-2 px-3 font-semibold">绑定容器 & 实时状态</th>
              <th class="py-2 px-3 font-semibold">右键控制权限</th>
              <th class="py-2 px-3 font-semibold text-right">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <tr v-if="!allBoundCards.length">
              <td colspan="5" class="py-8 text-center text-gray-400">
                还没有绑定容器的卡片。请前往“容器”标签页点击“+ 卡片”，或在编辑任意卡片时绑定容器。
              </td>
            </tr>
            <tr v-for="entry in allBoundCards" :key="entry.item.id" class="hover:bg-gray-50">
              <td class="py-2.5 px-3 font-semibold text-gray-900">
                <div>{{ entry.item.title }}</div>
                <div class="text-[10px] text-gray-400 font-mono truncate max-w-[180px]">
                  {{ entry.item.lanUrl || entry.item.url }}
                </div>
              </td>
              <td class="py-2.5 px-3 text-gray-600">{{ entry.groupTitle }}</td>
              <td class="py-2.5 px-3">
                <div class="font-mono text-gray-800">{{ entry.item.containerName || entry.item.containerId?.slice(0, 12) }}</div>
                <div class="mt-0.5 flex items-center gap-1.5">
                  <span
                    v-if="entry.matchedContainer"
                    :class="[
                      'px-1.5 py-0.5 rounded text-[10px] font-medium border',
                      getStateMeta(entry.matchedContainer).cls,
                    ]"
                  >
                    {{ getStateMeta(entry.matchedContainer).label }}
                  </span>
                  <span v-else class="px-1.5 py-0.5 rounded bg-red-50 text-red-600 text-[10px]">未匹配到运行容器</span>
                  <span v-if="entry.idMismatch" class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 text-[10px]">
                    ID 需更新
                  </span>
                </div>
              </td>
              <td class="py-2.5 px-3">
                <div class="flex items-center gap-3">
                  <label class="inline-flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      :checked="entry.item.allowRestart !== false"
                      @change="(e) => {
                        entry.item.allowRestart = (e.target as HTMLInputElement).checked;
                        store.markDirty();
                      }"
                      class="rounded text-blue-600 w-3.5 h-3.5"
                    />
                    <span>允许重启</span>
                  </label>
                  <label class="inline-flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      :checked="entry.item.allowStop !== false"
                      @change="(e) => {
                        entry.item.allowStop = (e.target as HTMLInputElement).checked;
                        store.markDirty();
                      }"
                      class="rounded text-blue-600 w-3.5 h-3.5"
                    />
                    <span>允许停止</span>
                  </label>
                </div>
              </td>
              <td class="py-2.5 px-3 text-right whitespace-nowrap space-x-1">
                <button
                  v-if="entry.idMismatch || !entry.matchedContainer"
                  @click="repairCardBinding(entry)"
                  class="px-2 py-1 rounded bg-amber-50 text-amber-700 hover:bg-amber-100 text-[11px] font-medium"
                >
                  重绑 ID
                </button>
                <button
                  @click="openBindCardModal(entry.matchedContainer || { Id: entry.item.containerId || '', Names: [entry.item.containerName || entry.item.title], Image: '', State: 'unknown', Status: '' }, { group: store.groups.find(g => g.id === entry.groupId)!, item: entry.item })"
                  class="px-2 py-1 rounded bg-blue-50 text-blue-600 hover:bg-blue-100 text-[11px] font-medium"
                >
                  编辑卡片
                </button>
                <button
                  @click="unbindCard(entry.item)"
                  class="px-2 py-1 rounded text-red-600 hover:bg-red-50 text-[11px] font-medium"
                >
                  解绑
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Container Logs Modal -->
    <Teleport to="body">
      <div
        v-if="logsModalOpen"
        class="fixed inset-0 z-[110] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
        @click.self="closeLogsModal"
      >
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-4xl h-[78vh] flex flex-col overflow-hidden border border-gray-200">
          <div class="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2 bg-gray-50">
            <div class="flex items-center gap-2">
              <span class="font-bold text-sm text-gray-900">
                容器日志 · {{ logsContainer ? getContainerDisplayName(logsContainer) : "" }}
              </span>
              <select
                v-model.number="logsTail"
                @change="loadLogs"
                class="px-2 py-1 text-xs border border-gray-200 rounded-lg bg-white"
              >
                <option :value="100">最近 100 行</option>
                <option :value="200">最近 200 行</option>
                <option :value="500">最近 500 行</option>
                <option :value="1000">最近 1000 行</option>
              </select>
              <input
                v-model="logsFilter"
                type="text"
                placeholder="关键字过滤..."
                class="px-2 py-1 text-xs border border-gray-200 rounded-lg bg-white w-40"
              />
            </div>
            <div class="flex items-center gap-2">
              <label class="inline-flex items-center gap-1 text-xs text-gray-600 cursor-pointer">
                <input type="checkbox" v-model="logsAutoRefresh" class="rounded w-3.5 h-3.5" />
                <span>自动刷新 (3s)</span>
              </label>
              <button @click="copyLogs" class="px-2.5 py-1 text-xs rounded-lg bg-white border border-gray-200 hover:bg-gray-100">
                复制
              </button>
              <button
                @click="loadLogs"
                :disabled="logsLoading"
                class="px-2.5 py-1 text-xs rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {{ logsLoading ? "读取中" : "刷新" }}
              </button>
              <button @click="closeLogsModal" aria-label="关闭日志" class="text-gray-400 hover:text-gray-700 text-lg px-1">&times;</button>
            </div>
          </div>
          <pre class="flex-1 p-4 bg-slate-950 text-slate-100 text-[11px] font-mono overflow-auto leading-relaxed whitespace-pre-wrap break-all">{{ filteredLogsText }}</pre>
        </div>
      </div>
    </Teleport>

    <!-- Container Inspect Modal -->
    <Teleport to="body">
      <div
        v-if="inspectModalOpen"
        class="fixed inset-0 z-[110] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
        @click.self="inspectModalOpen = false"
      >
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[82vh] flex flex-col overflow-hidden border border-gray-200">
          <div class="px-4 py-3 border-b border-gray-100 flex items-center justify-between bg-gray-50">
            <span class="font-bold text-sm text-gray-900">
              容器详情 · {{ inspectDetail?.name || "" }}
            </span>
            <button @click="inspectModalOpen = false" aria-label="关闭详情" class="text-gray-400 hover:text-gray-700 text-lg px-1">&times;</button>
          </div>
          <div class="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
            <div v-if="inspectLoading" class="py-10 text-center text-gray-400">正在读取容器配置...</div>
            <template v-else-if="inspectDetail">
              <div class="grid grid-cols-2 gap-3 bg-gray-50 p-3 rounded-xl border border-gray-100">
                <div><span class="text-gray-400">ID:</span> <span class="font-mono break-all">{{ inspectDetail.id.slice(0, 12) }}</span></div>
                <div><span class="text-gray-400">镜像:</span> <span class="font-mono">{{ inspectDetail.image }}</span></div>
                <div><span class="text-gray-400">网络模式:</span> <span class="font-mono">{{ inspectDetail.networkMode || "-" }}</span></div>
                <div><span class="text-gray-400">重启策略:</span> <span class="font-mono">{{ inspectDetail.restartPolicy || "-" }} (重启 {{ inspectDetail.restartCount }} 次)</span></div>
                <div v-if="inspectDetail.composeProject"><span class="text-gray-400">Compose 项目:</span> <span class="font-mono">{{ inspectDetail.composeProject }} / {{ inspectDetail.composeService }}</span></div>
                <div><span class="text-gray-400">启动时间:</span> <span class="font-mono">{{ inspectDetail.startedAt ? new Date(inspectDetail.startedAt).toLocaleString() : "-" }}</span></div>
              </div>

              <div>
                <div class="font-semibold text-gray-700 mb-1.5">端口映射 ({{ inspectDetail.portMappings.length }})</div>
                <div class="flex flex-wrap gap-1.5">
                  <span v-for="pm in inspectDetail.portMappings" :key="pm" class="px-2 py-0.5 rounded bg-sky-50 text-sky-700 font-mono">
                    {{ pm }}
                  </span>
                  <span v-if="!inspectDetail.portMappings.length" class="text-gray-400">无端口映射</span>
                </div>
              </div>

              <div>
                <div class="font-semibold text-gray-700 mb-1.5">挂载卷 ({{ inspectDetail.mounts.length }})</div>
                <div class="space-y-1">
                  <div
                    v-for="(m, idx) in inspectDetail.mounts"
                    :key="idx"
                    class="px-2.5 py-1.5 rounded-lg bg-gray-50 font-mono text-[11px] flex items-center justify-between gap-2"
                  >
                    <span class="truncate text-gray-700">{{ m.source }} → {{ m.destination }}</span>
                    <span class="px-1.5 py-0.5 rounded bg-white border text-[10px] shrink-0">{{ m.rw ? "rw" : "ro" }}</span>
                  </div>
                  <div v-if="!inspectDetail.mounts.length" class="text-gray-400">无挂载卷</div>
                </div>
              </div>

              <div>
                <div class="font-semibold text-gray-700 mb-1.5 flex items-center justify-between">
                  <span>环境变量 ({{ inspectDetail.env.length }})</span>
                  <button
                    @click="revealEnvValues = !revealEnvValues"
                    class="text-[11px] text-blue-600 hover:underline font-normal"
                  >
                    {{ revealEnvValues ? "隐藏敏感值" : "显示敏感值" }}
                  </button>
                </div>
                <div class="bg-gray-50 rounded-xl border border-gray-100 divide-y divide-gray-100 max-h-48 overflow-y-auto font-mono text-[11px]">
                  <div v-for="(line, idx) in inspectDetail.env" :key="idx" class="px-2.5 py-1 flex gap-2">
                    <span class="font-semibold text-gray-700 shrink-0">{{ formatEnvLine(line).key }}</span>
                    <span class="text-gray-500 break-all">{{ formatEnvLine(line).val }}</span>
                  </div>
                  <div v-if="!inspectDetail.env.length" class="px-2.5 py-2 text-gray-400">无环境变量</div>
                </div>
              </div>

              <div v-if="inspectDetail.networks.length">
                <div class="font-semibold text-gray-700 mb-1.5">网络接入</div>
                <div class="space-y-1">
                  <div
                    v-for="n in inspectDetail.networks"
                    :key="n.name"
                    class="px-2.5 py-1.5 rounded-lg bg-gray-50 font-mono text-[11px] flex justify-between"
                  >
                    <span class="font-semibold">{{ n.name }}</span>
                    <span class="text-gray-500">IP: {{ n.ipAddress || "-" }} · GW: {{ n.gateway || "-" }}</span>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Container Card Edit / Add Modal -->
    <EditModal
      :show="cardModalShow"
      :data="cardModalData"
      :group-id="cardModalGroupId"
      :z-index="105"
      :on-save="handleSaveCard"
      @update:show="cardModalShow = $event"
    />
  </div>
</template>

<style scoped>
.night-docker :deep(.bg-white) {
  background-color: rgba(15, 23, 42, 0.72) !important;
  color: #e2e8f0;
}
.night-docker :deep(.bg-gray-50),
.night-docker :deep(.bg-gray-50\/80),
.night-docker :deep(.bg-gray-50\/70),
.night-docker :deep(.bg-gray-100) {
  background-color: rgba(30, 41, 59, 0.7) !important;
}
.night-docker :deep(.hover\:bg-gray-50):hover,
.night-docker :deep(.hover\:bg-gray-50\/80):hover,
.night-docker :deep(.hover\:bg-gray-100):hover,
.night-docker :deep(.hover\:bg-gray-200):hover {
  background-color: rgba(51, 65, 85, 0.65) !important;
}
.night-docker :deep(.border-gray-200),
.night-docker :deep(.border-gray-200\/80),
.night-docker :deep(.border-gray-200\/70),
.night-docker :deep(.border-gray-100),
.night-docker :deep(.divide-gray-100 > :not([hidden]) ~ :not([hidden])) {
  border-color: rgba(255, 255, 255, 0.1) !important;
}
.night-docker :deep(.text-gray-900),
.night-docker :deep(.text-gray-800) {
  color: #f8fafc !important;
}
.night-docker :deep(.text-gray-700),
.night-docker :deep(.text-gray-600) {
  color: #cbd5e1 !important;
}
.night-docker :deep(.text-gray-500),
.night-docker :deep(.text-gray-400) {
  color: #94a3b8 !important;
}
.night-docker :deep(input) {
  background-color: rgba(15, 23, 42, 0.85) !important;
  color: #f8fafc !important;
  border-color: rgba(255, 255, 255, 0.16) !important;
}
.night-docker :deep(.bg-slate-100) {
  background-color: rgba(51, 65, 85, 0.85) !important;
  color: #cbd5e1 !important;
}
.night-docker :deep(.bg-emerald-50) {
  background-color: rgba(16, 185, 129, 0.18) !important;
  color: #6ee7b7 !important;
  border-color: rgba(16, 185, 129, 0.35) !important;
}
.night-docker :deep(.bg-red-50) {
  background-color: rgba(239, 68, 68, 0.18) !important;
  color: #fca5a5 !important;
  border-color: rgba(239, 68, 68, 0.35) !important;
}
.night-docker :deep(.bg-amber-50) {
  background-color: rgba(245, 158, 11, 0.18) !important;
  color: #fcd34d !important;
  border-color: rgba(245, 158, 11, 0.35) !important;
}
.night-docker :deep(.bg-sky-50),
.night-docker :deep(.bg-blue-50),
.night-docker :deep(.bg-blue-50\/70),
.night-docker :deep(.bg-indigo-50) {
  background-color: rgba(56, 189, 248, 0.16) !important;
  color: #7dd3fc !important;
  border-color: rgba(56, 189, 248, 0.35) !important;
}
</style>
