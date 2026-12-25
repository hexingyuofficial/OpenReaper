"""Build the separate Apple Silicon Agent test kit from a clean, built tree."""
from pathlib import Path
import os
import shutil
import subprocess as sp
import tempfile
import sys

repo = Path(__file__).resolve().parents[3]
title = "Open Reaper agent 0.1.2"
out = repo / "dist" / "Open-Reaper-agent-0.1.2-macOS-arm64.zip"


def build():
    if sys.platform != "darwin" or os.uname().machine != "arm64":
        raise SystemExit("macOS arm64 required")
    out.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        dest = Path(tmp) / title
        dest.mkdir()
        # Only copy tracked runtime files. No machine configuration or user content.
        files = sp.check_output(["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "package.json", "package-lock.json",
            "packages/*/package.json", "packages/pi-extension-openreaper", "vendor/openreaper-core",
            "packaging/studio/AGENTS.md", "reaper/packs/core/lib/json.lua", "scripts/studio/lib",
            "scripts/studio/reaper", "scripts/studio/studio-pi-*.mjs", "scripts/studio/lab/lab.py",
            "scripts/studio/lab/boot.lua", "scripts/studio/lab/readonly.mjs"], cwd=repo).decode().split("\0")
        for name in filter(None, files):
            target = dest / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(repo / name, target)
        for package in ("core", "mcp-server"):
            tree = Path("packages") / package / "dist"
            shutil.copytree(repo / tree, dest / tree, ignore=shutil.ignore_patterns(
                "*.map", "*.ts", "__tests__", "*.tsbuildinfo", ".DS_Store"))
        sp.run(["npm", "ci", "--omit=dev", "--ignore-scripts", "--no-fund", "--no-audit"], cwd=dest, check=True)
        launch = dest / (title + ".command")
        shutil.copyfile(repo / "scripts/studio/lab/agent-preview.command", launch)
        launch.chmod(0o755)
        (dest / "README.txt").write_text(
            title + " · Apple Silicon 测试版\n"
            "解压后把整个文件夹放在本机，双击同名 .command。保持终端窗口打开。\n"
            "需要 /Applications/REAPER.app、ReaImGui 0.10、Node.js 24+ 和系统 Python 3.9+（命令行工具）。"
            "需要 Pi 0.84.4。缺少或版本不符时，首次运行通过 npm 在本文件夹安装。\n"
            "首次在右上齿轮添加提供商、地址、密钥和模型，保存后退出测试实例再打开。"
            "左下可换模型。先试问：工程里有哪些轨道？\n"
            "仅使用独立测试工程和素材副本。Enter 发送，Shift+Enter 换行。"
            "拖放、粘贴或＋添加附件。发送时附本机路径；视觉模型还会收到支持的图片和按需截取的视频帧。\n"
            "可直接让助手执行导入、剪辑等操作。看视频需选择视觉模型并安装 FFmpeg（brew install ffmpeg）。听音默认关闭。\n"
            "设置可选完全访问、工作区访问或每次询问；完全访问可使用 Shell 和本机文件权限，无系统沙箱。联网使用免密钥网页搜索/页面读取。\n"
            "独立设置与历史在 ~/.openreaper/labs/agent-preview-0.1.2；不覆盖旧版 OpenReaper。\n",
            encoding="utf-8")
        archive = Path(tmp) / out.name
        sp.run(["/usr/bin/zip", "-qry", str(archive), title], cwd=tmp, check=True,
               env={**os.environ, "COPYFILE_DISABLE": "1"})
        archive.replace(out)
    print(out)


if __name__ == "__main__":
    build()
