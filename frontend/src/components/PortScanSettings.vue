<script setup lang="ts">
import { ref, computed, watch } from "vue";
import { useMainStore } from "@/stores/main";
import type { NavGroup, NavItem } from "@/types";
import { isFreeCanvasGroup } from "@/utils/canvasMigration";

export interface ScannedPortItem {
  port: number;
  protocol: string;
  url?: string;
  statusCode?: number;
  title?: string;
  serviceName: string;
  iconUrl?: string;
  isWeb: boolean;
  latencyMs: number;
}

export interface LuckyWebServiceItem {
  ruleKey: string;
  ruleName: string;
  subKey: string;
  title: string;
  webServiceType: string;
  enabled: boolean;
  ruleEnabled: boolean;
  listenPort: number;
  enableTLS: boolean;
  url: string;
  lanUrl: string;
  domains?: string[];
  locations?: string[];
  iconPreview?: string;
}

interface LuckyImportResponse {
  success: boolean;
  baseUrl?: string;
  count?: number;
  items?: LuckyWebServiceItem[];
  error?: { code?: string; message?: string } | string;
}

interface ScanResponse {
  success: boolean;
  host: string;
  scannedCount: number;
  openCount: number;
  elapsedMs: number;
  timedOut?: boolean;
  ports: ScannedPortItem[];
  error?: string;
}

const store = useMainStore();
const activeSubTab = ref<"scan" | "lucky">("scan");

const hostInput = ref("");
const groupTitleInput = ref("");
const groupTitleTouched = ref(false);
const scanMode = ref<"common" | "range" | "full">("common");
const startPort = ref(1);
const endPort = ref(10000);
const onlyWebPorts = ref(false);

const isScanning = ref(false);
const scanError = ref("");
const scanSummary = ref<{
  host: string;
  scannedCount: number;
  openCount: number;
  elapsedMs: number;
  timedOut: boolean;
} | null>(null);
const results = ref<ScannedPortItem[]>([]);
const selectedPorts = ref<number[]>([]);
const editableTitles = ref<Record<number, string>>({});
const actionToast = ref("");

const currentHostname = computed(() =>
  typeof window !== "undefined" ? window.location.hostname : "",
);

const extractHostFromInput = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    if (trimmed.includes("://")) {
      return new URL(trimmed).hostname;
    }
  } catch {
    // ignore
  }
  const withoutPath = trimmed.split("/")[0] || "";
  const colonIdx = withoutPath.lastIndexOf(":");
  if (colonIdx > 0 && !withoutPath.includes("]")) {
    return withoutPath.slice(0, colonIdx);
  }
  return withoutPath.replace(/^\[|\]$/g, "");
};

watch(hostInput, (val) => {
  if (groupTitleTouched.value) return;
  const clean = extractHostFromInput(val);
  groupTitleInput.value = clean;
});

const onGroupTitleInput = (e: Event) => {
  const v = (e.target as HTMLInputElement).value;
  groupTitleInput.value = v;
  groupTitleTouched.value = v.trim().length > 0;
};

const resolvedGroupTitle = computed(() => {
  const custom = groupTitleInput.value.trim();
  if (custom) return custom;
  const scannedHost = scanSummary.value?.host || extractHostFromInput(hostInput.value);
  return scannedHost || "扫描设备";
});

const targetGroup = computed<NavGroup | undefined>(() => {
  const title = resolvedGroupTitle.value;
  return store.groups.find((g) => !isFreeCanvasGroup(g) && g.title.trim() === title);
});

const buildItemUrl = (host: string, item: ScannedPortItem): string => {
  if (item.url) return item.url;
  if (item.port === 445) return `smb://${host}`;
  if (item.port === 21) return `ftp://${host}`;
  return `http://${host}:${item.port}`;
};

const matchesHostPort = (rawUrl: string | undefined, host: string, port: number): boolean => {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    const parsedPort = parsed.port
      ? Number(parsed.port)
      : parsed.protocol === "https:"
        ? 443
        : parsed.protocol === "http:"
          ? 80
          : 0;
    return parsed.hostname === host && parsedPort === port;
  } catch {
    return rawUrl.includes(`${host}:${port}`);
  }
};

const isPortAddedInTargetGroup = (port: number): boolean => {
  const group = targetGroup.value;
  const host = scanSummary.value?.host || extractHostFromInput(hostInput.value);
  if (!group || !host) return false;
  return group.items.some(
    (item) => matchesHostPort(item.lanUrl, host, port) || matchesHostPort(item.url, host, port),
  );
};

const filteredResults = computed(() => {
  if (!onlyWebPorts.value) return results.value;
  return results.value.filter((r) => r.isWeb);
});

const webCount = computed(() => results.value.filter((r) => r.isWeb).length);

const selectableCheckedResults = computed(() =>
  results.value.filter(
    (r) => selectedPorts.value.includes(r.port) && !isPortAddedInTargetGroup(r.port),
  ),
);

const fillCurrentHost = () => {
  if (!currentHostname.value) return;
  hostInput.value = currentHostname.value;
  if (!groupTitleTouched.value) {
    groupTitleInput.value = currentHostname.value;
  }
};

const startScan = async () => {
  const host = hostInput.value.trim();
  if (!host) {
    scanError.value = "请输入要扫描的 IP 地址或主机名";
    return;
  }

  scanError.value = "";
  actionToast.value = "";
  isScanning.value = true;

  try {
    const body: Record<string, unknown> = {
      host,
      mode: scanMode.value,
    };
    if (scanMode.value === "range") {
      body.startPort = Number(startPort.value) || 1;
      body.endPort = Number(endPort.value) || 65535;
    }

    const res = await fetch("/api/network/scan-ports", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...store.getHeaders(),
      },
      body: JSON.stringify(body),
    });

    const data = (await res.json().catch(() => null)) as ScanResponse | null;
    if (!res.ok || !data?.success) {
      scanError.value = data?.error || `扫描失败 (HTTP ${res.status})`;
      results.value = [];
      scanSummary.value = null;
      return;
    }

    results.value = Array.isArray(data.ports) ? data.ports : [];
    scanSummary.value = {
      host: data.host,
      scannedCount: data.scannedCount,
      openCount: data.openCount,
      elapsedMs: data.elapsedMs,
      timedOut: Boolean(data.timedOut),
    };

    const titleMap: Record<number, string> = {};
    const autoSelected: number[] = [];
    for (const item of results.value) {
      titleMap[item.port] = item.title || item.serviceName || `${data.host}:${item.port}`;
      if (item.isWeb) {
        autoSelected.push(item.port);
      }
    }
    editableTitles.value = titleMap;
    selectedPorts.value = autoSelected;
  } catch (e) {
    scanError.value = e instanceof Error ? e.message : "端口扫描请求失败";
  } finally {
    isScanning.value = false;
  }
};

const toggleSelectPort = (port: number) => {
  const idx = selectedPorts.value.indexOf(port);
  if (idx >= 0) {
    selectedPorts.value.splice(idx, 1);
  } else {
    selectedPorts.value.push(port);
  }
};

const selectAllWeb = () => {
  selectedPorts.value = results.value.filter((r) => r.isWeb).map((r) => r.port);
};

const selectAllPorts = () => {
  selectedPorts.value = filteredResults.value.map((r) => r.port);
};

const clearSelection = () => {
  selectedPorts.value = [];
};

const ensureDedicatedGroupByTitle = (title: string): NavGroup => {
  const cleanTitle = title.trim() || "扫描设备";
  const existing = store.groups.find((g) => !isFreeCanvasGroup(g) && g.title.trim() === cleanTitle);
  if (existing) return existing;

  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const newGroup: NavGroup = {
    id,
    title: cleanTitle,
    items: [],
    isPublic: false,
    cardLayout: "horizontal",
    gridGap: 8,
    cardSize: 120,
    iconSize: 48,
    showCardBackground: true,
  };
  store.groups.push(newGroup);
  return store.groups.find((g) => g.id === id) || newGroup;
};

const addItemsToDedicatedGroup = (portsToAdd: ScannedPortItem[]) => {
  const host = scanSummary.value?.host || extractHostFromInput(hostInput.value);
  if (!host || portsToAdd.length === 0) return;

  const group = ensureDedicatedGroupByTitle(resolvedGroupTitle.value);
  let added = 0;

  for (const item of portsToAdd) {
    if (
      group.items.some(
        (existing) =>
          matchesHostPort(existing.lanUrl, host, item.port) ||
          matchesHostPort(existing.url, host, item.port),
      )
    ) {
      continue;
    }

    const itemUrl = buildItemUrl(host, item);
    const title = (editableTitles.value[item.port] || item.title || item.serviceName || `:${item.port}`).trim();
    const newItem: NavItem = {
      id: `${Date.now()}-${item.port}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      url: itemUrl,
      lanUrl: itemUrl,
      icon: item.iconUrl || "",
      isPublic: false,
      description1: item.isWeb ? `${item.protocol.toUpperCase()} :${item.port}` : `TCP :${item.port}`,
    };
    store.addItem(newItem, group.id);
    added++;
  }

  if (added > 0) {
    store.markDirty();
    void store.saveData(true);
    actionToast.value = `已成功添加 ${added} 个卡片到专区「${group.title}」`;
  } else {
    actionToast.value = `所选端口均已存在于专区「${group.title}」`;
  }
};

const addSinglePort = (item: ScannedPortItem) => {
  addItemsToDedicatedGroup([item]);
};

const addSelectedPorts = () => {
  addItemsToDedicatedGroup(selectableCheckedResults.value);
};

// --- Lucky Web Service One-Click Import ---
const luckyBaseUrl = ref("");
const luckyAuthMode = ref<"password" | "openToken">("password");
const luckyAccount = ref("");
const luckyPassword = ref("");
const luckyTwoFA = ref("");
const luckyOpenToken = ref("");
const luckyGroupTitle = ref("Lucky Web 服务");
const luckyProbeIcons = ref(true);
const onlyEnabledLucky = ref(true);

const isFetchingLucky = ref(false);
const luckyError = ref("");
const luckyToast = ref("");
const luckyFetched = ref(false);
const luckyItems = ref<LuckyWebServiceItem[]>([]);
const selectedLuckyKeys = ref<string[]>([]);
const editableLuckyTitles = ref<Record<string, string>>({});

const resolvedLuckyGroupTitle = computed(() => luckyGroupTitle.value.trim() || "Lucky Web 服务");

const luckyTargetGroup = computed<NavGroup | undefined>(() => {
  const title = resolvedLuckyGroupTitle.value;
  return store.groups.find((g) => !isFreeCanvasGroup(g) && g.title.trim() === title);
});

const getLuckyItemRowKey = (item: LuckyWebServiceItem) =>
  `${item.ruleKey}:${item.subKey || item.title}:${item.url}:${item.lanUrl}`;

const filteredLuckyItems = computed(() => {
  if (!onlyEnabledLucky.value) return luckyItems.value;
  return luckyItems.value.filter((it) => it.enabled && it.ruleEnabled);
});

const isLuckyItemAdded = (item: LuckyWebServiceItem): boolean => {
  const group = luckyTargetGroup.value;
  if (!group) return false;
  const targetExt = item.url.trim();
  const targetLan = item.lanUrl.trim();
  return group.items.some((existing) => {
    const eUrl = (existing.url || "").trim();
    const eLan = (existing.lanUrl || "").trim();
    return (
      (targetExt !== "" && (eUrl === targetExt || eLan === targetExt)) ||
      (targetLan !== "" && (eLan === targetLan || eUrl === targetLan))
    );
  });
};

const selectableCheckedLuckyItems = computed(() =>
  luckyItems.value.filter(
    (it) => selectedLuckyKeys.value.includes(getLuckyItemRowKey(it)) && !isLuckyItemAdded(it),
  ),
);

const extractLuckyErrorMsg = (data: LuckyImportResponse | null, status: number): string => {
  if (!data) return `读取 Lucky 服务失败 (HTTP ${status})`;
  if (typeof data.error === "string" && data.error) return data.error;
  if (data.error && typeof data.error === "object" && data.error.message) return data.error.message;
  return `读取 Lucky 服务失败 (HTTP ${status})`;
};

const fetchLuckyWebServices = async () => {
  if (!luckyBaseUrl.value.trim()) {
    luckyError.value = "请输入 Lucky 面板地址（支持包含安全入口和 #/web）";
    return;
  }
  if (luckyAuthMode.value === "password" && (!luckyAccount.value.trim() || !luckyPassword.value)) {
    luckyError.value = "请输入 Lucky 登录账号和密码";
    return;
  }
  if (luckyAuthMode.value === "openToken" && !luckyOpenToken.value.trim()) {
    luckyError.value = "请输入 Lucky OpenToken";
    return;
  }

  luckyError.value = "";
  luckyToast.value = "";
  isFetchingLucky.value = true;

  try {
    const res = await fetch("/api/network/lucky-webservices", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...store.getHeaders(),
      },
      body: JSON.stringify({
        baseUrl: luckyBaseUrl.value.trim(),
        authMode: luckyAuthMode.value,
        account: luckyAccount.value.trim(),
        password: luckyPassword.value,
        twoFA: luckyTwoFA.value.trim(),
        openToken: luckyOpenToken.value.trim(),
        probeIcons: luckyProbeIcons.value,
      }),
    });

    const data = (await res.json().catch(() => null)) as LuckyImportResponse | null;
    if (!res.ok || !data?.success) {
      luckyError.value = extractLuckyErrorMsg(data, res.status);
      luckyItems.value = [];
      luckyFetched.value = false;
      return;
    }

    const list = Array.isArray(data.items) ? data.items : [];
    luckyItems.value = list;
    luckyFetched.value = true;

    const titleMap: Record<string, string> = {};
    const autoKeys: string[] = [];
    for (const item of list) {
      const k = getLuckyItemRowKey(item);
      titleMap[k] = item.title || item.domains?.[0] || item.ruleName || "Web 服务";
      if (item.enabled && item.ruleEnabled) {
        autoKeys.push(k);
      }
    }
    editableLuckyTitles.value = titleMap;
    selectedLuckyKeys.value = autoKeys;
  } catch (e) {
    luckyError.value = e instanceof Error ? e.message : "请求 Lucky 服务失败";
  } finally {
    isFetchingLucky.value = false;
  }
};

const toggleSelectLuckyItem = (item: LuckyWebServiceItem) => {
  const key = getLuckyItemRowKey(item);
  const idx = selectedLuckyKeys.value.indexOf(key);
  if (idx >= 0) {
    selectedLuckyKeys.value.splice(idx, 1);
  } else {
    selectedLuckyKeys.value.push(key);
  }
};

const selectAllEnabledLucky = () => {
  selectedLuckyKeys.value = luckyItems.value
    .filter((it) => it.enabled && it.ruleEnabled)
    .map(getLuckyItemRowKey);
};

const selectAllFilteredLucky = () => {
  selectedLuckyKeys.value = filteredLuckyItems.value.map(getLuckyItemRowKey);
};

const clearLuckySelection = () => {
  selectedLuckyKeys.value = [];
};

const addLuckyItemsToGroup = (itemsToAdd: LuckyWebServiceItem[]) => {
  if (itemsToAdd.length === 0) return;
  const group = ensureDedicatedGroupByTitle(resolvedLuckyGroupTitle.value);
  let added = 0;

  for (const item of itemsToAdd) {
    if (isLuckyItemAdded(item)) continue;
    const key = getLuckyItemRowKey(item);
    const title = (editableLuckyTitles.value[key] || item.title || "Web 服务").trim();
    const extUrl = item.url.trim() || item.lanUrl.trim();
    const lanUrl = item.lanUrl.trim() || item.url.trim();
    const newItem: NavItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      url: extUrl,
      lanUrl,
      icon: item.iconPreview || "",
      isPublic: false,
      description1: `${item.enableTLS ? "HTTPS" : "HTTP"} :${item.listenPort}`,
    };
    store.addItem(newItem, group.id);
    added++;
  }

  if (added > 0) {
    store.markDirty();
    void store.saveData(true);
    luckyToast.value = `已成功导入 ${added} 个 Lucky Web 服务到专区「${group.title}」`;
  } else {
    luckyToast.value = `所选服务均已存在于专区「${group.title}」`;
  }
};
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h4 class="text-base font-bold text-gray-900 border-l-4 border-gray-900 pl-3">
          设备探测与快速建卡
        </h4>
        <p class="text-xs text-gray-500 mt-1 pl-4">
          支持局域网 IP 端口扫描，或一键读取 Lucky 反向代理 / Web 服务并同步内外网双地址
        </p>
      </div>

      <div class="inline-flex rounded-xl bg-gray-100 p-1 text-xs">
        <button
          type="button"
          data-testid="tab-port-scan"
          @click="activeSubTab = 'scan'"
          class="px-3 py-1.5 rounded-lg font-bold transition-all"
          :class="
            activeSubTab === 'scan'
              ? 'bg-white text-gray-900 shadow-sm'
              : 'text-gray-600 hover:text-gray-900'
          "
        >
          1. IP 端口扫描
        </button>
        <button
          type="button"
          data-testid="tab-lucky-import"
          @click="activeSubTab = 'lucky'"
          class="px-3 py-1.5 rounded-lg font-bold transition-all"
          :class="
            activeSubTab === 'lucky'
              ? 'bg-white text-gray-900 shadow-sm'
              : 'text-gray-600 hover:text-gray-900'
          "
        >
          2. 一键导入 Lucky Web 服务
        </button>
      </div>
    </div>

    <template v-if="activeSubTab === 'scan'">

    <!-- Scan Controls -->
    <div class="bg-gray-50 border border-gray-100 rounded-xl p-4 space-y-3">
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <div class="flex items-center justify-between mb-1">
            <label class="text-xs font-bold text-gray-700">目标 IP / 主机名</label>
            <button
              v-if="currentHostname"
              type="button"
              @click="fillCurrentHost"
              class="text-[11px] text-blue-600 hover:underline"
            >
              填入当前主机 ({{ currentHostname }})
            </button>
          </div>
          <input
            v-model="hostInput"
            type="text"
            placeholder="例如：192.168.1.100 或 fnos.local"
            class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-800 bg-white focus:border-gray-900 outline-none"
            @keydown.enter="startScan"
          />
        </div>

        <div>
          <label class="block text-xs font-bold text-gray-700 mb-1">
            专区名称
            <span class="text-[10px] font-normal text-gray-400">(每个地址独立一个分组)</span>
          </label>
          <input
            :value="groupTitleInput"
            @input="onGroupTitleInput"
            type="text"
            placeholder="例如：飞牛 NAS / 绿联云（留空默认使用 IP）"
            class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-800 bg-white focus:border-gray-900 outline-none"
          />
        </div>
      </div>

      <!-- Mode & Range -->
      <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="font-bold text-gray-600">扫描范围:</span>
          <button
            type="button"
            @click="scanMode = 'common'"
            class="px-2.5 py-1 rounded-lg border transition-colors"
            :class="
              scanMode === 'common'
                ? 'bg-blue-600 text-white border-blue-600 font-bold'
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100'
            "
          >
            常用端口 (快速)
          </button>
          <button
            type="button"
            @click="scanMode = 'range'"
            class="px-2.5 py-1 rounded-lg border transition-colors"
            :class="
              scanMode === 'range'
                ? 'bg-blue-600 text-white border-blue-600 font-bold'
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100'
            "
          >
            自定义端口段
          </button>
          <button
            type="button"
            @click="scanMode = 'full'"
            class="px-2.5 py-1 rounded-lg border transition-colors"
            :class="
              scanMode === 'full'
                ? 'bg-blue-600 text-white border-blue-600 font-bold'
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100'
            "
          >
            全端口 (1-65535)
          </button>

          <div v-if="scanMode === 'range'" class="flex items-center gap-1.5 ml-1">
            <input
              v-model.number="startPort"
              type="number"
              min="1"
              max="65535"
              class="w-20 px-2 py-1 border border-gray-200 rounded-lg text-xs text-gray-800 bg-white outline-none"
            />
            <span class="text-gray-400">~</span>
            <input
              v-model.number="endPort"
              type="number"
              min="1"
              max="65535"
              class="w-20 px-2 py-1 border border-gray-200 rounded-lg text-xs text-gray-800 bg-white outline-none"
            />
          </div>
        </div>

        <button
          type="button"
          data-testid="start-port-scan-btn"
          :disabled="isScanning"
          @click="startScan"
          class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-bold shadow-sm transition-colors flex items-center gap-1.5"
        >
          <span
            v-if="isScanning"
            class="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"
          />
          <span>{{ isScanning ? "正在扫描端口..." : "开始扫描" }}</span>
        </button>
      </div>

      <p v-if="scanError" class="text-xs text-red-600 font-medium">{{ scanError }}</p>
      <p v-if="actionToast" class="text-xs text-green-600 font-medium">{{ actionToast }}</p>
    </div>

    <!-- Scan Results -->
    <div v-if="scanSummary" class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2 bg-gray-50 border border-gray-100 rounded-xl px-4 py-2.5">
        <div class="text-xs text-gray-700">
          目标 <span class="font-bold">{{ scanSummary.host }}</span>：共扫描
          <span class="font-mono font-bold">{{ scanSummary.scannedCount }}</span> 个端口，发现
          <span class="font-mono font-bold text-blue-600">{{ scanSummary.openCount }}</span> 个开放端口（其中
          <span class="font-mono font-bold text-green-600">{{ webCount }}</span> 个 Web 可用），耗时
          {{ scanSummary.elapsedMs }} ms
          <span v-if="scanSummary.timedOut" class="text-amber-600 ml-1">(部分超时已提前返回)</span>
        </div>

        <label class="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer select-none">
          <input v-model="onlyWebPorts" type="checkbox" class="accent-blue-600" />
          仅显示 Web 可用端口
        </label>
      </div>

      <div v-if="filteredResults.length === 0" class="text-center py-8 text-xs text-gray-400 border border-dashed border-gray-200 rounded-xl">
        未检测到符合条件的开放端口（可尝试切换「自定义端口段」或「全端口扫描」）
      </div>

      <template v-else>
        <!-- Bulk Actions -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-xs">
            <button
              type="button"
              @click="selectAllWeb"
              class="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
            >
              全选 Web ({{ webCount }})
            </button>
            <button
              type="button"
              @click="selectAllPorts"
              class="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
            >
              全选当前 ({{ filteredResults.length }})
            </button>
            <button
              type="button"
              @click="clearSelection"
              class="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-600 transition-colors"
            >
              取消全选
            </button>
          </div>

          <button
            type="button"
            data-testid="bulk-add-scanned-ports-btn"
            :disabled="selectableCheckedResults.length === 0"
            @click="addSelectedPorts"
            class="px-3.5 py-1.5 rounded-xl bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white text-xs font-bold shadow-sm transition-colors"
          >
            一键添加到专区「{{ resolvedGroupTitle }}」({{ selectableCheckedResults.length }})
          </button>
        </div>

        <!-- Port Rows -->
        <div class="space-y-2 max-h-80 overflow-y-auto pr-1">
          <div
            v-for="item in filteredResults"
            :key="item.port"
            class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl border border-gray-200 bg-white hover:border-blue-300 transition-all"
          >
            <div class="flex items-center gap-2.5 flex-1 min-w-0">
              <input
                type="checkbox"
                :checked="selectedPorts.includes(item.port)"
                @change="toggleSelectPort(item.port)"
                class="accent-blue-600 shrink-0"
              />
              <span
                class="px-2 py-0.5 rounded font-mono text-xs font-bold shrink-0"
                :class="item.isWeb ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'"
              >
                :{{ item.port }}
              </span>
              <span
                class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0"
                :class="
                  item.protocol === 'https'
                    ? 'bg-emerald-100 text-emerald-700'
                    : item.protocol === 'http'
                      ? 'bg-blue-100 text-blue-700'
                      : 'bg-gray-100 text-gray-500'
                "
              >
                {{ item.protocol }}
              </span>
              <span
                v-if="item.statusCode"
                class="text-[10px] font-mono text-gray-400 shrink-0"
              >
                {{ item.statusCode }}
              </span>
              <input
                v-model="editableTitles[item.port]"
                type="text"
                class="flex-1 min-w-0 px-2 py-1 text-xs font-bold text-gray-800 bg-gray-50 border border-gray-200 rounded-lg focus:border-blue-500 outline-none"
                placeholder="卡片名称"
              />
            </div>

            <div class="flex items-center justify-end gap-2.5 shrink-0 pl-6 sm:pl-0">
              <a
                v-if="item.isWeb && item.url"
                :href="item.url"
                target="_blank"
                rel="noopener noreferrer"
                class="text-[11px] text-blue-600 hover:underline font-mono truncate max-w-[170px]"
                :title="item.url"
              >
                {{ item.url }}
              </a>
              <span v-else class="text-[11px] text-gray-400 font-mono">
                {{ item.latencyMs }}ms
              </span>

              <span
                v-if="isPortAddedInTargetGroup(item.port)"
                class="px-2.5 py-1 rounded-lg bg-green-100 text-green-700 text-xs font-bold"
              >
                已添加
              </span>
              <button
                v-else
                type="button"
                @click="addSinglePort(item)"
                class="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
              >
                + 添加
              </button>
            </div>
          </div>
        </div>
      </template>
    </div>
    </template>

    <!-- Tab 2: Lucky Web Service One-Click Import -->
    <template v-else>
      <div class="bg-gray-50 border border-gray-100 rounded-xl p-4 space-y-3">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label class="block text-xs font-bold text-gray-700 mb-1">
              Lucky 面板地址
              <span class="text-[10px] font-normal text-gray-400">(可直接粘贴含安全入口及 #/web 的完整地址)</span>
            </label>
            <input
              v-model="luckyBaseUrl"
              data-testid="lucky-base-url-input"
              type="text"
              placeholder="例如：http://192.168.100.3:16601/shazili848/#/web"
              class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-800 bg-white focus:border-gray-900 outline-none"
              @keydown.enter="fetchLuckyWebServices"
            />
          </div>

          <div>
            <label class="block text-xs font-bold text-gray-700 mb-1">
              导入目标专区名称
            </label>
            <input
              v-model="luckyGroupTitle"
              data-testid="lucky-group-title-input"
              type="text"
              placeholder="例如：Lucky Web 服务"
              class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-800 bg-white focus:border-gray-900 outline-none"
            />
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="font-bold text-gray-600">鉴权方式:</span>
          <button
            type="button"
            @click="luckyAuthMode = 'password'"
            class="px-2.5 py-1 rounded-lg border transition-colors"
            :class="
              luckyAuthMode === 'password'
                ? 'bg-blue-600 text-white border-blue-600 font-bold'
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100'
            "
          >
            账号密码登录
          </button>
          <button
            type="button"
            @click="luckyAuthMode = 'openToken'"
            class="px-2.5 py-1 rounded-lg border transition-colors"
            :class="
              luckyAuthMode === 'openToken'
                ? 'bg-blue-600 text-white border-blue-600 font-bold'
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100'
            "
          >
            OpenToken
          </button>
          <span class="text-[11px] text-gray-400">凭据仅在当前请求中使用，不会保存密码</span>
        </div>

        <div v-if="luckyAuthMode === 'password'" class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label class="block text-xs font-bold text-gray-700 mb-1">Lucky 账号</label>
            <input
              v-model="luckyAccount"
              data-testid="lucky-account-input"
              type="text"
              placeholder="账号"
              class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-800 bg-white focus:border-gray-900 outline-none"
              @keydown.enter="fetchLuckyWebServices"
            />
          </div>
          <div>
            <label class="block text-xs font-bold text-gray-700 mb-1">Lucky 密码</label>
            <input
              v-model="luckyPassword"
              data-testid="lucky-password-input"
              type="password"
              placeholder="密码"
              class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-800 bg-white focus:border-gray-900 outline-none"
              @keydown.enter="fetchLuckyWebServices"
            />
          </div>
          <div>
            <label class="block text-xs font-bold text-gray-700 mb-1">2FA 验证码（可选）</label>
            <input
              v-model="luckyTwoFA"
              type="text"
              placeholder="未开启可留空"
              class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-800 bg-white focus:border-gray-900 outline-none"
              @keydown.enter="fetchLuckyWebServices"
            />
          </div>
        </div>

        <div v-else>
          <label class="block text-xs font-bold text-gray-700 mb-1">Lucky OpenToken</label>
          <input
            v-model="luckyOpenToken"
            data-testid="lucky-opentoken-input"
            type="password"
            placeholder="在 Lucky 后台设置页底部开启并复制 OpenToken"
            class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-800 bg-white focus:border-gray-900 outline-none"
            @keydown.enter="fetchLuckyWebServices"
          />
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div class="flex flex-wrap items-center gap-4 text-xs text-gray-600">
            <label class="flex items-center gap-1.5 cursor-pointer select-none">
              <input v-model="luckyProbeIcons" type="checkbox" class="accent-blue-600" />
              自动探测各服务图标
            </label>
            <label class="flex items-center gap-1.5 cursor-pointer select-none">
              <input v-model="onlyEnabledLucky" type="checkbox" class="accent-blue-600" />
              仅显示已启用规则
            </label>
          </div>

          <button
            type="button"
            data-testid="fetch-lucky-webservices-btn"
            :disabled="isFetchingLucky"
            @click="fetchLuckyWebServices"
            class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-bold shadow-sm transition-colors flex items-center gap-1.5"
          >
            <span
              v-if="isFetchingLucky"
              class="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"
            />
            <span>{{ isFetchingLucky ? "正在读取规则与图标..." : "一键读取 Lucky Web 服务" }}</span>
          </button>
        </div>

        <p v-if="luckyError" class="text-xs text-red-600 font-medium">{{ luckyError }}</p>
        <p v-if="luckyToast" class="text-xs text-green-600 font-medium">{{ luckyToast }}</p>
      </div>

      <div v-if="luckyFetched" class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2 bg-gray-50 border border-gray-100 rounded-xl px-4 py-2.5 text-xs text-gray-700">
          <span>
            共解析到 <span class="font-mono font-bold text-blue-600">{{ luckyItems.length }}</span> 条 Lucky Web 子规则（当前显示
            <span class="font-mono font-bold">{{ filteredLuckyItems.length }}</span> 条，自动关联外网域名与内网地址）
          </span>
        </div>

        <div v-if="filteredLuckyItems.length === 0" class="text-center py-8 text-xs text-gray-400 border border-dashed border-gray-200 rounded-xl">
          未找到符合条件的 Lucky Web 服务规则
        </div>

        <template v-else>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2 text-xs">
              <button
                type="button"
                @click="selectAllEnabledLucky"
                class="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
              >
                全选已启用
              </button>
              <button
                type="button"
                @click="selectAllFilteredLucky"
                class="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
              >
                全选当前 ({{ filteredLuckyItems.length }})
              </button>
              <button
                type="button"
                @click="clearLuckySelection"
                class="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-600 transition-colors"
              >
                取消全选
              </button>
            </div>

            <button
              type="button"
              data-testid="bulk-import-lucky-btn"
              :disabled="selectableCheckedLuckyItems.length === 0"
              @click="addLuckyItemsToGroup(selectableCheckedLuckyItems)"
              class="px-3.5 py-1.5 rounded-xl bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white text-xs font-bold shadow-sm transition-colors"
            >
              一键导入到专区「{{ resolvedLuckyGroupTitle }}」({{ selectableCheckedLuckyItems.length }})
            </button>
          </div>

          <div class="space-y-2 max-h-80 overflow-y-auto pr-1">
            <div
              v-for="item in filteredLuckyItems"
              :key="getLuckyItemRowKey(item)"
              class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl border border-gray-200 bg-white hover:border-blue-300 transition-all"
            >
              <div class="flex items-center gap-2.5 flex-1 min-w-0">
                <input
                  type="checkbox"
                  :checked="selectedLuckyKeys.includes(getLuckyItemRowKey(item))"
                  @change="toggleSelectLuckyItem(item)"
                  class="accent-blue-600 shrink-0"
                />
                <div class="w-7 h-7 rounded-lg bg-gray-100 border border-gray-200 flex items-center justify-center overflow-hidden shrink-0">
                  <img v-if="item.iconPreview" :src="item.iconPreview" class="w-5 h-5 object-contain" />
                  <span v-else class="text-[10px] font-bold text-gray-400">WEB</span>
                </div>
                <div class="flex flex-col gap-1 flex-1 min-w-0">
                  <div class="flex items-center gap-2 min-w-0">
                    <span
                      class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0"
                      :class="item.enableTLS ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-700'"
                    >
                      {{ item.enableTLS ? "HTTPS" : "HTTP" }} :{{ item.listenPort }}
                    </span>
                    <input
                      v-model="editableLuckyTitles[getLuckyItemRowKey(item)]"
                      type="text"
                      class="flex-1 min-w-0 px-2 py-0.5 text-xs font-bold text-gray-800 bg-gray-50 border border-gray-200 rounded-lg focus:border-blue-500 outline-none"
                      placeholder="卡片名称"
                    />
                  </div>
                  <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono text-gray-500 truncate">
                    <span v-if="item.url" class="truncate" :title="item.url">外网: {{ item.url }}</span>
                    <span v-if="item.lanUrl" class="truncate text-blue-600" :title="item.lanUrl">内网: {{ item.lanUrl }}</span>
                  </div>
                </div>
              </div>

              <div class="flex items-center justify-end gap-2 shrink-0 pl-6 sm:pl-0">
                <span
                  v-if="!item.enabled || !item.ruleEnabled"
                  class="px-2 py-0.5 rounded bg-gray-100 text-gray-500 text-[10px] font-medium"
                >
                  未启用
                </span>
                <span
                  v-if="isLuckyItemAdded(item)"
                  class="px-2.5 py-1 rounded-lg bg-green-100 text-green-700 text-xs font-bold"
                >
                  已添加
                </span>
                <button
                  v-else
                  type="button"
                  @click="addLuckyItemsToGroup([item])"
                  class="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
                >
                  + 添加
                </button>
              </div>
            </div>
          </div>
        </template>
      </div>
    </template>
  </div>
</template>
