# OpenReaper Studio

One **Start** brings up REAPER + the in-REAPER Bridge, **private** Pi (native OpenReaper tools), and the AI dialog face.  
One **Stop** tears down Studio-owned processes and hooks (REAPER stays running by default). When REAPER itself quits, the Studio steward stops Pi.

This folder is a **small framework**, not a pile of one-off scripts: orchestration steps, face
modules, contracts, and agent transports are separated so UI and Pi wiring can evolve without
rewiring Start/Stop.

## Step 1 (this slice)

| Capability | What you get |
|------------|----------------|
| **Private Pi** | Stock `pi --mode rpc` on `~/.openreaper/studio/pi/*`. Personal `~/.pi` is unused. Spawned with cwd=`~/.openreaper/studio/workspace` and the explicit Studio extension (`openreaper_*`, `search`, `fetch`); Pi coding tools follow the selected full/workspace/ask permission policy. |
| **Coupled lifecycle** | Start: face → bundled `openreaper-start` (REAPER + bridge) → steward (`studio-pi-rpc-host`) → session. Stop: SIGTERM steward + wait + drop endpoint file. The steward watches `session/reaper.pid` and stops Pi when REAPER exits (LaunchServices successor grace). If Pi fails after REAPER is up, Start fails with logs; REAPER stays running unless `OPENREAPER_STUDIO_STRICT_COUPLING=1`. |
| **Native tools (not MCP)** | OpenReaper capabilities are Pi `registerTool`s that reuse the kernel file-queue client. Start does **not** write `mcp.json` and does **not** spawn `streetlight-mcp` stdio. If Bridge is down, tools return `BRIDGE_NOT_RUNNING`. |
| **Bundled OpenReaper** | Start always uses `INSTALL_ROOT/bin/openreaper-start` (`~/.openreaper/current` by default). `engine-bundle-v1.json` records the packaged engine slot. |
| **WebView dialog** | The installed entry starts `dialog/web.lua` and serves the bundled WebView face. Prompts use private Pi RPC. The command list is available via RPC only. |
| **WebView skin** | CSS-based OpenReaper panel with theme colors supplied by `studio_skin.lua`. |

## Prerequisites

- REAPER (macOS primary)
- OpenReaper release install at `~/.openreaper/current` (`bin/openreaper-start` or `openreaper-start.sh`)
- Node.js 20+
- **ReaWebAPI** for the Studio WebView. The retired ReaImGui dialog is not a runtime fallback and must not ship in release packages or release branches. Local builds pin the plugin by checksum; confirm redistribution rights before publication. Do not commit platform binaries to source branches.
- **Pi** binary for the agent (on `PATH` during dev, or bundled under `INSTALL_ROOT/bin/pi` in packaging)

macOS **Accessibility** for Terminal/osascript is optional. Studio Start uses
soft dialog *inspection* (`OPENREAPER_STUDIO=1`): AX/osascript failures
(`-609`, `-2741` syntax, timeout, empty) become `inspection_unavailable` and do
not exit 75. Running out of attach/startup budget during dialog inspection is
also treated as `inspection_unavailable` under soft policy. After a stable
Project Settings soft-ignore, AX inspection **stops**. Soft/Studio also keeps a
**quiet window** (`STARTUP_HOOK_QUIET_TICKS`) before the first inspect so
`__startup.lua` can publish before System Events touches the PID. The helper
installs a kernel startup hook on the cold path with this run's absolute
status-file path and **pokes** the trusted Bridge launcher into the live
instance. A lone Project Settings window is **user-mediated**: soft-ignore
(not exit 75); the user closes it. There is **no** unique-Cancel / AX
dismiss path. Do not treat window clicking as required for acceptance.
A published
stage is accepted even when leftover time is below `cleanup_reserve+250ms`.
After a soft-safe classification, a LaunchServices PID gap is an **adopt-window**
(`adopt_window_after_soft_safe`) until the successor publishes — including
before the first AX pass. Helper must not hard-fail at ~3s with `REAPER exited
before its startup hook published a stage`. Session env stays set
(`held_until_helper_exit` / `held_for_successor_publish`) so the restored PID
still sees OpenReaper keys. Wait loops poll until the cleanup reserve. If
Bridge heartbeat or `bridge_dofile_succeeded` is already live, the helper
last-chance accepts that instead of failing `STARTUP_BUDGET_EXHAUSTED`. Soft
policy **does not kill REAPER** on helper failure
(`startup-reaper-preserve=soft_policy`). A lone **Project Settings** window is
a recoverable soft blocker (not exit 75); the user closes it. There is no
unique-Cancel / AX dismiss. The **OpenReaper Studio**
face title is allowlisted. Real decision windows
(missing media, license, etc.) still fail closed. After LaunchServices launch, session env stays set until
helper exit so a restored/replaced REAPER PID can still publish the startup hook.
`face.prepare` copies the tracked packaging helper into
`INSTALL_ROOT/bin/openreaper-start`, overwrites a stale companion
`openreaper-start.sh`, and pins Start to that dest. The helper logs
`start-helper-rev=studio-hook-publish-v8`; Start refuses to spawn a dest
missing that rev. If `openreaper-start` exits **124** /
`STARTUP_BUDGET_EXHAUSTED`, Studio still finishes the Pi RPC + face-config
gate (`engineDegraded=true`). Helper **124** is persisted in session state +
face-config and logged as WARN. After `finishStudioStartGate` succeeds,
**Start exits 0** so NAS `trial-open.sh` can write READY. Do not copy helper
124 onto `process.exitCode`. A failed Pi gate still exits non-zero.

Studio **does not** use the user's personal Pi (`~/.pi`, global `pi` login in Terminal). All agent
state is under OpenReaper Studio roots.

## Run

```bash
./scripts/studio/studio-start.sh
./scripts/studio/studio-stop.sh
# or: npm run studio:start | studio:stop | studio:status
```

`OPENREAPER_INSTALL_ROOT` overrides the packaged install root.

### macOS Start recovery

If Step 2 (`openreaper-start`) fails with **LaunchServices environment lock is already held** and no
`openreaper-start` is running, clear the orphan lock for your install root (default `~/.openreaper/current`):

```bash
rm -rf ~/.openreaper/current/session/.openreaper-launchservices-env.lock
```

Fresh installs normally reclaim dead-owner locks automatically; use the one-liner only when recovery
logs say the lock was retained.

### How to re-trial (macOS cold Start)

After `face.prepare` syncs the helper, grep `INSTALL_ROOT/bin/openreaper-start` for
`OPENREAPER_START_HELPER_REV="studio-hook-publish-v8"`, `adopt_window_after_soft_safe`,
`held_for_successor_publish`, `successor_identity_pending`, `held_until_helper_exit`,
`startup-dialog-soft-ignore=`, `STARTUP_HOOK_QUIET_TICKS`,
`startup-hook-poke=trusted_launcher`, `startup-hook-poke=studio_face`,
`ensure_openreaper_startup_hook`,
`STARTUP_DIALOG_FIRST_TIMEOUT_SECONDS`, and
`startup_wait_poll_ticks`. Cold Start with a lone Project Settings window
must **soft-ignore** (no exit 75). The user closes the window; after they
close it, Studio (face/Pi/steward) should work. There is **no** unique-Cancel
/ AX dismiss path. Helper 75/124 must **not** skip Pi — Start soft-continues
and **exits 0** after the Pi gate. Give `__startup.lua` a quiet window, poke the
trusted launcher if the status file is still missing, poke the Studio face
script when `OPENREAPER_STUDIO_FACE_SCRIPT` is set, publish a
startup stage, and leave `openreaper-start` at **exit 0** with Bridge usable
when the hook publishes in time. If the helper still exits **124**, Start
records it in state/`engineDegraded` and **exits 0** after the Pi gate
succeeds (READY). A failed Pi gate is still non-zero. Do not add AX click
paths (never OK/Apply/Cancel/license/missing-media).

## Private Pi (isolated from ~/.pi)

| Path | Purpose |
|------|---------|
| `~/.openreaper/studio/pi/agent/` | Private `PI_CODING_AGENT_DIR` (settings, extensions). `mcp.json` is **not** the product path. |
| `~/.openreaper/studio/pi/agent/extensions/` | Copy of `packages/pi-extension-openreaper` for inspection `/reload`. Runtime load is `--extension`. |
| `~/.openreaper/studio/workspace/` | Fixed Studio workspace — Pi **cwd**. Start seeds an editable `AGENTS.md` for personal preferences. The OpenReaper tool and safety contract is added to Pi’s system prompt by the bundled extension. |
| `~/.openreaper/studio/pi/agent/auth.json` | Provider auth for **in-app login** (next slice; not Terminal `/login`) |
| `~/.openreaper/studio/pi/sessions/` | Private `PI_CODING_AGENT_SESSION_DIR` |
| `INSTALL_ROOT/bin/pi` | Bundled Pi launcher used by the installed panel |
| `~/.openreaper/studio/pi-rpc-endpoint-v1.json` | Loopback HTTP URL for the dialog seam |

Override roots with `OPENREAPER_STUDIO_PI_ROOT`. Override binary with `OPENREAPER_STUDIO_PI_BIN`.

Start launches `studio-pi-rpc-host.mjs` (the **steward**), which spawns stock
`pi --mode rpc --no-extensions --extension <openreaper-extension>`
with `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR` pointed at the private
tree and **cwd** at the Studio workspace. If the endpoint file already has a
healthy `/health`, Start reuses that host instead of spawning a duplicate orphan.
Stop SIGTERMs the steward, waits, and removes the endpoint file. The steward
also watches `INSTALL_ROOT/session/reaper.pid` (with successor-adopt grace) so
quitting REAPER stops Pi. `studio status` prints `private_pi_rpc_health=ok|down`
when a session is active.

**Lifecycle coupling:** Start order is face → `openreaper-start` (REAPER + bridge)
→ private Pi RPC → session finalize (`face.finalize` always runs). The **Start
gate** is dialog face ↔ private Pi: `face-config-v1.json` with
`piMode: rpc_background` + RPC URLs, healthy `/health`, and a non-empty
`/commands` palette (builtin hints if Pi returns []). Engine/Bridge is not the
gate. If `openreaper-start` exits non-zero, Start probes Bridge heartbeat: live
heartbeat is a soft-continue; if Bridge is **not** live (budget kill, attach
miss), Start still continues with `engineDegraded=true` / WARN so the Pi wire
is not stranded on `pending`. After the Pi gate succeeds, Start **exits 0**
even if the helper was 124; helper codes stay in state + face-config only.
Soft policy never kills REAPER on helper failure.
If Pi RPC itself cannot start, Start fails after still publishing face-config
(not `pending`).

## Architecture (runnable spine)

```text
studio-start.sh / studio-stop.sh
        │
        ▼
studio-orchestrate.mjs          ← CLI only
        │
        ├── lib/orchestration/   ← Start/Stop pipelines (ordered steps)
        ├── lib/pi/              ← Private layout + Pi CLI plan
        ├── lib/face/            ← Install hook + runtime config on disk
        ├── lib/agent-seam/      ← Face → Pi/MCP transports
        └── lib/contracts/       ← Chips + prompt JSON shapes

REAPER __startup.lua (Studio hook)
        │
        ▼
Scripts/OpenReaper/openreaper_studio_dialog.lua   ← entry
Scripts/OpenReaper/studio/dialog/*.lua            ← face modules
        │
        ▼
reaper.ExecProcess → studio-pi-send.mjs → agent-seam/send-prompt.mjs
                                              │
                                              ▼
                         studio-pi-rpc-host (steward) → pi --mode rpc
                                              −e packages/pi-extension-openreaper
                                              cwd=~/.openreaper/studio/workspace
```

### Start pipeline (`lib/orchestration/start-steps.mjs`)

| Step id | What it does |
|---------|----------------|
| `face.prepare` | Copy dialog entry + `studio/dialog/` modules; sync tracked `openreaper-start` into `INSTALL_ROOT/bin` (fingerprint + dest pin; overwrite stale `.sh`); write `face-config-v1.json`; set `open-face-on-load` |
| `engine.openreaper_start` | Run the synced `INSTALL_ROOT/bin/openreaper-start` with `OPENREAPER_STUDIO=1` (refuses a dest missing `studio-hook-publish-v8`). Non-zero exit probes Bridge; live heartbeat is ok-ish, otherwise `engineDegraded` WARN. **Never aborts the Pi/face wire.** After the Pi gate succeeds, Start **exits 0**; helper 124 stays in state + face-config. |
| `agent.pi_rpc` | Detached steward `studio-pi-rpc-host.mjs` → private Pi on workspace cwd; OpenReaper, web search/fetch, and coding tools with selected permission policy; reuses a healthy host; warms `/commands`. Watches REAPER pid. **alwaysRun** so helper 75/124 / a blocking REAPER modal cannot omit Pi. |
| `face.finalize` | Always runs. Publishes `face-config-v1.json` (`rpc_background` + URLs when Pi started). |

### Stop pipeline (`lib/orchestration/stop-steps.mjs`)

| Step id | What it does |
|---------|----------------|
| `agent.pi_rpc` | SIGTERM steward host, wait/kill leftovers, unlink endpoint file |
| `face.hook` | Remove Studio-owned `__startup.lua` block if Studio added it |
| `engine.reaper_policy` | Preserve REAPER unless `OPENREAPER_STUDIO_STOP_REAPER=1` |
| `session.clear` | Clear open-face flag + session file |

## Module map

| Path | Role |
|------|------|
| `studio-orchestrate.mjs` | CLI: start / stop / status |
| `studio-pi-send.mjs` | Agent seam CLI (called from REAPER) |
| `studio-pi-commands.mjs` | Pi command list CLI |
| `studio-pi-rpc-host.mjs` | Steward: private `pi --mode rpc` + loopback HTTP (`/prompt`, `/commands`, `/health`); stops when REAPER exits. POST `/prompt` uses `promptAndWait`: settle on `agent_settled` **or** `agent_end` with `willRetry !== true` (Pi 0.79 never emits `agent_settled`). Dialog `extension_ui_request` is auto-cancelled. |
| `packages/pi-extension-openreaper/` | Native Pi tools for Core, Bridge recovery, media, desktop and web |
| `reaper/dialog/studio_skin.lua` | Step 1 default float skin |
| `lib/pi/private-layout.mjs` | Studio Pi roots (never `~/.pi`) |
| `lib/orchestration/pi-rpc-lifecycle.mjs` | Start host, health probe |
| `lib/orchestration/*` | Pipelines and `runProcess` helper |
| `lib/face/hook.mjs` | Marked `__startup.lua` block |
| `lib/face/install.mjs` | Copy face bundle into REAPER resource path. Sources are always `reaper/` in this package, whether Start passes the git repo root, this directory, or omits the root. |
| `lib/face/start-helper.mjs` | Sync tracked `packaging/macos/.../openreaper-start` into `INSTALL_ROOT/bin` |
| `lib/face/runtime-config.mjs` | `~/.openreaper/studio/*` paths + face JSON |
| `lib/contracts/context-chip.mjs` | Chip kinds + normalization |
| `lib/contracts/prompt.mjs` | Prompt request/response contracts |
| `lib/contracts/startup-dialog-result.mjs` | Soft/strict dialog inspection classification |
| `lib/agent-seam/send-prompt.mjs` | Transport router |
| `lib/agent-seam/transports/http-rpc.mjs` | `OPENREAPER_STUDIO_PI_RPC_URL` / face `piRpcUrl` |
| `lib/agent-seam/transports/mock.mjs` | Explicit fallback when RPC is absent or unreachable |
| `reaper/openreaper_studio_dialog.lua` | Installed entry script |
| `reaper/dialog/context_chip.lua` | Chip providers (+ menu) |
| `reaper/dialog/web.lua` + `reaper/dialog/web/` | WebView-only Studio face and bundled UI |
| `reaper/dialog/ui_face.lua` | Shared prompt, permission, and turn behavior used by the WebView face |
| `reaper/dialog/agent_bridge.lua` | ExecProcess → Node seam |

Legacy re-exports (avoid in new code): `lib/face.mjs`, `lib/face-config.mjs`, `lib/pi-bridge.mjs`.

## AI dialog (try it)

After Start:

1. Floating **OpenReaper Studio** bar near the bottom (empty chips until you attach).
2. **+** → time selection, track, item, region, marker providers (`context_chip.lua`).
3. **x** on a chip dismisses it.
4. **Send** → `studio-pi-send.mjs` → private Pi RPC when `piRpcUrl` is set; otherwise mock with a clear status string.

Manual reopen: Actions → ReaScript: Load →  
`~/Library/Application Support/REAPER/Scripts/OpenReaper/openreaper_studio_dialog.lua` → Run.

If REAPER was already running before Start, restart once so `__startup.lua` runs.

## Agent seam (Pi / MCP)

Transport order (`lib/agent-seam/send-prompt.mjs`):

1. **http_rpc** — `OPENREAPER_STUDIO_PI_RPC_URL` or `face-config-v1.json` `piRpcUrl` (Studio Start sets this)
2. **mock** — fallback only; UI text explains private Pi state

Studio **never** reads or writes personal `~/.pi` by default.

### Computer Use fallback

Studio's private Pi extension registers the native MCP tools from Vercel Labs'
Apache-2.0 `agent-desktop` package. It reads native accessibility trees and
operates apps without screenshot pixel matching. The current npm package is
about 38.6 MB unpacked; npm is the default distribution channel and the package
contains signed checksums for its platform binaries. Pi decides when to use
Computer Use, using its configured model. The desktop tools are enabled by
default and can be disabled with `OPENREAPER_STUDIO_COMPUTER_USE=0`.
macOS needs Accessibility permission; Windows uses UI Automation. The tool
schemas are discovered from the installed MCP server at Pi startup.

## Local macOS arm64 bundle

Build both targets on an Apple Silicon Mac with Node 24, npm, Git, zip and
unzip. The sibling `../openreaper-core` checkout (or `OPENREAPER_CORE_CHECKOUT`)
must match the commit in `vendor/openreaper-core/manifest.json`. The builder
clones that commit into a temporary directory, stages the vendored render
handler and generated bridge, checks their consistency and records any Core
differences in provenance. All other vendored runtime sources must match.
The Studio runtime comes from the working tree, including new non-ignored
files in the selected folders. Inspect `git status` before packaging.

Supply Node 24.14.0 (macOS arm64 distribution with LICENSE) via
`STUDIO_NODE_ROOT`. Set `STUDIO_ASSETS` (default `dist/.studio-assets`) to
a local directory with these checksum-pinned files:

| Target | Inputs |
| --- | --- |
| macOS arm64 | `ffmpeg` from the imageio-ffmpeg 0.8.2 macOS arm64 wheel (or `STUDIO_FFMPEG`); set `STUDIO_REAWEBAPI` to the 0.3.10.19 arm64 dylib or install it in REAPER UserPlugins. |
| Windows x64 | `node.exe` from npm node-win-x64@24.14.0, `ffmpeg.exe` from ffmpeg-static b6.1.1 (decompress ffmpeg-win32-x64.gz), `reaper_reawebapi-x64.dll` from ReaWebAPI 0.3.10.19. |

See [component sources](../../packaging/studio/licenses/SOURCES.txt).
Keep binaries outside Git. Recheck redistribution notices and corresponding
source availability before publishing a new set of third-party binaries.

```sh
npm run build
npm run core:verify
npm test
npm run studio:package
npm run studio:package -- windows
```

Find versioned ZIPs under `dist/`. The Mac builder verifies an extracted
install in a temporary home. For Windows, extract to a short path on the
target PC and run `.\bin\node.exe .\studio\verify.mjs` from the extracted
Studio directory. This uses an isolated profile, checks media processing,
Pi tools, skills and RPC startup, and tests Windows agent restart. Live
REAPER and model-provider checks are separate. For normal installation,
follow the [user instructions](../../README.md) in the root README.

## Forge instruments and effects

OpenReaper → Forge opens the current project's rack list. The plugin-designer
skill calls openreaper_forge with a structured patch. The Studio panel validates
it against the live turn, generates a unique JSFX under Effects/OpenReaper/Forge,
nests it and any requested stock FX inside one named REAPER 7 FX Container,
maps controls to the parent for MIDI/automation, and saves the recipe and parameter
bindings in project extension state. Web controls resolve by FX GUID; audio
continues without the editor or Pi. Keep these JSFX files when moving a project.
The optional openreaper_image tool reads private Pi forge-image.json (an
existing provider reference with a pinned base URL, or an independent key), calls
an OpenAI-compatible Images endpoint (b64_json), or edits images locally
via FFmpeg. Only the artwork ID goes in the project; copy the matching
~/.openreaper/studio/private/forge-art/<id>.b64 file when moving artwork.
Never reuse an old filename for a new patch: other projects may depend on it.

For a graph patch use openreaper_forge guide → validate → create. The Pi
extension compiles ordered nodes and one-sample feedback edges into EEL;
Lua wraps them in JSFX with smoothed sliders. The project stores the editable
recipe, not the compiled intermediate. library/recall read saved recipes.
File-backed sample nodes depend on REAPER/Data; the default read limit is
1,048,576 mono frames. Each voice has independent state, including delay lines.
Budget: 8,388,608 JSFX cells per patch, 128 voices or unison lanes per bank.
Custom HTML panels run in a sandboxed iframe with a parameter MessagePort.
Use the standard view for CC mapping or to recover from a broken custom panel.

Check a new module with an isolated project tab: render one MIDI note or a test
tone through the patch, inspect output and tail, map a CC, edit a knob, create
an envelope, save/reopen, then verify the GUID and automation. For a hardware
test enable MIDI control messages and select the target track.

## Context chip model

Contract: `openreaper.studio.context_chip.v1` (see `lib/contracts/context-chip.mjs`).

| Kind | Attach rule |
|------|-------------|
| `time` | Current loop/time selection |
| `track` | First selected track |
| `item` | First selected media item |
| `region` | Region under playhead |
| `marker` | Nearest marker to playhead |

**Extension point:** add a provider in `reaper/dialog/context_chip.lua` (`PROVIDERS` table) and
add the kind to `CONTEXT_CHIP_KINDS` in Node contracts.

## On-disk Studio files

| File | Purpose |
|------|---------|
| `~/.openreaper/studio/session-v1.json` | Last Start session (Pi host pid, RPC URLs, hook ownership) |
| `~/.openreaper/studio/face-config-v1.json` | Node path + agent seam CLI + `piRpcUrl` for REAPER |
| `~/.openreaper/studio/open-face-on-load` | One-shot flag consumed by dialog bootstrap |
| `~/.openreaper/studio/prompts/*.request.json` | Send audit trail |

## Environment variables

| Variable | Purpose |
|----------|---------|
| `OPENREAPER_INSTALL_ROOT` | Packaged install root (`~/.openreaper/current`; session/vendor stay there) |
| `OPENREAPER_STARTUP_DIALOG_POLICY` | `soft` or `strict` dialog inspection; default `soft` when `OPENREAPER_STUDIO=1`. Soft ignores AX failures and a lone Project Settings window (user closes it). License/missing-media/unknown stay fail-closed. |
| `OPENREAPER_STUDIO_SKIP_PI` | Skip private Pi RPC step |
| `OPENREAPER_STUDIO_STOP_REAPER` | Request REAPER quit on Stop |
| `OPENREAPER_STUDIO_PI_ROOT` | Override private Pi tree root |
| `OPENREAPER_STUDIO_PI_BIN` | Override `pi` executable path |
| `OPENREAPER_STUDIO_PI_ARGS` | Extra args after `pi --mode rpc` |
| `OPENREAPER_STUDIO_WORKSPACE` | Override Pi cwd (default `~/.openreaper/studio/workspace`) |
| `OPENREAPER_STUDIO_PI_EXTENSION` | Override `--extension` path (default `packages/pi-extension-openreaper/openreaper-extension.mjs`) |
| `OPENREAPER_STUDIO_PI_KEEP_BUILTIN_TOOLS` | `1` = keep Pi bash/read/write (not the product default; extension still loads) |
| `OPENREAPER_STUDIO_PI_RPC_URL` | Force HTTP agent transport (usually set via face config) |
| `OPENREAPER_STUDIO_STRICT_COUPLING` | `1` = quit REAPER when private Pi fails mid-Start (legacy coupled rollback) |
| `OPENREAPER_STUDIO_LOOSE_COUPLING` | `1` = same as default (do not quit REAPER on Pi failure) |
| `OPENREAPER_STUDIO_RELAUNCH_STALE` | `1` = force one automated REAPER relaunch when attach sees a stale bridge heartbeat |
| `OPENREAPER_STUDIO_NODE` | Node binary for ExecProcess |

## Windows

The x64 preview uses `install.cmd` and WebView2. The older `studio-start.ps1` / `studio-stop.ps1` scripts are development helpers.

## Tests

```bash
npm test -- scripts/studio/__tests__/
```
