// Links the "Choose a service" tiles in the capability pages to Jasper's real
// settings. A bound tile switches the live setting when picked, and shows as
// selected only when that setting is active. A tile with no binding is a saved
// preference only, and the panel says so.

// lane names the control list the shell passes to CapabilityControlCenter:
// provider = voice provider, aiRuntime = reasoning runtime, terminal = approval mode,
// toolScope = Mac Control and External Writes presets (hooks/useToolScopeControls.ts).
// controlIds[0] is the control a tile picks; any listed control being active
// marks the tile as selected.
export const CAPABILITY_TILE_BINDINGS = {
  voice: {
    'openai-realtime': { lane: 'provider', controlIds: ['openai-realtime'] },
    'openai-elevenlabs': { lane: 'provider', controlIds: ['openai-realtime-elevenlabs'] },
    'google-live': { lane: 'provider', controlIds: ['gemini-live-31', 'gemini-live', 'gemini-live-35-elevenlabs'] },
  },
  brain: {
    openai: { lane: 'aiRuntime', controlIds: ['openai'] },
    gemini: { lane: 'aiRuntime', controlIds: ['google'] },
  },
  tools: {
    'local-plus-connectors': { lane: 'toolScope', controlIds: ['local-plus-connectors'] },
    'local-only-tools': { lane: 'toolScope', controlIds: ['local-only-tools'] },
    'connectors-only': { lane: 'toolScope', controlIds: ['connectors-only'] },
  },
  trust: {
    'ask-before-risk': { lane: 'terminal', controlIds: ['always_ask'] },
    'read-only-auto': { lane: 'terminal', controlIds: ['read_only_auto'] },
    'project-safe-auto': { lane: 'terminal', controlIds: ['project_safe_auto'] },
  },
};

// Tiles that are set up elsewhere get a pointer instead of a dead pick.
// A bound tile whose live setting can't be read right now gets one too.
const SETUP_HINTS = {
  brain: {
    'ollama-llama': 'Set up Ollama in Model Access below, then pick it there.',
    'lm-studio': 'Set up LM Studio in Model Access below, then pick it there.',
    'local-compatible': 'Add the endpoint in Model Access below, then pick it there.',
  },
  tools: {
    'local-plus-connectors': "Jasper can't read your saved permissions right now. Set Mac Control and External Writes in Settings › Privacy & permissions › Admin Controls.",
    'local-only-tools': "Jasper can't read your saved permissions right now. Set Mac Control and External Writes in Settings › Privacy & permissions › Admin Controls.",
    'connectors-only': "Jasper can't read your saved permissions right now. Set Mac Control and External Writes in Settings › Privacy & permissions › Admin Controls.",
    'code-agents': 'Code agents run alongside your other tools. Sign in to the Codex or Claude command-line tool on this Mac, then follow their jobs in Settings › Health.',
  },
  // Connections aren't either/or: each tile says where to set that one up.
  connectors: {
    'google-workspace': 'Connect Gmail from Inbox and Google Calendar from Calendar. Your Google sign-in stays on this Mac.',
    'mac-apps': 'Turn on Mac Control in Settings › Privacy & permissions › Admin Controls, then approve the macOS permission prompts when Jasper first asks.',
    'teams-wave': 'Add Wave in the Wave tab of Extras below. For other work apps, use Add connector in Connectors & plugins above.',
    'docs-exports': 'Jasper keeps documents in your Jasper folder. Open the Docs tab in Extras below to see and export them.',
  },
};

export const PREFERENCE_ONLY_NOTE = "Saved as your preference. It doesn't change how Jasper runs yet.";

export function getTileBinding(capability, optionId) {
  return CAPABILITY_TILE_BINDINGS[capability]?.[optionId] || null;
}

export function capabilityHasBindings(capability) {
  return Boolean(CAPABILITY_TILE_BINDINGS[capability]);
}

function laneControls(lanes, lane) {
  const controls = lanes?.[lane];
  return Array.isArray(controls) ? controls : [];
}

// The real control a tile drives, or null when the tile has no live setting.
export function resolveTileControl(capability, optionId, lanes) {
  const binding = getTileBinding(capability, optionId);
  if (!binding) return null;
  const controls = laneControls(lanes, binding.lane);
  for (const controlId of binding.controlIds) {
    const control = controls.find(item => item?.id === controlId);
    if (control) return control;
  }
  return null;
}

// The tile that matches Jasper's live setting, or '' when none does.
export function activeTileFromControls(capability, optionIds, lanes) {
  for (const optionId of optionIds) {
    const binding = getTileBinding(capability, optionId);
    if (!binding) continue;
    const controls = laneControls(lanes, binding.lane);
    if (controls.some(control => control?.active && binding.controlIds.includes(control.id))) return optionId;
  }
  return '';
}

export function tileNote(capability, optionId, lanes) {
  if (resolveTileControl(capability, optionId, lanes)) return '';
  return SETUP_HINTS[capability]?.[optionId] || PREFERENCE_ONLY_NOTE;
}
