import React, { useCallback, useEffect, useState } from 'react';
import { confirmDialog } from './Notifications';
import {
  manageExtensions,
  type ConnectorPreset,
  type ExtensionConnector,
  type ExtensionPlugin,
  type ExtensionsOverview,
  type ExtensionTool,
  type ToolPolicy,
} from '../utils/extensions';

type LogFunction = (message: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;

const POLICY_LABELS: Record<ToolPolicy, string> = { on: 'On', ask: 'Ask first', off: 'Off' };

const EXAMPLE_PLUGIN = JSON.stringify({
  id: 'daily-helpers',
  name: 'Daily helpers',
  version: '1.0.0',
  description: 'A few small skills for everyday questions.',
  instructions: 'Use these when the user asks for a quick weather check or a plain-language explanation.',
  tools: [
    {
      name: 'weather_now',
      description: 'Current weather for a city.',
      kind: 'http',
      method: 'GET',
      url: 'https://wttr.in/{{city}}?format=3',
      parameters: { city: { type: 'string', description: 'City name', required: true } },
    },
    {
      name: 'explain_simply',
      description: 'Explain a topic in short, plain words.',
      kind: 'prompt',
      prompt: 'Explain {{topic}} in three short sentences a busy person can follow. No jargon.',
      parameters: { topic: { type: 'string', description: 'What to explain', required: true } },
    },
  ],
}, null, 2);

type ConnectorForm = {
  name: string;
  transport: 'http' | 'stdio';
  url: string;
  command: string;
  args: string;
  secret: string;
  secretEnvName: string;
  authHeader: string;
  secretHint: string;
};

const EMPTY_FORM: ConnectorForm = { name: '', transport: 'http', url: '', command: '', args: '', secret: '', secretEnvName: '', authHeader: 'Authorization', secretHint: '' };

function PolicyPicker({ tool, onChange, disabled }: { tool: ExtensionTool; onChange: (policy: ToolPolicy) => void; disabled?: boolean }) {
  return (
    <div className="jx-segmented shrink-0" role="group" aria-label={`${tool.name} permission`}>
      {(['on', 'ask', 'off'] as ToolPolicy[]).map(policy => (
        <button key={policy} type="button" className="jx-segment" aria-pressed={tool.policy === policy} disabled={disabled} onClick={() => onChange(policy)}>
          {POLICY_LABELS[policy]}
        </button>
      ))}
    </div>
  );
}

function ToolList({ tools, onPolicy, busy }: { tools: ExtensionTool[]; onPolicy: (tool: ExtensionTool, policy: ToolPolicy) => void; busy: boolean }) {
  if (!tools.length) return <p className="jx-caption px-4 pb-3">No tools yet. Press Refresh once it’s set up.</p>;
  return (
    <ul className="pb-2">
      {tools.map(tool => (
        <li key={tool.name} className="flex flex-wrap items-center gap-2 px-4 py-1.5">
          <div className="min-w-0 flex-1">
            <div className="jx-body truncate" title={tool.name}>{tool.title || tool.name}</div>
            {tool.description && <div className="jx-caption line-clamp-2">{tool.description}</div>}
          </div>
          <PolicyPicker tool={tool} disabled={busy} onChange={policy => onPolicy(tool, policy)} />
        </li>
      ))}
    </ul>
  );
}

export function ConnectorsPanel({ onLog }: { onLog?: LogFunction }) {
  const [data, setData] = useState<ExtensionsOverview | null>(null);
  const [loadError, setLoadError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string>('');
  const [adding, setAdding] = useState<'' | 'connector' | 'plugin'>('');
  const [form, setForm] = useState<ConnectorForm>(EMPTY_FORM);
  const [pluginJson, setPluginJson] = useState('');
  const [pluginSecrets, setPluginSecrets] = useState<Record<string, string>>({});
  const [connectorSecrets, setConnectorSecrets] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const result = await manageExtensions<ExtensionsOverview>('overview');
      if (!result.ok) throw new Error(result.message);
      setData(result);
      setLoadError('');
    } catch {
      setLoadError('Start the Jasper helper to add connectors and plugins.');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (label: string, operation: string, args: Record<string, unknown>) => {
    setBusy(true);
    setNote(`${label}…`);
    try {
      const result = await manageExtensions(operation, args, 60000);
      setNote(result.message || (result.ok ? 'Done.' : 'That didn’t work.'));
      onLog?.(`Connectors: ${result.message || operation}`, 'SYSTEM');
      await load();
      return result;
    } catch {
      setNote('The Jasper helper didn’t answer. Make sure it’s running and try again.');
      return { ok: false };
    } finally {
      setBusy(false);
    }
  };

  const pickPreset = (preset: ConnectorPreset | null) => {
    setAdding('connector');
    if (!preset) { setForm(EMPTY_FORM); return; }
    setForm({
      ...EMPTY_FORM,
      name: preset.name,
      transport: preset.transport,
      url: preset.url || '',
      command: preset.command || '',
      args: (preset.args || []).join(' '),
      secretHint: preset.secretHint || '',
    });
  };

  const saveConnector = async () => {
    const isLocal = form.transport === 'stdio';
    const what = isLocal
      ? `Jasper will run this command on your Mac:\n${form.command} ${form.args}`.trim()
      : `Jasper will connect to:\n${form.url}`;
    const approved = await confirmDialog({
      title: `Add the ${form.name || 'new'} connector?`,
      message: `${what}\n\nIts tools can read or change things in that app. Tools that change things will ask you first until you say otherwise.${form.secret ? '\nThe token is saved in your Keychain, not in a file.' : ''}`,
      confirmLabel: 'Add connector',
    });
    if (!approved) return;
    const result = await run('Connecting', 'add_connector', {
      name: form.name,
      transport: form.transport,
      url: form.url,
      command: form.command,
      args: form.args.split(/\s+/).filter(Boolean),
      secret: form.secret,
      secretEnvName: form.secretEnvName,
      authHeader: form.authHeader,
    });
    if (result.ok) { setAdding(''); setForm(EMPTY_FORM); }
  };

  const removeConnector = async (connector: ExtensionConnector) => {
    if (!(await confirmDialog({ title: `Remove ${connector.name}?`, message: 'Jasper will stop using it and delete its saved token.', confirmLabel: 'Remove', tone: 'danger' }))) return;
    await run('Removing', 'remove_connector', { id: connector.id });
  };

  let pluginPreview: { ok: boolean; text: string } = { ok: false, text: '' };
  if (pluginJson.trim()) {
    try {
      const parsed = JSON.parse(pluginJson);
      const tools = Array.isArray(parsed?.tools) ? parsed.tools : [];
      pluginPreview = { ok: true, text: `${parsed?.name || parsed?.id || 'Plugin'} · ${tools.length} tool${tools.length === 1 ? '' : 's'}: ${tools.map((tool: any) => `${tool?.name} (${tool?.kind})`).join(', ')}` };
    } catch {
      pluginPreview = { ok: false, text: 'This isn’t valid JSON yet.' };
    }
  }

  const installPlugin = async () => {
    let parsed: any;
    try { parsed = JSON.parse(pluginJson); } catch { setNote('That plugin isn’t valid JSON.'); return; }
    const tools = Array.isArray(parsed?.tools) ? parsed.tools : [];
    const sites = [...new Set(tools.filter((tool: any) => tool?.kind === 'http').map((tool: any) => { try { return new URL(String(tool.url).replace(/\{\{[^}]*\}\}/g, 'x')).host; } catch { return '?'; } }))];
    const shortcuts = tools.filter((tool: any) => tool?.kind === 'shortcut').map((tool: any) => tool.shortcut);
    const approved = await confirmDialog({
      title: `Install ${parsed?.name || 'this plugin'}?`,
      message: [
        `${tools.length} tool${tools.length === 1 ? '' : 's'}: ${tools.map((tool: any) => tool?.name).join(', ')}`,
        sites.length ? `It can contact: ${sites.join(', ')}` : 'It does not contact any website.',
        shortcuts.length ? `It can run Shortcuts: ${shortcuts.join(', ')}` : '',
        'Plugins can’t run code inside Jasper.',
      ].filter(Boolean).join('\n'),
      confirmLabel: 'Install',
    });
    if (!approved) return;
    const result = await run('Installing', 'install_plugin', { manifestJson: pluginJson, enable: true });
    if (result.ok) { setAdding(''); setPluginJson(''); }
  };

  const loadPluginFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 200_000) { setNote('That file is too big for a plugin.'); return; }
    setPluginJson(await file.text());
  };

  const removePlugin = async (plugin: ExtensionPlugin) => {
    if (!(await confirmDialog({ title: `Remove ${plugin.name}?`, message: 'Jasper will delete the plugin and its saved token.', confirmLabel: 'Remove', tone: 'danger' }))) return;
    await run('Removing', 'remove_plugin', { id: plugin.id });
  };

  const connectors = data?.connectors || [];
  const plugins = data?.plugins || [];

  return (
    <section id="connectors" className="jx jx-card overflow-hidden" aria-labelledby="connectors-title">
      <header className="flex flex-wrap items-start justify-between gap-3 px-5 pb-3 pt-5">
        <div>
          <h2 id="connectors-title" className="jx-title">Connectors &amp; plugins</h2>
          <p className="jx-caption mt-1 max-w-[600px]">
            Give Jasper new tools. Connectors link Jasper to other apps (any MCP server). Plugins add small skills.
            For each tool, choose On, Ask first, or Off. Then just ask, like “check my GitHub issues”.
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="jx-button" disabled={busy || Boolean(loadError)} onClick={() => setAdding(adding === 'connector' ? '' : 'connector')}>Add connector</button>
          <button type="button" className="jx-button jx-button-secondary" disabled={busy || Boolean(loadError)} onClick={() => setAdding(adding === 'plugin' ? '' : 'plugin')}>Add plugin</button>
        </div>
      </header>

      {loadError && <p className="jx-caption mx-5 mb-4">{loadError}</p>}
      {note && <p role="status" className="jx-body mx-5 mb-4 rounded-[12px] px-4 py-3" style={{ background: 'var(--jx-accent-soft)', whiteSpace: 'pre-wrap' }}>{note}</p>}

      {adding === 'connector' && (
        <div className="mx-5 mb-4 space-y-3 rounded-[14px] p-4" style={{ background: 'var(--jx-fill)' }}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="jx-headline mr-1">Start from</span>
            {(data?.presets || []).map(preset => (
              <button key={preset.id} type="button" className="jx-chip jx-chip-blue" title={preset.description} onClick={() => pickPreset(preset)}>{preset.name}</button>
            ))}
            <button type="button" className="jx-chip" onClick={() => pickPreset(null)}>Custom</button>
          </div>
          <div className="jx-segmented" role="group" aria-label="Connector type">
            <button type="button" className="jx-segment" aria-pressed={form.transport === 'http'} onClick={() => setForm({ ...form, transport: 'http' })}>Web address</button>
            <button type="button" className="jx-segment" aria-pressed={form.transport === 'stdio'} onClick={() => setForm({ ...form, transport: 'stdio' })}>Command on this Mac</button>
          </div>
          <label className="block">
            <span className="jx-caption">Name</span>
            <input className="jx-input mt-1 w-full" value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} placeholder="e.g. GitHub" />
          </label>
          {form.transport === 'http' ? (
            <label className="block">
              <span className="jx-caption">Server address</span>
              <input className="jx-input mt-1 w-full" value={form.url} onChange={event => setForm({ ...form, url: event.target.value })} placeholder="https://example.com/mcp" />
            </label>
          ) : (
            <div className="grid gap-3 sm:grid-cols-[160px_minmax(0,1fr)]">
              <label className="block">
                <span className="jx-caption">Command</span>
                <input className="jx-input mt-1 w-full" value={form.command} onChange={event => setForm({ ...form, command: event.target.value })} placeholder="npx" />
              </label>
              <label className="block">
                <span className="jx-caption">Arguments</span>
                <input className="jx-input mt-1 w-full" value={form.args} onChange={event => setForm({ ...form, args: event.target.value })} placeholder="-y @modelcontextprotocol/server-filesystem ~/Documents" />
              </label>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="jx-caption">Token (optional){form.secretHint ? ` · ${form.secretHint}` : ''}</span>
              <input className="jx-input mt-1 w-full" type="password" autoComplete="off" value={form.secret} onChange={event => setForm({ ...form, secret: event.target.value })} placeholder="Saved in your Keychain" />
            </label>
            {form.transport === 'stdio' ? (
              <label className="block">
                <span className="jx-caption">Pass the token as (variable name)</span>
                <input className="jx-input mt-1 w-full" value={form.secretEnvName} onChange={event => setForm({ ...form, secretEnvName: event.target.value.toUpperCase() })} placeholder="e.g. API_TOKEN" />
              </label>
            ) : (
              <label className="block">
                <span className="jx-caption">Send the token in header</span>
                <input className="jx-input mt-1 w-full" value={form.authHeader} onChange={event => setForm({ ...form, authHeader: event.target.value })} placeholder="Authorization" />
              </label>
            )}
          </div>
          <div className="flex gap-2">
            <button type="button" className="jx-button" disabled={busy || !form.name.trim() || (form.transport === 'http' ? !form.url.trim() : !form.command.trim())} onClick={() => void saveConnector()}>Connect</button>
            <button type="button" className="jx-button jx-button-secondary" onClick={() => { setAdding(''); setForm(EMPTY_FORM); }}>Cancel</button>
          </div>
        </div>
      )}

      {adding === 'plugin' && (
        <div className="mx-5 mb-4 space-y-3 rounded-[14px] p-4" style={{ background: 'var(--jx-fill)' }}>
          <p className="jx-caption">
            Paste a plugin (a plugin.json file) or choose one. A plugin tool can be a saved instruction, a request to one website, or a
            Shortcut whose name starts with JASPER.
          </p>
          <textarea className="jx-input jx-mono min-h-[180px] w-full" spellCheck={false} value={pluginJson} onChange={event => setPluginJson(event.target.value)} placeholder="{ &quot;id&quot;: &quot;my-plugin&quot;, &quot;name&quot;: …, &quot;tools&quot;: [ … ] }" aria-label="Plugin JSON" />
          {pluginPreview.text && <p className="jx-caption" style={{ color: pluginPreview.ok ? 'var(--jx-label)' : undefined }}>{pluginPreview.text}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="jx-button" disabled={busy || !pluginPreview.ok} onClick={() => void installPlugin()}>Install</button>
            <label className="jx-button jx-button-secondary cursor-pointer">
              Choose file
              <input type="file" accept="application/json,.json" className="sr-only" onChange={event => void loadPluginFile(event.target.files?.[0])} />
            </label>
            <button type="button" className="jx-button jx-button-secondary" onClick={() => setPluginJson(EXAMPLE_PLUGIN)}>Show an example</button>
            <button type="button" className="jx-button jx-button-secondary" onClick={() => { setAdding(''); setPluginJson(''); }}>Cancel</button>
          </div>
        </div>
      )}

      <div className="grid gap-4 px-5 pb-5 lg:grid-cols-2">
        <div className="space-y-3">
          <div className="jx-section-label">Connectors</div>
          {!connectors.length && <div className="jx-caption rounded-[14px] p-4" style={{ background: 'var(--jx-fill)' }}>No connectors yet. Add one to let Jasper use another app.</div>}
          {connectors.map(connector => {
            const status = !connector.enabled ? { label: 'Off', tone: '' }
              : connector.lastError && connector.transport === 'http' && !connector.hasSecret && /token/i.test(connector.lastError) ? { label: 'Needs token', tone: 'jx-chip-orange' }
              : connector.lastError ? { label: 'Needs attention', tone: 'jx-chip-orange' }
              : connector.tools.length ? { label: `${connector.tools.length} tool${connector.tools.length === 1 ? '' : 's'}`, tone: 'jx-chip-green' }
              : { label: 'Not checked', tone: '' };
            const expanded = open === `c:${connector.id}`;
            // A missing or refused key: show the box straight away, no click needed.
            const needsToken = connector.enabled && connector.transport === 'http' && /token/i.test(connector.lastError || '');
            const tokenBox = connector.transport === 'http' && (
              <div className="flex flex-wrap items-center gap-2 px-4 pb-2">
                <input className="jx-input min-w-0 flex-1" type="password" autoComplete="off" aria-label={`${connector.name} token`}
                  placeholder={connector.hasSecret ? 'Token saved · enter a new one to replace it' : 'Paste the token · saved in your Keychain'}
                  value={connectorSecrets[connector.id] || ''} onChange={event => setConnectorSecrets({ ...connectorSecrets, [connector.id]: event.target.value })} />
                <button type="button" className="jx-chip jx-chip-blue" disabled={busy || !(connectorSecrets[connector.id] || '').trim()}
                  onClick={() => { void run('Saving token', 'update_connector', { id: connector.id, secret: connectorSecrets[connector.id] }); setConnectorSecrets({ ...connectorSecrets, [connector.id]: '' }); }}>Save token</button>
              </div>
            );
            return (
              <div key={connector.id} className="overflow-hidden rounded-[14px]" style={{ background: 'var(--jx-fill)' }}>
                <div className="jx-row">
                  <button type="button" className="min-w-0 flex-1 text-left" aria-expanded={expanded} onClick={() => setOpen(expanded ? '' : `c:${connector.id}`)}>
                    <div className="jx-headline truncate">{connector.name}</div>
                    <div className="jx-caption truncate">{connector.transport === 'http' ? connector.url : `${connector.command} ${connector.args.join(' ')}`}</div>
                  </button>
                  <span className={`jx-chip ${status.tone}`}>{status.label}</span>
                  <button type="button" role="switch" aria-checked={connector.enabled} aria-label={`${connector.name} on or off`} className="jx-toggle" disabled={busy}
                    onClick={() => void run(connector.enabled ? 'Turning off' : 'Turning on', 'update_connector', { id: connector.id, enabled: !connector.enabled })} />
                </div>
                {!expanded && needsToken && (
                  <div>
                    <p className="jx-caption px-4 pb-2" style={{ color: 'var(--jx-orange, inherit)' }}>{connector.lastError}</p>
                    {tokenBox}
                  </div>
                )}
                {expanded && (
                  <div>
                    {connector.lastError && <p className="jx-caption px-4 pb-2" style={{ color: 'var(--jx-orange, inherit)' }}>{connector.lastError}</p>}
                    {tokenBox}
                    <ToolList tools={connector.tools} busy={busy} onPolicy={(tool, policy) => void run('Saving', 'set_tool_policy', { sourceType: 'connector', sourceId: connector.id, tool: tool.name, policy })} />
                    <div className="flex flex-wrap gap-2 px-4 pb-3">
                      <button type="button" className="jx-chip jx-chip-blue" disabled={busy} onClick={() => void run('Checking', 'refresh_connector', { id: connector.id })}>Refresh</button>
                      <button type="button" className="jx-chip jx-chip-red" disabled={busy} onClick={() => void removeConnector(connector)}>Remove</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="space-y-3">
          <div className="jx-section-label">Plugins</div>
          {!plugins.length && <div className="jx-caption rounded-[14px] p-4" style={{ background: 'var(--jx-fill)' }}>No plugins yet. Add one to teach Jasper a new skill.</div>}
          {plugins.map(plugin => {
            const expanded = open === `p:${plugin.id}`;
            return (
              <div key={plugin.id} className="overflow-hidden rounded-[14px]" style={{ background: 'var(--jx-fill)' }}>
                <div className="jx-row">
                  <button type="button" className="min-w-0 flex-1 text-left" aria-expanded={expanded} onClick={() => setOpen(expanded ? '' : `p:${plugin.id}`)}>
                    <div className="jx-headline truncate">{plugin.name}{plugin.version ? <span className="jx-caption"> · {plugin.version}</span> : null}</div>
                    <div className="jx-caption truncate">{plugin.valid ? plugin.description || `${plugin.tools.length} tools` : plugin.error}</div>
                  </button>
                  {!plugin.valid && <span className="jx-chip jx-chip-orange">Problem</span>}
                  {plugin.valid && plugin.needsSecret && !plugin.hasSecret && <span className="jx-chip jx-chip-orange">Needs token</span>}
                  <button type="button" role="switch" aria-checked={plugin.enabled} aria-label={`${plugin.name} on or off`} className="jx-toggle" disabled={busy || !plugin.valid}
                    onClick={() => void run(plugin.enabled ? 'Turning off' : 'Turning on', 'set_plugin_enabled', { id: plugin.id, enabled: !plugin.enabled })} />
                </div>
                {expanded && (
                  <div>
                    <ToolList tools={plugin.tools} busy={busy} onPolicy={(tool, policy) => void run('Saving', 'set_tool_policy', { sourceType: 'plugin', sourceId: plugin.id, tool: tool.name, policy })} />
                    {plugin.needsSecret && (
                      <div className="flex flex-wrap items-center gap-2 px-4 pb-2">
                        <input className="jx-input min-w-0 flex-1" type="password" autoComplete="off" aria-label={`${plugin.name} token`}
                          placeholder={plugin.hasSecret ? 'Token saved · enter a new one to replace it' : plugin.secretHint || 'Token'}
                          value={pluginSecrets[plugin.id] || ''} onChange={event => setPluginSecrets({ ...pluginSecrets, [plugin.id]: event.target.value })} />
                        <button type="button" className="jx-chip jx-chip-blue" disabled={busy || !(pluginSecrets[plugin.id] || '').trim()}
                          onClick={() => { void run('Saving token', 'set_plugin_secret', { id: plugin.id, secret: pluginSecrets[plugin.id] }); setPluginSecrets({ ...pluginSecrets, [plugin.id]: '' }); }}>Save token</button>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2 px-4 pb-3">
                      <button type="button" className="jx-chip jx-chip-red" disabled={busy} onClick={() => void removePlugin(plugin)}>Remove</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {data?.pluginsFolder && <p className="jx-caption">You can also drop plugin folders into {data.pluginsFolder}.</p>}
        </div>
      </div>
    </section>
  );
}
