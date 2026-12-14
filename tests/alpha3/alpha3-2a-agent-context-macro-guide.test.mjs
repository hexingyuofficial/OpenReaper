import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  ALPHA3_2_5_0_EXECUTABLE_TARGET_IDS,
} from "../../packages/mcp-server/src/alpha3-2-5-0-macro-inventory-v1.mjs";
import {
  ALPHA3_2A_ACTION_MANUAL_FIELDS,
  ALPHA3_2A_AGENT_CONTEXT_MACRO_GUIDE_CONTRACT,
  ALPHA3_2A_AGENT_CONTEXT_MACRO_GUIDE_VERSION,
  ALPHA3_2A_CONTRACT_ONLY_MACRO_IDS,
  ALPHA3_2A_DEFAULT_GUIDE_DELTA_MAX_BYTES,
  ALPHA3_2A_DEFAULT_GUIDE_MAX_BYTES,
  ALPHA3_2A_DEFAULT_LIST_TEMPLATES_MAX_BYTES,
  ALPHA3_2A_DEFAULT_PRODUCT_SURFACE_BASELINE_MAX_BYTES,
  ALPHA3_2A_EXACT_MANUAL_MAX_BYTES,
  ALPHA3_2A_PRIMARY_MACRO_IDS,
  ALPHA3_2A_CONTROL_CONSOLIDATION_DEFER,
  ALPHA3_2A_PROJECT_FILE_TEMPLATE_POSTURE,
  ALPHA3_2A_PROJECT_QUERY_ENTITIES,
  ALPHA3_2A_REQUESTED_EXPANSIONS_CONTRACT,
  ALPHA3_2A_SECONDARY_MACRO_ROWS,
  attachAlpha3_2AAgentContextProductMetadata,
  createAlpha3_2AAgentContextMacroGuide,
} from "../../packages/mcp-server/src/alpha3-2a-agent-context-macro-guide-v1.mjs";
import {
  ALPHA3_3_B1_AGENT_CONTEXT_MACRO_GUIDE_CONTRACT,
  ALPHA3_3_B1_AGENT_CONTEXT_MACRO_GUIDE_VERSION,
  ALPHA3_3_B1_REQUESTED_EXPANSIONS_CONTRACT,
} from "../../packages/mcp-server/src/alpha3-3-b1-agent-context-macro-guide-v1.mjs";
import { ALPHA3_3_B1_VISIBLE_EXECUTABLE_IDS } from "../../packages/mcp-server/src/alpha3-3-b1-macro-portfolio-v1.mjs";
import {
  executeAlpha3_2EProjectLayoutMacro,
  planAlpha3_2EProjectLayoutMacro,
} from "../../packages/mcp-server/src/alpha3-2e-project-layout-v1.mjs";
import { createCallTemplateRuntime } from "../../packages/mcp-server/src/call-template-runtime-v1.mjs";
import { createDiscoveryCatalog } from "../../packages/mcp-server/src/discovery-menu-v1.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const STDIO_SERVER = path.join(REPO_ROOT, "packages/mcp-server/src/openreaper-mcp-stdio.mjs");
const EXPECTED_TOOLS = ["ping", "get_state", "list_templates", "list_recipes", "call_template", "call_recipe"];
const EXPECTED_PRIMARY_IDS = [
  "macro.project.inspect",
  "macro.project.query",
  "macro.project.delete_targets",
  "macro.project.apply_layout",
  "macro.routing.apply",
  "macro.media.place_assets",
  "macro.render.targets",
];
const EXPECTED_QUERY_ENTITIES = [
  "status",
  "selected_context",
  "tracks",
  "items",
  "takes",
  "fx",
  "routing",
  "automation",
  "markers_regions",
  "media_sources",
  "duplicates",
  "changed_since",
];
const EXPECTED_PROJECT_FILE_TEMPLATE_IDS = [
  "template.project.read_current_project_path",
  "template.project.read_dirty_state",
  "template.project.save_current_project",
  "template.project.save_project_as",
];
const EXPECTED_COVERED_LEGACY_MAPPING = {
  "macro.index_status": "macro.project.query",
  "macro.selected_context": "macro.project.query",
  "macro.query_tracks": "macro.project.query",
  "macro.query_items": "macro.project.query",
  "macro.query_takes": "macro.project.query",
  "macro.query_fx": "macro.project.query",
  "macro.query_routing": "macro.project.query",
  "macro.query_automation": "macro.project.query",
  "macro.query_markers": "macro.project.query",
  "macro.query_media": "macro.project.query",
  "macro.hydrate_refs": "macro.project.query",
  "macro.changed_since": "macro.project.query",
  "macro.set_track_controls": "macro.controls.set",
  "macro.set_item_controls": "macro.controls.set",
  "macro.set_take_controls": "macro.controls.set",
  "macro.set_transport_controls": "macro.controls.set",
  "macro.set_send_controls": "macro.controls.set",
};
const EXPECTED_CONSOLIDATED_CONTROL_IDS = [
  "macro.set_track_controls",
  "macro.set_item_controls",
  "macro.set_take_controls",
  "macro.set_transport_controls",
  "macro.set_send_controls",
];
const EXPECTED_DISTINCT_LEGACY_IDS = [
  "macro.set_midi_controls",
];
const EXPECTED_EXECUTABLE_MACRO_IDS = [
  "macro.project.inspect",
  "macro.project.query",
  "macro.project.delete_targets",
  "macro.project.apply_layout",
  "macro.project.file",
  "macro.routing.apply",
  "macro.media.place_assets",
  "macro.midi.create_clip",
  "macro.fx.apply_native_chain",
  "macro.render.targets",
  "macro.set_stock_plugin_controls",
  "macro.controls.set",
];
const EXPECTED_SECONDARY_EXECUTABLE_IDS = [
  "macro.project.file",
  "macro.midi.create_clip",
  "macro.fx.apply_native_chain",
  "macro.controls.set",
  "macro.set_stock_plugin_controls",
];
const EXPECTED_CURRENT_PRODUCT_MACRO_IDS = [...ALPHA3_3_B1_VISIBLE_EXECUTABLE_IDS];
const EXPECTED_EXPANDED_DETAIL_FIELDS = [
  "agent_startup_guidance_snapshot",
  "speed_productization_snapshot",
  "reuse_ecosystem_snapshot",
  "startup_readiness_snapshot",
  "project_index_user_flow_snapshot",
  "macro_execution_convenience_snapshot",
  "stock_plugin_live_evidence",
  "stock_plugin_product_gate_snapshot",
  "startup_health_snapshot",
  "startup_assistant_snapshot",
  "startup_wrapper_snapshot",
];
const EXPECTED_COMPACT_PRODUCT_SURFACE_FIELDS = [
  "contract",
  "surface",
  "detail_level",
  "expanded_via",
  "expanded_detail_fields",
  "agent_startup_guidance",
  "agent_context_macro_guide",
  "macro_first_routing",
  "item_schema",
  "workflow_rhythm",
  "startup_preflight",
  "blocker_guidance",
  "orchestration_policy",
  "speed_productization",
  "reuse_ecosystem",
  "startup_readiness",
  "project_index_queries",
  "project_index_user_flow",
  "generic_control_macros",
  "macro_execution_convenience",
  "stock_plugin_fluency",
  "stock_plugin_product_gate",
  "startup_health",
  "startup_assistant",
  "startup_wrapper",
];

describe("Alpha3.2-A agent context and macro guide fix round", () => {
  it("keeps exactly seven ordered primary ids and marks the guide runtime-aligned for the 12-Macro surface", () => {
    const guide = createAlpha3_2AAgentContextMacroGuide();

    assert.deepEqual(ALPHA3_2A_PRIMARY_MACRO_IDS, EXPECTED_PRIMARY_IDS);
    assert.deepEqual(guide.primary_spine.ordered_ids, EXPECTED_PRIMARY_IDS);
    assert.deepEqual(guide.primary_spine.rows.map((row) => row.id), EXPECTED_PRIMARY_IDS);
    assert.equal(new Set(guide.primary_spine.ordered_ids).size, 7);
    assert.deepEqual(ALPHA3_2_5_0_EXECUTABLE_TARGET_IDS, EXPECTED_EXECUTABLE_MACRO_IDS);
    assert.deepEqual(guide.ranked_executable_macro_menu.macro_ids, EXPECTED_EXECUTABLE_MACRO_IDS);
    assert.equal(guide.ranked_executable_macro_menu.macros_before_templates, true);
    assert.equal(guide.ranked_executable_macro_menu.compact_default_menu, true);
    assert.equal(guide.status, "runtime_aligned");
    assert.equal(guide.review_status, "truthful_12_macro_surface");
    assert.equal(guide.primary_spine.current_posture, "runtime_aligned_primary_manuals");
  });

  it("keeps default product metadata compact and expands complete manuals only by exact id", () => {
    const runtime = createCallTemplateRuntime();
    const surface = runtime.list_templates().product_surface;
    const guide = surface.agent_context_macro_guide;

    assert.deepEqual(Object.keys(surface), EXPECTED_COMPACT_PRODUCT_SURFACE_FIELDS);
    assert.equal(surface.detail_level, "compact");
    assert.equal(surface.expanded_via, "exact_ids");
    assert.deepEqual(surface.expanded_detail_fields, EXPECTED_EXPANDED_DETAIL_FIELDS);
    assert.deepEqual(expandedDetailFieldsPresent(surface), []);

    assert.deepEqual(guide.macro_menu.macro_ids, EXPECTED_CURRENT_PRODUCT_MACRO_IDS);
    assert.equal(guide.macro_menu.rows.every((row) => !Object.hasOwn(row, "action_manual")), true);
    assert.equal(Object.hasOwn(guide, "primary_spine"), false);
    assert.equal(Object.hasOwn(guide, "secondary_menu"), false);

    const exact = runtime.list_templates({ ids: ["macro.project.inspect", "macro.midi.apply"], fields: ["id"] });
    for (const expansion of exact.product_surface.agent_context_macro_guide.requested_expansions.items) {
      assert.deepEqual(Object.keys(expansion.action_manual), ALPHA3_2A_ACTION_MANUAL_FIELDS);
      for (const field of ALPHA3_2A_ACTION_MANUAL_FIELDS) {
        assert.equal(hasContent(expansion.action_manual[field]), true, `${expansion.id}.${field}`);
      }
    }
  });

  it("moves full primary/project-file manuals into ordered requested_expansions while preserving missing_ids", () => {
    const runtime = createCallTemplateRuntime();
    const requested = [
      "macro.render.targets",
      "macro.index_status",
      "macro.project.file",
      "macro.missing",
      "macro.project.inspect",
    ];
    const exact = runtime.list_templates({ ids: requested, fields: ["id"] });
    const surface = exact.product_surface;
    const expansions = surface.agent_context_macro_guide.requested_expansions;

    assert.equal(surface.detail_level, "expanded");
    assert.equal(surface.expanded_via, "exact_ids");
    assert.deepEqual(surface.expanded_detail_fields, EXPECTED_EXPANDED_DETAIL_FIELDS);
    assert.deepEqual(expandedDetailFieldsPresent(surface), EXPECTED_EXPANDED_DETAIL_FIELDS);
    assert.deepEqual(exact.items.map((item) => item.id), [
      "macro.render.targets",
      "macro.project.file",
      "macro.project.inspect",
    ]);
    assert.deepEqual(exact.missing_ids, ["macro.index_status", "macro.missing"]);
    assert.deepEqual(expansions.requested_ids, requested);
    assert.deepEqual(expansions.missing_ids, ["macro.index_status", "macro.missing"]);
    assert.equal(expansions.contract, ALPHA3_3_B1_REQUESTED_EXPANSIONS_CONTRACT);
    assert.equal(expansions.version, ALPHA3_3_B1_AGENT_CONTEXT_MACRO_GUIDE_VERSION);
    assert.deepEqual(expansions.items.map((item) => item.id), [
      "macro.render.targets",
      "macro.project.file",
      "macro.project.inspect",
    ]);
    for (const expansion of expansions.items) {
      assert.equal(expansion.runnable, true);
      assert.equal(expansion.implementation_status, "executable_registered_program");
      assert.deepEqual(Object.keys(expansion.action_manual), ALPHA3_2A_ACTION_MANUAL_FIELDS);
      assert.equal(Buffer.byteLength(JSON.stringify(expansion.action_manual)) <= ALPHA3_2A_EXACT_MANUAL_MAX_BYTES, true);
    }
  });

  it("restores explicit fields semantics and rejects action_manual as an unknown discovery field", () => {
    const runtime = createCallTemplateRuntime();
    const idOnly = runtime.list_templates({
      ids: ["macro.project.inspect", "macro.index_status", "macro.project.file"],
      fields: ["id"],
    });

    for (const item of idOnly.items) {
      assert.deepEqual(Object.keys(item).sort(), ["capability_truth", "id"]);
      assert.equal(Object.hasOwn(item, "action_manual"), false);
      assert.equal(Object.hasOwn(item, "compatibility"), false);
      assert.equal(Object.keys(item).some((key) => key.startsWith("guide_")), false);
    }

    const macroDetails = runtime.list_templates({
      ids: ["macro.controls.set", "macro.fx.set_controls"],
      fields: ["id", "inputSchema", "outputSchema", "examples", "expectedDelta"],
    });
    assert.deepEqual(macroDetails.items.map((item) => item.id), ["macro.controls.set", "macro.fx.set_controls"]);
    for (const item of macroDetails.items) {
      assert.ok(item.inputSchema);
      assert.ok(item.outputSchema);
      assert.ok(Array.isArray(item.examples));
      assert.ok(item.expectedDelta);
      assert.equal(Object.hasOwn(item, "action_manual"), false);
      assert.equal(Object.hasOwn(item, "compatibility"), false);
      assert.equal(Object.keys(item).some((key) => key.startsWith("guide_")), false);
    }
    const removed = runtime.list_templates({ ids: EXPECTED_CONSOLIDATED_CONTROL_IDS, fields: ["id"] });
    assert.deepEqual(removed.items, []);
    assert.deepEqual(removed.missing_ids, EXPECTED_CONSOLIDATED_CONTROL_IDS);

    assert.throws(
      () => runtime.list_templates({ ids: ["macro.project.inspect"], fields: ["action_manual"] }),
      /Unknown field\(s\): action_manual/,
    );
  });

  it("uses the active-plan project.query entity vocabulary exactly", () => {
    const runtime = createCallTemplateRuntime();
    const exact = runtime.list_templates({ ids: ["macro.project.query"], fields: ["id"] });
    const manual = exact.product_surface.agent_context_macro_guide.requested_expansions.items[0].action_manual;

    assert.deepEqual(ALPHA3_2A_PROJECT_QUERY_ENTITIES, EXPECTED_QUERY_ENTITIES);
    assert.equal(manual.input_shape.entity, EXPECTED_QUERY_ENTITIES.join(" | "));
  });

  it("reports four accepted/live-smoked project-file templates and an executable save Macro with new/open/create held", () => {
    const runtime = createCallTemplateRuntime();
    const requested = runtime.list_templates({
      ids: ["macro.project.inspect", "macro.project.file"],
      fields: ["id"],
    }).product_surface.agent_context_macro_guide.requested_expansions.items;
    const inspectManual = requested.find((item) => item.id === "macro.project.inspect").action_manual;
    const projectFileManual = requested.find((item) => item.id === "macro.project.file").action_manual;

    assert.deepEqual(ALPHA3_2A_PROJECT_FILE_TEMPLATE_POSTURE.ids.map((row) => row.id), EXPECTED_PROJECT_FILE_TEMPLATE_IDS);
    assert.match(inspectManual.input_shape.fields, /exactly one requested indexed row scope/);
    assert.match(inspectManual.input_shape.fields_by_scope, /selected_context, tracks, items, and markers_regions/);
    assert.deepEqual(inspectManual.examples.find((row) => row.name === "tracks and items").input.fields_by_scope, {
      tracks: ["ref", "name", "index"],
      items: ["ref", "track_ref", "start_seconds"],
    });
    assert.match(inspectManual.readback_steps.join(" "), /project identity\/path/);
    for (const id of EXPECTED_PROJECT_FILE_TEMPLATE_IDS) {
      assert.equal(projectFileManual.underlying_actions.some((row) => row.includes(id)), true, id);
    }
    assert.match(projectFileManual.success_criteria.join(" "), /save_current.*exact preflight path.*save_as.*exact target_path/);
  });

  it("publishes explicit portfolio ids, legacy mappings, removals, and distinct-legacy blockers", () => {
    const guide = createAlpha3_2AAgentContextMacroGuide();
    const portfolio = guide.portfolio;

    assert.deepEqual(portfolio.primary_ids, EXPECTED_PRIMARY_IDS);
    assert.deepEqual(portfolio.secondary_ids, EXPECTED_SECONDARY_EXECUTABLE_IDS);
    assert.deepEqual(portfolio.executable_official_ids, EXPECTED_EXECUTABLE_MACRO_IDS);
    assert.deepEqual(portfolio.covered_legacy_ids, Object.keys(EXPECTED_COVERED_LEGACY_MAPPING));
    assert.deepEqual(portfolio.legacy_to_primary_mapping, EXPECTED_COVERED_LEGACY_MAPPING);
    assert.deepEqual(
      portfolio.removed_legacy_ids,
      Object.keys(EXPECTED_COVERED_LEGACY_MAPPING).filter((id) => id !== "macro.selected_context"),
    );
    assert.equal(portfolio.legacy_query_posture.public_generic_id, "macro.project.query");
    assert.deepEqual(portfolio.legacy_query_posture.temporary_compatibility_ids, ["macro.selected_context"]);
    assert.equal(portfolio.legacy_query_posture.generic_status, "executable_registered_macro_program");
    assert.deepEqual(portfolio.distinct_legacy.ids, EXPECTED_DISTINCT_LEGACY_IDS);
    assert.equal(portfolio.distinct_legacy.blockers.length, 1);
    assert.equal(portfolio.distinct_legacy.blockers.every((blocker) => blocker.length > 0), true);
    assert.match(portfolio.claim_boundary, /Twelve public Macros are executable/);
  });

  it("publishes the consolidated control Macro and withdraws its five old public names", () => {
    const runtime = createCallTemplateRuntime();
    const guide = createAlpha3_2AAgentContextMacroGuide();
    const defaultMenu = runtime.list_templates();
    const defaultGuide = defaultMenu.product_surface.agent_context_macro_guide;
    const exactLegacy = runtime.list_templates({
      ids: [...EXPECTED_CONSOLIDATED_CONTROL_IDS, ...EXPECTED_DISTINCT_LEGACY_IDS, "macro.set_stock_plugin_controls", "macro.fx.set_controls"],
      fields: ["id"],
    });
    const consolidated = runtime.list_templates({
      ids: ["macro.controls.set"],
      fields: ["id"],
    });

    assert.deepEqual(guide.control_consolidation, ALPHA3_2A_CONTROL_CONSOLIDATION_DEFER);
    assert.equal(guide.control_consolidation.status, "accepted_executable");
    assert.equal(guide.control_consolidation.proposed_id, "macro.controls.set");
    assert.equal(guide.control_consolidation.public_runtime, true);
    assert.equal(guide.control_consolidation.public_discovery, true);
    assert.equal(guide.control_consolidation.surface, "primary_executable");
    assert.deepEqual(guide.control_consolidation.consolidated_legacy_ids, EXPECTED_CONSOLIDATED_CONTROL_IDS);
    assert.deepEqual(guide.control_consolidation.withdrawn_ids, ["macro.set_midi_controls"]);
    assert.equal(guide.primary_spine.rows.some((row) => EXPECTED_CONSOLIDATED_CONTROL_IDS.includes(row.id)), false);
    assert.equal(defaultGuide.requested_expansions.items.length, 0);
    assert.deepEqual(exactLegacy.items.map((item) => item.id), ["macro.fx.set_controls"]);
    assert.deepEqual(exactLegacy.missing_ids, [...EXPECTED_CONSOLIDATED_CONTROL_IDS, "macro.set_midi_controls", "macro.set_stock_plugin_controls"]);
    assert.deepEqual(exactLegacy.product_surface.agent_context_macro_guide.requested_expansions.items.map((item) => item.id), ["macro.fx.set_controls"]);
    assert.deepEqual(consolidated.items.map((item) => item.id), ["macro.controls.set"]);
    assert.deepEqual(defaultMenu.items.filter((item) => item.action_kind === "macro").map((item) => item.id), [
      "macro.project.inspect",
      "macro.project.query",
      "macro.project.delete_targets",
      "macro.project.apply_layout",
      "macro.project.file",
      "macro.routing.apply",
      "macro.media.place_assets",
      "macro.items.analyze",
      "macro.items.apply",
      "macro.midi.apply",
      "macro.fx.apply_chain",
      "macro.fx.set_controls",
      "macro.controls.set",
      "macro.automation.apply",
      "macro.render.targets",
    ]);
  });

  it("enforces the compact default 96-KiB budget while preserving the guide", () => {
    const runtime = createCallTemplateRuntime();
    const menu = runtime.list_templates();
    const baseline = structuredClone(menu);
    delete baseline.product_surface.agent_context_macro_guide;

    const baselineBytes = Buffer.byteLength(JSON.stringify(baseline));
    const guideBytes = Buffer.byteLength(JSON.stringify(menu.product_surface.agent_context_macro_guide));
    const totalBytes = Buffer.byteLength(JSON.stringify(menu));
    const guideDeltaBytes = totalBytes - baselineBytes;
    const marginBytes = ALPHA3_2A_DEFAULT_LIST_TEMPLATES_MAX_BYTES - totalBytes;

    assert.equal(baselineBytes <= ALPHA3_2A_DEFAULT_PRODUCT_SURFACE_BASELINE_MAX_BYTES, true, `${baselineBytes}`);
    assert.equal(guideBytes <= ALPHA3_2A_DEFAULT_GUIDE_MAX_BYTES, true, `${guideBytes}`);
    assert.equal(guideDeltaBytes <= ALPHA3_2A_DEFAULT_GUIDE_DELTA_MAX_BYTES, true, `${guideDeltaBytes}`);
    assert.equal(totalBytes <= ALPHA3_2A_DEFAULT_LIST_TEMPLATES_MAX_BYTES, true, `${totalBytes}`);
    assert.equal(marginBytes >= 512, true, `${marginBytes}`);
  });

  it("keeps contract-only ids held and returns typed live blockers for executable Macros offline", async () => {
    const runtime = createCallTemplateRuntime();

    assert.deepEqual(ALPHA3_2A_CONTRACT_ONLY_MACRO_IDS, EXPECTED_PRIMARY_IDS.filter((id) => !["macro.project.query", "macro.project.inspect", "macro.project.delete_targets", "macro.project.apply_layout", "macro.routing.apply", "macro.media.place_assets", "macro.render.targets"].includes(id)));
    for (const id of ALPHA3_2A_CONTRACT_ONLY_MACRO_IDS) {
      const result = await runtime.call_template({ id, input: {} });
      assert.equal(result.ok, false);
      assert.equal(result.error?.code ?? result.error_code, "CALL_TEMPLATE_ID_HELD");
      assert.equal(result.error?.details?.implementation_status, "contract_only_non_runnable");
    }

    const queryGuide = createAlpha3_2AAgentContextMacroGuide({ requested_ids: ["macro.project.query"] })
      .requested_expansions.items[0];
    assert.equal(queryGuide.implementation_status, "executable_registered_program");
    assert.equal(queryGuide.runnable, true);

    const projectFile = await runtime.call_template({ id: "macro.project.file", input: { operation: "save_current" } });
    assert.equal(projectFile.ok, false);
    assert.equal(projectFile.contract, "macro.execution.v1");
    assert.equal(projectFile.error.code, "PROJECT_FILE_EXECUTOR_UNAVAILABLE");

    const oldControl = await runtime.call_template({ id: "macro.set_track_controls", input: {} });
    assert.equal(oldControl.ok, false);
    assert.equal(oldControl.error.code, "CALL_TEMPLATE_ID_REPLACED");
    assert.equal(oldControl.error.details.replacement, "macro.controls.set");

    const legacy = await runtime.call_template({ id: "macro.index_status", input: { scope: "project" } });
    assert.equal(legacy.ok, false);
    assert.equal(legacy.template.id, "macro.index_status");
    assert.equal(legacy.error.code, "CALL_TEMPLATE_ID_REPLACED");
    assert.equal(legacy.error.details.id, "macro.index_status");
    assert.equal(legacy.error.details.replacement, "macro.project.query");
  });

  it("keeps the exact apply_layout manual example executable through the registered runtime", async () => {
    const expansion = createAlpha3_2AAgentContextMacroGuide({ requested_ids: ["macro.project.apply_layout"] })
      .requested_expansions.items[0];
    const example = expansion.action_manual.examples.find((entry) => entry.name === "create drum folder");
    assert.ok(example);

    const plan = planAlpha3_2EProjectLayoutMacro(example.input);
    assert.equal(plan.ok, true);
    assert.deepEqual(plan.preview.rows.map(({ id, parent_id }) => ({ id, parent_id })), [
      { id: "drums", parent_id: null },
      { id: "kick", parent_id: "drums" },
      { id: "snare", parent_id: "drums" },
    ]);

    const calls = [];
    const result = await executeAlpha3_2EProjectLayoutMacro({
      request: { id: "macro.project.apply_layout", input: example.input },
      executeAtomic: async ({ id }) => {
        calls.push(id);
        return {
          ok: true,
          request: { id },
          verification: { status: "passed" },
          result: { summary: { tracks: [] }, readback: { tracks: [] }, refs: [] },
        };
      },
      now: () => new Date("2026-07-15T00:00:00Z"),
    });

    assert.equal(result.contract, "macro.execution.v1");
    assert.equal(result.ok, true);
    assert.equal(result.execution.status, "dry_run_completed");
    assert.deepEqual(calls, ["template.tracks.list_tracks", "template.tracks.read_folder_structure"]);
    assert.deepEqual(result.result.data.preview.rows.map(({ id, parent_id }) => ({ id, parent_id })), [
      { id: "drums", parent_id: null },
      { id: "kick", parent_id: "drums" },
      { id: "snare", parent_id: "drums" },
    ]);
  });

  it("retains folded secondary discovery, empty/draft recipe guidance, six tools, and no bypass", () => {
    const guide = createAlpha3_2AAgentContextMacroGuide();
    const secondaryIds = guide.secondary_menu.rows.map((row) => row.id);

    assert.equal(guide.secondary_menu.folded, true);
    assert.deepEqual(secondaryIds, EXPECTED_SECONDARY_EXECUTABLE_IDS);
    for (const id of Object.entries(EXPECTED_COVERED_LEGACY_MAPPING)
      .filter(([id, replacement]) => id !== "macro.selected_context" && replacement === "macro.project.query")
      .map(([id]) => id)) {
      assert.equal(secondaryIds.includes(id), false, id);
    }
    for (const id of EXPECTED_CONSOLIDATED_CONTROL_IDS) assert.equal(secondaryIds.includes(id), false, id);
    assert.match(guide.recipe_guidance.empty_catalog, /ad-hoc composition/);
    assert.match(guide.recipe_guidance.draft_only_catalog, /official\/live-smoked/);
    assert.deepEqual(guide.tool_surface.tools, EXPECTED_TOOLS);
    assert.equal(guide.tool_surface.count, 6);
    assert.equal(guide.tool_surface.list_macros, false);
    assert.equal(guide.recipe_guidance.public_call_recipe, true);
    assert.equal(guide.recipe_guidance.hidden_recipe_executor, false);
    assert.equal(guide.safety_boundary.public_call_recipe, true);
    assert.equal(
      Object.entries(guide.safety_boundary)
        .filter(([key]) => key !== "public_call_recipe")
        .every(([, value]) => value === false),
      true,
    );
  });

  it("decorates empty recipe discovery with the same default candidate guide and manual cards", () => {
    const response = attachAlpha3_2AAgentContextProductMetadata(
      createDiscoveryCatalog({ recipes: [] }).list_recipes(),
    );
    const guide = response.product_surface.agent_context_macro_guide;

    assert.equal(response.items.length, 0);
    assert.equal(guide.contract, ALPHA3_2A_AGENT_CONTEXT_MACRO_GUIDE_CONTRACT);
    assert.equal(guide.version, ALPHA3_2A_AGENT_CONTEXT_MACRO_GUIDE_VERSION);
    assert.equal(guide.status, "runtime_aligned");
    assert.equal(guide.review_status, "truthful_12_macro_surface");
    assert.equal(guide.primary_spine.rows.every((row) => hasCompleteManual(row.action_manual)), true);
    assert.deepEqual(guide.requested_expansions.items, []);
  });

  it("proves default/manual/legacy behavior through actual stdio MCP calls", { timeout: 30_000 }, async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [STDIO_SERVER],
      cwd: REPO_ROOT,
      env: sanitizedServerEnv(),
      stderr: "pipe",
    });
    const client = new Client({ name: "alpha3-2a-fix-review", version: "1.0.0" }, { capabilities: {} });

    try {
      await client.connect(transport);
      const tools = await client.listTools();
      assert.deepEqual(tools.tools.map((tool) => tool.name).sort(), [...EXPECTED_TOOLS].sort());
      assert.equal(tools.tools.length, 6);
      assert.equal(tools.tools.some((tool) => tool.name === "list_macros"), false);
      assert.match(tools.tools.find((tool) => tool.name === "list_templates").description, /Discover executable Macros or exact Template manuals/);
      assert.match(tools.tools.find((tool) => tool.name === "list_templates").description, /check its capability and safety constraints/);
      assert.match(tools.tools.find((tool) => tool.name === "list_recipes").description, /Discover or inspect saved Recipes by exact id/);
      assert.match(tools.tools.find((tool) => tool.name === "list_recipes").description, /complete stored revision identity/);

      const pingResult = await client.callTool({ name: "ping", arguments: {} });
      const stateResult = await client.callTool({ name: "get_state", arguments: {} });
      const templatesResult = await client.callTool({ name: "list_templates", arguments: {} });
      const catalogResult = await client.callTool({
        name: "list_templates",
        arguments: { surface: "catalog", limit: 25 },
      });
      const noMatchQueryResult = await client.callTool({
        name: "list_templates",
        arguments: { surface: "catalog", query: "macro.project.inspect", limit: 25 },
      });
      const recipesResult = await client.callTool({ name: "list_recipes", arguments: {} });
      const exactResult = await client.callTool({
        name: "list_templates",
        arguments: {
          ids: ["macro.project.query", "macro.index_status", "macro.missing", "macro.project.inspect"],
          fields: ["id"],
        },
      });
      const legacyResult = await client.callTool({
        name: "call_template",
        arguments: { id: "macro.index_status", input: { scope: "project" } },
      });
      const renderResult = await client.callTool({
        name: "call_template",
        arguments: { id: "macro.render.targets", input: { target_kind: "whole_project", format: "wav", dry_run: true } },
      });
      const inspectResult = await client.callTool({
        name: "call_template",
        arguments: { id: "macro.project.inspect", input: { include: ["project_path", "dirty_state"] } },
      });

      const ping = parseToolJson(pingResult);
      const state = parseToolJson(stateResult);
      const templates = parseToolJson(templatesResult);
      const catalog = parseToolJson(catalogResult);
      const noMatchQuery = parseToolJson(noMatchQueryResult);
      const recipes = parseToolJson(recipesResult);
      const exact = parseToolJson(exactResult);
      const legacy = parseToolJson(legacyResult);
      const render = parseToolJson(renderResult);
      const inspect = parseToolJson(inspectResult);
      assert.equal(Object.hasOwn(ping, "product_surface"), false);
      assert.equal(Object.hasOwn(ping, "agent_startup_guidance"), false);
      const guide = recipes.product_surface.agent_context_macro_guide;
        assert.equal(guide.contract, ALPHA3_3_B1_AGENT_CONTEXT_MACRO_GUIDE_CONTRACT);
        assert.equal(guide.version, ALPHA3_3_B1_AGENT_CONTEXT_MACRO_GUIDE_VERSION);
        assert.deepEqual(guide.macro_menu.macro_ids, EXPECTED_CURRENT_PRODUCT_MACRO_IDS);
        assert.equal(Object.hasOwn(guide, "primary_spine"), false);
        assert.equal(Object.hasOwn(guide, "secondary_menu"), false);
      const templateGuide = templates.product_surface.agent_context_macro_guide;
      assert.equal(templateGuide.contract, ALPHA3_3_B1_AGENT_CONTEXT_MACRO_GUIDE_CONTRACT);
      assert.equal(templateGuide.version, ALPHA3_3_B1_AGENT_CONTEXT_MACRO_GUIDE_VERSION);
      assert.deepEqual(templateGuide.macro_menu.macro_ids, EXPECTED_CURRENT_PRODUCT_MACRO_IDS);
      assert.equal(Object.hasOwn(templateGuide, "primary_spine"), false);
      assert.equal(templates.product_surface.projection, "agent_compact_v1");
      assert.equal(toolTextBytes(templatesResult) <= 49_152, true, `${toolTextBytes(templatesResult)}`);
      assert.equal(toolTextBytes(catalogResult) <= 59_392, true, `${toolTextBytes(catalogResult)}`);
      assert.equal(toolTextBytes(noMatchQueryResult) <= 20_480, true, `${toolTextBytes(noMatchQueryResult)}`);
      assert.equal(catalog.items.length, 25);
      assert.equal(catalog.page.has_more, true);
      assert.deepEqual(noMatchQuery.items, []);
      assert.equal(noMatchQuery.product_surface.agent_context_macro_guide.macro_menu.final_target_count, 15);
      assert.equal(state.ok, false);
      assert.equal(state.error.code, "SCOPE_NOT_BOUND_IN_ALPHA_STDIO");
      assert.match(state.error.message, /macro\.project\.inspect/);
      assert.match(state.error.message, /macro\.project\.query/);
      assert.equal(state.error.message.includes("macro planning"), false);
      assert.match(state.user_reminder, /call_template/);
      assert.equal(templates.product_surface.detail_level, "compact");
      assert.deepEqual(expandedDetailFieldsPresent(templates.product_surface), []);
      assert.equal(exact.product_surface.detail_level, "expanded");
      assert.equal(exact.product_surface.expanded_via, "exact_ids");
      assert.deepEqual(
        exact.product_surface.expanded_detail_fields,
        ["agent_context_macro_guide.requested_expansions"],
      );
      assert.deepEqual(expandedDetailFieldsPresent(exact.product_surface), []);
      assert.equal(Object.hasOwn(exact.product_surface.agent_context_macro_guide, "macro_menu"), false);
      assert.equal(toolTextBytes(exactResult) <= 36_864, true, `${toolTextBytes(exactResult)}`);
      assert.deepEqual(exact.items.map((item) => Object.keys(item).sort()), [
        ["capability_truth", "id"],
        ["capability_truth", "id"],
      ]);
      assert.deepEqual(exact.missing_ids, ["macro.index_status", "macro.missing"]);
      assert.deepEqual(
        exact.product_surface.agent_context_macro_guide.requested_expansions.items.map((item) => item.id),
        ["macro.project.query", "macro.project.inspect"],
      );
      assert.equal(legacy.ok, false);
      assert.equal(legacy.template.id, "macro.index_status");
      assert.equal(legacy.error?.code ?? legacy.error_code, "CALL_TEMPLATE_ID_REPLACED");
      assert.equal(legacy.error?.details?.replacement, "macro.project.query");
      assert.equal(render.ok, false);
      assert.equal(render.contract, "macro.execution.v1");
      assert.equal(render.macro.id, "macro.render.targets");
      assert.equal(render.execution.status, "blocked");
      assert.equal(render.error.code, "RENDER_MANAGED_ROOT_UNAVAILABLE");
      assert.equal(inspect.ok, false);
      assert.equal(inspect.contract, "macro.execution.v1");
      assert.equal(inspect.macro.id, "macro.project.inspect");
      assert.equal(inspect.execution.status, "blocked");
      assert.equal(inspect.error.code, "PROJECT_INSPECT_LIVE_READ_UNAVAILABLE");
    } finally {
      await client.close();
    }
  });
});

function expandedDetailFieldsPresent(surface) {
  return EXPECTED_EXPANDED_DETAIL_FIELDS.filter((field) => Object.hasOwn(surface, field));
}

function hasCompleteManual(manual) {
  return Boolean(manual)
    && JSON.stringify(Object.keys(manual)) === JSON.stringify(ALPHA3_2A_ACTION_MANUAL_FIELDS)
    && ALPHA3_2A_ACTION_MANUAL_FIELDS.every((field) => hasContent(manual[field]));
}

function hasContent(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  if (typeof value === "string") return value.trim().length > 0;
  return value !== undefined && value !== null;
}

function parseToolJson(result) {
  const text = result.content?.find((entry) => entry.type === "text")?.text;
  assert.equal(typeof text, "string");
  return JSON.parse(text);
}

function toolTextBytes(result) {
  const text = result.content?.find((entry) => entry.type === "text")?.text;
  assert.equal(typeof text, "string");
  return Buffer.byteLength(text);
}

function sanitizedServerEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== "string") continue;
    if (key.startsWith("OPENREAPER_LIVE_")) continue;
    if (key.startsWith("OPENREAPER_BRIDGE_")) continue;
    if (key === "OPENREAPER_ARTIFACT_ROOT") continue;
    env[key] = value;
  }
  return env;
}
