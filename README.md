# Veydeck 主机扫描

Veydeck 主机扫描套件镜像，用于 IPv4 主机发现和常见 TCP 端口探测。

Veydeck 是一个可扩展的分布式 Linux 主机运维平台，用于统一管理一台或多台 Linux 主机，并支持通过套件按需扩展平台能力。

## 镜像

镜像标签取自 `Cargo.toml` 的 `[package].version`。在源码仓库根目录执行以下命令可运行对应版本，读取版本需要 Python 3.11 或更高版本。

```bash
VERSION="$(./set-version.sh --print)"
docker network create veydeck-suite-network
docker run --rm \
  --name veydeck-host-scanner \
  --network veydeck-suite-network \
  --cap-add NET_RAW \
  -v veydeck-host-scanner-data:/data \
  "veydeck/host-scanner:$VERSION"
```

## 本地构建

```bash
./build-image.sh
```

使用 `./set-version.sh <版本>` 更新套件版本并同步 `Cargo.lock`。在 GitHub Actions 中手动运行 `Publish Docker Image` 时，工作流直接读取所选提交的版本。已有同名标签指向其他提交时会中止发布。

设置版本时会同步更新 GitHub Actions 运行名称（`Publish 镜像仓库:版本`）。发布前自动执行 `./set-version.sh --check`，版本不一致时停止发布。

本仓库只维护套件源码和 Docker 镜像。`.vsp` 套件交付包由 `veydeck-suites` 仓库统一维护和发布。

在 Veydeck 内运行时，后端通过 Suite Runtime SDK 使用 `operation-logs.write` 能力上报扫描提交、终态和删除事件；运行时令牌仅挂载到后端容器。
