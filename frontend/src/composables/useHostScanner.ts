import { computed, onMounted, onUnmounted, reactive, ref } from "vue";
import type { ToastItem } from "@veydeck/vue";
import axios from "axios";
import { t } from "@/i18n";
import {
  configStorageKey,
  readConfig,
  type ScanConfig,
  type ScanAnimation,
} from "@/preferences/scanConfig";
import type {
  HostScanResult,
  HostState,
  HostVisualState,
  NetworkInfo,
  PortScanDetail,
  ScanProgressHostResult,
  ScanProgressUpdate,
  ScanTask,
  TaskReport,
} from "@/types/scanner";

/**
 * @description 管理主机扫描配置、任务生命周期、SSE 进度和结果状态。
 */
export function useHostScanner() {
  const networkInfo = ref<NetworkInfo | null>(null);
  const isFetchingEnv = ref(true);
  const preferences = ref<ScanConfig>({
    cidr: "192.168.1.0/24",
    scanType: "tcp",
    ports: "22,80,443,3389,8080",
    timeout: 1,
    maxConcurrency: 32,
  });
  const animation = ref<ScanAnimation>("on");
  const scanTypeOptions = computed(() => [
    { value: "tcp", label: t.value.tcpModeLabel },
    { value: "icmp", label: t.value.icmpModeLabel },
  ]);

  let storageKey: string | null = null;
  const initializing = ref(true);
  // 恢复的任务缺少并发上限，只用于展示，不覆盖下一次扫描的配置。
  const restoredTask = ref<ScanTask | null>(null);
  const displayedConfig = computed<
    Omit<ScanConfig, "maxConcurrency"> & { maxConcurrency: number | null }
  >(() => {
    const task = isScanning.value ? restoredTask.value : null;
    if (!task) return preferences.value;
    return {
      cidr: task.cidr,
      scanType: task.scan_type === "icmp" ? "icmp" : "tcp",
      ports: task.ports,
      timeout: task.timeout,
      maxConcurrency: null,
    };
  });
  const configDraft = ref<
    | (Omit<ScanConfig, "timeout" | "maxConcurrency"> & {
        timeout: number | null;
        maxConcurrency: number | null;
        animation: ScanAnimation;
        readOnly: boolean;
      })
    | null
  >(null);

  const currentTaskId = ref<string | null>(null);
  const scanProgress = ref(0);
  const scannedHosts = ref(0);
  const totalHosts = ref(0);
  const currentHost = ref("");
  const isScanning = ref(false);
  const isCanceling = ref(false);
  const scanDuration = ref(0);
  const currentResults = ref<HostScanResult[]>([]);
  const selectedTask = ref<ScanTask | null>(null);
  const tasksList = ref<ScanTask[]>([]);
  const activeTab = ref("realtime");
  const ipList = ref<string[]>([]);
  const ipStates = reactive<Record<string, HostState>>({});
  const configError = ref("");
  const loadingHistory = ref(true);
  const historyFailed = ref(false);
  const openingTask = ref("");
  let listRequest = 0;
  let disposed = false;
  const toasts = ref<ToastItem[]>([]);
  const toastTimers = new Map<string, number>();
  let toastId = 0;

  /** 清除通知及关联计时器，避免窗口销毁后继续更新界面。 */
  function closeToast(id: string) {
    window.clearTimeout(toastTimers.get(id));
    toastTimers.delete(id);
    toasts.value = toasts.value.filter((item) => item.id !== id);
  }

  /** 同一条错误在可见期间只展示一次，不挤占表单或报告区域。 */
  function notifyError(message: string) {
    if (disposed || toasts.value.some((item) => item.message === message))
      return;
    const id = String(++toastId);
    toasts.value.push({
      id,
      type: "error",
      title: t.value.errorTitle,
      message,
    });
    toastTimers.set(
      id,
      window.setTimeout(() => closeToast(id), 5000),
    );
  }

  const scanTabs = computed(() => [
    { name: "realtime", label: t.value.tabRealtime },
    {
      name: "history",
      label:
        !tasksList.value.length && (historyFailed.value || loadingHistory.value)
          ? t.value.historyReports
          : t.value.historyReportsCount(tasksList.value.length),
    },
  ]);

  let timerInterval: number | null = null;
  let sse: EventSource | null = null;
  let scanStartedAt = 0;
  const apiBase = "api";
  let syncTimer: number | undefined;
  let syncing: string | null = null;
  let syncFailed = false;
  const lifetime = new AbortController();
  const hostVisualStates = new Set<HostVisualState>([
    "pending",
    "scanning",
    "alive-no-port",
    "alive-with-port",
    "offline",
  ]);

  function isRunningTask(task: ScanTask) {
    return ["pending", "scanning", "canceling"].includes(task.status);
  }

  function isTerminalTaskStatus(status: string) {
    return (
      status === "completed" || status === "failed" || status === "canceled"
    );
  }

  function getRequestErrorMessage(error: unknown): string | null {
    if (axios.isAxiosError(error)) {
      const responseData = error.response?.data;
      if (typeof responseData === "string") return responseData;
      if (
        responseData &&
        typeof responseData === "object" &&
        "message" in responseData &&
        typeof responseData.message === "string"
      ) {
        return responseData.message;
      }
    }
    return error instanceof Error ? error.message : null;
  }

  /**
   * @description 将后端进度事件中的主机状态规整为前端可展示状态。
   */
  function normalizeHostStatus(status: unknown): HostVisualState | null {
    if (typeof status !== "string") return null;
    return hostVisualStates.has(status as HostVisualState)
      ? (status as HostVisualState)
      : null;
  }

  /**
   * @description 将受支持的 IPv4 CIDR 转换为网格 IP 列表。
   */
  function parseCidr(cidrValue: string): string[] {
    if (!/^(?:\d{1,3}\.){3}\d{1,3}\/\d{2}$/.test(cidrValue.trim())) return [];
    const [ip, maskValue] = cidrValue.trim().split("/");
    if (!ip || !maskValue) return [];

    const mask = Number.parseInt(maskValue, 10);
    if (!Number.isInteger(mask) || mask < 24 || mask > 32) return [];

    const octets = ip.split(".").map(Number);
    if (
      octets.length !== 4 ||
      octets.some((item) => !Number.isInteger(item) || item < 0 || item > 255)
    ) {
      return [];
    }

    // 支持的前缀均不短于 /24，只需将末段对齐到子网边界。
    // 与后端 hosts() 一致，/31 和 /32 保留全部地址。
    const blockSize = 2 ** (32 - mask);
    const network = Math.floor(octets[3]! / blockSize) * blockSize;
    const excluded = mask < 31 ? 1 : 0;
    const prefix = octets.slice(0, 3).join(".");
    return Array.from(
      { length: blockSize - 2 * excluded },
      (_, index) => `${prefix}.${network + excluded + index}`,
    );
  }

  /**
   * @description 根据当前 CIDR 重置主机网格为空闲状态。
   */
  function initIpGrid() {
    const list = parseCidr(preferences.value.cidr);
    ipList.value = list;
    Object.keys(ipStates).forEach((ip) => delete ipStates[ip]);
    list.forEach((ip) => {
      ipStates[ip] = { status: "pending" };
    });
  }

  /** 在网络环境初始化后恢复配置，损坏或不可读的记录不会阻塞窗口打开。 */
  async function restoreConfig() {
    try {
      storageKey = await configStorageKey();
      const saved = readConfig(storageKey);
      if (saved && parseCidr(saved.config.cidr).length) {
        preferences.value = saved.config;
        animation.value = saved.animation;
      }
    } catch {
      notifyError(t.value.configReadFailed);
    }
  }

  /** 打开时复制已应用的设置，关闭时丢弃草稿。运行中打开的窗口始终只读。 */
  function openConfig() {
    configError.value = "";
    configDraft.value = {
      ...displayedConfig.value,
      animation: animation.value,
      readOnly: isScanning.value,
    };
  }

  /** 只更新下次扫描的参数，保留当前报告的网格和统计。 */
  function saveConfig() {
    const draft = configDraft.value;
    if (
      !draft ||
      draft.readOnly ||
      isScanning.value ||
      !draft.timeout ||
      !draft.maxConcurrency
    )
      return;
    const target = draft.cidr.trim();
    if (!parseCidr(target).length) {
      configError.value = t.value.invalidCidrError;
      return;
    }
    const config: ScanConfig = {
      cidr: target,
      scanType: draft.scanType,
      ports: draft.ports,
      timeout: draft.timeout,
      maxConcurrency: draft.maxConcurrency,
    };
    preferences.value = config;
    animation.value = draft.animation;
    try {
      if (!storageKey) throw new Error("缺少配置存储范围");
      localStorage.setItem(
        storageKey,
        JSON.stringify({ ...config, animation: animation.value }),
      );
    } catch {
      notifyError(t.value.configWriteFailed);
    }
    if (!selectedTask.value) initIpGrid();
    configDraft.value = null;
  }

  /**
   * @description 获取容器网络环境并推导默认扫描网段。
   */
  async function fetchNetworkEnv(retry = false) {
    if (retry && isFetchingEnv.value) return;
    try {
      isFetchingEnv.value = true;
      const { data } = await axios.get<NetworkInfo>(
        `${apiBase}/runtime/network`,
      );
      networkInfo.value = data;
      const parts = data.containerIp.split(".");
      if (!retry && data.containerIp !== "127.0.0.1" && parts.length === 4) {
        preferences.value.cidr = `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
      }
    } catch {
      notifyError(t.value.fetchEnvFailed);
    } finally {
      isFetchingEnv.value = false;
    }
  }

  /**
   * @description 刷新历史扫描任务列表。
   */
  async function fetchTasksList(): Promise<ScanTask[]> {
    const request = ++listRequest;
    loadingHistory.value = true;
    try {
      const { data } = await axios.get<ScanTask[]>(`${apiBase}/tasks`, {
        signal: lifetime.signal,
        timeout: 10000,
      });
      if (disposed || request !== listRequest) return [];
      tasksList.value = data;
      historyFailed.value = false;
      return data;
    } catch {
      if (!disposed && request === listRequest) {
        historyFailed.value = true;
        notifyError(t.value.fetchTasksFailed);
      }
      return [];
    } finally {
      if (request === listRequest) loadingHistory.value = false;
    }
  }

  /** 读取和应用分离，调用者确认任务仍匹配后才允许更新界面。 */
  async function readReport(id: string): Promise<TaskReport> {
    const { data } = await axios.get<TaskReport>(`${apiBase}/tasks/${id}`, {
      signal: lifetime.signal,
      timeout: 10000,
    });
    if (data.task.id !== id) throw new Error(t.value.fetchTaskDetailFailed);
    return data;
  }

  /** 对旧的部分报告保留未知状态，不把未确认的地址推断为无响应。 */
  function applyReport({ task, results, offline_hosts }: TaskReport) {
    const sameTask =
      currentTaskId.value === task.id || selectedTask.value?.id === task.id;
    const expanded = new Set(
      sameTask
        ? currentResults.value
            .filter((item) => item.expanded)
            .map((item) => item.host)
        : [],
    );
    const records = results.map((result) => {
      let parsedPorts: PortScanDetail[] = [];
      try {
        const parsed = JSON.parse(result.ports);
        if (Array.isArray(parsed)) parsedPorts = parsed;
      } catch {
        /* 无法解析的历史记录仍保留主机摘要。 */
      }
      return { ...result, parsedPorts, expanded: expanded.has(result.host) };
    });
    const hosts = parseCidr(task.cidr);
    const offline = new Set(offline_hosts);
    const confirmed = new Set([
      ...offline,
      ...records.map((item) => item.host),
    ]);
    const missing: HostVisualState = isRunningTask(task)
      ? "pending"
      : task.scanned_hosts === task.total_hosts
        ? "offline"
        : confirmed.size === task.scanned_hosts
          ? "unscanned"
          : "unknown";
    const states: Record<string, HostState> = {};
    for (const ip of hosts) {
      // 同一任务的持久化快照只包含已完成的地址，不能抹掉仍在执行的卡片。
      const inFlight =
        sameTask &&
        missing === "pending" &&
        ipStates[ip]?.status === "scanning";
      states[ip] = {
        status: offline.has(ip) ? "offline" : inFlight ? "scanning" : missing,
      };
    }
    for (const result of records) {
      if (!states[result.host]) continue;
      const ports = result.parsedPorts
        .filter((port) => port.status === "open")
        .map((port) => port.port);
      states[result.host] = {
        status: ports.length ? "alive-with-port" : "alive-no-port",
        ports,
      };
    }
    selectedTask.value = task;
    scanProgress.value = task.progress;
    scannedHosts.value = task.scanned_hosts;
    totalHosts.value = task.total_hosts;
    ipList.value = hosts;
    currentResults.value = records;
    for (const ip of Object.keys(ipStates))
      if (!states[ip]) delete ipStates[ip];
    Object.assign(ipStates, states);
  }

  function startScanTimer(startedAt: number) {
    scanStartedAt = startedAt;
    if (timerInterval !== null) window.clearInterval(timerInterval);
    timerInterval = window.setInterval(() => {
      scanDuration.value = Number(
        ((performance.now() - scanStartedAt) / 1000).toFixed(1),
      );
    }, 100);
  }

  function startRestoredScanTimer(task: ScanTask) {
    const startedAt = parseDateTime(task.created_at);
    const elapsedMs = startedAt
      ? Math.max(0, Date.now() - startedAt.getTime())
      : 0;
    const performanceStartedAt = performance.now() - elapsedMs;
    scanDuration.value = Number((elapsedMs / 1000).toFixed(1));
    startScanTimer(performanceStartedAt);
  }

  /** 恢复时先绑定任务，再连接进度流，保留服务端停止意图。 */
  async function restoreRunningTask(tasks: ScanTask[]) {
    const task = tasks.find(isRunningTask);
    if (!task || disposed || isScanning.value) return;
    if (selectedTask.value?.id !== task.id) currentResults.value = [];
    restoredTask.value = task;
    currentTaskId.value = task.id;
    selectedTask.value = task;
    scanProgress.value = task.progress;
    scannedHosts.value = task.scanned_hosts;
    totalHosts.value = task.total_hosts;
    currentHost.value = "";
    isScanning.value = true;
    isCanceling.value = task.status === "canceling";
    activeTab.value = "realtime";
    startRestoredScanTimer(task);
    try {
      const report = await readReport(task.id);
      if (!isCurrent(task.id)) return;
      if (isTerminalTaskStatus(report.task.status)) {
        finishReport(report);
        return;
      }
      applyReport(report);
      isCanceling.value ||= report.task.status === "canceling";
    } catch {
      if (!isCurrent(task.id)) return;
      syncFailed = true;
      notifyError(t.value.fetchTaskDetailFailed);
      applyReport({ task, results: [], offline_hosts: [] });
      scheduleSync(task.id);
    }
    connectSse(task.id);
    if (isCanceling.value) scheduleSync(task.id);
  }

  /** 所有异步回调都以任务身份和窗口生命周期为边界。 */
  function isCurrent(id: string) {
    return !disposed && currentTaskId.value === id && isScanning.value;
  }

  /** 关闭本次任务独有的事件订阅、计时器和待执行的确认请求。 */
  function closeSession() {
    window.clearTimeout(syncTimer);
    syncTimer = undefined;
    syncFailed = false;
    syncing = null;
    sse?.close();
    sse = null;
    if (timerInterval !== null) window.clearInterval(timerInterval);
    timerInterval = null;
    currentTaskId.value = null;
    restoredTask.value = null;
    isScanning.value = false;
    isCanceling.value = false;
  }

  /** 终态详情已随本次查询返回，无需再次请求或等待整个历史列表刷新。 */
  function finishReport(report: TaskReport) {
    if (!isCurrent(report.task.id)) return;
    applyReport(report);
    tasksList.value = tasksList.value.map((item) =>
      item.id === report.task.id ? report.task : item,
    );
    closeSession();
    void fetchTasksList();
  }

  /** 多个停止或断线事件只保留一个重试定时器。 */
  function scheduleSync(id: string) {
    if (!isCurrent(id) || syncTimer !== undefined) return;
    syncTimer = window.setTimeout(() => {
      syncTimer = undefined;
      void syncFinalTaskState(id);
    }, 1200);
  }

  /** 事件流和停止请求共用一个在途查询。运行中快照不覆盖更新的实时网格。 */
  async function syncFinalTaskState(id: string) {
    if (!isCurrent(id) || syncing === id) return;
    window.clearTimeout(syncTimer);
    syncTimer = undefined;
    syncing = id;
    try {
      const report = await readReport(id);
      if (!isCurrent(id)) return;
      syncFailed = false;
      if (isTerminalTaskStatus(report.task.status)) {
        finishReport(report);
        return;
      }
      if (report.task.scanned_hosts >= scannedHosts.value) applyReport(report);
      isCanceling.value ||= report.task.status === "canceling";
    } catch (error) {
      if (!isCurrent(id)) return;
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        closeSession();
        selectedTask.value = null;
        currentResults.value = [];
        initIpGrid();
        void fetchTasksList();
        notifyError(t.value.reportRemoved);
        return;
      }
      if (!syncFailed) notifyError(t.value.fetchTaskDetailFailed);
      syncFailed = true;
    } finally {
      if (syncing === id) syncing = null;
    }
    if (syncFailed || isCanceling.value || sse?.readyState !== EventSource.OPEN)
      scheduleSync(id);
  }

  /**
   * @description 按主机地址合并 SSE 资产结果，保证事件回放不会生成重复报告。
   */
  function upsertProgressHostResult(
    taskId: string,
    result: ScanProgressHostResult,
  ) {
    const index = currentResults.value.findIndex(
      (item) => item.host === result.host,
    );
    const existing = index >= 0 ? currentResults.value[index] : undefined;
    const parsedPorts = result.ports.map((port) => ({ ...port }));
    const hostResult: HostScanResult = {
      id: existing?.id ?? 0,
      task_id: taskId,
      host: result.host,
      status: result.status,
      ports: JSON.stringify(parsedPorts),
      detail: result.detail,
      parsedPorts,
      expanded: existing?.expanded ?? false,
    };

    if (index >= 0) {
      currentResults.value[index] = hostResult;
    } else {
      currentResults.value.push(hostResult);
    }
  }

  /**
   * @description 连接任务 SSE 进度流并实时更新主机状态与资产报告。
   */
  function connectSse(taskId: string) {
    sse?.close();
    const source = new EventSource(`${apiBase}/tasks/${taskId}/progress`);
    sse = source;
    // 原生重连成功后停止断线轮询，停止确认与失败重试仍需继续。
    source.onopen = () => {
      if (
        sse !== source ||
        !isCurrent(taskId) ||
        isCanceling.value ||
        syncFailed
      )
        return;
      window.clearTimeout(syncTimer);
      syncTimer = undefined;
    };
    source.onmessage = (event) => {
      if (!isCurrent(taskId) || sse !== source) return;
      try {
        const update = JSON.parse(event.data) as ScanProgressUpdate;
        if (update.task_id !== taskId) return;
        if (isTerminalTaskStatus(update.status)) {
          source.close();
          sse = null;
          void syncFinalTaskState(taskId);
          return;
        }
        // 断线重放不能倒退计数，已经完成的卡片也不能回到扫描中。
        if (update.scanned_hosts < scannedHosts.value) return;
        scanProgress.value = update.progress;
        scannedHosts.value = update.scanned_hosts;
        totalHosts.value = update.total_hosts;
        currentHost.value = update.current_host;
        if (update.current_host && update.current_host !== "finished") {
          const state = ipStates[update.current_host];
          const hostStatus = normalizeHostStatus(update.host_status);
          if (
            state &&
            hostStatus &&
            (hostStatus !== "scanning" || state.status === "pending")
          ) {
            ipStates[update.current_host] = {
              status: hostStatus,
              ports: update.open_ports,
            };
          }
        }
        if (update.host_result) {
          upsertProgressHostResult(update.task_id, update.host_result);
        }
      } catch (error) {
        console.error(t.value.parseSseError, error);
      }
    };
    source.onerror = () => {
      if (sse === source) void syncFinalTaskState(taskId);
    };
  }

  /**
   * @description 校验配置并创建扫描任务。
   */
  async function startScan() {
    if (isScanning.value) return;
    const hosts = parseCidr(preferences.value.cidr);
    if (hosts.length === 0) {
      openConfig();
      configError.value = t.value.invalidCidrError;
      return;
    }

    configError.value = "";
    isScanning.value = true;
    isCanceling.value = false;
    scanProgress.value = 0;
    scannedHosts.value = 0;
    totalHosts.value = hosts.length;
    currentHost.value = "";
    currentResults.value = [];
    selectedTask.value = null;
    scanDuration.value = 0;
    activeTab.value = "realtime";
    initIpGrid();

    startScanTimer(performance.now());

    try {
      const { data } = await axios.post<{ taskId: string }>(`${apiBase}/scan`, {
        ...preferences.value,
      });
      if (disposed) return;
      currentTaskId.value = data.taskId;
      connectSse(data.taskId);
    } catch (error) {
      isScanning.value = false;
      if (timerInterval !== null) {
        window.clearInterval(timerInterval);
        timerInterval = null;
      }
      scanStartedAt = 0;
      const message = getRequestErrorMessage(error);
      notifyError(message || t.value.startScanFailed);
      if (
        !disposed &&
        axios.isAxiosError(error) &&
        error.response?.status === 409
      ) {
        await restoreRunningTask(await fetchTasksList());
      }
    }
  }

  /**
   * @description 请求后端停止当前扫描任务，并等待 SSE 或任务同步确认最终状态。
   */
  async function cancelScan() {
    const taskId = currentTaskId.value;
    if (!taskId || !isScanning.value || isCanceling.value) return;

    isCanceling.value = true;
    configError.value = "";
    try {
      const { data } = await axios.post<{ status: string }>(
        `${apiBase}/tasks/${taskId}/cancel`,
        undefined,
        { timeout: 10000 },
      );
      if (!isCurrent(taskId)) return;
      if (isTerminalTaskStatus(data.status)) void syncFinalTaskState(taskId);
      else scheduleSync(taskId);
    } catch (error) {
      if (!isCurrent(taskId)) return;
      isCanceling.value = false;
      void syncFinalTaskState(taskId);
      const message = getRequestErrorMessage(error);
      notifyError(message || t.value.cancelScanFailed);
    }
  }

  /**
   * @description 删除历史任务及其扫描结果。
   */
  async function deleteTask(taskId: string) {
    if (currentTaskId.value === taskId) return;
    await axios.delete(`${apiBase}/tasks/${taskId}`);
    if (selectedTask.value?.id === taskId) {
      selectedTask.value = null;
      currentResults.value = [];
      initIpGrid();
    }
    tasksList.value = tasksList.value.filter((task) => task.id !== taskId);
    await fetchTasksList();
  }

  /**
   * @description 从按 IP 索引的实时状态计算存活主机、开放端口和端口分布。
   */
  const stats = computed(() => {
    let totalAlive = 0;
    let openPortCount = 0;
    const portCounts: Record<number, number> = {};
    Object.values(ipStates).forEach((state) => {
      const isAlive =
        state.status === "alive-no-port" || state.status === "alive-with-port";
      if (!isAlive) return;
      totalAlive += 1;
      if (state.status !== "alive-with-port") return;

      const uniqueOpenPorts = new Set(state.ports ?? []);
      openPortCount += uniqueOpenPorts.size;
      uniqueOpenPorts.forEach((port) => {
        portCounts[port] = (portCounts[port] ?? 0) + 1;
      });
    });
    return {
      totalAlive,
      openPortCount,
      sortedPorts: Object.entries(portCounts)
        .map(([port, count]) => ({ port: Number(port), count }))
        .sort(
          (left, right) => right.count - left.count || left.port - right.port,
        )
        .slice(0, 5),
    };
  });

  /**
   * @description 解析后端时间字符串并兼容微秒精度。
   */
  function parseDateTime(value: string | null | undefined): Date | null {
    if (!value) return null;
    const direct = new Date(value);
    if (!Number.isNaN(direct.getTime())) return direct;
    const match = value.match(
      /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/,
    );
    if (!match?.[1]) return null;
    const milliseconds = (match[2] ?? "000").slice(0, 3).padEnd(3, "0");
    const parsed = new Date(`${match[1]}.${milliseconds}${match[3] ?? ""}`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const totalTime = computed(() => {
    const task = selectedTask.value;
    if (!task) return 0;
    if (task.id === currentTaskId.value && scanDuration.value > 0)
      return scanDuration.value;
    const startedAt = parseDateTime(task.created_at);
    const completedAt = parseDateTime(task.completed_at);
    if (startedAt && completedAt) {
      return Math.max(
        0.1,
        Number(
          ((completedAt.getTime() - startedAt.getTime()) / 1000).toFixed(1),
        ),
      );
    }
    return 0;
  });

  /** 只在成功取回所选报告后离开历史列表，不覆盖正在显示的实时任务。 */
  async function handleHistoryItemClick(taskId: string) {
    if (openingTask.value || isScanning.value) return;
    openingTask.value = taskId;
    try {
      const report = await readReport(taskId);
      if (
        disposed ||
        activeTab.value !== "history" ||
        isScanning.value ||
        openingTask.value !== taskId
      )
        return;
      if (isRunningTask(report.task)) {
        await restoreRunningTask([report.task]);
        return;
      }
      applyReport(report);
      activeTab.value = "realtime";
    } catch {
      notifyError(t.value.fetchTaskDetailFailed);
    } finally {
      openingTask.value = "";
    }
  }

  onMounted(() => {
    void (async () => {
      await fetchNetworkEnv();
      const [tasks] = await Promise.all([fetchTasksList(), restoreConfig()]);
      initIpGrid();
      await restoreRunningTask(tasks);
      initializing.value = false;
    })();
  });

  onUnmounted(() => {
    disposed = true;
    for (const timer of toastTimers.values()) window.clearTimeout(timer);
    toastTimers.clear();
    lifetime.abort();
    closeSession();
  });

  return {
    networkInfo,
    isFetchingEnv,
    cidr: computed(() => displayedConfig.value.cidr),
    scanType: computed(() => displayedConfig.value.scanType),
    scanTypeOptions,
    animation,
    displayConcurrency: computed(() => displayedConfig.value.maxConcurrency),
    initializing,
    currentTaskId,
    configDraft,
    openConfig,
    saveConfig,
    scanProgress,
    scannedHosts,
    totalHosts,
    currentHost,
    isScanning,
    isCanceling,
    scanDuration,
    currentResults,
    selectedTask,
    tasksList,
    activeTab,
    scanTabs,
    ipList,
    ipStates,
    configError,
    stats,
    totalTime,
    startScan,
    cancelScan,
    deleteTask,
    isRunningTask,
    toasts,
    closeToast,
    notifyError,
    loadingHistory,
    historyFailed,
    openingTask,
    fetchNetworkEnv,
    fetchTasksList,
    handleHistoryItemClick,
  };
}
