# OpenReaper Studio 开发交接

两台电脑共用 [codex/dev-handoff](https://github.com/hexingyuofficial/OpenReaper/tree/codex/dev-handoff)。以远端最新提交为准，6c75f2f 是早期迁移起点。全程用中文沟通，不改 main，不重写已有架构。先读本页、[产品决定和验收](docs/studio/README.md)、[实验区规则](docs/studio/LAB.md)，再看 [README](README.md)、[Studio 运行说明](scripts/studio/README.md) 和最近提交。旧开发文档仅供查阅，日常工作机用 Lab 入口。

## 首次接手

在新的开发目录执行。目录已存在时另选空目录，保留旧工作区。

```sh
git clone --branch codex/dev-handoff https://github.com/hexingyuofficial/OpenReaper.git
cd OpenReaper
git status -sb
git log -5 --oneline
npm ci
npm run build
npm test
```

公司基线为 macOS arm64、Node 24.14、npm 11.9、Pi 0.84.4、REAPER 7.85、ReaImGui 0.10.0.5。先检查已有工具。缺少 Pi 时可用 `npm install -g @earendil-works/pi-coding-agent@0.84.4`。已有其它版本可用独立 npm 前缀并调整 PATH。Mac 原生实验区需要 Xcode 命令行工具、/Applications/REAPER.app 和本机 ReaImGui。先执行 [Lab 检查](docs/studio/LAB.md)，再按需运行窗口。其它系统先构建测试，单独适配隔离入口。

Git 同步源码、测试、启动器源文件和产品决定。模型密钥、REAPER 许可、个人工程、录音、会话和机器配置只保留在本机。新电脑在面板的「OpenReaper → 模型 → API 提供商」添加有权限使用的提供商，重启实验版后在「模型 → 对话」选默认模型。公司环境试过 DeepSeek V4 Flash 和 Pro，默认 Flash、关闭思考。不要自行把公司凭据转移到其它设备。需要登录或授权时再找用户。

## 每次换电脑

开始工作前先检查分支、工作区和远端进度。下面的合并命令只在当前分支正确、工作区干净且没有分叉时执行。

```sh
git status -sb
git branch --show-current
git fetch origin
git rev-list --left-right --count HEAD...origin/codex/dev-handoff
git merge --ff-only origin/codex/dev-handoff
git log -5 --oneline
```

左侧为本机独有提交，右侧为远端独有提交。若有未提交修改或两边各有新提交，先保留现场并核对差异，禁止强推、清空、自动覆盖。依赖或锁文件变化后重跑 npm ci。每次重新构建、跑测试。正在使用的实验实例不自动重启，下一次启动才加载新的面板脚本。

换机前检查 git diff 和未跟踪文件，按路径暂存本轮成果。仅在用户授权发布时提交并推送开发分支，比较以下两条命令返回的完整提交号。未推送的内容另一台电脑看不到。

```sh
git diff --cached --check
git diff --cached --stat
git commit -m "说明本次实际完成的改动"
git push origin HEAD:refs/heads/codex/dev-handoff
git rev-parse HEAD
git ls-remote origin refs/heads/codex/dev-handoff
```

## 工程入口

- 先做 REAPER 内的 Studio。面板在 scripts/studio/reaper/dialog，Pi 会话与流式传输在 scripts/studio/lib/agent-seam。Studio 原生工具与外部 MCP 共用 practical core：Bridge 是 vendor/openreaper-core/reaper/bridge/openreaper-live-bridge.lua，协议为 foundation.bridge.v1。
- core 源码放在相邻的 /Users/Zhuanz/openreaper-core 独立 checkout；在当前仓库执行 npm run core:sync，再用 npm run core:verify。只同步 core:sync 指定路径，不合并两个仓库；main 不改。Studio 外壳保留，旧 TypeScript kernel 仅用 OPENREAPER_USE_LEGACY_CORE=1 临时回滚。
- 先验证选中即引用、A/B 工程隔离、模型流式回复和一次撤销。重点继续跨重启会话恢复、停止生成和断线恢复，再推进局部编辑与按需听音。状态和下一步只更新产品总览的对应段落，遵守其中的文档上限。
- 不关闭用户的 REAPER，不使用默认队列做实验，不自动处理许可、缺媒体和工程设置弹窗。真机测试只用独立配置和素材副本。发行包连接已有进程曾超时，不要用 studio:start 替代隔离入口。
