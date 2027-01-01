<p align="center">
  <br />
  <a href="https://openreaper.uglydog.fun">
    <img src="assets/openreaper-wordmark.png" alt="OpenReaper" width="400" />
  </a>
</p>

<p align="center">
  <strong>直接长在 REAPER 里的 AI 制作搭档。</strong><br />
  真实分轨、热加载自造 JSFX 插件、音视频全套工具、步步可撤回。
</p>

<p align="center">
  <a href="https://openreaper.uglydog.fun"><strong>官网直链下载</strong></a>
  &nbsp;·&nbsp;
  <a href="README.md">English</a>
  &nbsp;·&nbsp;
  <strong>简体中文</strong>
  &nbsp;·&nbsp;
  <a href="https://github.com/hexingyuofficial/OpenReaper/releases/tag/v0.3.0-rc.2">v0.3.0-rc.2</a>
</p>

<p align="center">
  <img src="assets/screenshots/03-trap-loop-full.webp" alt="OpenReaper 直接运行在 REAPER 内" width="100%" />
</p>

---

## 为什么做它？

1. **功能极全** — 几乎把 REAPER 核心能力全接进来了（轨道、片段、MIDI、效果链、发送、混音台、渲染），模块解耦，随时可增减。
2. **安全可控** — 每一步都有记录，直接走 REAPER 原生撤销（`Cmd+Z` / `Ctrl+Z`），还支持「更改前询问 / 工作区 / 完全访问」三挡权限。
3. **实时制作 JSFX 插件** — 赋予 AI 编写 REAPER 原生 **JSFX** 乐器与效果器的能力，搭配现代交互界面，**改完实时热加载**进当前音轨。
4. **配齐「耳朵」和「眼睛」** — 针对大模型原生听不见、看不懂的短板，补齐了峰值/RMS、片段试听、视频抽帧对位等一整套音视频分析工具。
5. **开源、易扩展** — 可自定义 `AGENTS.md`、扩展工具、用 Forge 制作个性插件，或通过内置 `bin/openreaper-mcp` 连接外部客户端，欢迎一起共建。

---

## 实机效果

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/screenshots/01-selection.webp" alt="选中片段直接开聊" width="100%" />
      <br /><strong>选哪聊哪</strong> — 选中的片段、轨道和时间区间自动带入对话。
    </td>
    <td width="50%" valign="top">
      <img src="assets/screenshots/02-magma-808.webp" alt="Magma 808 JSFX 合成器" width="100%" />
      <br /><strong>热加载造 JSFX</strong> — 一句话生成可演奏的 808 合成器与交互面板。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/screenshots/03-trap-loop.webp" alt="四个采样编分轨 Trap Loop" width="100%" />
      <br /><strong>真实分轨编曲</strong> — 四个采样直接编成 5 条可编辑音轨。
    </td>
    <td width="50%" valign="top">
      <img src="assets/screenshots/04-video-sfx.webp" alt="看视频配 9 轨音效" width="100%" />
      <br /><strong>看画面配音效</strong> — 逐帧对位，29 段音效落进 9 条混音轨。
    </td>
  </tr>
</table>

---

## 下载体验 · `v0.3.0-rc.2`

内置 Agent、Core 与 Node.js，免配 MCP。准备好 **[REAPER 7](https://www.reaper.fm/download.php)** 和你自己的模型 API Key 即可开始使用。

| 平台 | 国内直链（推荐） | GitHub | 安装方式 |
| --- | --- | --- | --- |
| **macOS**（Apple 芯片） | [国内下载](https://openreaper.uglydog.fun/downloads/OpenReaper-Studio-0.3.0-rc.2-macOS-arm64.zip) | [GitHub 下载](https://github.com/hexingyuofficial/OpenReaper/releases/download/v0.3.0-rc.2/OpenReaper-Studio-0.3.0-rc.2-macOS-arm64.zip) | 完整解压，运行 `install.command` |
| **Windows**（x64） | [国内下载](https://openreaper.uglydog.fun/downloads/OpenReaper-Studio-0.3.0-rc.2-Windows-x64.zip) | [GitHub 下载](https://github.com/hexingyuofficial/OpenReaper/releases/download/v0.3.0-rc.2/OpenReaper-Studio-0.3.0-rc.2-Windows-x64.zip) | 完整解压，运行 `install.cmd`（需 [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)） |

**快速上手：** 先打开再退出一次 REAPER 7 → 运行安装脚本 → 重开 REAPER → 在 **OpenReaper → 模型 → API 提供商** 填入 API Key → 选中任意片段直接开聊。

<details>
<summary>更多说明（文件目录 / 迁移 Forge / 旧版独立 MCP v0.2.0）</summary>

- **目录位置**：运行文件在 `~/.openreaper/current`，设置、聊天记录和记忆在 `~/.openreaper/studio`（Windows 下 `~` 为 `%USERPROFILE%`）。
- **迁移 Forge 工程**：拷到新电脑时带上 REAPER 资源目录里的 `Effects/OpenReaper/Forge` 以及 `~/.openreaper/studio/private/forge-art`。
- **独立 MCP 旧版**：只需外部客户端连独立内核请看 [v0.2.0](https://github.com/hexingyuofficial/OpenReaper/releases/tag/v0.2.0)（[配置说明](https://github.com/hexingyuofficial/OpenReaper/tree/v0.2.0)）。

</details>

---

<p align="center">
  by <strong>Hexingyu / uglydog studio</strong> · <a href="https://openreaper.uglydog.fun">openreaper.uglydog.fun</a>
</p>
