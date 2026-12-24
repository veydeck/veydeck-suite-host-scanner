//! 任务和报告存储。进度与对应的结果必须在同一事务中提交。
use sqlx::{
    Row, SqlitePool,
    sqlite::{
        SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteRow, SqliteSynchronous,
    },
};
use std::fs;
use std::path::Path;
use std::time::Duration;

#[derive(Debug, Clone, serde::Serialize)]
pub struct ScanTask {
    pub id: String,
    pub cidr: String,
    pub scan_type: String,
    pub ports: String,
    pub timeout: f64,
    pub status: String,
    pub progress: i32,
    pub total_hosts: i32,
    pub scanned_hosts: i32,
    /// 从当前任务扫描结果中聚合的去重存活主机数，不写入 `tasks` 表。
    pub alive_hosts: i32,
    pub created_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct HostScanResult {
    pub id: i64,
    pub task_id: String,
    pub host: String,
    pub status: String,
    pub ports: String, // 存储为 JSON 字符串如 [{"port":22,"status":"open","banner":"..."}]
    pub detail: String,
}

pub async fn init_db() -> Result<SqlitePool, sqlx::Error> {
    // 自动判断存储目录并初始化
    let db_dir = "/data";
    let db_path = if Path::new(db_dir).exists() {
        format!("{}/host-scanner.db", db_dir)
    } else {
        "./host-scanner.db".to_string()
    };

    if let Some(parent) = Path::new(&db_path).parent() {
        let _ = fs::create_dir_all(parent);
    }

    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(sqlite_options(&db_path))
        .await?;

    init_schema(&pool).await?;

    Ok(pool)
}

async fn init_schema(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    // 创建任务表
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY,
            cidr TEXT NOT NULL,
            scan_type TEXT NOT NULL,
            ports TEXT NOT NULL,
            timeout REAL NOT NULL,
            status TEXT NOT NULL,
            progress INTEGER NOT NULL DEFAULT 0,
            total_hosts INTEGER NOT NULL DEFAULT 0,
            scanned_hosts INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            completed_at TEXT
        )",
    )
    .execute(pool)
    .await?;

    // 创建结果表
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS scan_results (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id TEXT NOT NULL,
            host TEXT NOT NULL,
            status TEXT NOT NULL,
            ports TEXT NOT NULL,
            detail TEXT NOT NULL
        )",
    )
    .execute(pool)
    .await?;

    // 创建索引加速查询
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_scan_results_task_id ON scan_results(task_id)")
        .execute(pool)
        .await?;

    Ok(())
}

fn sqlite_options(path: &str) -> SqliteConnectOptions {
    SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .auto_vacuum(sqlx::sqlite::SqliteAutoVacuum::Incremental)
        .busy_timeout(Duration::from_secs(5))
}

fn map_task(row: SqliteRow) -> ScanTask {
    ScanTask {
        id: row.get("id"),
        cidr: row.get("cidr"),
        scan_type: row.get("scan_type"),
        ports: row.get("ports"),
        timeout: row.get("timeout"),
        status: row.get("status"),
        progress: row.get("progress"),
        total_hosts: row.get("total_hosts"),
        scanned_hosts: row.get("scanned_hosts"),
        alive_hosts: row.get("alive_hosts"),
        created_at: row.get("created_at"),
        completed_at: row.get("completed_at"),
    }
}

fn map_result(row: SqliteRow) -> HostScanResult {
    HostScanResult {
        id: row.get("id"),
        task_id: row.get("task_id"),
        host: row.get("host"),
        status: row.get("status"),
        ports: row.get("ports"),
        detail: row.get("detail"),
    }
}

pub async fn create_task(pool: &SqlitePool, task: &ScanTask) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO tasks (id, cidr, scan_type, ports, timeout, status, progress, total_hosts, scanned_hosts, created_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&task.id)
    .bind(&task.cidr)
    .bind(&task.scan_type)
    .bind(&task.ports)
    .bind(task.timeout)
    .bind(&task.status)
    .bind(task.progress)
    .bind(task.total_hosts)
    .bind(task.scanned_hosts)
    .bind(&task.created_at)
    .bind(&task.completed_at)
    .execute(pool)
    .await?;
    Ok(())
}

/// 仅活动任务可进入停止中，重复请求和迟到请求不改变终态。
pub async fn request_cancel(pool: &SqlitePool, id: &str) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("UPDATE tasks SET status = CASE WHEN status IN ('pending','scanning') THEN 'canceling' ELSE status END WHERE id = ? RETURNING status")
        .bind(id).fetch_optional(pool).await
}

/// 进度、结果与终态原子写入。已接受的取消优先于迟到的正常完成。
pub async fn checkpoint(
    pool: &SqlitePool,
    id: &str,
    scanned: i32,
    status: &str,
    batch: &[HostScanResult],
) -> Result<String, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let finished = (status != "scanning").then(|| chrono::Local::now().to_rfc3339());
    let actual = sqlx::query_scalar::<_, String>(
        "UPDATE tasks SET scanned_hosts = ?1, progress = ?1 * 100 / total_hosts,
            status = CASE WHEN ?2 = 'failed' THEN 'failed'
                          WHEN status = 'canceling' AND ?2 = 'scanning' THEN 'canceling'
                          WHEN status = 'canceling' THEN 'canceled'
                          WHEN ?2 = 'completed' AND ?1 != total_hosts THEN 'failed'
                          ELSE ?2 END, completed_at = ?3
         WHERE id = ?4 AND status IN ('pending','scanning','canceling')
           AND scanned_hosts + ?5 = ?1 AND ?1 <= total_hosts RETURNING status",
    )
    .bind(scanned)
    .bind(status)
    .bind(finished)
    .bind(id)
    .bind(batch.len() as i32)
    .fetch_one(&mut *tx)
    .await?;
    insert_scan_results(&mut tx, batch).await?;
    tx.commit().await?;
    Ok(actual)
}

/// 写入失败时保留最后一次成功提交的进度，禁止再报告成功。
pub async fn fail_active(pool: &SqlitePool, id: &str) -> Result<Option<i32>, sqlx::Error> {
    sqlx::query_scalar("UPDATE tasks SET status = 'failed', completed_at = ? WHERE id = ? AND status IN ('pending','scanning','canceling') RETURNING scanned_hosts")
        .bind(chrono::Local::now().to_rfc3339()).bind(id).fetch_optional(pool).await
}

/// 启动时终结上一个进程遗留的活动任务，不推断未提交的结果。
pub async fn fail_interrupted_tasks(
    pool: &SqlitePool,
    completed_at: &str,
) -> Result<u64, sqlx::Error> {
    let result = sqlx::query(
        "UPDATE tasks SET status = 'failed', completed_at = ? WHERE status IN ('pending', 'scanning', 'canceling')",
    )
    .bind(completed_at)
    .execute(pool)
    .await?;
    Ok(result.rows_affected())
}

pub async fn get_task(pool: &SqlitePool, id: &str) -> Result<Option<ScanTask>, sqlx::Error> {
    let mut conn = pool.acquire().await?;
    read_task(&mut conn, id).await
}

/// 在指定连接上读取任务，便于报告复用同一快照。
async fn read_task(
    conn: &mut sqlx::SqliteConnection,
    id: &str,
) -> Result<Option<ScanTask>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT tasks.*,
                (SELECT COUNT(DISTINCT scan_results.host)
                   FROM scan_results
                  WHERE scan_results.task_id = tasks.id AND scan_results.status != 'offline') AS alive_hosts
           FROM tasks
          WHERE tasks.id = ?",
    )
    .bind(id)
    .fetch_optional(conn)
    .await?;
    Ok(row.map(map_task))
}

pub async fn list_tasks(pool: &SqlitePool) -> Result<Vec<ScanTask>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT tasks.*,
                (SELECT COUNT(DISTINCT scan_results.host)
                   FROM scan_results
                  WHERE scan_results.task_id = tasks.id AND scan_results.status != 'offline') AS alive_hosts
           FROM tasks
          ORDER BY tasks.created_at DESC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(map_task).collect())
}

/// 只删除终态报告，任务与明细同时消失。
pub async fn delete_task(pool: &SqlitePool, id: &str) -> Result<bool, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let removed = sqlx::query(
        "DELETE FROM tasks WHERE id = ? AND status IN ('completed','canceled','failed')",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if removed == 0 {
        return Ok(false);
    }
    sqlx::query("DELETE FROM scan_results WHERE task_id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(true)
}

/// 由调用方事务保证写入失败时整批回滚。
async fn insert_scan_results(
    conn: &mut sqlx::SqliteConnection,
    results: &[HostScanResult],
) -> Result<(), sqlx::Error> {
    for res in results {
        sqlx::query(
            "INSERT INTO scan_results (task_id, host, status, ports, detail) VALUES (?, ?, ?, ?, ?)"
        )
        .bind(&res.task_id)
        .bind(&res.host)
        .bind(&res.status)
        .bind(&res.ports)
        .bind(&res.detail)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// 在同一读事务内取得任务和明细，避免停止时读到不同批次的数据。
pub async fn get_report(
    pool: &SqlitePool,
    task_id: &str,
) -> Result<Option<(ScanTask, Vec<HostScanResult>)>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let Some(task) = read_task(&mut tx, task_id).await? else {
        return Ok(None);
    };
    let rows = sqlx::query("SELECT * FROM scan_results WHERE task_id = ? ORDER BY host")
        .bind(task_id)
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Some((task, rows.into_iter().map(map_result).collect())))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        init_schema(&pool).await.unwrap();
        pool
    }

    fn completed_task(id: &str) -> ScanTask {
        ScanTask {
            id: id.to_string(),
            cidr: "192.0.2.0/24".to_string(),
            scan_type: "tcp".to_string(),
            ports: "22,80".to_string(),
            timeout: 1.0,
            status: "completed".to_string(),
            progress: 100,
            total_hosts: 254,
            scanned_hosts: 254,
            alive_hosts: 0,
            created_at: "2026-08-17T00:00:00Z".to_string(),
            completed_at: Some("2026-08-17T00:01:00Z".to_string()),
        }
    }

    fn alive_result(task_id: &str, host: String) -> HostScanResult {
        HostScanResult {
            id: 0,
            task_id: task_id.to_string(),
            host,
            status: "alive".to_string(),
            ports: "[]".to_string(),
            detail: "host responded".to_string(),
        }
    }

    #[tokio::test]
    async fn task_queries_count_distinct_alive_results_instead_of_scanned_hosts() {
        let pool = test_pool().await;
        let task = completed_task("task-with-results");
        create_task(&pool, &task).await.unwrap();
        let mut results = (1..=93)
            .map(|suffix| alive_result(&task.id, format!("192.0.2.{suffix}")))
            .collect::<Vec<_>>();
        results.push(alive_result(&task.id, "192.0.2.1".to_string()));
        let mut tx = pool.begin().await.unwrap();
        insert_scan_results(&mut tx, &results).await.unwrap();
        tx.commit().await.unwrap();

        let listed = list_tasks(&pool).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].scanned_hosts, 254);
        assert_eq!(listed[0].alive_hosts, 93);

        let detail = get_task(&pool, &task.id).await.unwrap().unwrap();
        assert_eq!(detail.scanned_hosts, 254);
        assert_eq!(detail.alive_hosts, 93);
    }

    #[tokio::test]
    async fn task_queries_return_zero_when_no_alive_results_exist() {
        let pool = test_pool().await;
        let task = completed_task("task-without-results");
        create_task(&pool, &task).await.unwrap();

        let listed = list_tasks(&pool).await.unwrap();
        assert_eq!(listed[0].alive_hosts, 0);

        let detail = get_task(&pool, &task.id).await.unwrap().unwrap();
        assert_eq!(detail.alive_hosts, 0);
    }

    /// 构造不启动网络作业的任务，覆盖并发请求与失败恢复。
    async fn active(pool: &SqlitePool, id: &str) -> ScanTask {
        let mut task = completed_task(id);
        task.completed_at = None;
        task.status = "pending".into();
        task.progress = 0;
        task.scanned_hosts = 0;
        create_task(pool, &task).await.unwrap();
        task
    }

    #[tokio::test]
    async fn repeated_cancel_and_late_updates_cannot_change_terminal_state() {
        let pool = test_pool().await;
        let task = active(&pool, "a").await;
        assert!(!delete_task(&pool, "a").await.unwrap());
        for _ in 0..2 {
            assert_eq!(
                request_cancel(&pool, "a").await.unwrap().as_deref(),
                Some("canceling")
            );
        }
        let mut offline = alive_result(&task.id, "192.0.2.1".into());
        offline.status = "offline".into();
        assert_eq!(
            checkpoint(&pool, "a", 1, "scanning", &[offline])
                .await
                .unwrap(),
            "canceling"
        );
        assert!(!delete_task(&pool, "a").await.unwrap());
        assert_eq!(
            checkpoint(
                &pool,
                "a",
                2,
                "completed",
                &[alive_result("a", "192.0.2.4".into())]
            )
            .await
            .unwrap(),
            "canceled"
        );
        assert_eq!(
            request_cancel(&pool, "a").await.unwrap().as_deref(),
            Some("canceled")
        );
        assert!(checkpoint(&pool, "a", 2, "scanning", &[]).await.is_err());
        let (task, results) = get_report(&pool, "a").await.unwrap().unwrap();
        assert_eq!(
            (task.scanned_hosts, task.alive_hosts, results.len()),
            (2, 1, 2)
        );
        assert_eq!(list_tasks(&pool).await.unwrap()[0].alive_hosts, 1);
        assert!(delete_task(&pool, "a").await.unwrap());
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM scan_results")
                .fetch_one(&pool)
                .await
                .unwrap(),
            0
        );
    }

    #[tokio::test]
    async fn failed_result_write_rolls_back_progress_and_completion() {
        let pool = test_pool().await;
        active(&pool, "b").await;
        checkpoint(
            &pool,
            "b",
            1,
            "scanning",
            &[alive_result("b", "192.0.2.1".into())],
        )
        .await
        .unwrap();
        assert!(!delete_task(&pool, "b").await.unwrap());
        sqlx::query("CREATE TRIGGER reject_result BEFORE INSERT ON scan_results BEGIN SELECT RAISE(ABORT, 'write failed'); END").execute(&pool).await.unwrap();
        assert!(
            checkpoint(
                &pool,
                "b",
                2,
                "canceled",
                &[alive_result("b", "192.0.2.2".into())]
            )
            .await
            .is_err()
        );
        let (task, results) = get_report(&pool, "b").await.unwrap().unwrap();
        assert_eq!(task.status, "scanning");
        assert_eq!((task.scanned_hosts, results.len()), (1, 1));
        assert_eq!(fail_active(&pool, "b").await.unwrap(), Some(1));
        assert_eq!(
            get_task(&pool, "b").await.unwrap().unwrap().status,
            "failed"
        );
    }

    /// 最后一次提交决定终态，迟到的停止和失败处理不得修改报告。
    #[tokio::test]
    async fn completed_report_survives_late_cancel_and_failure() {
        let pool = test_pool().await;
        let mut task = completed_task("done");
        task.status = "pending".into();
        task.scanned_hosts = 0;
        task.progress = 0;
        task.completed_at = None;
        task.total_hosts = 1;
        create_task(&pool, &task).await.unwrap();
        let row = alive_result(&task.id, "192.0.2.1".into());
        assert_eq!(
            checkpoint(&pool, "done", 1, "completed", &[row])
                .await
                .unwrap(),
            "completed"
        );
        assert_eq!(
            request_cancel(&pool, "done").await.unwrap().as_deref(),
            Some("completed")
        );
        assert_eq!(fail_active(&pool, "done").await.unwrap(), None);
        let (stored, rows) = get_report(&pool, "done").await.unwrap().unwrap();
        assert_eq!(
            (stored.progress, stored.scanned_hosts, rows.len()),
            (100, 1, 1)
        );
        assert!(stored.completed_at.is_some());
    }

    #[tokio::test]
    async fn restart_marks_all_interrupted_states_failed() {
        let pool = test_pool().await;
        for id in ["a", "b", "c"] {
            active(&pool, id).await;
        }
        request_cancel(&pool, "b").await.unwrap();
        checkpoint(&pool, "c", 0, "scanning", &[]).await.unwrap();
        create_task(&pool, &completed_task("done")).await.unwrap();
        assert_eq!(fail_interrupted_tasks(&pool, "now").await.unwrap(), 3);
        assert_eq!(fail_interrupted_tasks(&pool, "now").await.unwrap(), 0);
        assert_eq!(
            get_task(&pool, "done").await.unwrap().unwrap().status,
            "completed"
        );
    }
}
