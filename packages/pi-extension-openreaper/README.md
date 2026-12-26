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
| `search`, `fetch` | Web search and bounded public-page text |

Pi's built-in coding tools are enabled by Studio's full/workspace/ask permission policy.
At extension startup, Pi logs the required tool count and available Computer Use
tools; missing required registrations are reported by name in the steward log.

If REAPER/Bridge is down, ping/get_state/call_template return `BRIDGE_NOT_RUNNING` (or kernel load errors) as JSON. Do not spawn `streetlight-mcp`.

### Local operation memory

When `PI_CODING_AGENT_DIR` is set, the extension appends successful
`openreaper_call_template` operations to `openreaper-memory.jsonl` in that
directory. At the start of a later agent turn, it adds up to three keyword
matches to the system prompt as past outcomes to check against current project
state. The file is plain JSON Lines: it can be inspected, edited, or deleted
with any text editor. Failed calls are not stored. This first version stores
tool inputs and a short result excerpt; it does not infer user intent or use
embeddings.
