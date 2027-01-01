<p align="center">
  <br />
  <a href="https://openreaper.uglydog.fun">
    <img src="assets/openreaper-wordmark.png" alt="OpenReaper" width="400" />
  </a>
</p>

<p align="center">
  <strong>An AI agent built right inside REAPER.</strong><br />
  Real tracks, live JSFX plugins, audio & video tools, full undo.
</p>

<p align="center">
  <a href="https://openreaper.uglydog.fun"><strong>Website</strong></a>
  &nbsp;·&nbsp;
  <strong>English</strong>
  &nbsp;·&nbsp;
  <a href="README.zh-CN.md">简体中文</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/hexingyuofficial/OpenReaper/releases/tag/v0.3.0-rc.2">v0.3.0-rc.2</a>
</p>

<p align="center">
  <img src="assets/screenshots/03-trap-loop-full.webp" alt="OpenReaper inside REAPER" width="100%" />
</p>

---

## Why OpenReaper?

1. **Deep REAPER coverage** — Almost everything in REAPER is wired in (tracks, clips, MIDI, FX, sends, mixer, render), modular and easy to extend.
2. **Safe & undoable** — Every edit is traceable and undoable right inside REAPER (`Cmd+Z` / `Ctrl+Z`), with **Ask first / Workspace / Full** safety modes.
3. **Live JSFX plugin forging** — The AI can write native REAPER **JSFX** synths & FX with clean custom UIs and **hot-reload** them straight into your session.
4. **Built-in ears & eyes** — Ships with audio & video analysis tools (peak/RMS metering, clip listening, video frame extraction) so the AI actually hears your audio and sees your cut.
5. **Open & hackable** — Customize behavior in `AGENTS.md`, add your own tools, or connect external clients via `bin/openreaper-mcp`. Built to be tinkered with.

---

## In action

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/screenshots/01-selection.webp" alt="Selection-aware chat" width="100%" />
      <br /><strong>Select & talk</strong> — Clips, tracks, and time ranges sync straight into chat.
    </td>
    <td width="50%" valign="top">
      <img src="assets/screenshots/02-magma-808.webp" alt="Magma 808 JSFX synth" width="100%" />
      <br /><strong>Forge JSFX live</strong> — Custom playable synth + UI, hot-reloaded in one prompt.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/screenshots/03-trap-loop.webp" alt="Multi-track Trap Loop" width="100%" />
      <br /><strong>Real multi-track</strong> — Drop 4 samples, get an editable 5-track Trap loop.
    </td>
    <td width="50%" valign="top">
      <img src="assets/screenshots/04-video-sfx.webp" alt="Video SFX on 9 tracks" width="100%" />
      <br /><strong>Video SFX</strong> — Watches frames and spots 29 editable clips across 9 tracks.
    </td>
  </tr>
</table>

---

## Download · `v0.3.0-rc.2`

Ships with Agent, Core, and Node.js — no separate MCP setup. Needs **[REAPER 7](https://www.reaper.fm/download.php)** + your own model API key.

| Platform | GitHub | China Mirror | Install |
| --- | --- | --- | --- |
| **macOS** (Apple Silicon) | [Download .zip](https://github.com/hexingyuofficial/OpenReaper/releases/download/v0.3.0-rc.2/OpenReaper-Studio-0.3.0-rc.2-macOS-arm64.zip) | [Mirror .zip](https://openreaper.uglydog.fun/downloads/OpenReaper-Studio-0.3.0-rc.2-macOS-arm64.zip) | Unzip & run `install.command` |
| **Windows** (x64) | [Download .zip](https://github.com/hexingyuofficial/OpenReaper/releases/download/v0.3.0-rc.2/OpenReaper-Studio-0.3.0-rc.2-Windows-x64.zip) | [Mirror .zip](https://openreaper.uglydog.fun/downloads/OpenReaper-Studio-0.3.0-rc.2-Windows-x64.zip) | Unzip & run `install.cmd` ([WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)) |

**Quick start:** Open & quit REAPER 7 once → run the installer → reopen REAPER → set your API key under **OpenReaper → Models → Providers** → select a clip and start chatting.

<details>
<summary>More details (paths, Forge portability & legacy standalone MCP v0.2.0)</summary>

- **Files:** Runtime in `~/.openreaper/current`; settings, chats & memory in `~/.openreaper/studio` (`%USERPROFILE%` on Windows).
- **Moving Forge projects:** Copy `Effects/OpenReaper/Forge` (REAPER resource folder) and `~/.openreaper/studio/private/forge-art`.
- **Legacy MCP:** Need the standalone MCP server only? See [v0.2.0](https://github.com/hexingyuofficial/OpenReaper/releases/tag/v0.2.0) ([guide](https://github.com/hexingyuofficial/OpenReaper/tree/v0.2.0)).

</details>

---

<p align="center">
  by <strong>Hexingyu / uglydog studio</strong> · <a href="https://openreaper.uglydog.fun">openreaper.uglydog.fun</a>
</p>
