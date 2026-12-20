# Changelog

## [Unreleased]

## [0.1.0-alpha.2] - 2026-12-20

### Changed

- 管理入口改用 HTTPS 并校验平台入口凭据，需要支持套件 HTTPS 代理的主控和 Agent。
- 前端组件、图标、主题和套件 SDK 已升级至 0.1.0 正式版，后端运行时 SDK 同步升级至 0.1.0。

## [0.1.0-alpha.1] - 2026-10-13

### Added

- 创建 Veydeck 主机扫描套件全新仓库。
- 支持 `/24` 至 `/32` IPv4 CIDR、ICMP 存活探测、TCP 端口探测与 Banner 服务识别。
- 提供实时扫描状态、任务历史、开放及关闭端口和服务指纹报告。
- 支持取消运行中的扫描，并在服务重启后正确终结中断任务。
- 提供基于 Veydeck UI、VDL Token 与 Suite Runtime SDK 的 Vue 3 界面和语义操作日志。
- 提供 `veydeck/host-scanner:0.1.0-alpha.1` Docker 镜像构建与手动发布流程。
- 接入 Suite Runtime 主题桥接，支持跟随 Veydeck 主控实时同步主题与液态玻璃开关。
- 扫描配置、实时状态、主机结果和任务历史面板支持公共 Liquid Glass 材质。
