# `@openreaper/pi-extension`

Native OpenReaper tools for **private Studio Pi**. Loaded by the Studio steward with:

```text
pi --mode rpc --no-extensions --extension openreaper-extension.mjs
```

Talks to the REAPER Bridge over the **file queue** (same kernel as `packages/mcp-server`). This is **not** a user-visible MCP stdio server. Do not add it to `mcp.json`.

The Pi extension loads Vercel Labs' Apache-2.0 `agent-desktop` as an optional
computer-use fallback. Its native MCP tools are registered directly with Pi;
the configured Pi model decides when to use them. Set
`OPENREAPER_STUDIO_COMPUTER_USE=0` to keep the fallback disabled.

| Tool | Bridge? |
|------|---------|
| `openreaper_ping` | Yes |
| `restart_bridge` | No; uses the same installed runtime recovery as Core MCP. Disabled in the isolated lab. |
| `openreaper_get_state` | Yes |
| `openreaper_list_templates` | No (in-process registry) |
| `openreaper_list_recipes` | No (disk) |
| `openreaper_call_template` | Yes (refuses rename/move of original audio asset files) |
| `openreaper_analyze_dsp` | Bridge for project sources and Media Explorer searches; FFmpeg for comparison sheets |
| `search`, `fetch` | Web search and bounded public-page text |

Pi's built-in coding tools are enabled by Studio's full/workspace/ask permission policy.
At extension startup, Pi logs the required tool count and available Computer Use
tools; missing required registrations are reported by name in the steward log.

If REAPER/Bridge is down, ping/get_state/call_template return `BRIDGE_NOT_RUNNING` (or kernel load errors) as JSON. Do not spawn `streetlight-mcp`.

### Whole-song DSP

Call `openreaper_analyze_dsp` with e.g.
`{"source":"file","file_path":"/absolute/master.wav","full_song":true,"audio_plot":true,"bpm":120}`.
Also accepts `source: "take"` with a non-wrapping `take_ref` (entire trimmed Take), or
`source: "media_explorer"` with one `file_ref`. Omit range, search and audition options.
FFmpeg streams the first audio stream locally (48 kHz stereo, 180 s execution timeout);
no 120 s content cutoff. Returns continuous EBU R128 integrated LUFS and LRA,
RMS, sample peak and its time, clipping count, stereo correlation, sampled FFT bands,
and up to 24 timed level summaries. The optional single image shows peak envelope
and seven frequency bands with seconds and quarter notes. Set `channel_detail: true`
only when a source-level multichannel breakdown is useful; channel-preserving WAV
input reports one RMS, peak and spectrum per channel. Generic FFmpeg file decoding
and full-song mode currently normalize to stereo. For details, omit
`full_song` and request a window of up to 120 source seconds. Take timestamps are
project seconds, measurements are at source speed before FX. Use a rendered file
for final master analysis; recent playback cache cannot stand in for a full song.

### Comparing audio

Use `openreaper_analyze_dsp` with `source: "mix"` for all tracks, `track_refs` for a subset,
or `folder_ref` for descendants. A call returns one page (`page` starts at 1,
`page_size` defaults to 6, maximum 12). Follow `pagination.next_page` and keep
the same project range. Each page reads at most 64 active Takes and flags
skipped, unsupported and truncated rows. These are source estimates with static
gains and linear fades, not rendered track/bus output. Muted tracks are shown
in isolation. Do not infer final loudness or phase cancellation after FX.

For `source: "media_explorer"`, use `query` and follow `pagination.next_cursor`
as `cursor`. Supply a single returned `file_ref` for local macOS playback
(`preview: true`) or configured model listening (`listen: true`) only when
requested. Both use up to three seconds from the requested start, independently
of REAPER transport and preview FX. Confirm `heard_audio` before describing sound.

Both modes use `start_seconds` and `end_seconds` (default 0–10, maximum span
120 seconds). `audio_plot: false` returns measurements only. Beat ticks count
elapsed quarter notes from zero. Timeline plots use the project tempo map;
source and cache plots use a supplied `bpm` or the initial project tempo as
a reference. Missing tempo values are shown as dashes. The compact comparison
spectrum uses half its height for 0–3 kHz and half for 3–24 kHz.

### Local operation memory

When `PI_CODING_AGENT_DIR` is set, the extension appends successful
`openreaper_call_template` operations to `openreaper-memory.jsonl` in that
directory. At the start of a later agent turn, it adds up to three keyword
matches to the system prompt as past outcomes to check against current project
state. The file is plain JSON Lines: it can be inspected, edited, or deleted
with any text editor. Failed calls are not stored. This first version stores
tool inputs and a short result excerpt; it does not infer user intent or use
embeddings.
