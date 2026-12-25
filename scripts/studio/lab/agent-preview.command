#!/bin/zsh
set -euo pipefail
cd "${0:A:h}"
export PATH="$PWD/runtime/node_modules/.bin:$HOME/.npm-global/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ ! -x /Applications/REAPER.app/Contents/MacOS/REAPER ]]; then
  print -u2 '请先安装 REAPER 到「应用程序」。'
  exit 1
fi
if [[ ! -f "$HOME/Library/Application Support/REAPER/UserPlugins/reaper_imgui-arm64.dylib" ]]; then
  print -u2 '请先通过 ReaPack 安装 arm64 版 ReaImGui 0.10。'
  exit 1
fi
if ! command -v node >/dev/null || ! node -e 'process.exit(process.arch === "arm64" && Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
  print -u2 '请先安装 Apple Silicon 版 Node.js 24 或更新版本。'
  exit 1
fi
if ! command -v pi >/dev/null || [[ "$(pi --version 2>/dev/null)" != "0.84.4" ]]; then
  print '首次安装：下载测试版专用 Pi…'
  npm install --no-audit --no-fund --prefix "$PWD/runtime" @earendil-works/pi-coding-agent@0.84.4
  rehash
  [[ -x "$PWD/runtime/node_modules/.bin/pi" ]] || exit 1
fi
print 'Open Reaper agent 0.1.1 · 只在此独立测试窗口使用素材副本。退出请关闭该 REAPER 实例。'
exec /usr/bin/python3 -B scripts/studio/lab/lab.py "${1:-launch}" --agent-preview
