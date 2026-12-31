![OpenReaper Studio — audio and MIDI timeline](assets/studio-banner.png)

<p align="center">
  <a href="README.md">English</a>　·　<a href="README.zh-CN.md"><strong>简体中文</strong></a>　·　<a href="https://github.com/hexingyuofficial/OpenReaper/releases/tag/v0.3.0-rc.1">Release notes / 版本说明</a>
</p>

## Select a clip in REAPER. Say what you want to change.

> “That first line of the chorus jumps out. Turn just this phrase down 2 dB and leave the track fader alone.”

OpenReaper Studio puts an AI assistant inside REAPER. Select a track, an item, a time range or a few MIDI notes. Your selection appears above the chat box, so you can check what “this phrase” refers to before you send. Play the edit back in the same project and undo it if it doesn't sit right.

### Download Studio · 0.3.0-rc.1 public preview

| Platform | Installer ZIP | Run after extracting |
| --- | --- | --- |
| Windows x64 | [Download for Windows](https://github.com/hexingyuofficial/OpenReaper/releases/download/v0.3.0-rc.1/OpenReaper-Studio-0.3.0-rc.1-Windows-x64.zip) | `install.cmd` · requires [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) |
| macOS · Apple Silicon | [Download for Mac](https://github.com/hexingyuofficial/OpenReaper/releases/download/v0.3.0-rc.1/OpenReaper-Studio-0.3.0-rc.1-macOS-arm64.zip) | `install.command` |

You'll need [REAPER 7](https://www.reaper.fm/download.php) and your own model API key. Studio includes the agent, Core and Node.js. No separate MCP client is needed.

1. **Install.** Open REAPER once, save your work and quit. Extract the entire ZIP and run the installer listed above.
2. **Connect a model.** Reopen REAPER. Under **OpenReaper → Models → Providers**, enter your API URL and key. Fetch the model list or type a model ID, test the connection and save. Restart the agent when prompted and choose a chat model. Switch languages under **General** (通用).
3. **Try a read-only question.** Open a copy of a project, select an item and ask: “Which track is this on, and when does it start? Don't change anything.” Check the answer against the timeline, then try the gain edit above.

> [!TIP]
> For a first session, switch **Full access** to **Ask first** next to the chat box. Full access is the default and lets the agent run commands and edit files as your OS user. **Workspace only** disables shell commands and limits file edits while still allowing project edits. Your model provider receives your messages and relevant context.

### A few things to try

| Task | Ask Studio |
| --- | --- |
| Editing | “Give the selected items a 10 ms fade-in. Leave the ends alone.” |
| MIDI | “Shorten these notes by 15%. Keep their start times and velocities.” |
| Mixing | “Which reverbs are these tracks sending to? Just list the sends for now.” |
| Forge | “Build an 808 with two knobs, one for pitch decay and one for drive.” |
| Export | “Render the whole project to a 48 kHz WAV. Use a new filename so I can compare mixes.” |

Peak and RMS measurements run locally. If you ask a model to listen, Studio sends the clip to your configured audio provider. Video frames require a vision model.

<details>
<summary>Where do my settings, chats and Forge sounds live?</summary>

The installer adds a REAPER startup hook. Runtime files live in `~/.openreaper/current`, and settings, chats and memory in `~/.openreaper/studio`. On Windows, `~` means `%USERPROFILE%`.

When moving a Forge project, copy `Effects/OpenReaper/Forge` from the REAPER resource folder and any custom textures in `~/.openreaper/studio/private/forge-art`.

</details>

### Looking for the source or standalone MCP?

The `main` branch currently contains the standalone Core. To build the version with the agent, start with the [Studio preview source](https://github.com/hexingyuofficial/OpenReaper/tree/v0.3.0-rc.1) and the [developer guide](https://github.com/hexingyuofficial/OpenReaper/blob/v0.3.0-rc.1/scripts/studio/README.md).

For an external AI client, see [standalone MCP v0.2.0](https://github.com/hexingyuofficial/OpenReaper/releases/tag/v0.2.0) and its [setup guide](https://github.com/hexingyuofficial/OpenReaper/tree/v0.2.0). Studio also ships `bin/openreaper-mcp` (`.ps1` on Windows). Connect your client manually.
