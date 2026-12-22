# OpenReaper Studio 开发交接

接续分支：`codex/dev-handoff`。目标是让用户在 REAPER 内直接通过对话查询和编辑工程。当前重点是 Studio 启动、发送消息和原生工具的端到端验证。先读本文件和 [Studio 运行说明](scripts/studio/README.md)，再看 [架构](docs/ARCHITECTURE.md) 和 git log。docs/HANDOFF.md 是早期背景。

## 新电脑恢复

在空目录执行（已有仓库先检查 git status，避免覆盖本地工作）：

```sh
git clone --branch codex/dev-handoff https://github.com/hexingyuofficial/OpenReaper.git
cd OpenReaper
npm ci
npm run build
npm test
```

需要 Git、Node.js 20+ 和 npm。本次在 macOS、Node 26.7.0、npm 11.19.0 上构建成功，44 个测试文件、569 项通过。未实际启动 REAPER 或调用模型。单独排查 RPC 可执行 `npm test -- scripts/studio/__tests__/pi-jsonl.test.mjs`。

## 当前代码与决策

- 以本机 4967ff9 为起点，1bfab62 保留本机 Pi 客户端原稿，合并上游 cursor/studio-steward-native-tools-94f8 的 f8fea92。请用分支最新版本，不要单独恢复原稿。
- scripts/studio/lib/orchestration/start-steps.mjs 编排启动。Project Settings 由用户处理，不自动点 Cancel。启动助手返回 75/124 时仍要检查 Pi 和对话界面；启动成功不代表 Bridge 已就绪。
- scripts/studio/lib/agent-seam/pi-rpc-host.mjs 处理 /prompt，通过 pi-jsonl.mjs 预先监听结束事件，再发送 prompt 并取最后回复。Pi 0.79 可能只发 agent_end；willRetry=true 不能算结束。也支持 agent_settled。阻塞式扩展对话默认回复取消，避免无人应答。沿用上游等待清理和超时设置，合入本机最近 12 个事件类型的超时诊断。测试已隔离用户目录下的 Pi 安装。
- packages/pi-extension-openreaper 注册原生工具，通过 packages/core 文件队列与 reaper/streetlight_bridge.lua 交互。packages/mcp-server 供外部客户端使用，Studio 不依赖个人 Pi 的 MCP 配置。

## 下一步：真机验证

1. 优先用 Mac，安装 REAPER、ReaPack 中的 ReaImGui、OpenReaper 发行版（默认 ~/.openreaper/current，或设置 OPENREAPER_INSTALL_ROOT）。确认有 bin/openreaper-start。启动时会同步仓库中的助手到安装目录，建议使用测试安装和空白工程。
2. 检查随包 Pi、PATH 或 OPENREAPER_STUDIO_PI_BIN。Studio 使用 ~/.openreaper/studio/pi/ 下的私有配置；重新配置模型和认证，终端个人 Pi 登录不等于 Studio 已登录。不要提交密钥、会话、运行目录或本机绝对路径。
3. 依次运行 npm run studio:start、npm run studio:status。在对话框发送简单消息，再请求列出当前轨道，分别确认模型回复和 Bridge 返回。若卡住，检查 ~/.openreaper/studio/pi-rpc-endpoint-v1.json、超时中的 recentEvents、是否重试及 Bridge 心跳。BRIDGE_NOT_RUNNING 时先检查 Bridge，不要反复提交编辑命令。
4. 执行 npm run studio:stop，确认私有 Pi 退出、REAPER 保留。记录系统、Pi 版本、复现步骤与结果，更新本文件。Windows 的实际行为需另验。

## 交接范围

原工作目录的未提交 Pi 修改已在历史中保留。独立工作树中的 Windows 开发对话说明草稿（99cd0fd）、三个 alpha34 工作树的大批暂存删除，以及其他分支的配方和旧启动助手实验没有并入 Studio。若要继续这些方向，先回原机器核对。不要将这些删除当成待执行任务。
