/** 只保留用户明确保存的表单字段，不记录任务、报告和登录会话。 */
export interface ScanConfig {
  cidr: string;
  scanType: "tcp" | "icmp";
  ports: string;
  timeout: number;
  maxConcurrency: number;
}

/** 动画只影响本地展示，不随任务参数提交。 */
export type ScanAnimation = "on" | "system" | "off";

const prefix = "veydeck:host-scanner:config:";

/** 主控代理路径中的实例 ID 全局唯一且绑定节点，独立入口按当前站点和应用目录区分。 */
export async function configStorageKey(): Promise<string> {
  const path = window.location.pathname;
  const instance = path.match(
    /^\/api\/v1\/suite-instances\/([^/]+)\/proxy\//,
  )?.[1];
  if (!instance)
    return prefix + "standalone:" + new URL(".", window.location.href).pathname;

  // 无法确定账号时禁止读写其他用户或独立入口的配置。
  const response = await fetch("/api/v1/auth/me", {
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("读取当前账号失败");
  const session = await response.json();
  const id = session?.data?.user?.id;
  if (!session?.success || !Number.isSafeInteger(id))
    throw new Error("缺少有效账号");
  return prefix + instance + ":" + id;
}

/** 存储内容可能被修改或损坏，只恢复字段完整且符合表单范围的配置。 */
export function readConfig(
  key: string,
): { config: ScanConfig; animation: ScanAnimation } | null {
  const text = localStorage.getItem(key);
  if (!text) return null;
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object") return null;
  const { cidr, scanType, ports, timeout, maxConcurrency, animation } =
    value as Partial<ScanConfig> & { animation?: unknown };
  if (
    typeof cidr !== "string" ||
    (scanType !== "tcp" && scanType !== "icmp") ||
    typeof ports !== "string" ||
    typeof timeout !== "number" ||
    timeout < 0.1 ||
    timeout > 5 ||
    !Number.isInteger(timeout * 10) ||
    typeof maxConcurrency !== "number" ||
    !Number.isInteger(maxConcurrency) ||
    maxConcurrency < 1 ||
    maxConcurrency > 256
  )
    return null;
  return {
    config: { cidr, scanType, ports, timeout, maxConcurrency },
    animation: animation === "system" || animation === "off" ? animation : "on",
  };
}
