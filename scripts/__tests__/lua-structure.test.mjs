import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  diffLuaErrorCodeLiteralUsage,
  parseErrorCodesTs,
} from "../error-codes.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

async function readRepoFile(relPath) {
  return fs.readFile(path.join(repoRoot, relPath), "utf8");
}

function jsBuildEntityBucketMap(manifest, { strict = true, warnings = [] } = {}) {
  let declared = manifest.entity_buckets;
  if (!declared || typeof declared !== "object") {
    if (strict) {
      throw new Error("manifest.entity_buckets is required when STREETLIGHT_STRICT_MANIFEST is on");
    }
    warnings.push("WARNING: manifest.entity_buckets missing; using legacy item/track/region/render buckets");
    declared = {
      item: "items",
      track: "tracks",
      region: "regions",
      render: "renders",
    };
  }

  const buckets = {};
  for (const [kind, bucket] of Object.entries(declared)) {
    if (kind !== "" && typeof bucket === "string" && bucket !== "") {
      buckets[kind] = bucket;
    } else if (strict) {
      throw new Error("manifest.entity_buckets contains an invalid entry");
    } else {
      warnings.push(`WARNING: ignoring invalid entity_buckets entry '${kind}'`);
    }
  }

  for (const [name, entry] of Object.entries(manifest.templates ?? {})) {
    const kind = entry?.entity_kind;
    if (typeof kind !== "string" || kind === "" || buckets[kind] === undefined) {
      const msg = `template '${name}' declares unknown entity_kind '${String(kind)}'`;
      if (strict) throw new Error(msg);
      warnings.push(`WARNING: ${msg}; runtime fallback will use 'items'`);
    }
  }

  return buckets;
}

function jsMakeLastResult(entityBuckets) {
  return Object.fromEntries(Object.values(entityBuckets).map((bucket) => [bucket, []]));
}

describe("Lua bridge structure", () => {
  it("syncs the Studio project id used by scoped Bridge reads", async () => {
    const [conversations, bridge] = await Promise.all([
      readRepoFile("scripts/studio/reaper/dialog/conversations.lua"),
      readRepoFile("reaper/streetlight_bridge.lua"),
    ]);

    expect(conversations).toMatch(
      /SetExtState\(section,\s*"project:"\s*\.\.\s*tostring\(project\),\s*project_id,\s*false\)/,
    );
    expect(conversations.indexOf('tostring(project), project_id, false')).toBeLessThan(
      conversations.indexOf("function M.scope(tab)"),
    );
    expect(conversations).toMatch(/SetExtState\(section, global_key, payload, true\)/);
    expect(conversations).toMatch(/return \{ project = tab\.book\.project_id, name = tab\.book\.name, thread = tab\.thread, turn = guid\(\) \}/);
    expect(bridge).toMatch(/local bound = reaper\.GetExtState\("OpenReaper\.Studio", "project:" \.\. tostring\(active\)\)/);
    expect(bridge).toMatch(/if bound ~= cmd\.studio_project then/);
    expect(bridge).toMatch(/请在 Studio 面板确认这项编辑/);
  });

  it("renders user bubbles, copy controls and elapsed time in the chat UI", async () => {
    const [markdown, face, preferences] = await Promise.all([
      readRepoFile("scripts/studio/reaper/dialog/markdown.lua"),
      readRepoFile("scripts/studio/reaper/dialog/ui_face.lua"),
      readRepoFile("scripts/studio/reaper/dialog/preferences.lua"),
    ]);
    expect(markdown).toMatch(/origin\+math\.max\(0,avail-bubble\)/);
    expect(markdown).toMatch(/icon_button\(ctx,"copy-user/);
    expect(markdown).toMatch(/用时 "\.\.minutes/);
    expect(face).toMatch(/ImGui_CollapsingHeader\(ctx,"已归档"\)/);
    expect(face).not.toMatch(/BeginPopupModal\(ctx,"归档 Studio 对话"/);
    expect(preferences).toMatch(/##studio-settings/);
  });

  it("always ends ImGui child windows even when a child is clipped", async () => {
    const files = await Promise.all([
      "scripts/studio/reaper/dialog/markdown.lua",
      "scripts/studio/reaper/dialog/ui_face.lua",
      "scripts/studio/reaper/dialog/preferences.lua",
    ].map(readRepoFile));

    for (const source of files) {
      const stack = [];
      for (const line of source.split("\n")) {
        const begin = line.match(/^(\s*)local\s+\w+\s*=\s*reaper\.ImGui_BeginChild\(/);
        const end = line.match(/^(\s*)reaper\.ImGui_EndChild\(/);
        expect(line).not.toMatch(/if\s+not?\s*reaper\.ImGui_BeginChild\(/);
        if (begin) stack.push(begin[1].length);
        if (end) expect(stack.pop()).toBe(end[1].length);
      }
      expect(stack).toEqual([]);
    }
  });

  it("applies selected-item pitch through the active take with one undo", async () => {
    const edit = await readRepoFile("scripts/studio/reaper/dialog/selection_edit.lua");
    expect(edit).toMatch(/item_pitch\s*=\s*\{\s*"item",\s*"D_PITCH"/);
    expect(edit).toMatch(/GetActiveTake\(obj\)/);
    expect(edit).toMatch(/GetMediaItemTakeInfo_Value\(take,field\)/);
    expect(edit).toMatch(/SetMediaItemTakeInfo_Value\(v\.take,field,v\.new\)/);
    expect(edit).toMatch(/Undo_EndBlock2\(project,"OpenReaper · "\.\.plan\.label,track and 1 or 4\)/);
    expect(edit).toMatch(/project~=plan\.project/);
    expect(edit).toMatch(/get\(obj,"D_POSITION"\)~=t\.position/);
    expect(edit).not.toMatch(/GetProjectStateChangeCount\(project\)~=plan\.revision/);
  });

  it("keeps entity buckets in the manifest instead of hard-coding the dispatcher", async () => {
    const [manifest, bridge] = await Promise.all([
      readRepoFile("reaper/packs/core/manifest.lua"),
      readRepoFile("reaper/streetlight_bridge.lua"),
    ]);

    expect(manifest).toMatch(/entity_buckets\s*=\s*{/);
    expect(manifest).toMatch(/item\s*=\s*"items"/);
    expect(manifest).toMatch(/track\s*=\s*"tracks"/);
    expect(manifest).toMatch(/region\s*=\s*"regions"/);
    expect(manifest).toMatch(/render\s*=\s*"renders"/);

    expect(bridge).toMatch(/packs\/core\/lib\/entity_buckets\.lua/);
    expect(bridge).toMatch(/buckets\.build_entity_bucket_map\(MANIFEST/);
    expect(bridge).toMatch(/buckets\.make_last_result\(ENTITY_BUCKET\)/);
    expect(bridge).not.toMatch(/local\s+ENTITY_BUCKET\s*=\s*{/);
  });

  it("keeps strict manifest validation default-on and runtime fallback loud", async () => {
    const helper = await readRepoFile("reaper/packs/core/lib/entity_buckets.lua");

    expect(helper).toMatch(/function M\.strict_manifest_enabled\(env_value\)/);
    expect(helper).toMatch(/return not env_truthy_off\(env_value\)/);
    expect(helper).toMatch(/template '.*declares unknown entity_kind/);
    expect(helper).toMatch(/runtime fallback will use 'items'/);
  });

  it("loads packs through the Slice 20B pack loader and forbids non-core entity-kind expansion", async () => {
    const [bridge, loader] = await Promise.all([
      readRepoFile("reaper/streetlight_bridge.lua"),
      readRepoFile("reaper/packs/core/lib/pack_loader.lua"),
    ]);

    expect(bridge).toMatch(/packs\/core\/lib\/pack_loader\.lua/);
    expect(bridge).toMatch(/packs\.parse_enabled_packs/);
    expect(bridge).toMatch(/packs\.load_packs\(SCRIPT_DIR, ENABLED_PACKS/);
    expect(loader).toMatch(/Enabled packs must start with core/);
    expect(loader).toMatch(/declares new entity_kind/);
    expect(loader).toMatch(/non-core packs may only reuse core entity kinds/);
    expect(loader).toMatch(/Duplicate template name/);
  });

  it("proves fake entity families need no dispatcher hard-code", async () => {
    const helper = await readRepoFile("reaper/packs/core/lib/entity_buckets.lua");
    expect(helper).toMatch(/function M\.build_entity_bucket_map\(manifest, opts\)/);
    expect(helper).toMatch(/function M\.make_last_result\(entity_buckets\)/);

    const entityBuckets = jsBuildEntityBucketMap({
      entity_buckets: {
        item: "items",
        track: "tracks",
        widget: "widgets",
      },
      templates: {
        item_pitch: { entity_kind: "item" },
        widget_create: { entity_kind: "widget" },
      },
    });

    expect(entityBuckets).toEqual({
      item: "items",
      track: "tracks",
      widget: "widgets",
    });
    expect(jsMakeLastResult(entityBuckets)).toEqual({
      items: [],
      tracks: [],
      widgets: [],
    });
  });

  it("rejects unknown entity kinds in strict mode and logs fallback in non-strict mode", async () => {
    const manifest = {
      entity_buckets: { item: "items" },
      templates: {
        mystery_create: { entity_kind: "mystery" },
      },
    };

    expect(() => jsBuildEntityBucketMap(manifest)).toThrow(
      "template 'mystery_create' declares unknown entity_kind 'mystery'",
    );

    const warnings = [];
    const buckets = jsBuildEntityBucketMap(manifest, { strict: false, warnings });
    expect(buckets).toEqual({ item: "items" });
    expect(warnings).toEqual([
      "WARNING: template 'mystery_create' declares unknown entity_kind 'mystery'; runtime fallback will use 'items'",
    ]);
  });

  it("exposes a data-driven resolver table while preserving named resolvers", async () => {
    const refs = await readRepoFile("reaper/packs/core/refs.lua");

    expect(refs).toMatch(/function M\.resolve_item\(ref, last_result\)/);
    expect(refs).toMatch(/function M\.resolve_track\(ref, last_result\)/);
    expect(refs).toMatch(/function M\.resolve_region\(ref, last_result\)/);
    expect(refs).toMatch(/M\.RESOLVERS\s*=\s*{/);
    expect(refs).toMatch(/item\s*=\s*M\.resolve_item/);
    expect(refs).toMatch(/track\s*=\s*M\.resolve_track/);
    expect(refs).toMatch(/region\s*=\s*M\.resolve_region/);
    expect(refs).toMatch(/function M\.resolve\(entity_kind, ref, last_result\)/);
  });

  it("keeps Slice 02 track FX include guarded on the Lua bridge side", async () => {
    const bridge = await readRepoFile("reaper/streetlight_bridge.lua");

    expect(bridge).toMatch(/function validate_get_state_include\(params, scope\)/);
    expect(bridge).toMatch(/function is_array_like\(t\)/);
    expect(bridge).toMatch(/rawget\(t, "__streetlight_array"\)\s*~=\s*true then return false/);
    expect(bridge).toMatch(/Unknown get_state include value/);
    expect(bridge).toMatch(/include is only valid with scope='tracks'/);
    expect(bridge).toMatch(/TrackFX_GetNamedConfigParm[^"]+"fx_ident"/s);
    expect(bridge).toMatch(/json\.array\(fx\)/);
    expect(bridge).not.toMatch(/rawget\(t, "__streetlight_array"\)\s*==\s*true\s*then return true/);
    expect(bridge).not.toMatch(/TrackFX_GetFXIdent/);
  });

  it("wires Slice 04 expected_delta structural verification before finalizing templates", async () => {
    const [bridge, verify] = await Promise.all([
      readRepoFile("reaper/streetlight_bridge.lua"),
      readRepoFile("reaper/packs/core/verify.lua"),
    ]);

    expect(bridge).toMatch(/packs\/core\/verify\.lua/);
    expect(bridge).toMatch(/local expected_delta = cmd\.expected_delta/);
    expect(bridge).toMatch(/snap_before = verify\.snapshot\(\)/);
    expect(bridge).toMatch(/local changed_for_verify, changed_total = normalize_changed_ids\(raw_changed\)/);
    expect(bridge).toMatch(/verify\.check\(expected_delta, changed_for_verify, delta, entry\.entity_kind, changed_total\)/);
    expect(bridge).toMatch(/changed_count = changed_total/);
    expect(bridge).toMatch(/code = ERRS\.VERIFY_FAILED/);
    expect(bridge).toMatch(/The mutation has been applied.+call get_state to inspect actual state/);

    expect(verify).toMatch(/function M\.snapshot\(\)/);
    expect(verify).toMatch(/function M\.diff\(before, after\)/);
    expect(verify).toMatch(/function M\.check\(expected, changed_ids, delta, entity_kind, changed_count_override\)/);
    expect(verify).toMatch(/changed_count = changed_count_override/);
    expect(verify).toMatch(/expected\.maybeCreates/);
    expect(verify).toMatch(/expected 0 or \+%d \(maybeCreates\)/);
  });

  it("uses a file-backed owner token so double-run launchers cannot split LAST_RESULT", async () => {
    const bridge = await readRepoFile("reaper/streetlight_bridge.lua");

    expect(bridge).toMatch(/local OWNER\s*=\s*QUEUE_DIR \.\. "\/bridge_owner"/);
    expect(bridge).toMatch(/local OWNER_TOKEN = nil/);
    expect(bridge).toMatch(/function write_owner_token\(\)/);
    expect(bridge).toMatch(/write_file_atomic\(OWNER, OWNER_TOKEN\)/);
    expect(bridge).toMatch(/function owner_token_matches\(\)/);
    expect(bridge).toMatch(/read_file\(OWNER\) == OWNER_TOKEN/);
    expect(bridge).toMatch(/write_owner_token\(\)/);
    expect(bridge).toMatch(/bridge owner token changed; self-exiting/);

    const tickIndex = bridge.indexOf("local function tick()");
    const ownerIndex = bridge.indexOf("if not owner_token_matches()", tickIndex);
    const generationIndex = bridge.indexOf("if MY_GENERATION ~= _G.STREETLIGHT_BRIDGE_GENERATION", tickIndex);
    const processIndex = bridge.indexOf("pcall(process_one)", tickIndex);
    expect(ownerIndex).toBeGreaterThan(tickIndex);
    expect(ownerIndex).toBeLessThan(generationIndex);
    expect(ownerIndex).toBeLessThan(processIndex);
  });

  it("wires Slice 15 idempotency through sync and deferred template paths without touching reads", async () => {
    const bridge = await readRepoFile("reaper/streetlight_bridge.lua");

    expect(bridge).toMatch(/local DEDUP_CAP = 256/);
    expect(bridge).toMatch(/local DEDUP = {}/);
    expect(bridge).toMatch(/local DEDUP_ORDER = {}/);
    expect(bridge).toMatch(/function dedup_get\(key\)/);
    expect(bridge).toMatch(/function dedup_put\(key, inner\)/);
    expect(bridge).toMatch(/function dedup_eligible\(cmd\)/);
    expect(bridge).not.toMatch(/cmd\.name ~= "render_region"/);
    expect(bridge).toMatch(/dedup_inner_is_internal_error/);
    expect(bridge).toMatch(/dedup replay key=/);

    const processIndex = bridge.indexOf("local function process_one()");
    const decodeIndex = bridge.indexOf("local cmd = cmd_or_err", processIndex);
    const getIndex = bridge.indexOf("dedup_get(cmd.idempotency_key)", decodeIndex);
    const dispatchIndex = bridge.indexOf("result = dispatch(cmd)", decodeIndex);
    const putIndex = bridge.indexOf("dedup_put(cmd.idempotency_key, inner)", dispatchIndex);
    expect(decodeIndex).toBeGreaterThan(processIndex);
    expect(getIndex).toBeGreaterThan(decodeIndex);
    expect(getIndex).toBeLessThan(dispatchIndex);
    expect(putIndex).toBeGreaterThan(dispatchIndex);

    const pingBody = bridge.slice(
      bridge.indexOf("function DISPATCH.ping"),
      bridge.indexOf("-- Scopes recognized by get_state"),
    );
    expect(pingBody).not.toMatch(/DEDUP|dedup_/);

    const getStateBody = bridge.slice(
      bridge.indexOf("function DISPATCH.get_state"),
      bridge.indexOf("local function template_error_envelope"),
    );
    expect(getStateBody).not.toMatch(/DEDUP|dedup_/);

    const deferredBody = bridge.slice(
      bridge.indexOf("local function tick_deferred()"),
      bridge.indexOf("function DISPATCH.template"),
    );
    expect(deferredBody).toMatch(/idempotency_key/);
    expect(deferredBody).toMatch(/dedup_inner_is_internal_error\(inner\)/);
    expect(deferredBody).toMatch(/dedup_put\(d\.idempotency_key, inner\)/);
  });

  it("wires Slice 06 field verification after count checks and before LAST_RESULT finalize", async () => {
    const [bridge, verify] = await Promise.all([
      readRepoFile("reaper/streetlight_bridge.lua"),
      readRepoFile("reaper/packs/core/verify.lua"),
    ]);

    expect(verify).toMatch(/function M\.check_fields\(expected, changed_ids, params, entity_kind, ctx\)/);
    expect(verify).toMatch(/FIELD_READERS\s*=\s*{/);
    expect(verify).toMatch(/item\s*=\s*{ entity_kind = "item"/);
    expect(verify).toMatch(/take\s*=\s*{ entity_kind = "item"/);
    expect(verify).toMatch(/track\s*=\s*{ entity_kind = "track"/);
    expect(verify).toMatch(/GetMediaItemInfo_Value/);
    expect(verify).toMatch(/GetMediaItemTakeInfo_Value/);
    expect(verify).toMatch(/GetSetMediaTrackInfo_String/);
    expect(verify).toMatch(/I_CUSTOMCOLOR_HEX/);
    expect(verify).toMatch(/GetMediaTrackInfo_Value\(handle, "I_CUSTOMCOLOR"\)/);
    expect(verify).toMatch(/ColorFromNative\(native & 0xFFFFFF\)/);
    expect(verify).toMatch(/#%02X%02X%02X/);
    expect(verify).toMatch(/field\.param_path or field\.paramPath/);
    expect(verify).toMatch(/raw_value == nil and field\.optional == true/);
    expect(verify).toMatch(/item_trim\.start_offset/);
    expect(verify).toMatch(/raw_value == ctx\.json\.null/);
    expect(verify).toMatch(/field\.nullable == true/);
    expect(verify).toMatch(/expected_value = 0/);

    const checkIndex = bridge.indexOf("verify.check(expected_delta");
    const fieldsIndex = bridge.indexOf("verify.check_fields(");
    const finalizeIndex = bridge.indexOf("return finalize_template(name, entry.entity_kind, raw_changed, entry)");
    expect(checkIndex).toBeGreaterThan(0);
    expect(fieldsIndex).toBeGreaterThan(checkIndex);
    expect(finalizeIndex).toBeGreaterThan(fieldsIndex);
    expect(bridge).toMatch(/verify\.check_fields\([^)]*ctx/s);
    expect(bridge).toMatch(/fields = json\.array\(field_details or {}\)/);
  });

  it("keeps Slice 19 track color using I_CUSTOMCOLOR with the enabled-color bit", async () => {
    const [track, manifest] = await Promise.all([
      readRepoFile("reaper/packs/core/templates/track.lua"),
      readRepoFile("reaper/packs/core/manifest.lua"),
    ]);

    expect(track).toMatch(/function M\.track_color\(params, ctx\)/);
    expect(track).toMatch(/ctx\.refs\.resolve_track\(params\.track_id, ctx\.last_result\)/);
    expect(track).toMatch(/params\.color ~= ctx\.json\.null/);
    expect(track).toMatch(/\^#\(\[0-9A-F\]\[0-9A-F\]\)/);
    expect(track).toMatch(/reaper\.ColorToNative\(r, g, b\) \| 0x1000000/);
    expect(track).toMatch(/SetMediaTrackInfo_Value\(track, "I_CUSTOMCOLOR", applied\)/);
    expect(track).toMatch(/TrackList_AdjustWindows\(false\)/);
    expect(track).toMatch(/get_track_guid_ref\(track, errs\)/);

    expect(manifest).toMatch(/track_color\s*=\s*{/);
    expect(manifest).toMatch(/handler\s*=\s*track_templates\.track_color/);
    expect(manifest).toMatch(/undo_flags\s*=\s*undo\.UNDO_STATE_TRACKCFG/);
    expect(manifest).toMatch(/entity_kind\s*=\s*"track"/);
  });

  it("keeps Slice 12/13 region field verification scope without touching refs.lua", async () => {
    const verify = await readRepoFile("reaper/packs/core/verify.lua");

    expect(verify).toMatch(/local function parse_region_ref\(ref\)/);
    expect(verify).toMatch(/\^region:\(\.\+\)\$/);
    expect(verify).toMatch(/local function find_region_by_name\(name\)/);
    expect(verify).toMatch(/EnumProjectMarkers3/);
    expect(verify).toMatch(/local function read_region_field\(handle, field\)/);
    expect(verify).toMatch(/if field == "name" then return true, handle\.name end/);
    expect(verify).toMatch(/if field == "pos" then return true, handle\.pos end/);
    expect(verify).toMatch(/if field == "rgnend" then return true, handle\.rgnend end/);
    expect(verify).toMatch(/region\s*=\s*{ entity_kind = "region"/);
    expect(verify).toMatch(/parse = parse_region_ref/);
    expect(verify).not.toMatch(/dofile\([^)]*refs\.lua/);
    expect(verify).not.toMatch(/resolve_item/);
    expect(verify).not.toMatch(/computed/i);
  });

  it("keeps Slice 11 and Slice 12 field verification on the first changed id only", async () => {
    const verify = await readRepoFile("reaper/packs/core/verify.lua");

    expect(verify).toMatch(/reader\.parse\(changed_ids\[1\]\)/);
    expect(verify).not.toMatch(/for\s+[^,\n]+,\s*[^,\n]+\s+in\s+ipairs\(changed_ids\)/);
    expect(verify).not.toMatch(/for\s+[^,\n]+\s+in\s+ipairs\(changed_ids\)/);
    expect(verify).not.toMatch(/for\s+[^=\n]+=\s*1,\s*#changed_ids/);
    expect(verify).not.toMatch(/per_item/i);
  });

  it("loads generated Lua error codes and passes them through the handler context", async () => {
    const [bridge, refs] = await Promise.all([
      readRepoFile("reaper/streetlight_bridge.lua"),
      readRepoFile("reaper/packs/core/refs.lua"),
    ]);

    expect(bridge).toMatch(/packs\/core\/error_codes\.lua/);
    expect(bridge).toMatch(/EXPECTED_ERROR_CODE_COUNT\s*=\s*26/);
    expect(bridge).toMatch(/validate_error_codes\(ERRS\)/);
    expect(bridge).toMatch(/refs\.attach_errs\(ERRS\)/);
    expect(bridge).toMatch(/log\("loaded error_codes \("/);
    expect(bridge).toMatch(/errs\s*=\s*ERRS/);

    expect(refs).toMatch(/local ERRS = nil/);
    expect(refs).toMatch(/function M\.attach_errs\(errs\)/);
    expect(refs).toMatch(/ERRS\.REF_INVALID/);
  });

  it("wires Slice 21 artifact storage without using raw changed_ids paths", async () => {
    const [bridge, artifacts, fixtureArtifact, fixtureManifest, coreManifest] = await Promise.all([
      readRepoFile("reaper/streetlight_bridge.lua"),
      readRepoFile("reaper/packs/core/lib/artifacts.lua"),
      readRepoFile("reaper/packs/pack_contract_fixture/templates/artifact.lua"),
      readRepoFile("reaper/packs/pack_contract_fixture/manifest.lua"),
      readRepoFile("reaper/packs/core/manifest.lua"),
    ]);

    expect(bridge).toMatch(/artifact_lib = dofile/);
    expect(bridge).toMatch(/artifact\s*=\s*true/);
    expect(bridge).toMatch(/scope == "artifact"/);
    expect(bridge).toMatch(/params\.artifact_ref ~= nil/);
    expect(bridge).toMatch(/artifact_ref is only valid with scope='artifact'/);
    expect(bridge).toMatch(/view is only valid with scope='artifact'/);
    expect(bridge).toMatch(/ARTIFACTS:read\(params\.artifact_ref, params\.view or "summary"\)/);
    expect(bridge).toMatch(/ARTIFACTS:sweep_old\(\)/);
    expect(bridge).toMatch(/artifacts\s*=\s*ARTIFACTS/);
    expect(bridge).toMatch(/command_id\s*=\s*cmd\.id/);
    expect(bridge).toMatch(/should_update_last_result\(entry\)/);
    expect(bridge).toMatch(/artifact\.kind == "json"/);
    expect(bridge).toMatch(/artifact\.updates_last_result == false/);

    expect(artifacts).toMatch(/state_root \.\. "\/artifacts\/v1"/);
    expect(artifacts).toMatch(/function M\.parse_ref\(ref\)/);
    expect(artifacts).toMatch(/function ArtifactStore:write_json\(opts\)/);
    expect(artifacts).toMatch(/write_file_atomic\(path, encoded_or_err\)/);
    expect(artifacts).toMatch(/function ArtifactStore:read\(ref, view\)/);
    expect(artifacts).toMatch(/function ArtifactStore:sweep_old\(\)/);
    expect(artifacts).toMatch(/type\(value\.payload\) == "table"/);
    expect(artifacts).toMatch(/out\.payload = artifact\.payload/);
    expect(artifacts).toMatch(/function file_mtime_seconds\(path\)/);
    expect(artifacts).toMatch(/mtime < cutoff/);
    expect(artifacts).toMatch(/errs\.ARTIFACT_NOT_FOUND/);
    expect(artifacts).toMatch(/errs\.ARTIFACT_INVALID/);
    expect(artifacts).toMatch(/errs\.RESPONSE_TOO_LARGE/);

    expect(fixtureArtifact).toMatch(/function M\.fixture_artifact_probe\(params, ctx\)/);
    expect(fixtureArtifact).toMatch(/ctx\.artifacts:write_json/);
    expect(fixtureArtifact).toMatch(/owner_pack = "pack_contract_fixture"/);
    expect(fixtureArtifact).toMatch(/scope = "probe"/);
    expect(fixtureArtifact).toMatch(/schema = "openreaper\.fixture\.probe\.v1"/);
    expect(fixtureArtifact).not.toMatch(/InsertTrack|SetMedia|Main_OnCommand/);

    expect(coreManifest).toMatch(/artifact\s*=\s*"artifacts"/);
    expect(coreManifest).toMatch(/render_region[\s\S]*kind = "external_file"/);
    expect(fixtureManifest).toMatch(/fixture_artifact_probe\s*=\s*{/);
    expect(fixtureManifest).toMatch(/entity_kind = "artifact"/);
    expect(fixtureManifest).toMatch(/updates_last_result = false/);
  });

  it("wires Slice 22 cleanup_plan as a read-only artifact-producing pack", async () => {
    const [cleanupManifest, cleanupLua, templateIndex, authoringLint] = await Promise.all([
      readRepoFile("reaper/packs/cleanup/manifest.lua"),
      readRepoFile("reaper/packs/cleanup/templates/cleanup.lua"),
      readRepoFile("packages/mcp-server/src/templates/index.ts"),
      readRepoFile("scripts/template-authoring-lint.mjs"),
    ]);

    expect(templateIndex).toMatch(/CLEANUP_PACK_ID/);
    expect(templateIndex).toMatch(/registerCleanupTemplates/);
    expect(authoringLint).toMatch(/cleanup: "packages\/mcp-server\/src\/packs\/cleanup"/);

    expect(cleanupManifest).toMatch(/name = "cleanup"/);
    expect(cleanupManifest).toMatch(/cleanup_plan\s*=\s*{/);
    expect(cleanupManifest).toMatch(/undoable\s*=\s*false/);
    expect(cleanupManifest).toMatch(/entity_kind = "artifact"/);
    expect(cleanupManifest).toMatch(/ref_prefix = "artifact:cleanup:plan:"/);
    expect(cleanupManifest).toMatch(/schema = "openreaper\.cleanup_plan\.v1"/);
    expect(cleanupManifest).toMatch(/updates_last_result = false/);
    expect(cleanupManifest).not.toMatch(/entity_buckets\s*=/);

    expect(cleanupLua).toMatch(/function M\.cleanup_plan\(params, ctx\)/);
    expect(cleanupLua).toMatch(/ctx\.artifacts:write_json/);
    expect(cleanupLua).toMatch(/owner_pack = "cleanup"/);
    expect(cleanupLua).toMatch(/scope = "plan"/);
    expect(cleanupLua).toMatch(/producer_template = "cleanup_plan"/);
    expect(cleanupLua).toMatch(/schema = SCHEMA/);
    expect(cleanupLua).toMatch(/max_suggestions/);
    expect(cleanupLua).toMatch(/build_fingerprint/);
    expect(cleanupLua).toMatch(/MAX_TARGETS_PER_SUGGESTION = 2/);
    expect(cleanupLua).toMatch(/MAX_TITLE_CHARS = 96/);
    expect(cleanupLua).toMatch(/MAX_DETAIL_CHARS = 192/);
    expect(cleanupLua).toMatch(/MAX_TARGET_NAME_CHARS = 80/);
    expect(cleanupLua).toMatch(/target_count = candidate\.target_count/);
    expect(cleanupLua).toMatch(/targets_truncated = candidate\.targets_truncated/);
    expect(cleanupLua).toMatch(/local h = 2166136261/);
    expect(cleanupLua).toMatch(/hash=%08x/);
    expect(cleanupLua).toMatch(/SAFE_ACTION_ALLOWLIST = "cleanup_safe_v1"/);
    expect(cleanupLua).toMatch(/MAX_SAFE_STEPS_PER_ACTION = 8/);
    expect(cleanupLua).toMatch(/MAX_RENAME_SUFFIX_ATTEMPTS = 50/);
    expect(cleanupLua).toMatch(/function M\.cleanup_plan\(params, ctx\)/);
    expect(cleanupLua).not.toMatch(/function M\.cleanup_apply_safe/);
    expect(cleanupLua).not.toMatch(/track_names=.+table\.concat/);
    expect(cleanupLua).not.toMatch(/region_names=.+table\.concat/);
    expect(cleanupLua).toMatch(/duplicate_track_names/);
    expect(cleanupLua).toMatch(/empty_or_unnamed_tracks/);
    expect(cleanupLua).toMatch(/inconsistent_region_names/);
    expect(cleanupLua).toMatch(/folder_depth_observation/);
    expect(cleanupLua).toMatch(/state_warning/);
    expect(cleanupLua).toMatch(/function build_duplicate_track_rename_action\(name, group, tracks\)/);
    expect(cleanupLua).toMatch(/for i = 2, #group do/);
    expect(cleanupLua).toMatch(/candidate = name \.\. " " \.\. tostring\(suffix\)/);
    expect(cleanupLua).toMatch(/return review_rename_action\("name_collision_limit"\)/);
    expect(cleanupLua).toMatch(/status = "executable"/);
    expect(cleanupLua).toMatch(/mode = "agent_step"/);
    expect(cleanupLua).toMatch(/apply_template = "track_rename"/);
    expect(cleanupLua).toMatch(/template = "track_rename"/);
    expect(cleanupLua).toMatch(/expected_before = \{/);
    expect(cleanupLua).toMatch(/action_id = string\.format\("act_%03d", suggestion_index\)/);
    expect(cleanupLua).toMatch(/step_id = string\.format\("step_%03d", step_index\)/);
    expect(cleanupLua).not.toMatch(/template = "region_create"/);
    expect(cleanupLua).not.toMatch(/template = "track_create"/);
    expect(cleanupLua).not.toMatch(/template = "media_import"/);
    expect(cleanupLua).not.toMatch(/template = "render_region"/);
    expect(cleanupLua).not.toMatch(/InsertTrackAtIndex/);
    expect(cleanupLua).not.toMatch(/SetMediaTrackInfo_Value/);
    expect(cleanupLua).not.toMatch(/GetSetMediaTrackInfo_String\([^\n]+true/);
    expect(cleanupLua).not.toMatch(/DeleteTrack/);
    expect(cleanupLua).not.toMatch(/DeleteProjectMarker/);
    expect(cleanupLua).not.toMatch(/Main_OnCommand/);
    expect(cleanupLua).not.toMatch(/UpdateArrange/);
  });

  it("wires Slice 24 delivery_plan/report as read-only artifact templates", async () => {
    const [deliveryManifest, deliveryLua, templateIndex, authoringLint] = await Promise.all([
      readRepoFile("reaper/packs/delivery/manifest.lua"),
      readRepoFile("reaper/packs/delivery/templates/delivery.lua"),
      readRepoFile("packages/mcp-server/src/templates/index.ts"),
      readRepoFile("scripts/template-authoring-lint.mjs"),
    ]);

    expect(templateIndex).toMatch(/DELIVERY_PACK_ID/);
    expect(templateIndex).toMatch(/registerDeliveryTemplates/);
    expect(authoringLint).toMatch(/delivery: "packages\/mcp-server\/src\/packs\/delivery"/);

    expect(deliveryManifest).toMatch(/name = "delivery"/);
    expect(deliveryManifest).toMatch(/delivery_plan\s*=\s*{/);
    expect(deliveryManifest).toMatch(/delivery_report\s*=\s*{/);
    expect(deliveryManifest).toMatch(/entity_kind = "artifact"/);
    expect(deliveryManifest).toMatch(/ref_prefix = "artifact:delivery:plan:"/);
    expect(deliveryManifest).toMatch(/ref_prefix = "artifact:delivery:report:"/);
    expect(deliveryManifest).toMatch(/schema = "openreaper\.delivery_plan\.v1"/);
    expect(deliveryManifest).toMatch(/schema = "openreaper\.delivery_report\.v1"/);
    expect(deliveryManifest).toMatch(/updates_last_result = false/);
    expect(deliveryManifest).not.toMatch(/entity_buckets\s*=/);

    expect(deliveryLua).toMatch(/function M\.delivery_plan\(params, ctx\)/);
    expect(deliveryLua).toMatch(/function M\.delivery_report\(params, ctx\)/);
    expect(deliveryLua).toMatch(/ctx\.artifacts:write_json/);
    expect(deliveryLua).toMatch(/ctx\.artifacts:read\(plan_ref, "payload"\)/);
    expect(deliveryLua).toMatch(/function validate_plan_payload\(plan, plan_ref, errs\)/);
    expect(deliveryLua).toMatch(/owner_pack = "delivery"/);
    expect(deliveryLua).toMatch(/scope = "plan"/);
    expect(deliveryLua).toMatch(/scope = "report"/);
    expect(deliveryLua).toMatch(/producer_template = "delivery_plan"/);
    expect(deliveryLua).toMatch(/producer_template = "delivery_report"/);
    expect(deliveryLua).toMatch(/PLAN_SCHEMA = "openreaper\.delivery_plan\.v1"/);
    expect(deliveryLua).toMatch(/REPORT_SCHEMA = "openreaper\.delivery_report\.v1"/);
    expect(deliveryLua).toMatch(/names\.validate_region_name/);
    expect(deliveryLua).toMatch(/errs\.REGION_NAME_INVALID/);
    expect(deliveryLua).toMatch(/errs\.OUTPUT_DIR_MISSING/);
    expect(deliveryLua).toMatch(/errs\.OUTPUT_DIR_NOT_WRITABLE/);
    expect(deliveryLua).toMatch(/errs\.ARTIFACT_NOT_FOUND|ctx\.artifacts:read/);
    expect(deliveryLua).toMatch(/errs\.ARTIFACT_INVALID/);
    expect(deliveryLua).toMatch(/RIFF/);
    expect(deliveryLua).toMatch(/WAVE/);
    expect(deliveryLua).toMatch(/overall_status = overall_status/);
    expect(deliveryLua).toMatch(/dereferenced = false/);
    expect(deliveryLua).not.toMatch(/afinfo/);
    expect(deliveryLua).not.toMatch(/ExecProcess/);
    expect(deliveryLua).not.toMatch(/Main_OnCommand/);
    expect(deliveryLua).not.toMatch(/InsertTrackAtIndex/);
    expect(deliveryLua).not.toMatch(/SetMediaTrackInfo_Value/);
    expect(deliveryLua).not.toMatch(/GetSetMediaTrackInfo_String\([^\n]+true/);
    expect(deliveryLua).not.toMatch(/DeleteTrack/);
    expect(deliveryLua).not.toMatch(/DeleteProjectMarker/);
    expect(deliveryLua).not.toMatch(/cleanup_apply_safe/);
  });

  it("wires Slice 25 item_audio_analyze as a bounded read-only artifact template", async () => {
    const [analysisManifest, analysisLua, templateIndex, authoringLint] = await Promise.all([
      readRepoFile("reaper/packs/analysis/manifest.lua"),
      readRepoFile("reaper/packs/analysis/templates/analysis.lua"),
      readRepoFile("packages/mcp-server/src/templates/index.ts"),
      readRepoFile("scripts/template-authoring-lint.mjs"),
    ]);

    expect(templateIndex).toMatch(/ANALYSIS_PACK_ID/);
    expect(templateIndex).toMatch(/registerAnalysisTemplates/);
    expect(authoringLint).toMatch(/analysis: "packages\/mcp-server\/src\/packs\/analysis"/);

    expect(analysisManifest).toMatch(/name = "analysis"/);
    expect(analysisManifest).toMatch(/item_audio_analyze\s*=\s*{/);
    expect(analysisManifest).toMatch(/undoable\s*=\s*false/);
    expect(analysisManifest).toMatch(/entity_kind = "artifact"/);
    expect(analysisManifest).toMatch(/ref_prefix = "artifact:analysis:analysis:"/);
    expect(analysisManifest).toMatch(/schema = "openreaper\.analysis\.item_audio\.v1"/);
    expect(analysisManifest).toMatch(/updates_last_result = false/);
    expect(analysisManifest).not.toMatch(/entity_buckets\s*=/);

    expect(analysisLua).toMatch(/function M\.item_audio_analyze\(params, ctx\)/);
    expect(analysisLua).toMatch(/ctx\.artifacts:write_json/);
    expect(analysisLua).toMatch(/command_id = ctx\.command_id/);
    expect(analysisLua).toMatch(/owner_pack = "analysis"/);
    expect(analysisLua).toMatch(/scope = "analysis"/);
    expect(analysisLua).toMatch(/producer_template = "item_audio_analyze"/);
    expect(analysisLua).toMatch(/SCHEMA = "openreaper\.analysis\.item_audio\.v1"/);
    expect(analysisLua).toMatch(/CreateTakeAudioAccessor/);
    expect(analysisLua).toMatch(/GetAudioAccessorSamples/);
    expect(analysisLua).toMatch(/DestroyAudioAccessor/);
    expect(analysisLua).toMatch(/cursor = window\.local_start/);
    expect(analysisLua).toMatch(/while cursor < window\.local_end - EPSILON/);
    expect(analysisLua).not.toMatch(/window\.item_position \+ local_start/);
    expect(analysisLua).not.toMatch(/cursor = window\.project_start/);
    expect(analysisLua).toMatch(/MAX_RANGE_SECONDS = 120/);
    expect(analysisLua).toMatch(/MAX_SILENCE_SEGMENTS = 200/);
    expect(analysisLua).toMatch(/MAX_ARTIFACT_JSON_BYTES = 49152/);
    expect(analysisLua).toMatch(/ctx\.json\.array\(scan\.silence_segments\)/);
    expect(analysisLua).toMatch(/MAX_TRANSIENTS = 200/);
    expect(analysisLua).toMatch(/TRANSIENT_FRAME_SAMPLES = 512/);
    expect(analysisLua).toMatch(/TRANSIENT_MIN_GAP_SECONDS = 0\.05/);
    expect(analysisLua).toMatch(/TRANSIENT_RISE_THRESHOLD_DB = 10/);
    expect(analysisLua).toMatch(/TRANSIENT_THRESHOLD_FLOOR_DBFS = -60/);
    expect(analysisLua).toMatch(/MAX_LOOP_CANDIDATES = 5/);
    expect(analysisLua).toMatch(/LOOP_MIN_DURATION_SECONDS = 0\.25/);
    expect(analysisLua).toMatch(/LOOP_MAX_DURATION_SECONDS = 8\.0/);
    expect(analysisLua).toMatch(/LOOP_MIN_TRANSIENT_INDEX_GAP = 1/);
    expect(analysisLua).toMatch(/LOOP_MAX_PAIRS_CONSIDERED = 4096/);
    expect(analysisLua).toMatch(/LOOP_SILENCE_MARGIN_SECONDS = 0\.04/);
    expect(analysisLua).toMatch(/LOOP_PEAK_CONTINUITY_MAX_DB = 18/);
    expect(analysisLua).toMatch(/CLICK_RISK_WINDOW_MS = 12/);
    expect(analysisLua).toMatch(/CLICK_RISK_MIN_DURATION_SECONDS = 0\.05/);
    expect(analysisLua).toMatch(/CLICK_RISK_MAX_DURATION_SECONDS = 8\.0/);
    expect(analysisLua).toMatch(/CLICK_RISK_LOW_THRESHOLD = 0\.33/);
    expect(analysisLua).toMatch(/CLICK_RISK_HIGH_THRESHOLD = 0\.66/);
    expect(analysisLua).toMatch(/CLICK_RISK_SAMPLE_DELTA_NORM = 0\.5/);
    expect(analysisLua).toMatch(/CLICK_RISK_HARD_DISCONTINUITY_DELTA = 0\.5/);
    expect(analysisLua).toMatch(/threshold_db = math\.max\(TRANSIENT_THRESHOLD_FLOOR_DBFS, peak_db - 36\)/);
    expect(analysisLua).toMatch(/algorithm_version = "transients_v1"/);
    expect(analysisLua).toMatch(/algorithm_version = "loop_candidates_v1"/);
    expect(analysisLua).toMatch(/algorithm_version = "click_risk_v1"/);
    expect(analysisLua).toMatch(/events = ctx\.json\.array\(transients\.events\)/);
    expect(analysisLua).toMatch(/candidates = ctx\.json\.array\(loop_candidates\.candidates\)/);
    expect(analysisLua).toMatch(/reason = "transient_pair_duration_peak_continuity"/);
    expect(analysisLua).toMatch(/features, "loop_candidates"/);
    expect(analysisLua).toMatch(/features, "click_risk"/);
    expect(analysisLua).toMatch(/score_direction = "higher_is_more_dangerous"/);
    expect(analysisLua).toMatch(/hard_discontinuity_delta = CLICK_RISK_HARD_DISCONTINUITY_DELTA/);
    expect(analysisLua).toMatch(/risk_label = risk_label\(score\)/);
    expect(analysisLua).toMatch(/source = "best_loop_candidate"/);
    expect(analysisLua).toMatch(/source = "user"/);
    expect(analysisLua).toMatch(/transient_threshold_floor_dbfs = TRANSIENT_THRESHOLD_FLOOR_DBFS/);
    expect(analysisLua).toMatch(/loop_max_pairs_considered = LOOP_MAX_PAIRS_CONSIDERED/);
    expect(analysisLua).toMatch(/click_risk_window_ms = CLICK_RISK_WINDOW_MS/);
    expect(analysisLua).toMatch(/threshold_floor_dbfs = transients\.threshold_floor_dbfs/);
    expect(analysisLua).toMatch(/RMS dBFS, not LUFS/);
    expect(analysisLua).toMatch(/Sample peak, not true peak/);
    expect(analysisLua).toMatch(/transients are heuristic onset candidates/);
    expect(analysisLua).toMatch(/loop_candidates are heuristic intervals/);
    expect(analysisLua).toMatch(/click_risk is a heuristic boundary score/);
    expect(analysisLua).toMatch(/errs\.AUDIO_SOURCE_OFFLINE/);
    expect(analysisLua).toMatch(/errs\.ANALYSIS_FAILED/);
    expect(analysisLua).not.toMatch(/scope = "transients"/);
    expect(analysisLua).not.toMatch(/scope = "loop_candidates"/);
    expect(analysisLua).not.toMatch(/scope = "click_risk"/);
    expect(analysisLua).not.toMatch(/OpenAudio/);
    expect(analysisLua).not.toMatch(/ExecProcess/);
    expect(analysisLua).not.toMatch(/Main_OnCommand/);
    expect(analysisLua).not.toMatch(/SetMediaItemTakeInfo_Value\([^\n]+"B_LOOPSRC"/);
    expect(analysisLua).not.toMatch(/D_FADEINLEN|D_FADEOUTLEN/);
    expect(analysisLua).not.toMatch(/InsertTrackAtIndex/);
    expect(analysisLua).not.toMatch(/SetMediaTrackInfo_Value/);
    expect(analysisLua).not.toMatch(/SetMediaItemInfo_Value/);
    expect(analysisLua).not.toMatch(/SetMediaItemTakeInfo_Value/);
    expect(analysisLua).not.toMatch(/GetSetMediaTrackInfo_String\([^\n]+true/);
    expect(analysisLua).not.toMatch(/DeleteTrack/);
    expect(analysisLua).not.toMatch(/render_region/);
  });

  it("keeps Lua runtime code paths free of string-literal error codes", async () => {
    const files = [
      "reaper/streetlight_bridge.lua",
      "reaper/packs/core/refs.lua",
      "reaper/packs/core/templates/item.lua",
      "reaper/packs/core/templates/track.lua",
      "reaper/packs/core/templates/region.lua",
      "reaper/packs/core/templates/media.lua",
      "reaper/packs/core/templates/render.lua",
      "reaper/packs/core/lib/artifacts.lua",
      "reaper/packs/cleanup/templates/cleanup.lua",
      "reaper/packs/delivery/templates/delivery.lua",
      "reaper/packs/analysis/templates/analysis.lua",
    ];
    const [errorsTs, ...texts] = await Promise.all([
      readRepoFile("packages/core/src/errors.ts"),
      ...files.map((file) => readRepoFile(file)),
    ]);
    const codes = parseErrorCodesTs(errorsTs);
    const usage = diffLuaErrorCodeLiteralUsage(
      files.map((file, index) => ({ path: file, text: texts[index] })),
      codes,
    );

    expect(usage).toEqual([]);
  });
});
