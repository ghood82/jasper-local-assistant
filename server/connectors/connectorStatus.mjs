// One flat list of "chips": every app Jasper can reach, and whether it is
// ready. Built-in connectors (Gmail, calendars, Wave...) come from the
// connector rows; MCP connectors and plugins come from the extension registry.
// The dashboard draws these as status chips, and the voice model reads the
// same list so it can say "turn on GitHub first" instead of guessing.

export const CHIP_STATES = ['connected', 'needs_setup', 'error', 'off'];

function builtInState(row = {}) {
  const setup = String(row.setupState || row.status || '');
  if (setup === 'ready') return 'connected';
  if (setup === 'disabled') return 'off';
  if (['private-data-unreadable', 'status-unavailable', 'unknown'].includes(setup)) return 'error';
  return 'needs_setup';
}

function connectorState(connector = {}) {
  if (connector.enabled === false) return 'off';
  if (connector.lastError) return 'error';
  return Array.isArray(connector.tools) && connector.tools.length ? 'connected' : 'needs_setup';
}

function pluginState(plugin = {}) {
  if (!plugin.valid) return 'error';
  if (plugin.enabled !== true) return 'off';
  if (plugin.needsSecret && !plugin.hasSecret) return 'needs_setup';
  return 'connected';
}

const short = (value, max = 160) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);

export function buildConnectorChips({ builtIn = [], connectors = [], plugins = [] } = {}) {
  const chips = [];
  for (const row of builtIn) {
    if (!row?.id) continue;
    chips.push({
      id: `builtin:${row.id}`,
      name: short(row.name || row.id, 60),
      kind: 'builtin',
      state: builtInState(row),
      detail: short(row.setupHint || row.message || row.category || ''),
    });
  }
  for (const connector of connectors) {
    if (!connector?.id) continue;
    const state = connectorState(connector);
    chips.push({
      id: `mcp:${connector.id}`,
      name: short(connector.name || connector.id, 60),
      kind: 'mcp',
      state,
      detail: state === 'error'
        ? short(connector.lastError)
        : state === 'connected'
          ? `${connector.tools.length} tool${connector.tools.length === 1 ? '' : 's'}`
          : short(connector.description || 'Not checked yet'),
    });
  }
  for (const plugin of plugins) {
    if (!plugin?.id) continue;
    const state = pluginState(plugin);
    chips.push({
      id: `plugin:${plugin.id}`,
      name: short(plugin.name || plugin.id, 60),
      kind: 'plugin',
      state,
      detail: state === 'error' ? short(plugin.error) : state === 'needs_setup' ? short(plugin.secretHint || 'Needs a key') : short(plugin.description),
    });
  }
  const order = { connected: 0, needs_setup: 1, error: 2, off: 3 };
  chips.sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name));
  return chips;
}

export function summarizeChips(chips = []) {
  const connected = chips.filter(chip => chip.state === 'connected').map(chip => chip.name);
  const notReady = chips.filter(chip => chip.state !== 'connected').map(chip => `${chip.name} (${chip.state.replace('_', ' ')})`);
  return {
    connected,
    notReady,
    message: chips.length
      ? `${connected.length} of ${chips.length} connections ready.`
      : 'No connections are set up yet.',
  };
}

// Finds the chip a sub-agent or task needs, by loose name match ("github"
// matches "GitHub" or "mcp:github").
export function findChip(chips = [], name = '') {
  const needle = String(name || '').trim().toLowerCase();
  if (!needle) return null;
  return chips.find(chip => chip.id.toLowerCase().endsWith(`:${needle}`))
    || chips.find(chip => chip.name.toLowerCase() === needle)
    || chips.find(chip => chip.name.toLowerCase().includes(needle) || needle.includes(chip.name.toLowerCase()))
    || null;
}
