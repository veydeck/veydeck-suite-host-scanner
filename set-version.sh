#!/usr/bin/env bash
set -euo pipefail

# 读取或更新套件版本，需要 Python 3.11 或更高版本。
if [[ $# -ne 1 ]]; then
  echo "用法：$0 <版本> | --print | --check" >&2
  exit 1
fi

cd "$(dirname "${BASH_SOURCE[0]}")"
python3 - "$1" <<'PYTHON'
"""以 Cargo.toml 为准，同步套件锁定版本和发布运行名称。"""

import re
import sys
import tomllib
from pathlib import Path


def validate(version: str) -> None:
    """限制为 Docker 标签可用的 SemVer，不接受构建元数据。"""
    number = r"(?:0|[1-9][0-9]*)"
    pattern = rf"{number}\.{number}\.{number}(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
    match = re.fullmatch(pattern, version)
    if not match or len(version) > 128:
        raise ValueError("版本必须是 Docker 标签兼容的 SemVer，不支持 + 构建元数据")
    if match[1] and any(re.fullmatch(r"0[0-9]+", part) for part in match[1].split(".")):
        raise ValueError("预发布版本的纯数字标识不能有前导零")


def replace_version(text: str, section: str, version: str) -> str:
    """匹配指定区段的唯一版本行，保留注释、格式和其他依赖。"""
    pattern = rf'({section}(?:(?!\[)[^\n]*\n)*?version\s*=\s*")[^"]+(".*$)'
    result, count = re.subn(pattern, lambda m: m[1] + version + m[2], text, flags=re.MULTILINE)
    if count != 1:
        raise ValueError("无法唯一定位套件版本，请检查 Cargo 清单和锁文件")
    tomllib.loads(result)
    return result


try:
    manifest = Path("Cargo.toml")
    lock = Path("Cargo.lock")
    original = manifest.read_text()
    package = tomllib.loads(original)["package"]
    if sys.argv[1] == "--print":
        validate(package["version"])
        print(package["version"])
        sys.exit(0)

    check = sys.argv[1] == "--check"
    version = package["version"] if check else sys.argv[1]
    validate(version)
    name = re.escape(package["name"])
    locked = lock.read_text()
    updated = replace_version(original, r"^\[package\][^\n]*\n", version)
    synced = replace_version(locked, rf'^\[\[package\]\]\nname = "{name}"\n', version)
    # Actions 在任务启动前确定运行名称，需在设置版本时同步。
    workflow = Path(".github/workflows/publish-image.yml")
    source = workflow.read_text()
    title, count = re.subn(
        r"^(run-name: Publish veydeck/host-scanner:)[^\s]+$",
        lambda m: m[1] + version, source, flags=re.MULTILINE,
    )
    if count != 1:
        raise ValueError(f"无法唯一定位 {workflow} 中的 run-name")
    pending = {manifest: (original, updated), lock: (locked, synced), workflow: (source, title)}
    if check:
        for path, (before, after) in pending.items():
            if before != after:
                raise ValueError(f"{path} 与套件版本 {version} 不一致，请运行 ./set-version.sh {version}")
        print(version)
        sys.exit(0)

    written = []
    try:
        for path, (before, after) in pending.items():
            if before != after:
                written.append(path)
                path.write_text(after)
    except OSError:
        for path in written:
            if path.read_text() != pending[path][0]:
                path.write_text(pending[path][0])
        raise
    print(f"套件版本已同步为 {version}。")
except (OSError, ValueError, KeyError, TypeError) as error:
    sys.exit(f"处理版本失败：{error}")
PYTHON
