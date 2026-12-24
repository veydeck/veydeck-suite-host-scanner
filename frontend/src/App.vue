<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref } from "vue";
import {
  VeyToast,
  VeyButton,
  VeyEmpty,
  VeyDialog,
  VeyFormItem,
  VeyIcon,
  VeyInput,
  VeySelect,
  VeyTabs,
  VeyTag,
  VeyModal,
} from "@veydeck/vue";
import HostGridPanel from "@/components/HostGridPanel.vue";
import { useHostScanner } from "@/composables/useHostScanner";
import { t } from "@/i18n";
import { formatTarget } from "@/preferences/scanTarget";
import type { HostScanResult, ScanTask, PortScanDetail } from "@/types/scanner";

const {
  networkInfo,
  isFetchingEnv,
  targetLabel,
  singleTargetDraft,
  singleHost,
  scanType,
  scanTypeOptions,
  animation,
  initializing,
  currentTaskId,
  configDraft,
  openConfig,
  saveConfig,
  displayConcurrency,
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
} = useHostScanner();

const animationOptions = computed(() => [
  { value: "on", label: t.value.animationOn },
  { value: "system", label: t.value.animationSystem },
  { value: "off", label: t.value.animationOff },
]);
const motionMedia = window.matchMedia("(prefers-reduced-motion: reduce)");
const reducedMotion = ref(motionMedia.matches);
const animateScan = computed(
  () =>
    isScanning.value &&
    !isCanceling.value &&
    (animation.value === "on" ||
      (animation.value === "system" && !reducedMotion.value)),
);

/** 远程桌面切换系统偏好时，仅“跟随系统”模式随之改变。 */
function syncMotionPreference(event: MediaQueryListEvent) {
  reducedMotion.value = event.matches;
}
motionMedia.addEventListener("change", syncMotionPreference);
onUnmounted(() =>
  motionMedia.removeEventListener("change", syncMotionPreference),
);

const configForm = ref<HTMLFormElement>();
// 历史报告使用自己的进度，避免沿用上一次实时任务的数据。
const progress = computed(() =>
  isScanning.value ? scanProgress.value : (selectedTask.value?.progress ?? 0),
);
const scanned = computed(() =>
  isScanning.value
    ? scannedHosts.value
    : (selectedTask.value?.scanned_hosts ?? 0),
);
const total = computed(() =>
  isScanning.value
    ? totalHosts.value
    : (selectedTask.value?.total_hosts ?? ipList.value.length),
);
const taskStatus = computed(() => {
  if (initializing.value) return t.value.loading;
  if (isCanceling.value) return t.value.cancelingScan;
  if (isScanning.value) return t.value.legendScanning;
  return taskStatusLabel(selectedTask.value?.status);
});

/** 实时概览和历史列表共用持久化状态的文案。 */
function taskStatusLabel(status?: string) {
  switch (status) {
    case "canceling":
      return t.value.cancelingScan;
    case "scanning":
      return t.value.legendScanning;
    case "completed":
      return t.value.completed;
    case "canceled":
      return t.value.stopped;
    case "failed":
      return t.value.failed;
    default:
      return t.value.waiting;
  }
}

/** 单主机无资产时仍展示本次结果，避免把无响应、停止和待扫描混为一谈。 */
const singleHostStatus = computed(() => {
  if (!singleHost.value) return "";
  if (isScanning.value || !selectedTask.value) return taskStatus.value;
  const state = ipStates[singleHost.value]?.status;
  if (state === "offline") return t.value.legendOffline;
  if (state === "unknown") return t.value.legendUnknown;
  return taskStatus.value;
});

type WorkspacePanel = "hosts" | "report";
const workspaceMedia = window.matchMedia(
  "(min-width: 1000px) and (min-height: 700px)",
);
const wideWorkspace = ref(workspaceMedia.matches);
const activePanel = ref<WorkspacePanel>("hosts");
const showBoth = ref(true);
const splitView = computed(() => wideWorkspace.value && showBoth.value);
const hostsVisible = computed(
  () => splitView.value || activePanel.value === "hosts",
);
const reportVisible = computed(
  () =>
    Boolean(singleHost.value) ||
    splitView.value ||
    activePanel.value === "report",
);

/** 缩小时保留最近操作的面板，放大后恢复原来的展开方式。 */
function syncWorkspaceSize(event: MediaQueryListEvent) {
  wideWorkspace.value = event.matches;
}
workspaceMedia.addEventListener("change", syncWorkspaceSize);
onUnmounted(() =>
  workspaceMedia.removeEventListener("change", syncWorkspaceSize),
);

/** 同时展开时可折叠任一面板，始终保留至少一个可见的内容区。 */
function toggleWorkspacePanel(panel: WorkspacePanel) {
  if (splitView.value) {
    activePanel.value = panel === "hosts" ? "report" : "hosts";
    showBoth.value = false;
  } else {
    if (wideWorkspace.value && activePanel.value !== panel)
      showBoth.value = true;
    activePanel.value = panel;
  }
}

const deleteTarget = ref<ScanTask | null>(null);
const deleting = ref("");

/** 固定确认时的报告，防止刷新后误删其他记录。 */
async function handleConfirmDelete() {
  const task = deleteTarget.value;
  if (
    !task ||
    deleting.value ||
    isRunningTask(task) ||
    currentTaskId.value === task.id
  )
    return;
  deleteTarget.value = null;
  deleting.value = task.id;
  try {
    await deleteTask(task.id);
  } catch {
    notifyError(t.value.deleteTaskFailed);
  } finally {
    deleting.value = "";
  }
}

/** 先挂载报告面板，再将键盘焦点移到对应的报告摘要。 */
async function highlightHost(ip: string) {
  const result = currentResults.value.find((item) => item.host === ip);
  if (!result) return;
  result.expanded = true;
  if (wideWorkspace.value && !reportVisible.value) showBoth.value = true;
  activePanel.value = "report";
  await nextTick();
  const summary = document
    .getElementById("host-" + ip)
    ?.querySelector<HTMLButtonElement>(".card-summary");
  summary?.focus({ preventScroll: true });
  summary?.scrollIntoView({ block: "start" });
}

function portCount(host: HostScanResult, status: PortScanDetail["status"]) {
  return host.parsedPorts?.filter((port) => port.status === status).length ?? 0;
}

function portStatusLabel(status: PortScanDetail["status"]) {
  return status === "open" ? t.value.portStatusOpen : t.value.portStatusClosed;
}

function portBannerText(port: PortScanDetail) {
  if (port.banner) return port.banner;
  return port.status === "open"
    ? t.value.establishedNoBanner
    : t.value.closedPortNoBanner;
}
</script>

<template>
  <div class="host-scanner" data-page="host-scanner">
    <div class="app-header" data-ui="toolbar">
      <div class="header-logo">
        <div class="header-mark" :class="{ 'is-active': isScanning }">
          <span class="header-icon" :class="{ animated: animateScan }"
            ><VeyIcon name="host-scanning" :size="28"
          /></span>
        </div>
        <div class="logo-title">
          <h1>{{ t.title }}</h1>
          <p>{{ t.subtitle }}</p>
        </div>
      </div>

      <div class="environment" data-slot="environment">
        <div class="env-badges" v-if="networkInfo">
          <VeyTag type="default">
            <span class="badge-label">{{ t.network }}</span>
            <span class="badge-val">{{ networkInfo.networkMode }}</span>
          </VeyTag>
          <VeyTag :type="networkInfo.capNetRaw ? 'success' : 'danger'">
            <span class="badge-label">ICMP</span>
            <span class="badge-val">{{
              networkInfo.capNetRaw ? t.available : t.limited
            }}</span>
          </VeyTag>
          <VeyTag type="primary">
            <span class="badge-label">{{ t.containerIp }}</span>
            <span class="badge-val">{{ networkInfo.containerIp }}</span>
          </VeyTag>
        </div>
        <div v-else-if="isFetchingEnv" class="env-loading">
          {{ t.fetchingEnv }}
        </div>
        <VeyButton
          v-else
          data-ui="retry-environment"
          size="small"
          @click="fetchNetworkEnv(true)"
          >{{ t.retryEnvironment }}</VeyButton
        >
      </div>
      <div class="scan-actions" data-slot="scan-actions">
        <VeyButton
          data-ui="scan-config"
          :disabled="initializing"
          @click="openConfig"
          >{{ t.scanConfig }}</VeyButton
        >
        <VeyButton
          v-if="isScanning"
          class="scan-action"
          data-ui="cancel-scan"
          type="danger"
          :disabled="isCanceling || !currentTaskId"
          @click="cancelScan"
        >
          {{ isCanceling ? t.cancelingScan : t.cancelScan }}
        </VeyButton>
        <VeyButton
          v-else
          class="scan-action"
          data-ui="start-scan"
          type="primary"
          :disabled="initializing || !!openingTask"
          @click="startScan"
          >{{ t.startScan }}</VeyButton
        >
      </div>
    </div>

    <div class="app-body" data-slot="content">
      <div class="body-left" data-ui="scan-control">
        <section class="panel stats-panel" data-ui="scan-overview">
          <div class="panel-header">
            <VeyIcon name="chart" :size="16" />
            <span>{{ t.scanOverview }}</span>
          </div>
          <div class="panel-body">
            <div class="config-summary" data-slot="config-summary">
              <strong>{{ isScanning ? t.scanConfig : t.nextScan }}</strong>
              <dl>
                <dt>{{ t.scanTarget }}</dt>
                <dd class="font-mono">{{ targetLabel }}</dd>
                <dt>{{ t.scanMode }}</dt>
                <dd>
                  {{ scanType === "tcp" ? t.tcpModeLabel : t.icmpModeLabel }}
                </dd>
                <template v-if="displayConcurrency !== undefined">
                  <dt>{{ t.concurrencyLimit }}</dt>
                  <dd>{{ displayConcurrency ?? "—" }}</dd>
                </template>
              </dl>
            </div>
            <div class="progress-bar-container" data-slot="scan-progress">
              <div class="progress-bar-header">
                <span role="status">{{ taskStatus }}</span>
                <span>{{ progress }}%</span>
              </div>
              <div v-if="selectedTask && !isScanning" class="report-target">
                {{ t.reportTarget(formatTarget(selectedTask.cidr)) }}
              </div>
              <div
                class="progress-bar-track"
                role="progressbar"
                :aria-label="t.scanOverview"
                :aria-valuenow="progress"
              >
                <div
                  class="progress-bar-fill"
                  :style="{ width: progress + '%' }"
                ></div>
              </div>
              <div class="progress-meta">
                <span>{{ t.progress(scanned, total) }}</span>
                <span>{{ t.remaining(Math.max(0, total - scanned)) }}</span>
              </div>
              <div
                v-if="isScanning && currentHost && currentHost !== 'finished'"
                class="progress-meta"
              >
                {{ t.currentIp(currentHost) }}
              </div>
            </div>

            <!-- 数据快照指标 -->
            <div class="stats-grid">
              <div class="stat-card">
                <span class="stat-label">{{ t.aliveHosts }}</span>
                <span class="stat-val text-success">{{
                  stats.totalAlive
                }}</span>
              </div>
              <div class="stat-card">
                <span class="stat-label">{{ t.openPorts }}</span>
                <span class="stat-val text-info">{{
                  stats.openPortCount
                }}</span>
              </div>
              <div class="stat-card">
                <span class="stat-label">{{
                  isScanning ? t.elapsedTime : t.totalTime
                }}</span>
                <span class="stat-val font-mono"
                  >{{ isScanning ? scanDuration : totalTime }}s</span
                >
              </div>
              <div class="stat-card">
                <span class="stat-label">{{ t.scannedHosts }}</span>
                <span class="stat-val">{{ scanned }}</span>
              </div>
            </div>

            <!-- 端口分布 -->
            <div
              class="ports-chart-container"
              v-if="stats.sortedPorts.length > 0"
            >
              <label>{{ t.popularPorts }}</label>
              <div class="port-bar-list">
                <div
                  v-for="item in stats.sortedPorts"
                  :key="item.port"
                  class="port-bar-item"
                >
                  <span class="port-num font-mono">PORT {{ item.port }}</span>
                  <div class="port-track">
                    <div
                      class="port-fill"
                      :style="{
                        width: (item.count / stats.totalAlive) * 100 + '%',
                      }"
                    ></div>
                  </div>
                  <span class="port-count font-mono">{{
                    t.hostsCount(item.count)
                  }}</span>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      <div class="body-right" data-ui="scan-workspace">
        <VeyTabs v-model="activeTab" :tabs="scanTabs" />

        <div
          class="tab-content"
          v-if="activeTab === 'realtime'"
          data-ui="realtime-panels"
        >
          <HostGridPanel
            v-if="!singleHost"
            :ip-list="ipList"
            :ip-states="ipStates"
            :results="currentResults"
            :interactive="isScanning || Boolean(selectedTask)"
            :collapsed="!hostsVisible"
            :split="splitView"
            :animated="animateScan"
            @focus-grid="activePanel = 'hosts'"
            @select="highlightHost"
            @toggle="toggleWorkspacePanel('hosts')"
          />

          <!-- 报告结果指纹列表 -->
          <section
            class="panel results-panel"
            data-ui="asset-report"
            :class="{ collapsed: !reportVisible }"
          >
            <component
              :is="singleHost ? 'div' : 'button'"
              :type="singleHost ? undefined : 'button'"
              class="panel-header"
              :class="{ 'panel-toggle': !singleHost }"
              data-slot="header"
              :aria-expanded="singleHost ? undefined : reportVisible"
              @click="!singleHost && toggleWorkspacePanel('report')"
            >
              <VeyIcon
                v-if="!singleHost"
                class="panel-chevron"
                name="chevron-down"
                :size="16"
              />
              <VeyIcon name="server" :size="16" />
              <span>{{ t.assetReport }}</span>
              <span class="panel-count">{{
                t.itemsCount(currentResults.length)
              }}</span>
            </component>
            <div
              v-show="reportVisible"
              class="panel-body report-scroll"
              :class="{ 'empty-state': !currentResults.length }"
              data-ui="report-list"
              @focusin="!singleHost && (activePanel = 'report')"
            >
              <div
                v-if="singleHost && !currentResults.length"
                class="single-host-state"
                role="status"
                data-ui="single-host-state"
              >
                <div
                  class="single-host-mark"
                  :class="{ 'is-scanning': animateScan }"
                  aria-hidden="true"
                >
                  <VeyIcon
                    :name="
                      ipStates[singleHost]?.status === 'offline'
                        ? 'host-unresponsive'
                        : 'server'
                    "
                    :size="32"
                  />
                </div>
                <strong class="font-mono">{{ singleHost }}</strong>
                <span>{{ singleHostStatus }}</span>
              </div>
              <VeyEmpty
                v-else-if="currentResults.length === 0"
                icon="network"
                :description="t.realtimeReportDesc"
              />

              <div class="results-list" v-else>
                <div
                  v-for="host in currentResults"
                  :key="host.host"
                  :id="'host-' + host.host"
                  class="host-card"
                  :class="{ expanded: host.expanded }"
                >
                  <button
                    type="button"
                    class="card-summary"
                    data-ui="report-summary"
                    :aria-expanded="!!host.expanded"
                    @click="host.expanded = !host.expanded"
                  >
                    <span class="summary-left">
                      <span class="icon-chevron"></span>
                      <span class="host-ip font-mono">{{ host.host }}</span>
                      <span
                        class="badge-ports"
                        v-if="portCount(host, 'open') > 0"
                      >
                        {{ t.openPortsCount(portCount(host, "open")) }}
                      </span>
                      <span
                        class="badge-ports closed"
                        v-if="portCount(host, 'closed') > 0"
                      >
                        {{ t.closedPortsCount(portCount(host, "closed")) }}
                      </span>
                    </span>
                    <span class="summary-right font-mono">
                      {{ host.detail }}
                    </span>
                  </button>

                  <!-- 展开显示详情 -->
                  <div class="card-detail" v-if="host.expanded">
                    <div class="detail-section">
                      <div class="section-title">{{ t.portDetailTitle }}</div>
                      <div
                        class="ports-table-wrapper"
                        v-if="host.parsedPorts && host.parsedPorts.length > 0"
                      >
                        <table class="ports-table">
                          <thead>
                            <tr>
                              <th>{{ t.thPort }}</th>
                              <th>{{ t.thStatus }}</th>
                              <th>{{ t.thBanner }}</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr v-for="p in host.parsedPorts" :key="p.port">
                              <td class="font-mono text-primary">
                                PORT {{ p.port }}
                              </td>
                              <td>
                                <span class="badge-status" :class="p.status">
                                  {{ portStatusLabel(p.status) }}
                                </span>
                              </td>
                              <td>
                                <code class="banner-code font-mono">{{
                                  portBannerText(p)
                                }}</code>
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                      <div class="no-ports-notice" v-else>
                        {{ t.hostIcmpOnlyNotice }}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>

        <!-- 历史报告 TAB -->
        <div class="tab-content" v-else>
          <section class="panel history-panel">
            <div class="panel-header">
              <VeyIcon name="log" :size="16" />
              <span>{{ t.historyReports }}</span>
              <VeyButton
                v-if="tasksList.length || !historyFailed"
                class="refresh-history"
                data-ui="refresh-history"
                size="small"
                :disabled="loadingHistory || !!deleting || !!openingTask"
                @click="fetchTasksList()"
                >{{ historyFailed ? t.retry : t.refresh }}</VeyButton
              >
            </div>
            <div
              class="panel-body report-scroll"
              data-ui="history-list"
              :aria-busy="loadingHistory"
              :class="{ 'empty-state': !tasksList.length }"
            >
              <span v-if="!tasksList.length && loadingHistory" role="status">{{
                t.loading
              }}</span>
              <VeyButton
                v-else-if="!tasksList.length && historyFailed"
                data-ui="retry-history"
                @click="fetchTasksList()"
                >{{ t.retry }}</VeyButton
              >
              <VeyEmpty
                v-else-if="!tasksList.length"
                icon="log"
                :description="t.historyReportDesc"
              />

              <div class="history-list" v-else>
                <div
                  v-for="task in tasksList"
                  :key="task.id"
                  class="history-item"
                >
                  <button
                    type="button"
                    class="history-left"
                    data-ui="open-history"
                    :disabled="
                      isScanning || !!openingTask || deleting === task.id
                    "
                    :aria-busy="openingTask === task.id"
                    @click="handleHistoryItemClick(task.id)"
                  >
                    <span class="history-cidr font-mono">{{
                      formatTarget(task.cidr)
                    }}</span>
                    <span class="history-meta">
                      <span>{{
                        t.scanMethod(
                          task.scan_type === "tcp"
                            ? t.tcpModeLabel
                            : t.icmpModeLabel,
                        )
                      }}</span>
                      <span v-if="task.scan_type === 'tcp'">{{
                        t.scanPorts(task.ports)
                      }}</span>
                      <span>{{
                        t.scanTime(new Date(task.created_at).toLocaleString())
                      }}</span>
                    </span>
                  </button>

                  <div class="history-right">
                    <span class="history-stat" data-slot="task-status">{{
                      currentTaskId === task.id
                        ? taskStatus
                        : taskStatusLabel(task.status)
                    }}</span>
                    <span class="history-stat">{{
                      t.foundAliveHosts(task.alive_hosts)
                    }}</span>
                    <VeyButton
                      data-ui="delete-history"
                      :loading="deleting === task.id"
                      :disabled="
                        !!deleting ||
                        !!openingTask ||
                        isRunningTask(task) ||
                        currentTaskId === task.id
                      "
                      type="danger"
                      size="small"
                      @click="deleteTarget = task"
                    >
                      {{ t.delete }}
                    </VeyButton>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
    <VeyDialog
      :visible="!!configDraft"
      data-ui="scan-config-dialog"
      :close-on-click-overlay="false"
      :title="t.scanConfig"
      width="520px"
      :close-label="t.close"
      @close="configDraft = null"
    >
      <form
        v-if="configDraft"
        ref="configForm"
        class="scan-config-form"
        @submit.prevent="saveConfig"
      >
        <VeyFormItem
          :label="t.scanTarget"
          for="scan-cidr"
          :hint="configDraft.readOnly || configError ? undefined : t.targetHint"
          hint-id="scan-target-hint"
          :error="configError"
          error-id="cidr-error"
        >
          <VeyInput
            id="scan-cidr"
            v-model="configDraft.cidr"
            :placeholder="t.cidrPlaceholder"
            :invalid="!!configError"
            :aria-describedby="
              configError
                ? 'cidr-error'
                : configDraft.readOnly
                  ? undefined
                  : 'scan-target-hint'
            "
            :disabled="configDraft.readOnly"
            @update:model-value="configError = ''"
          />
        </VeyFormItem>
        <div class="config-selects">
          <VeyFormItem :label="t.scanMode" for="scan-mode">
            <VeySelect
              id="scan-mode"
              v-model="configDraft.scanType"
              :options="scanTypeOptions"
              :aria-label="t.scanMode"
              :disabled="configDraft.readOnly"
            />
          </VeyFormItem>
          <VeyFormItem :label="t.scanAnimation" for="scan-animation">
            <VeySelect
              id="scan-animation"
              v-model="configDraft.animation"
              :options="animationOptions"
              :aria-label="t.scanAnimation"
              :disabled="configDraft.readOnly"
            />
          </VeyFormItem>
        </div>
        <VeyFormItem
          v-if="configDraft.scanType === 'tcp'"
          :label="t.portsLabel"
          for="scan-ports"
        >
          <VeyInput
            id="scan-ports"
            v-model="configDraft.ports"
            :placeholder="t.portsPlaceholder"
            :disabled="configDraft.readOnly"
          />
        </VeyFormItem>
        <div class="config-numbers">
          <VeyFormItem :label="t.timeoutSec" for="scan-timeout">
            <VeyInput
              id="scan-timeout"
              v-model="configDraft.timeout"
              type="number"
              step="0.1"
              min="0.1"
              max="5"
              :disabled="configDraft.readOnly"
            />
          </VeyFormItem>
          <VeyFormItem
            v-if="!singleTargetDraft"
            :label="t.concurrencyLimit"
            for="scan-concurrency"
          >
            <VeyInput
              id="scan-concurrency"
              placeholder="—"
              v-model="configDraft.maxConcurrency"
              type="number"
              min="1"
              max="256"
              :disabled="configDraft.readOnly"
            />
          </VeyFormItem>
        </div>
      </form>
      <template #footer>
        <VeyButton data-ui="dismiss-config" @click="configDraft = null">{{
          configDraft?.readOnly ? t.close : t.cancel
        }}</VeyButton>
        <VeyButton
          v-if="configDraft && !configDraft.readOnly"
          type="primary"
          data-ui="save-config"
          :disabled="
            !configDraft.timeout ||
            (!singleTargetDraft && !configDraft.maxConcurrency)
          "
          @click="configForm?.requestSubmit()"
          >{{ t.saveConfig }}</VeyButton
        >
      </template>
    </VeyDialog>

    <VeyToast :toasts="toasts" :close-label="t.close" @close="closeToast" />
    <!-- 删除确认弹窗 -->
    <VeyModal
      :visible="!!deleteTarget"
      :title="t.confirmDelete"
      :message="
        deleteTarget
          ? t.confirmDeleteMessage(
              formatTarget(deleteTarget.cidr),
              new Date(deleteTarget.created_at).toLocaleString(),
            )
          : ''
      "
      :confirm-text="t.confirmDelete"
      :cancel-text="t.cancel"
      type="danger"
      @confirm="handleConfirmDelete"
      @cancel="deleteTarget = null"
    />
  </div>
</template>

<style>
@import "@veydeck/tokens";
@import "@veydeck/vue/style.css";

/* CSS Reset and Global Integration */
html,
body,
#app {
  width: 100%;
  height: 100%;
  min-height: 0;
  margin: 0;
  overflow: hidden;
}

.host-scanner {
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background-color: var(--vdl-bg-canvas);
  color: var(--vdl-text-primary);
  font-family: var(--vdl-font-family);
  overflow: hidden;
  box-sizing: border-box;
}

.host-scanner * {
  box-sizing: border-box;
}

/* 顶部栏 */
.app-header {
  min-height: 60px;
  flex-shrink: 0;
  gap: var(--vdl-space-4);
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--vdl-space-2) var(--vdl-space-5);
  background-color: var(--vdl-bg-base);
  border-bottom: 1px solid var(--vdl-border-subtle);
}

.environment {
  margin-left: auto;
  min-width: 0;
}

.scan-actions {
  flex: none;
  display: flex;
  gap: var(--vdl-space-2);
}

.scan-action {
  min-width: 88px;
}

.header-logo {
  display: flex;
  align-items: center;
  gap: var(--vdl-space-3);
}

.header-mark {
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  border: 1px solid var(--vdl-border-brand);
  border-radius: var(--vdl-radius-md);
  background: var(--vdl-bg-active);
  color: var(--vdl-primary);
}

.header-mark.is-active {
  color: var(--vdl-info);
}

.header-icon {
  display: grid;
}

.header-icon.animated {
  animation: header-scan-pulse 1s ease-in-out infinite alternate;
}

@keyframes header-scan-pulse {
  from {
    opacity: 0.55;
    transform: scale(0.9);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

.logo-title h1 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}

.logo-title p {
  margin: 2px 0 0 0;
  font-size: 11px;
  color: var(--vdl-text-muted);
}

.env-badges {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: var(--vdl-space-2);
}

.env-badges .vl-tag {
  display: flex;
  align-items: center;
  gap: 4px;
}

.badge-label {
  font-weight: 600;
  opacity: 0.75;
}

.badge-val {
  font-weight: 700;
  font-family: var(--vdl-font-mono);
}

.env-loading {
  color: var(--vdl-text-muted);
  font-size: var(--vdl-font-caption);
}

.text-success {
  color: var(--vdl-success);
}
.text-danger {
  color: var(--vdl-danger);
}
.text-info {
  color: var(--vdl-info);
}

/* 主体区域 */
.app-body {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.body-left {
  width: 380px;
  min-width: 380px;
  min-height: 0;
  border-right: 1px solid var(--vdl-border-subtle);
  display: flex;
  flex-direction: column;
  gap: var(--vdl-space-4);
  padding: var(--vdl-space-4);
  overflow: hidden;
}

.body-right {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: var(--vdl-space-4);
  overflow: hidden;
  gap: var(--vdl-space-4);
}

/* 面板通用组件 */
.panel {
  background: var(--vdl-bg-panel);
  border: 1px solid var(--vdl-border-default);
  min-height: 0;
  border-radius: var(--vdl-radius-md);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.panel-header {
  min-height: 40px;
  display: flex;
  align-items: center;
  gap: var(--vdl-space-2);
  padding: var(--vdl-space-3) var(--vdl-space-4);
  border-bottom: 1px solid var(--vdl-border-subtle);
  font-weight: 700;
  font-size: 13px;
  color: var(--vdl-text-primary);
  background-color: var(--vdl-bg-muted);
}

.panel-toggle {
  width: 100%;
  border-top: 0;
  border-left: 0;
  border-right: 0;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.panel-toggle > :not(.panel-chevron):first-of-type {
  color: var(--vdl-primary);
}

.panel-chevron {
  color: var(--vdl-text-muted);
  transition: transform 0.18s ease;
}

.panel-toggle[aria-expanded="false"] .panel-chevron {
  transform: rotate(-90deg);
}

.panel-count {
  margin-left: auto;
  padding: 2px 6px;
  border-radius: var(--vdl-radius-sm);
  color: var(--vdl-text-muted);
  background: var(--vdl-bg-muted);
  font-family: var(--vdl-font-mono);
  font-size: var(--vdl-font-caption);
  font-weight: 500;
}

.panel-header > :not(.panel-chevron):first-of-type {
  color: var(--vdl-primary);
}

.panel-body {
  min-height: 0;
  padding: var(--vdl-space-4);
}

.stats-panel {
  flex: 1 1 0;
  min-height: 0;
}

.stats-panel .panel-body {
  flex: 1;
  overflow: auto;
  overscroll-behavior: contain;
}

/* 配置窗口与当前设置摘要 */
.scan-config-form .vl-input-wrapper,
.scan-config-form .vl-select {
  width: 100%;
  box-sizing: border-box;
}

.config-selects {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 140px;
  gap: var(--vdl-space-3);
}

.config-selects .vl-form-item {
  min-width: 0;
}

@media (max-width: 500px) {
  .config-selects {
    display: block;
  }
}

.config-numbers {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--vdl-space-3);
}

.config-numbers .vl-form-item:only-child {
  grid-column: 1 / -1;
}

.config-numbers .vl-form-item {
  min-width: 0;
  margin-bottom: 0;
}

.config-summary {
  font-size: var(--vdl-font-body-sm);
}

.config-summary dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--vdl-space-2) var(--vdl-space-3);
  margin: var(--vdl-space-3) 0 var(--vdl-space-4);
}

.config-summary dt {
  color: var(--vdl-text-muted);
}

.config-summary dd {
  margin: 0;
  text-align: right;
  overflow-wrap: anywhere;
}

.report-target {
  font-size: var(--vdl-font-caption);
  margin-bottom: var(--vdl-space-2);
  overflow-wrap: anywhere;
}

/* 进度条 */
.progress-bar-container {
  margin-bottom: var(--vdl-space-4);
  background: var(--vdl-bg-muted);
  padding: var(--vdl-space-3);
  border-radius: var(--vdl-radius-sm);
}

.progress-bar-header {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  margin-bottom: 6px;
  font-weight: 600;
}

.progress-bar-track {
  height: 6px;
  background: var(--vdl-border-default);
  border-radius: 99px;
  overflow: hidden;
}

.progress-bar-fill {
  height: 100%;
  background: var(--vdl-primary);
  border-radius: 99px;
  transition: width 0.2s ease;
}

.progress-meta {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--vdl-text-muted);
  margin-top: 6px;
}

/* 指标看板 */
.stats-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--vdl-space-3);
}

.stat-card {
  padding: var(--vdl-space-3);
  background-color: var(--vdl-bg-muted);
  border: 1px solid var(--vdl-border-subtle);
  border-radius: var(--vdl-radius-sm);
  display: flex;
  flex-direction: column;
}

.stat-label {
  font-size: 11px;
  color: var(--vdl-text-muted);
}

.stat-val {
  font-size: 22px;
  font-weight: 750;
  margin-top: 4px;
}

/* 热门端口占比 */
.ports-chart-container {
  margin-top: var(--vdl-space-4);
  border-top: 1px solid var(--vdl-border-subtle);
  padding-top: var(--vdl-space-4);
}

.ports-chart-container label {
  font-size: 11px;
  font-weight: 600;
  color: var(--vdl-text-secondary);
  display: block;
  margin-bottom: var(--vdl-space-3);
}

.port-bar-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.port-bar-item {
  display: flex;
  align-items: center;
  font-size: 11px;
}

.port-num {
  width: 70px;
  font-weight: 700;
}

.port-track {
  flex: 1;
  height: 8px;
  background: var(--vdl-bg-muted);
  border-radius: 4px;
  overflow: hidden;
  margin: 0 var(--vdl-space-3);
}

.port-fill {
  height: 100%;
  background: var(--vdl-accent);
  border-radius: 4px;
}

.port-count {
  width: 40px;
  text-align: right;
  color: var(--vdl-text-muted);
}

.tab-content {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: var(--vdl-space-4);
  overflow: hidden;
}

/* 报告结果列表 */
.results-panel {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.results-panel .panel-header {
  flex-shrink: 0;
}

.results-panel.collapsed {
  flex: 0 0 auto;
}

.report-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
}

/* Toast 挂载在 body，避开右上角的环境重试和历史刷新入口。 */
body:has([data-page="host-scanner"]) .vl-toast-container {
  top: auto;
  bottom: var(--vdl-space-4);
}

.empty-state {
  display: grid;
  place-items: center;
  color: var(--vdl-text-muted);
}

.single-host-state {
  display: grid;
  justify-items: center;
  gap: var(--vdl-space-2);
}
.single-host-state strong {
  color: var(--vdl-text-primary);
  font-size: 16px;
}
.single-host-mark {
  position: relative;
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border: 1px solid var(--vdl-border-default);
  border-radius: var(--vdl-radius-md);
  background: var(--vdl-bg-muted);
  margin-bottom: var(--vdl-space-2);
}
.single-host-mark.is-scanning {
  color: var(--vdl-primary);
}
.single-host-mark.is-scanning::after {
  content: "";
  position: absolute;
  inset: 8px 5px auto;
  height: 2px;
  background: currentColor;
  animation: single-host-sweep 1.1s ease-in-out infinite alternate;
}
@keyframes single-host-sweep {
  to {
    transform: translateY(36px);
  }
}
.refresh-history {
  margin-left: auto;
}
.history-left,
.card-summary {
  min-width: 0;
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  color: inherit;
  font: inherit;
  overflow-wrap: anywhere;
}
.history-left {
  flex: 1;
  padding: 0;
}
.history-left:disabled {
  cursor: default;
  color: var(--vdl-text-muted);
}
.history-left:focus-visible,
.card-summary:focus-visible,
.panel-toggle:focus-visible {
  outline: 2px solid var(--vdl-primary);
  outline-offset: -2px;
}

.results-list {
  display: flex;
  flex-direction: column;
  gap: var(--vdl-space-2);
}

.host-card {
  border: 1px solid var(--vdl-border-default);
  border-radius: var(--vdl-radius-sm);
  background-color: var(--vdl-bg-card);
  overflow: hidden;
}

.host-card:nth-child(odd) {
  background-color: var(--vdl-bg-card);
}

.host-card:nth-child(even) {
  background-color: var(--vdl-bg-muted);
}

.host-card.expanded {
  background-color: var(--vdl-bg-base);
}

.host-card:hover {
  border-color: var(--vdl-primary);
  background-color: var(--vdl-bg-active);
}

.card-summary {
  width: 100%;
  flex-wrap: wrap;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--vdl-space-4);
  padding: var(--vdl-space-3) var(--vdl-space-4);
  font-size: 13px;
}

.summary-left {
  flex-wrap: wrap;
  display: flex;
  align-items: center;
  gap: 12px;
}

.icon-chevron {
  width: 0;
  height: 0;
  border-left: 5px solid transparent;
  border-right: 5px solid transparent;
  border-top: 6px solid var(--vdl-text-muted);
  transition: transform 0.2s;
}

.host-card.expanded .icon-chevron {
  transform: rotate(180deg);
}

.host-ip {
  font-weight: 700;
}

.badge-ports {
  padding: 2px 6px;
  background-color: var(--vdl-success-soft);
  color: var(--vdl-success);
  border-radius: 99px;
  font-size: 10px;
  font-weight: 700;
}

.badge-ports.closed {
  background-color: var(--vdl-bg-muted);
  color: var(--vdl-text-secondary);
}

.summary-right {
  flex: 1 1 160px;
  min-width: 0;
  color: var(--vdl-text-muted);
  font-size: 11px;
  line-height: 1.5;
  text-align: right;
  white-space: normal;
  word-break: break-word;
}

.card-detail {
  border-top: 1px solid var(--vdl-border-subtle);
  background-color: var(--vdl-bg-card);
  padding: var(--vdl-space-4);
}

.section-title {
  font-size: 11px;
  font-weight: 700;
  color: var(--vdl-text-muted);
  margin-bottom: var(--vdl-space-3);
  text-transform: uppercase;
}

.ports-table-wrapper {
  overflow-x: auto;
}

.ports-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.ports-table th,
.ports-table td {
  padding: var(--vdl-space-2) var(--vdl-space-3);
  text-align: left;
  border-bottom: 1px solid var(--vdl-border-subtle);
}

.ports-table th {
  color: var(--vdl-text-muted);
  font-weight: 600;
  background-color: var(--vdl-bg-panel);
}

.badge-status {
  padding: 2px 6px;
  border-radius: var(--vdl-radius-xs);
  font-size: 10px;
  font-weight: 700;
}

.badge-status.open {
  background-color: var(--vdl-success-soft);
  color: var(--vdl-success);
}

.badge-status.closed {
  background-color: var(--vdl-bg-muted);
  color: var(--vdl-text-secondary);
}

.banner-code {
  background-color: var(--vdl-bg-muted);
  padding: 4px 8px;
  border-radius: var(--vdl-radius-xs);
  display: block;
  max-width: 100%;
  overflow-x: auto;
  font-size: 11px;
  border: 1px solid var(--vdl-border-subtle);
  white-space: pre-wrap;
  word-break: break-all;
}

.no-ports-notice {
  font-size: 12px;
  color: var(--vdl-text-muted);
}

/* 历史列表 */
.history-panel {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.history-list {
  display: flex;
  flex-direction: column;
  gap: var(--vdl-space-3);
}

.history-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--vdl-space-4);
  border: 1px solid var(--vdl-border-default);
  border-radius: var(--vdl-radius-md);
  background-color: var(--vdl-bg-card);
  gap: var(--vdl-space-3);
}

.history-item:hover,
.history-item:focus-within {
  border-color: var(--vdl-primary);
  background-color: var(--vdl-bg-active);
}

.history-cidr {
  font-size: 15px;
  font-weight: 700;
}

.history-meta {
  flex-wrap: wrap;
  display: flex;
  gap: 12px;
  font-size: 11px;
  color: var(--vdl-text-muted);
  margin-top: 4px;
}

.history-right {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: var(--vdl-space-4);
}

.history-stat {
  font-size: 12px;
  color: var(--vdl-text-secondary);
}

@media (max-width: 980px) {
  .app-header {
    gap: var(--vdl-space-2);
    padding-inline: var(--vdl-space-3);
  }

  .history-item {
    flex-wrap: wrap;
  }
  .history-left {
    flex-basis: 240px;
  }
  .history-right {
    margin-left: auto;
    gap: var(--vdl-space-2);
  }

  .body-right .vl-tabs-nav {
    gap: var(--vdl-space-2);
  }

  .body-right .vl-tabs-item {
    padding-inline: var(--vdl-space-2);
    white-space: normal;
    height: auto;
    min-height: 40px;
  }

  .logo-title p {
    display: none;
  }

  .body-left {
    width: 320px;
    min-width: 320px;
  }
}

@media (max-width: 760px) {
  .app-header {
    flex-wrap: wrap;
  }

  .environment:has(.env-badges),
  .environment:has(.env-loading) {
    display: none;
  }

  .body-left {
    width: 280px;
    min-width: 280px;
    padding: var(--vdl-space-3);
  }

  .body-right {
    padding: var(--vdl-space-3);
  }
}

@media (max-width: 620px) {
  .scan-actions {
    margin-left: auto;
  }

  .app-body {
    flex-direction: column;
    overflow-y: auto;
  }

  .body-left {
    width: 100%;
    flex: none;
    border-right: 0;
    padding-bottom: 0;
  }

  .stats-panel {
    flex: auto;
  }

  .body-right {
    flex: 1 0 440px;
  }
}

@media (max-height: 700px) {
  .panel-body {
    padding: var(--vdl-space-3);
  }

  .stat-card {
    padding: var(--vdl-space-2);
  }

  .stat-val {
    font-size: 18px;
  }
}

@media (max-height: 550px) {
  [data-ui="scan-config-dialog"] .vl-dialog-card {
    max-height: calc(100% - var(--vdl-space-4));
  }

  [data-ui="scan-config-dialog"]
    :is(.vl-dialog-header, .vl-dialog-footer, .vl-dialog-body) {
    padding-block: var(--vdl-space-2);
  }

  .scan-config-form .vl-form-item {
    gap: var(--vdl-space-1);
  }

  .scan-config-form > .vl-form-item,
  .config-selects .vl-form-item {
    margin-bottom: var(--vdl-space-2);
  }
}
</style>
