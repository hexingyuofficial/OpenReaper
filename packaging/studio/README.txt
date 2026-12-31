OpenReaper Studio 0.3.0-rc.1 · Release candidate / 候选版

先安装 REAPER 7，保存工程并退出。完整解压 ZIP，在解压目录运行：
  macOS (Apple Silicon)   install.command
  Windows x64             install.cmd（需要 Microsoft Edge WebView2 Runtime）
请勿使用 Core 单独安装器。打开 REAPER，在 OpenReaper → 模型 → API 提供商
添加网关和模型，测试连接，按提示重启 Agent，再选择对话模型。
试一试：选中一个片段，输入「告诉我它在哪条轨道、从几秒开始，先别改工程」。

Install REAPER 7, save your work and quit REAPER. Extract the entire ZIP.
Run install.command on Apple Silicon or install.cmd on Windows x64 (WebView2
Runtime required). Reopen REAPER. Under OpenReaper → Models → API providers,
add your provider and model, test the connection, restart the agent when
prompted and select your chat model. Select an item and ask:
“Which track is this on, and when does it start? Don't change anything.”

随包提供 / Included: Node 24.14.0, Pi 0.79.2, Core MCP, Bridge, ReaWebAPI,
FFmpeg, agent-desktop, Forge, MIDI tools and the Listen Buffer JSFX.
自备 / Bring your own: REAPER, model credentials, media and instruments.
模型会收到提示和相关上下文。请核对权限，完全访问以当前用户权限运行。
Your provider receives prompts and context. Review permissions: full access
runs with your OS account's privileges. Image input needs a vision model.

用户目录 / Under your home directory:
  .openreaper/current    Runtime, including bin/openreaper-mcp (.ps1 on Windows)
  .openreaper/studio     Preferences, history, workspace and memory
安装不会配置外部 MCP 客户端。External MCP setup is optional and manual.
工程移机请一并复制 / Copy these with Forge projects:
  REAPER resource folder → Effects/OpenReaper/Forge
  .openreaper/studio/private/forge-art (custom textures)
