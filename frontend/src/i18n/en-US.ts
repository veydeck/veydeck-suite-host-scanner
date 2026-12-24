import type { zhCN } from "./zh-CN";

export const enUS: typeof zhCN = {
  retry: "Retry",
  refresh: "Refresh",
  loading: "Loading…",
  close: "Close",
  errorTitle: "Operation failed",
  retryEnvironment: "Retry environment",
  deleteTaskFailed: "Delete task failed",
  hostIcmpOnlyNotice:
    "This host currently only responded to ICMP Ping discovery; no TCP service banners were found.",
  title: "Host Scanner",
  subtitle: "Network asset discovery, port probing & service banner grabbing",
  network: "Network",
  available: "Available",
  limited: "Limited",
  containerIp: "Container IP",
  fetchingEnv: "Reading container network environment...",
  scanConfig: "Scan Configuration",
  scanTarget: "Scan target",
  cidrPlaceholder: "IPv4 address or CIDR subnet",
  targetHint:
    "Enter one IPv4 address (e.g. 192.168.1.100) or a subnet (e.g. 192.168.1.0/24).",
  scanAnimation: "Scan animation",
  animationOn: "On",
  animationSystem: "System",
  animationOff: "Off",
  scanMode: "Scan Mode",
  timeoutSec: "Timeout (seconds)",
  portsLabel: "Probed TCP Ports (comma-separated)",
  portsPlaceholder: "e.g., 22,80,443,3389,8080",
  concurrencyLimit: "Max Concurrency",
  startScan: "Start",
  cancelScan: "Stop",
  cancelingScan: "Stopping…",
  configReadFailed: "Could not load saved scan settings. Using defaults.",
  configWriteFailed:
    "Settings applied to this window but could not be saved in the browser.",
  saveConfig: "Save settings",
  nextScan: "Next scan",
  waiting: "Ready",
  completed: "Completed",
  stopped: "Stopped",
  failed: "Scan failed",
  scannedHosts: "Hosts scanned",
  reportTarget: (cidr: string) => `Report target: ${cidr}`,
  remaining: (count: number) => `Remaining: ${count}`,
  scanOverview: "Scan Overview",
  progress: (scanned: number | string, total: number | string) =>
    `Scanned: ${scanned} / ${total}`,
  currentIp: (ip: string) => `Current IP: ${ip}`,
  aliveHosts: "Alive Hosts",
  openPorts: "Open Ports",
  elapsedTime: "Elapsed Time",
  totalTime: "Total Time",
  popularPorts: "Top Open Ports Distribution",
  hostsCount: (count: number) => `${count} Host${count === 1 ? "" : "s"}`,
  assetReport: "Asset Discovery Report",
  itemsCount: (count: number) => `${count} Item${count === 1 ? "" : "s"}`,
  realtimeReportDesc:
    "Start a scan to see live hosts and service banners here.",
  openPortsCount: (count: number) =>
    `${count} port${count === 1 ? "" : "s"} open`,
  closedPortsCount: (count: number) =>
    `${count} port${count === 1 ? "" : "s"} closed`,
  portDetailTitle: "TCP Port Probe Details",
  thPort: "Port",
  thStatus: "Status",
  thBanner: "Service Banner / Detail",
  portStatusOpen: "OPEN",
  portStatusClosed: "CLOSED",
  establishedNoBanner: "Connection established (No active banner pushed)",
  closedPortNoBanner:
    "Port closed (TCP RST received; the target path responded)",
  historyReports: "Historical Scan Reports",
  historyReportsCount: (count: number) => `Historical Scan Reports (${count})`,
  historyReportDesc:
    "After scan completes, task records and asset reports will be saved here.",
  scanMethod: (method: string) => `Method: ${method}`,
  scanPorts: (ports: string) => `Ports: ${ports}`,
  scanTime: (time: string) => `Scan Time: ${time}`,
  foundAliveHosts: (count: number | string) =>
    `Found ${count} alive host${count === 1 ? "" : "s"}`,
  delete: "Delete",
  confirmDelete: "Confirm Delete",
  confirmDeleteMessage: (name: string, time: string) =>
    "Delete the task and report for " +
    name +
    " (" +
    time +
    ")? This cannot be undone.",
  cancel: "Cancel",

  // HostGridPanel.vue
  legendUnscanned: "Not scanned",
  legendUnknown: "Unknown",
  reportRemoved: "The current task report was deleted.",
  legendIdle: "Idle",
  legendScanning: "Scanning",
  legendAliveNoPort: "Alive",
  legendAliveWithPort: "Ports Open",
  legendOffline: "No Response",
  unresponsive: "Unresponsive or currently unreachable",
  segmentHostStatus: "Network Host Status",
  legendTitle: "Host Status Legend",
  portListHover: (ports: string) => `Ports: ${ports}`,

  // useHostScanner.ts
  tcpModeLabel: "TCP Port Scan & Service Identification",
  icmpModeLabel: "ICMP Ping Active Host Discovery",
  tabRealtime: "Real-time Scan & Host Status",
  fetchEnvFailed: "Failed to read network environment",
  fetchTasksFailed: "Failed to fetch task list",
  fetchTaskDetailFailed: "Failed to pull task details",
  parseSseError: "Failed to parse SSE data:",
  invalidCidrError:
    "Enter an IPv4 address or a subnet with a /24 to /32 prefix.",
  startScanFailed: "Failed to start scan task",
  cancelScanFailed: "Failed to cancel scan task",
};
