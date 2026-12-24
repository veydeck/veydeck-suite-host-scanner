// 使用 Vue 自定义渲染器挂载组合函数，所有 HTTP 和事件流都由测试提供。
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { createJiti } from "jiti";
import * as vue from "vue";
const load = createJiti(import.meta.url, {
  alias: { "@": path.resolve(import.meta.dirname, "../src") },
});
const axios = load("axios").default;
const { useHostScanner } = load("../src/composables/useHostScanner.ts");
const { normalizeTarget, formatTarget, targetHosts } = load(
  "../src/preferences/scanTarget.ts",
);
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** 返回一个只包含报告展示所需字段的任务快照。 */
function report(status, offline_hosts = ["192.0.2.4"]) {
  return {
    task: {
      id: "a",
      status,
      cidr: "192.0.2.0/29",
      scan_type: "icmp",
      total_hosts: 6,
      scanned_hosts: 2,
      progress: 33,
      created_at: new Date().toISOString(),
    },
    offline_hosts,
    results: [{ host: "192.0.2.1", ports: "[]", detail: "" }],
  };
}

/** 隔离网络、时间与组件生命周期，保留真实的 Vue 响应式行为。 */
async function mount(t, initial, saved = null) {
  const streams = [];
  const timers = new Set();
  const savedAdapter = axios.defaults.adapter;
  const controller = {
    streams,
    timers,
    detail: async () => initial,
    calls: 0,
    cancel: async () => ({ status: "canceling" }),
  };
  global.window = {
    location: new URL("https://example.test/"),
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout(fn, delay) {
      const timer = () => {
        timers.delete(timer);
        fn();
      };
      if (delay === 1200) timers.add(timer);
      return timer;
    },
    clearTimeout(fn) {
      timers.delete(fn);
    },
  };
  global.localStorage = {
    getItem: () => JSON.stringify(saved),
    setItem: (_, value) => {
      controller.saved = JSON.parse(value);
    },
  };
  global.EventSource = class {
    static OPEN = 1;
    readyState = 1;
    constructor() {
      streams.push(this);
    }
    close() {
      this.closed = true;
    }
    send(data) {
      this.onmessage({ data: JSON.stringify({ task_id: "a", ...data }) });
    }
  };
  axios.defaults.adapter = async ({ url, data: body }) => {
    let data;
    if (url === "api/runtime/network") data = { containerIp: "192.0.2.1" };
    else if (url === "api/tasks") data = [initial.task];
    else if (url === "api/scan") {
      controller.submitted = JSON.parse(body);
      data = { taskId: "a" };
    } else if (url === "api/tasks/a") {
      controller.calls++;
      data = await controller.detail();
    } else if (url === "api/tasks/a/cancel") data = await controller.cancel();
    else throw Error("测试不允许额外请求 " + url);
    return { data, status: 200 };
  };
  const renderer = vue.createRenderer({
    createComment: () => ({}),
    insert() {},
    remove() {},
    parentNode() {},
    nextSibling() {},
  });
  const app = renderer.createApp({
    setup() {
      controller.state = useHostScanner();
      return () => null;
    },
  });
  app.mount({});
  controller.unmount = () => {
    if (controller.mounted) {
      app.unmount();
      controller.mounted = false;
    }
  };
  controller.mounted = true;
  t.after(() => {
    controller.unmount();
    axios.defaults.adapter = savedAdapter;
    delete global.window;
    delete global.EventSource;
    delete global.localStorage;
  });
  await tick();
  assert.equal(controller.state.initializing.value, false);
  return controller;
}

test("停止中的任务恢复后，丢失结束事件也能确认终态", async (t) => {
  const c = await mount(t, report("canceling"));
  assert.equal(c.state.isCanceling.value, true);
  assert.equal(c.timers.size, 1);
  c.detail = async () => report("canceled");
  await [...c.timers][0]();
  await tick();
  assert.equal(c.state.isScanning.value, false);
  assert.equal(c.state.ipStates["192.0.2.2"].status, "unscanned");
  assert.equal(c.state.ipStates["192.0.2.4"].status, "offline");
  assert.equal(c.state.stats.value.totalAlive, 1);
  assert.equal(c.streams[0].closed, true);
});

test("断线、停止、结束事件共用一个查询，失败后重试并保留展开项", async (t) => {
  const c = await mount(t, report("scanning"));
  c.state.currentResults.value[0].expanded = true;
  let reject;
  c.detail = () =>
    new Promise((_, fail) => {
      reject = fail;
    });
  const stream = c.streams[0];
  stream.onerror();
  stream.onerror();
  await c.state.cancelScan();
  stream.send({ status: "canceled" });
  assert.equal(c.calls, 2);
  reject(Error("offline"));
  await tick();
  assert.equal(c.timers.size, 1);
  c.detail = async () => report("canceled");
  await [...c.timers][0]();
  await tick();
  assert.equal(c.calls, 3);
  assert.equal(c.state.currentResults.value[0].expanded, true);
  assert.equal(c.state.isCanceling.value, false);
  stream.send({ status: "scanning", progress: 99 });
  assert.equal(c.state.selectedTask.value.status, "canceled");
  assert.notEqual(c.state.scanProgress.value, 99);
});

test("旧中断报告不把未知地址标成未扫描或无响应", async (t) => {
  const c = await mount(t, report("failed", []));
  c.state.activeTab.value = "history";
  await c.state.handleHistoryItemClick("a");
  assert.equal(c.state.ipStates["192.0.2.2"].status, "unknown");
  assert.equal(c.state.ipStates["192.0.2.1"].status, "alive-no-port");
});

test("窗口关闭后迟到的查询不能恢复轮询或覆盖报告", async (t) => {
  const c = await mount(t, report("scanning"));
  let resolve;
  c.detail = () =>
    new Promise((done) => {
      resolve = done;
    });
  c.streams[0].onerror();
  await tick();
  c.unmount();
  resolve(report("canceled"));
  await tick();
  assert.equal(c.timers.size, 0);
  assert.equal(c.state.selectedTask.value.status, "scanning");
  assert.equal(c.streams[0].closed, true);
});

test("停止请求的失败响应晚于终态时，不再报错或启动轮询", async (t) => {
  const c = await mount(t, report("scanning"));
  let reject;
  c.cancel = () =>
    new Promise((_, fail) => {
      reject = fail;
    });
  const stopping = c.state.cancelScan();
  await tick();
  c.detail = async () => report("canceled");
  c.streams[0].send({ status: "canceled" });
  await tick();
  reject(Error("连接中断"));
  await stopping;
  assert.equal(c.state.selectedTask.value.status, "canceled");
  assert.equal(c.state.toasts.value.length, 0);
  assert.equal(c.timers.size, 0);
  assert.equal(c.state.isScanning.value, false);
});

test("事件流恢复后停止断线轮询，停止确认期间继续轮询", async (t) => {
  const c = await mount(t, report("scanning"));
  const stream = c.streams[0];
  stream.send({ task_id: "other", status: "completed" });
  assert.equal(c.calls, 1);
  stream.readyState = 0;
  stream.onerror();
  await tick();
  assert.equal(c.timers.size, 1);
  stream.readyState = 1;
  stream.onopen();
  assert.equal(c.timers.size, 0);
  await c.state.cancelScan();
  stream.onopen();
  assert.equal(c.timers.size, 1);
});

test("断线时同步较新的报告，迟到的快照不覆盖实时状态", async (t) => {
  const c = await mount(t, report("scanning"));
  const stream = c.streams[0];
  stream.send({
    status: "scanning",
    progress: 33,
    scanned_hosts: 2,
    total_hosts: 6,
    current_host: "192.0.2.5",
    host_status: "scanning",
  });
  const next = report("scanning", ["192.0.2.4", "192.0.2.2"]);
  Object.assign(next.task, { scanned_hosts: 3, progress: 50 });
  c.detail = async () => next;
  stream.readyState = 0;
  stream.onerror();
  await tick();
  assert.equal(c.state.scanProgress.value, 50);
  assert.equal(c.state.ipStates["192.0.2.5"].status, "scanning");
  assert.equal(c.state.ipStates["192.0.2.2"].status, "offline");
  c.detail = async () => report("scanning");
  await [...c.timers][0]();
  await tick();
  assert.equal(c.state.scanProgress.value, 50);
  assert.equal(c.state.ipStates["192.0.2.2"].status, "offline");
});

test("单 IP 和 /32 指向同一台主机，网段边界与输入校验保持一致", () => {
  for (const ip of ["192.0.2.0", "192.0.2.73", "192.0.2.255"]) {
    assert.equal(normalizeTarget("  " + ip + " "), ip + "/32");
    assert.equal(formatTarget(ip + "/32"), ip);
    assert.deepEqual(targetHosts(ip), [ip]);
    assert.deepEqual(targetHosts(ip + "/32"), [ip]);
  }
  assert.deepEqual(targetHosts("192.0.2.3/31"), ["192.0.2.2", "192.0.2.3"]);
  assert.equal(targetHosts("192.0.2.0/24").length, 254);
  for (const input of [
    "",
    "192.0.2",
    "192.0.2.01",
    "192.0.2.256",
    "192.0.2.1/",
    "192.0.2.1/23",
    "192.0.2.1/33",
    "192.0.2.1/32/32",
    "::1",
  ]) {
    assert.equal(normalizeTarget(input), null);
    assert.deepEqual(targetHosts(input), []);
  }
});

test("保存单 IP 时保留网段并发上限，启动沿用 /32 的请求格式", async (t) => {
  const c = await mount(t, report("completed"));
  const s = c.state;
  s.openConfig();
  s.configDraft.value.maxConcurrency = 17;
  s.saveConfig();
  s.openConfig();
  s.configDraft.value.maxConcurrency = null;
  s.configDraft.value.cidr = " 192.0.2.99 ";
  assert.equal(s.singleTargetDraft.value, true);
  s.saveConfig();
  assert.equal(c.saved.cidr, "192.0.2.99/32");
  assert.equal(c.saved.maxConcurrency, 17);
  assert.equal(s.displayConcurrency.value, undefined);
  assert.equal(s.singleHost.value, "192.0.2.99");
  s.openConfig();
  assert.equal(s.configDraft.value.cidr, "192.0.2.99");
  s.configDraft.value.cidr = "192.0.2.0/29";
  assert.equal(s.singleTargetDraft.value, false);
  assert.equal(s.configDraft.value.maxConcurrency, 17);
  s.configDraft.value = null;
  await s.startScan();
  assert.equal(c.submitted.cidr, "192.0.2.99/32");
  assert.equal(s.totalHosts.value, 1);
});

test("恢复单主机配置后，打开网段历史报告使用报告自身的布局", async (t) => {
  const c = await mount(t, report("completed"), {
    cidr: "192.0.2.9/32",
    maxConcurrency: 19,
    timeout: 1,
    scanType: "icmp",
    ports: "",
    animation: "off",
  });
  const s = c.state;
  assert.equal(s.singleHost.value, "192.0.2.9");
  assert.equal(s.animation.value, "off");
  s.activeTab.value = "history";
  await s.handleHistoryItemClick("a");
  assert.equal(s.singleHost.value, undefined);
  assert.equal(s.ipList.value.length, 6);
  assert.equal(s.targetLabel.value, "192.0.2.9");
});

test("单主机历史报告默认展开，编辑下次扫描配置不会改变当前报告", async (t) => {
  const snapshot = report("completed", []);
  Object.assign(snapshot.task, {
    cidr: "192.0.2.1/32",
    total_hosts: 1,
    scanned_hosts: 1,
    progress: 100,
  });
  const { state: s } = await mount(t, snapshot);
  s.activeTab.value = "history";
  await s.handleHistoryItemClick("a");
  assert.equal(s.singleHost.value, "192.0.2.1");
  assert.equal(s.currentResults.value[0].expanded, true);
  s.openConfig();
  s.configDraft.value.cidr = "192.0.2.0/30";
  s.saveConfig();
  assert.equal(s.targetLabel.value, "192.0.2.0/30");
  assert.equal(s.singleHost.value, "192.0.2.1");
});
