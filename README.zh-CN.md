![OpenReaper Studio — audio and MIDI timeline](assets/studio-banner.png)

<p align="center">
  <a href="README.md">English</a>　·　<a href="README.zh-CN.md"><strong>简体中文</strong></a>　·　<a href="https://github.com/hexingyuofficial/OpenReaper/releases/tag/v0.3.0-rc.1">Release notes / 版本说明</a>
</p>

## 在 REAPER 里，选中一段，直接说你想怎么改

> “副歌第一句有点冲。只把我选的这句降 2 dB，轨道推子别动。”

OpenReaper Studio 是 REAPER 里的 AI 助手。你选中的轨道、片段、时间范围或 MIDI 音符，会显示在对话框上方。发送前看一眼，就知道这次说的「这句」指哪一段。改完可以直接在工程里听，觉得不合适就撤销。

### 下载 Studio · 0.3.0-rc.1 公开预览

| 系统 | 下载安装包 | 完整解压后运行 |
| --- | --- | --- |
| Windows x64 | [下载 Windows 版](https://github.com/hexingyuofficial/OpenReaper/releases/download/v0.3.0-rc.1/OpenReaper-Studio-0.3.0-rc.1-Windows-x64.zip) | `install.cmd` · 需要 [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) |
| macOS · Apple 芯片 | [下载 Mac 版](https://github.com/hexingyuofficial/OpenReaper/releases/download/v0.3.0-rc.1/OpenReaper-Studio-0.3.0-rc.1-macOS-arm64.zip) | `install.command` |

准备好 [REAPER 7](https://www.reaper.fm/download.php) 和自己的模型 API 密钥。安装包已包含 Agent 和 Core，无需另装 Node.js 或配置 MCP 客户端。

1. **安装。** 先打开一次 REAPER，保存工程并退出。解压整个 ZIP，运行上表中的安装文件。
2. **接入模型。** 重新打开 REAPER，在 **OpenReaper → 模型 → API 提供商** 填写 API 地址和密钥。获取模型列表或手动填写模型 ID，测试并保存，按提示重启 Agent，选好对话模型。
3. **先试一句。** 打开工程副本，选中一个片段，问：“这段在哪条轨道？从几秒开始？先别改工程。” 对照时间线看一下，再试试上面的音量调整。

> [!TIP]
> 第一次用，建议把输入框旁的「完全访问」切到「更改前询问」。默认的「完全访问」允许以你的系统账号执行命令和读写文件。「工作区内修改」会禁用命令行，仍可操作工程。模型服务商会收到你的消息和相关上下文。

### 还可以这样试

| 场景 | 直接发给 Studio |
| --- | --- |
| 剪辑 | 给选中的片段加 10 毫秒淡入，结尾保持原样。 |
| MIDI | 把选中的音符缩短 15%，起拍和力度都别动。 |
| 混音 | 帮我看看这几轨都发到了哪个混响，先列出来。 |
| Forge | 做一个 808，面板上留两个旋钮，分别调音高衰减和失真。 |
| 导出 | 把整个工程导出成 48 kHz 的 WAV，用新文件名，别覆盖上一版。 |

音频峰值和 RMS 可以在本机测量。需要模型试听时，指定的音频会发给你配置的音频服务。查看视频画面需要支持视觉的模型。

<details>
<summary>设置、聊天记录和 Forge 工程存在哪儿？</summary>

安装器会添加 REAPER 启动脚本。运行文件在 `~/.openreaper/current`，设置、聊天记录和记忆在 `~/.openreaper/studio`。Windows 上的 `~` 指 `%USERPROFILE%`。

把 Forge 工程带到另一台电脑时，记得一起复制 REAPER 资源目录下的 `Effects/OpenReaper/Forge`，以及自定义贴图目录 `~/.openreaper/studio/private/forge-art`。

</details>

### 找源码或独立的 MCP 服务？

`main` 目前是独立内核。要编译带 Agent 的版本，请使用 [Studio 预览版源码](https://github.com/hexingyuofficial/OpenReaper/tree/v0.3.0-rc.1) 和 [开发指南](https://github.com/hexingyuofficial/OpenReaper/blob/v0.3.0-rc.1/scripts/studio/README.md)。

如果你想从外部 AI 客户端控制 REAPER，可以用 [独立 MCP v0.2.0](https://github.com/hexingyuofficial/OpenReaper/releases/tag/v0.2.0) · [配置说明](https://github.com/hexingyuofficial/OpenReaper/tree/v0.2.0)。Studio 也自带 `bin/openreaper-mcp`（Windows 用 `.ps1`），需要自行连接客户端。
