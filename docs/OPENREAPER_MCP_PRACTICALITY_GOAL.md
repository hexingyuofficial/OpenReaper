# OpenReaper MCP Practicality and Reliability Goal

Status: active implementation goal, approved by the user on 2026-12-15.

## Goal

Make OpenReaper dependable and easy for a person and an AI agent to use in
ordinary REAPER sessions. Prioritize reliable startup/Bridge connection,
recovery that explains what is safe, and a smaller context footprint. Work from
the current repository baseline, preserve unrelated user changes, and verify
each change with focused automated checks. Do not publish, deploy, alter the
user's installed configuration, or claim live REAPER behavior without the
matching verification.

## Priorities

### P0 — Start REAPER normally and connect the right Bridge

- A user can launch REAPER themselves; the existing startup hook should load
  the Bridge and make it ready for MCP without requiring an AI to launch or
  restart REAPER.
- Make startup hook, Bridge heartbeat, and MCP agree on the active Bridge
  owner/generation. Reconnect and stale-generation cases must be detected
  deterministically.
- Remove popup/window detection, window matching, retries, timeouts, and UI
  automation from the ordinary startup/health path. Bridge heartbeat and a
  lightweight read-only REAPER probe define readiness.
- A real REAPER dialog that requires a human choice remains for the user to
  resolve; an incidental or misidentified window must not make a healthy,
  running REAPER appear disconnected.

Acceptance: tests cover normal user-launched startup, missing/stale heartbeat,
generation mismatch, reconnect, and false popup detection. A healthy REAPER with
a Bridge answers a read-only probe and reports the active generation.

### P0 — Make disconnect errors actionable and safe

- One diagnostic should distinguish at least: Bridge not started, expired
  heartbeat, owner/generation mismatch, request timeout, and uncertain request
  outcome.
- Return the safest direct next step for the diagnosed state. Prefer waiting,
  reconnecting, reading current project state, or restarting only when evidence
  supports it.
- If a write may have executed but its reply was lost, explicitly say its
  outcome is unknown and require project-state verification before replay.

Acceptance: deterministic tests exercise each diagnostic class and its
recovery guidance; no ambiguous write is automatically replayed.

### P0 — Expose Recipe Undo transaction blockage and safe recovery

- Provide a clear way to inspect the active transaction, what is blocking
  writes, and which recovery actions are safe.
- Distinguish a proven not-run transaction, a transaction that may have changed
  the project, and a close/commit outcome that is unknown.
- Auto-reconcile or close only when there is exact evidence that execution did
  not occur. If project changes are possible, preserve the guard and direct the
  agent to read/reconcile state; never force-unlock an uncertain transaction.

Acceptance: tests prove safe recovery for not-run cases, retained protection for
possibly-mutated/unknown cases, and useful status plus next-step output for each.

### P1 — Reduce repeated Agent context

- Remove large repeated global instructions from individual MCP tool
  descriptions; keep each description focused on purpose, inputs, and critical
  constraints. Put shared operating guidance in one concise place or make
  details discoverable on demand.
- Keep `ping` focused on connection diagnosis and next steps. Do not include the
  full Macro menu or generic operating manual in its default response.
- Preserve on-demand discovery and safety-relevant constraints while reducing
  default response size.

Acceptance: tests or measured fixtures show a meaningful reduction in repeated
tool-description and default `ping` payload size without losing essential
connection facts or safety rules.

## Deferred until P0 and P1 are stable

Plugin parameter mapping to physical units and discrete choices, unified batch
parameter/render/analysis workflows, and save/restore of plugin-state snapshots
are useful follow-up work, but are not part of this reliability pass unless
they become necessary to meet the priorities above.

## Delivery and verification

- Make changes on an isolated branch/worktree from the selected source baseline.
- Read and follow repository instructions and the relevant ABI/spec before
  touching implementation files. Frozen-layer changes require an explicit
  bounded reopen; do not silently change a frozen contract.
- Add focused regression coverage for changed behavior and run the repository
  checks required by the affected layer, plus `git diff --check`.
- Report changed files, test results, known limitations, and whether claims are
  static, simulated, or verified against a live REAPER instance.
- This goal authorizes local code and test changes only. It does not authorize
  installation, configuration writes outside the project, packaging,
  publishing, or release.
