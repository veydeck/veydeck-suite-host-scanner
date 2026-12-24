/** 校验配置中的 IPv4 地址或网段，持久化与任务接口统一使用 CIDR。 */
export function normalizeTarget(input: string): string | null {
  const target = input.trim();
  const match = /^(\d{1,3}(?:\.\d{1,3}){3})(?:\/(2[4-9]|3[0-2]))?$/.exec(
    target,
  );
  const ip = match?.[1];
  if (
    !ip ||
    ip
      .split(".")
      .some((octet) => Number(octet) > 255 || String(Number(octet)) !== octet)
  )
    return null;
  return `${ip}/${match[2] ?? 32}`;
}

/** 单主机配置和报告省略主机掩码，其他网段保留前缀长度。 */
export function formatTarget(cidr: string): string {
  return cidr.replace(/\/32$/, "");
}

/** 将目标映射到界面地址列表，与后端一致地为 /31 和 /32 保留全部地址。 */
export function targetHosts(input: string): string[] {
  const cidr = normalizeTarget(input);
  if (!cidr) return [];
  const [ip, maskValue] = cidr.split("/");
  if (!ip) return [];
  const mask = Number(maskValue);
  const octets = ip.split(".").map(Number);
  // 支持的前缀均不短于 /24，只需将末段对齐到子网边界。
  const blockSize = 2 ** (32 - mask);
  const network = Math.floor(octets[3]! / blockSize) * blockSize;
  const excluded = mask < 31 ? 1 : 0;
  const prefix = octets.slice(0, 3).join(".");
  return Array.from(
    { length: blockSize - 2 * excluded },
    (_, index) => `${prefix}.${network + excluded + index}`,
  );
}
