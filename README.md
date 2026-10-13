# Veydeck 主机扫描

Veydeck 主机扫描套件镜像，用于 IPv4 主机发现和常见 TCP 端口探测。

Veydeck 是一个可扩展的分布式 Linux 主机运维平台，用于统一管理一台或多台 Linux 主机，并支持通过套件按需扩展平台能力。

## 镜像

```text
veydeck/host-scanner:0.1.0-alpha.1
```

## 运行示例

```bash
docker network create veydeck-suite-network
docker run --rm \
  --name veydeck-host-scanner \
  --network veydeck-suite-network \
  --cap-add NET_RAW \
  -v veydeck-host-scanner-data:/data \
  veydeck/host-scanner:0.1.0-alpha.1
```

## 本地构建

```bash
./build-image.sh 0.1.0-alpha.1
```

本仓库只维护套件源码和 Docker 镜像。`.vsp` 套件交付包由 `veydeck-suites` 仓库统一维护和发布。

在 Veydeck 内运行时，后端通过 Suite Runtime SDK 使用 `operation-logs.write` 能力上报扫描提交、终态和删除事件；运行时令牌仅挂载到后端容器。
