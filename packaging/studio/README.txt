OpenReaper Studio · macOS Apple Silicon · 本地测试包

安装前请保存并退出 REAPER。解压后双击 install.command，再照常打开 REAPER。
点面板顶部 OpenReaper → 模型，配置你自己的提供商和模型。读图需要视觉模型。
已内置 Node、Pi、Web 面板、ReaWebAPI、Core MCP、Bridge、FFmpeg 和桌面工具。
无需安装 ReaImGui 或 npm。工具需要的系统权限由用户在 macOS 中设置。

运行文件：~/.openreaper/current
模型配置、会话和记忆：~/.openreaper/studio
安装器不修改外部 MCP 客户端配置。需要接入时使用 ~/.openreaper/current/bin/openreaper-mcp。

OpenReaper → Forge 可打开工程中的生成插件。808 新轨会启用 MIDI 输入和监听。
工程移机时，请一并复制 REAPER 资源目录中的 Effects/OpenReaper/Forge 文件。
请使用新版 REAPER 7。插件内部的原生 FX 收在一个具名容器中。
设置 → 模型 → 生图可复用现有提供商或填独立 OpenAI Images 兼容 API（Base64）。处理本地图片无需密钥。
生图卡片可选择提供商，保存后生效。切换时会记住各自模型，清除生图配置会一并移除。
直接拖入 REAPER 的视频或音频，可选中后让助手定位轨道、起止时间和源文件。
跨机带贴图时，复制 ~/.openreaper/studio/private/forge-art/ 下对应 .b64 图片。

本地测试包包含当前开发中的 WebView、私有 Pi Agent、MIDI 编辑/导入、Forge 图
合成器与效果器、配方/贴图、Action/主题和分析工具。包内包含运行时 npm 依赖、
Node、Pi、桌面工具、FFmpeg 与 ReaWebAPI。它不包含 REAPER 本体、模型凭据、用户
工程/音源或 macOS 辅助功能授权；目标平台为 macOS Apple Silicon。
