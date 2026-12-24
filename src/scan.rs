//! 管理任务停止、结果提交和进度通知，确保释放活动作业后再确认终态。
use crate::db::{self, HostScanResult};
use ipnet::Ipv4Net;
use serde::Serialize;
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{Semaphore, broadcast, watch};
use tokio::task::JoinSet;

#[derive(Debug, Clone, Serialize)]
pub struct ScanProgressUpdate {
    pub task_id: String,
    pub progress: i32,
    pub scanned_hosts: i32,
    pub total_hosts: i32,
    pub current_host: String,
    pub status: String,
    pub host_status: Option<String>,
    pub open_ports: Vec<u16>,
    pub host_result: Option<ScanHostResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PortScanDetail {
    pub port: u16,
    pub status: String, // "open", "closed"
    pub banner: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScanHostResult {
    pub host: String,
    pub status: String,
    pub ports: Vec<PortScanDetail>,
    pub detail: String,
}

struct ProgressChannel {
    sender: broadcast::Sender<ScanProgressUpdate>,
    history: Vec<ScanProgressUpdate>,
}

// 全局任务进度广播信道与短期事件历史。
type BroadcastMap = Mutex<HashMap<String, ProgressChannel>>;
static PROGRESS_CHANNELS: OnceLock<BroadcastMap> = OnceLock::new();
const DB_PROGRESS_FLUSH_INTERVAL: usize = 8;

/// 单个套件实例只接收一个活动任务，关停后不再接收新任务。
#[derive(Default)]
struct Registry {
    closing: bool,
    active: Option<(String, watch::Sender<Stop>)>,
}
static REGISTRY: Mutex<Registry> = Mutex::new(Registry {
    closing: false,
    active: None,
});

/// 服务退出与用户主动停止必须分别记录。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Stop {
    Running,
    Cancel,
    Shutdown,
}

/// 自创建前持有至后台任务写完终态，错误返回时自动释放名额。
pub struct TaskGuard {
    stop: watch::Receiver<Stop>,
}

impl Drop for TaskGuard {
    fn drop(&mut self) {
        REGISTRY.lock().unwrap().active = None;
    }
}

/// 先注册取消通道，再让任务对外可见。
pub fn reserve(id: &str) -> Option<TaskGuard> {
    let mut registry = REGISTRY.lock().unwrap();
    if registry.closing || registry.active.is_some() {
        return None;
    }
    let (sender, stop) = watch::channel(Stop::Running);
    registry.active = Some((id.to_owned(), sender));
    Some(TaskGuard { stop })
}

/// 通知后台终止并等待资源回收和事务提交，超时后由下次启动恢复。
pub async fn request_shutdown() {
    let sender = {
        let mut registry = REGISTRY.lock().unwrap();
        registry.closing = true;
        registry.active.as_ref().map(|(_, sender)| sender.clone())
    };
    if let Some(sender) = sender {
        sender.send_if_modified(|reason| {
            if *reason != Stop::Running {
                return false;
            }
            *reason = Stop::Shutdown;
            true
        });
        if tokio::time::timeout(Duration::from_secs(6), sender.closed())
            .await
            .is_err()
        {
            tracing::error!("等待任务终止超时");
        }
    }
    get_progress_channels().lock().unwrap().clear();
}

/// 只通知当前任务，不允许迟到的请求影响下一个任务。
pub fn cancel_task(task_id: &str) -> bool {
    let registry = REGISTRY.lock().unwrap();
    let Some((id, sender)) = &registry.active else {
        return false;
    };
    if id != task_id {
        return false;
    }
    sender.send_if_modified(|reason| {
        if *reason != Stop::Running {
            return false;
        }
        *reason = Stop::Cancel;
        true
    });
    true
}

fn get_progress_channels() -> &'static BroadcastMap {
    PROGRESS_CHANNELS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn subscribe_progress(
    task_id: &str,
) -> Option<(
    Vec<ScanProgressUpdate>,
    broadcast::Receiver<ScanProgressUpdate>,
)> {
    let map = get_progress_channels().lock().unwrap();
    map.get(task_id)
        .map(|channel| (channel.history.clone(), channel.sender.subscribe()))
}

fn register_progress_channel(task_id: &str) {
    let mut map = get_progress_channels().lock().unwrap();
    let (tx, _) = broadcast::channel(100);
    map.insert(
        task_id.to_string(),
        ProgressChannel {
            sender: tx,
            history: Vec::new(),
        },
    );
}

fn remove_progress_channel(task_id: &str) {
    let mut map = get_progress_channels().lock().unwrap();
    map.remove(task_id);
}

fn publish_progress(task_id: &str, update: ScanProgressUpdate) {
    let mut map = get_progress_channels().lock().unwrap();
    let Some(channel) = map.get_mut(task_id) else {
        return;
    };
    channel.history.push(update.clone());
    if channel.history.len() > 1024 {
        channel.history.remove(0);
    }
    let _ = channel.sender.send(update);
}

/// 即使任务所有者正在等待数据库，也让在途工作独立响应停止信号。
async fn until_stopped<T>(
    mut stop: watch::Receiver<Stop>,
    work: impl Future<Output = T>,
) -> Option<T> {
    if *stop.borrow() != Stop::Running {
        return None;
    }
    tokio::select! {
        biased;
        _ = stop.changed() => None,
        value = work => Some(value),
    }
}

/// 已校验的请求及其持久化上下文。
pub struct BackgroundScan {
    pub task_id: String,
    pub cidr: String,
    pub net: Ipv4Net,
    pub scan_type: String,
    pub ports: String,
    pub timeout_secs: f64,
    pub max_concurrency: usize,
    pub pool: SqlitePool,
    pub operation_context_id: Option<String>,
}

/// 任务退出前撤销未完成的子任务，只提交已确认返回的结果。
pub fn start_background_scan(request: BackgroundScan, mut guard: TaskGuard) {
    let BackgroundScan {
        task_id,
        cidr,
        net,
        scan_type,
        ports: ports_str,
        timeout_secs,
        max_concurrency,
        pool,
        operation_context_id,
    } = request;
    register_progress_channel(&task_id);
    tokio::spawn(async move {
        let hosts: Vec<Ipv4Addr> = net.hosts().collect();
        let total_hosts = hosts.len();

        // 解析端口列表
        let ports: Vec<u16> = ports_str
            .split(',')
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .filter_map(|s| s.parse::<u16>().ok())
            .collect();

        // 使用信号量限制最大并发率
        let semaphore = Arc::new(Semaphore::new(max_concurrency));
        let scan_type = Arc::new(scan_type);
        let ports = Arc::new(ports);

        let mut scanned_count = 0;
        let mut failed = false;
        let mut pending_results: Vec<HostScanResult> = Vec::new();
        let mut hosts = hosts.into_iter();
        let mut running = JoinSet::new();

        loop {
            while running.len() < max_concurrency && *guard.stop.borrow() == Stop::Running {
                let Some(host) = hosts.next() else {
                    break;
                };
                let sem = semaphore.clone();
                let host_str = host.to_string();
                let task_id = task_id.clone();
                let scan_type = scan_type.clone();
                let ports = ports.clone();

                publish_progress(
                    &task_id,
                    ScanProgressUpdate {
                        task_id: task_id.clone(),
                        progress: ((scanned_count as f32 / total_hosts as f32) * 100.0) as i32,
                        scanned_hosts: scanned_count,
                        total_hosts: total_hosts as i32,
                        current_host: host_str.clone(),
                        status: "scanning".to_string(),
                        host_status: Some("scanning".to_string()),
                        open_ports: Vec::new(),
                        host_result: None,
                    },
                );

                let stop = guard.stop.clone();
                running.spawn(async move {
                    let _permit = sem.acquire().await.ok()?;
                    let result = until_stopped(
                        stop,
                        scan_single_host(&host_str, &scan_type, &ports, timeout_secs),
                    )
                    .await?;
                    Some((host_str, result))
                });
            }

            if running.is_empty() {
                break;
            }

            let joined = tokio::select! {
                biased;
                _ = guard.stop.changed() => break,
                joined = running.join_next() => joined,
            };
            let Some(Ok(Some((host_str, result)))) = joined else {
                failed = *guard.stop.borrow() == Stop::Running;
                break;
            };
            let (host_status, open_ports) = match &result {
                Some(result) => {
                    let open_ports = result
                        .ports
                        .iter()
                        .filter(|port| port.status == "open")
                        .map(|port| port.port)
                        .collect::<Vec<_>>();
                    let host_status = if open_ports.is_empty() {
                        "alive-no-port"
                    } else {
                        "alive-with-port"
                    };
                    (host_status.to_string(), open_ports)
                }
                None => ("offline".to_string(), Vec::new()),
            };

            let host_result = result.clone();
            if let Some(r) = result {
                pending_results.push(HostScanResult {
                    id: 0,
                    task_id: task_id.clone(),
                    host: r.host.clone(),
                    status: r.status.clone(),
                    ports: serde_json::to_string(&r.ports).unwrap_or_default(),
                    detail: r.detail.clone(),
                });
            } else {
                // 仅记录已经返回的无响应地址，未执行或被中断的地址不产生结果。
                pending_results.push(HostScanResult {
                    id: 0,
                    task_id: task_id.clone(),
                    host: host_str.clone(),
                    status: "offline".into(),
                    ports: "[]".into(),
                    detail: String::new(),
                });
            }

            scanned_count += 1;
            let progress = scanned_count * 100 / total_hosts as i32;
            if pending_results.len() >= DB_PROGRESS_FLUSH_INTERVAL
                && scanned_count < total_hosts as i32
            {
                match db::checkpoint(&pool, &task_id, scanned_count, "scanning", &pending_results)
                    .await
                {
                    Ok(status) => {
                        pending_results.clear();
                        if status == "canceling" {
                            break;
                        }
                    }
                    Err(error) => {
                        tracing::error!(%error, %task_id, "进度写入失败，停止任务");
                        failed = true;
                        break;
                    }
                }
            }

            publish_progress(
                &task_id,
                ScanProgressUpdate {
                    task_id: task_id.clone(),
                    progress,
                    scanned_hosts: scanned_count,
                    total_hosts: total_hosts as i32,
                    current_host: host_str,
                    status: "scanning".to_string(),
                    host_status: Some(host_status),
                    open_ports,
                    host_result,
                },
            );
        }

        running.shutdown().await;
        let total = total_hosts as i32;
        let intended = terminal_status(*guard.stop.borrow(), failed, scanned_count, total);
        let (final_status, final_scanned_hosts) = match db::checkpoint(
            &pool,
            &task_id,
            scanned_count,
            intended,
            &pending_results,
        )
        .await
        {
            Ok(status) => (status, scanned_count),
            Err(error) => {
                tracing::error!(%error, %task_id, "终态事务失败，保留已提交进度");
                // 数据库暂时不可写时仅重试失败标记，禁止继续执行或广播虚假的成功。
                loop {
                    match db::fail_active(&pool, &task_id).await {
                        Ok(Some(count)) => break ("failed".to_owned(), count),
                        Ok(None) => {
                            remove_progress_channel(&task_id);
                            return;
                        }
                        Err(error) => {
                            tracing::error!(%error, %task_id, "无法保存失败状态，将重试");
                            tokio::time::sleep(Duration::from_secs(2)).await;
                        }
                    }
                }
            }
        };
        let final_progress = final_scanned_hosts * 100 / total;
        // 发送最后一条进度广播
        publish_progress(
            &task_id,
            ScanProgressUpdate {
                task_id: task_id.clone(),
                progress: final_progress,
                scanned_hosts: final_scanned_hosts,
                total_hosts: total,
                current_host: "finished".to_string(),
                status: final_status.to_string(),
                host_status: None,
                open_ports: Vec::new(),
                host_result: None,
            },
        );

        drop(guard);
        // 终态请求直接读取数据库，关闭已有订阅。
        remove_progress_channel(&task_id);
        emit_terminal_audit(
            &task_id,
            &cidr,
            &final_status,
            final_scanned_hosts,
            operation_context_id.as_deref(),
        )
        .await;
    });
}

async fn emit_terminal_audit(
    task_id: &str,
    cidr: &str,
    status: &str,
    scanned_hosts: i32,
    operation_context_id: Option<&str>,
) {
    let (code, zh_cn, en_us, outcome, impact) = match status {
        "completed" => (
            "scan_succeeded",
            "扫描完成",
            "Scan completed",
            veydeck_suite_runtime::OperationOutcome::Success,
            veydeck_suite_runtime::OperationImpact::Info,
        ),
        "canceled" => (
            "scan_canceled",
            "取消扫描",
            "Cancel scan",
            veydeck_suite_runtime::OperationOutcome::Canceled,
            veydeck_suite_runtime::OperationImpact::Info,
        ),
        _ => (
            "scan_failed",
            "扫描失败",
            "Scan failed",
            veydeck_suite_runtime::OperationOutcome::Failure,
            veydeck_suite_runtime::OperationImpact::Error,
        ),
    };
    crate::audit::emit(
        crate::audit::bind_context(
            veydeck_suite_runtime::OperationEvent::builder(code, zh_cn, en_us, outcome, impact),
            operation_context_id,
        )
        .target(veydeck_suite_runtime::OperationTarget {
            kind: "scan_task".to_string(),
            id: task_id.to_string(),
            display_name: Some(cidr.to_string()),
            ownership: None,
        })
        .task_id(task_id)
        .parameter(
            "scannedHosts",
            veydeck_suite_runtime::ParameterValue::Number(f64::from(scanned_hosts)),
        )
        .build()
        .expect("static scan audit event must be valid"),
    )
    .await;
}

/// 中断或子任务异常不能伪装成完成，用户停止保留实际计数。
fn terminal_status(stop: Stop, failed: bool, count: i32, total: i32) -> &'static str {
    match stop {
        Stop::Shutdown => "failed",
        _ if failed => "failed",
        Stop::Cancel => "canceled",
        Stop::Running if count == total => "completed",
        Stop::Running => "failed",
    }
}

async fn scan_single_host(
    host: &str,
    scan_type: &str,
    ports: &[u16],
    timeout_secs: f64,
) -> Option<ScanHostResult> {
    let timeout_dur = Duration::from_secs_f64(timeout_secs);

    if scan_type == "icmp" {
        let (status, detail) = ping_host(host, timeout_secs).await;
        if status == "alive" {
            Some(ScanHostResult {
                host: host.to_string(),
                status,
                ports: Vec::new(),
                detail,
            })
        } else {
            None // ICMP 未响应的直接过滤不入库，符合精简资产发现
        }
    } else {
        // TCP 端口扫描及指纹获取
        let mut port_results = Vec::new();

        for &port in ports {
            let addr_str = format!("{}:{}", host, port);
            let socket_addr: Result<SocketAddr, _> = addr_str.parse();

            if let Ok(addr) = socket_addr {
                match tokio::time::timeout(timeout_dur, TcpStream::connect(addr)).await {
                    Ok(Ok(mut _stream)) => {
                        // 连接成功，尝试获取 Banner 指纹
                        let banner = grab_banner_with_timeout(host, port, timeout_dur).await;
                        port_results.push(PortScanDetail {
                            port,
                            status: "open".to_string(),
                            banner,
                        });
                    }
                    Ok(Err(e)) => {
                        if e.kind() == std::io::ErrorKind::ConnectionRefused {
                            // TCP RST 表示端口关闭，同时说明目标路径有响应。
                            port_results.push(PortScanDetail {
                                port,
                                status: "closed".to_string(),
                                banner: None,
                            });
                        }
                    }
                    Err(_) => {} // 超时
                }
            }
        }

        tcp_host_result(host, port_results)
    }
}

/// 根据开放和关闭端口组装 TCP 存活主机结果。
fn tcp_host_result(host: &str, port_results: Vec<PortScanDetail>) -> Option<ScanHostResult> {
    let open_count = port_results
        .iter()
        .filter(|port| port.status == "open")
        .count();
    let closed_count = port_results
        .iter()
        .filter(|port| port.status == "closed")
        .count();
    if open_count == 0 && closed_count == 0 {
        return None;
    }

    let open_port_label = if open_count == 1 { "port" } else { "ports" };
    let closed_port_label = if closed_count == 1 { "port" } else { "ports" };
    let detail = match (open_count, closed_count) {
        (open_count, 0) => format!("Found {open_count} open TCP {open_port_label}"),
        (0, closed_count) => format!(
            "Found {closed_count} closed TCP {closed_port_label} (RST received; the target path responded)"
        ),
        (open_count, closed_count) => format!(
            "Found {open_count} open TCP {open_port_label}; {closed_count} closed TCP {closed_port_label}"
        ),
    };
    Some(ScanHostResult {
        host: host.to_string(),
        status: "alive".to_string(),
        ports: port_results,
        detail,
    })
}

// 异步并发 Ping 逻辑（调用系统进程）
async fn ping_host(host: &str, timeout_secs: f64) -> (String, String) {
    // 限制超时时间至少为 1s
    let timeout_val = format!("{}", timeout_secs.max(1.0).round() as i32);

    let output = tokio::process::Command::new("ping")
        .kill_on_drop(true)
        .args(["-c", "1", "-W", &timeout_val, host])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .output()
        .await;

    match output {
        Ok(out) => {
            if out.status.success() {
                let stdout = String::from_utf8_lossy(&out.stdout);
                let lines: Vec<&str> = stdout.trim().lines().collect();
                let last_line = lines
                    .last()
                    .cloned()
                    .unwrap_or("Ping succeeded; host is online");
                ("alive".to_string(), last_line.to_string())
            } else {
                let stderr = String::from_utf8_lossy(&out.stderr);
                if stderr.contains("Operation not permitted") {
                    (
                        "error".to_string(),
                        "Ping failed: CAP_NET_RAW capability is required".to_string(),
                    )
                } else {
                    (
                        "timeout".to_string(),
                        "ICMP request timed out without a response".to_string(),
                    )
                }
            }
        }
        Err(e) => ("error".to_string(), format!("Failed to execute ping: {e}")),
    }
}

async fn grab_banner_with_timeout(host: &str, port: u16, timeout_dur: Duration) -> Option<String> {
    let addr_str = format!("{}:{}", host, port);
    let addr: SocketAddr = addr_str.parse().ok()?;

    if port == 80 || port == 8080 || port == 3000 || port == 8000 {
        let banner = grab_http_banner(addr, timeout_dur).await;
        if banner.is_some() {
            return banner;
        }
    }
    grab_tcp_banner(addr, timeout_dur).await
}

async fn grab_http_banner(addr: SocketAddr, timeout_dur: Duration) -> Option<String> {
    let mut stream = TcpStream::connect(addr).await.ok()?;
    let request = "GET / HTTP/1.0\r\nHost: localhost\r\nUser-Agent: veydeck-host-scanner\r\nConnection: close\r\n\r\n";
    let _ = tokio::time::timeout(timeout_dur, stream.write_all(request.as_bytes())).await;

    let mut response = Vec::new();
    let mut buf = [0u8; 1024];

    let read_result = tokio::time::timeout(timeout_dur, async {
        while let Ok(n) = stream.read(&mut buf).await {
            if n == 0 {
                break;
            }
            response.extend_from_slice(&buf[..n]);
            if response.len() > 8192 {
                break;
            } // 防止大文件把内存撑爆
        }
    })
    .await;

    if read_result.is_err() || response.is_empty() {
        return None;
    }

    let text = String::from_utf8_lossy(&response);

    // 解析 Server 头
    let mut server = None;
    for line in text.lines() {
        if line.to_lowercase().starts_with("server:") {
            server = Some(line["server:".len()..].trim().to_string());
            break;
        }
    }

    // 解析 HTML Title
    let mut title = None;
    let text_lower = text.to_lowercase();
    if let (Some(start_idx), Some(end_idx)) =
        (text_lower.find("<title>"), text_lower.find("</title>"))
        && end_idx > start_idx + 7
    {
        title = Some(text[start_idx + 7..end_idx].trim().to_string());
    }

    match (server, title) {
        (Some(s), Some(t)) => Some(format!("HTTP Title: \"{}\" | Server: {}", t, s)),
        (None, Some(t)) => Some(format!("HTTP Title: \"{}\"", t)),
        (Some(s), None) => Some(format!("HTTP Server: {}", s)),
        _ => None,
    }
}

async fn grab_tcp_banner(addr: SocketAddr, timeout_dur: Duration) -> Option<String> {
    let mut stream = TcpStream::connect(addr).await.ok()?;
    let mut buf = [0u8; 512];

    // 等待服务自动吐出 Banner（如 SSH 建立连接会自动吐版本号）
    let n = tokio::time::timeout(timeout_dur, stream.read(&mut buf))
        .await
        .ok()?
        .ok()?;
    if n > 0 {
        let banner = String::from_utf8_lossy(&buf[..n]).trim().to_string();
        // 过滤非打印字符，保留有用的文本
        let cleaned: String = banner
            .chars()
            .filter(|c| c.is_ascii_graphic() || c.is_whitespace())
            .collect();
        if !cleaned.is_empty() {
            return Some(cleaned);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_reason_requires_all_work_to_be_confirmed() {
        assert_eq!(terminal_status(Stop::Cancel, false, 3, 10), "canceled");
        assert_eq!(terminal_status(Stop::Shutdown, false, 3, 10), "failed");
        assert_eq!(terminal_status(Stop::Running, false, 3, 10), "failed");
        assert_eq!(terminal_status(Stop::Running, true, 10, 10), "failed");
        assert_eq!(terminal_status(Stop::Running, false, 10, 10), "completed");
    }

    /// 只使用永不完成的模拟工作，不创建网络连接。
    #[tokio::test]
    async fn cancellation_releases_workers_and_shutdown_waits_for_owner() {
        let guard = reserve("first").unwrap();
        assert!(reserve("second").is_none());
        assert!(!cancel_task("stale"));
        let (started, ready) = tokio::sync::oneshot::channel();
        let worker = tokio::spawn(until_stopped(guard.stop.clone(), async move {
            started.send(()).unwrap();
            std::future::pending::<()>().await
        }));
        ready.await.unwrap();
        assert!(cancel_task("first"));
        assert!(cancel_task("first"));
        let result = tokio::time::timeout(Duration::from_secs(1), worker)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(result, None);
        // 已停止时，即使工作立即就绪，也不能再次执行。
        assert_eq!(
            until_stopped(guard.stop.clone(), async { panic!("停止后仍执行") }).await,
            None::<()>
        );
        assert_eq!(*guard.stop.borrow(), Stop::Cancel);
        drop(guard);
        let mut second = reserve("second").unwrap();
        assert!(!cancel_task("first"));
        let shutdown = tokio::spawn(request_shutdown());
        second.stop.changed().await.unwrap();
        assert_eq!(*second.stop.borrow(), Stop::Shutdown);
        assert!(!shutdown.is_finished());
        drop(second);
        shutdown.await.unwrap();
        assert!(reserve("after").is_none());
        REGISTRY.lock().unwrap().closing = false;
    }

    fn port(port: u16, status: &str) -> PortScanDetail {
        PortScanDetail {
            port,
            status: status.to_string(),
            banner: None,
        }
    }

    #[test]
    fn closed_tcp_ports_are_preserved_for_report_verification() {
        let closed_ports = [22, 80, 443, 3389, 8080]
            .into_iter()
            .map(|value| port(value, "closed"))
            .collect();

        let result = tcp_host_result("192.0.2.10", closed_ports).unwrap();

        assert_eq!(result.ports.len(), 5);
        assert!(result.ports.iter().all(|port| port.status == "closed"));
        assert_eq!(
            result.detail,
            "Found 5 closed TCP ports (RST received; the target path responded)"
        );
    }

    #[test]
    fn mixed_tcp_results_keep_open_and_closed_port_statuses() {
        let result =
            tcp_host_result("192.0.2.11", vec![port(22, "open"), port(80, "closed")]).unwrap();

        assert_eq!(result.ports, vec![port(22, "open"), port(80, "closed")]);
        assert_eq!(result.detail, "Found 1 open TCP port; 1 closed TCP port");
    }

    #[test]
    fn tcp_result_requires_an_open_or_closed_response() {
        assert!(tcp_host_result("192.0.2.12", Vec::new()).is_none());
    }

    #[test]
    fn progress_update_serializes_the_complete_host_result() {
        let update = ScanProgressUpdate {
            task_id: "task-1".to_string(),
            progress: 50,
            scanned_hosts: 1,
            total_hosts: 2,
            current_host: "192.0.2.13".to_string(),
            status: "scanning".to_string(),
            host_status: Some("alive-with-port".to_string()),
            open_ports: vec![22],
            host_result: Some(ScanHostResult {
                host: "192.0.2.13".to_string(),
                status: "alive".to_string(),
                ports: vec![PortScanDetail {
                    port: 22,
                    status: "open".to_string(),
                    banner: Some("SSH-2.0-OpenSSH".to_string()),
                }],
                detail: "Found 1 open TCP port".to_string(),
            }),
        };

        let json = serde_json::to_value(update).unwrap();
        assert_eq!(json["host_result"]["host"], "192.0.2.13");
        assert_eq!(json["host_result"]["ports"][0]["status"], "open");
        assert_eq!(json["host_result"]["ports"][0]["banner"], "SSH-2.0-OpenSSH");
        assert_eq!(json["host_result"]["detail"], "Found 1 open TCP port");
    }
}
