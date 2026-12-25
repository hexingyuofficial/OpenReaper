import register from "../../../packages/pi-extension-openreaper/openreaper-extension.mjs";

// Proposals are inert until the local confirmation and target checks pass.
const allowed = new Set([
  "openreaper_get_state", "openreaper_ping", "openreaper_propose_edit",
  "openreaper_list_templates", "openreaper_list_recipes",
  "search", "fetch",
]);

export default async function labTools(pi) {
  await register({
    on: pi.on?.bind(pi),
    getAllTools: pi.getAllTools?.bind(pi),
    setActiveTools: pi.setActiveTools?.bind(pi),
    registerTool(tool) {
      if (allowed.has(tool.name) || (process.env.LAB_ALLOW_TEMPLATES === "1" &&
          ["openreaper_undo", "openreaper_call_template", "openreaper_capture_video_frames"].includes(tool.name))) {
        pi.registerTool(tool);
      }
    },
  });
}
