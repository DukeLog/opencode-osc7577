// @ts-check
// opencode-osc7577: the TUI part of the plugin. OpenCode tells the terminal how to bring the pane back in
// the session on screen (Program Resume, OSC 7577), so that a terminal restart reopens the session
// instead of an empty shell. Where the terminal gives no token, it does nothing. See README.md.

import { createEffect, createRoot } from "solid-js";
import { start } from "./plugin.js";

export default {
  id: "opencode-osc7577",

  /** @param {import("./plugin.js").PluginContext} context */
  setup(context) {
    return start(context, { createRoot, createEffect });
  },
};
