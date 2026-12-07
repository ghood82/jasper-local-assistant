import React, { useEffect, useMemo, useState } from 'react';
import { executeLocalAgentAction } from '../utils/computerAgent';
import { executeMacControl } from '../utils/macControl';
import { earconsEnabled, playEarcon, setEarconsEnabled } from '../utils/earcons';
import { openCommandBar } from './experience/CommandBar';

type MacCommand = {
  id: string;
  category: string;
  label: string;
  risk: 'low' | 'medium' | 'high';
  description: string;
  requiresConfirmation: boolean;
};

const CATEGORY_LABELS: Record<string, string> = {
  sound: 'Sound', media: 'Music & media', apps: 'Apps', windows: 'Windows', keyboard: 'Keyboard',
  clipboard: 'Clipboard', display: 'Display', system: 'System', files: 'Files', power: 'Power',
};

const CATEGORY_ORDER = ['sound', 'media', 'apps', 'windows', 'display', 'keyboard', 'clipboard', 'files', 'system', 'power'];

const SAY_THIS = [
  '“Turn it down a bit”',
  '“Put Safari on the left and Notes on the right”',
  '“Skip this song”',
  '“Hide everything else”',
  '“Take a screenshot of this window”',
  '“Turn on dark mode”',
  '“Find my tax return”',
  '“Type: running five minutes late”',
  '“Press command S”',
  '“Lock my Mac”',
];

// Safe, argument-free commands the panel can try with one click.
const TRYABLE = new Set(['get_volume', 'now_playing', 'list_running_apps', 'frontmost_app', 'battery_status', 'mission_control', 'show_desktop']);

export function MacControlPanel() {
  const [commands, setCommands] = useState<MacCommand[]>([]);
  const [platform, setPlatform] = useState('');
  const [loadError, setLoadError] = useState('');
  const [note, setNote] = useState('');
  const [sounds, setSounds] = useState(() => earconsEnabled());

  useEffect(() => {
    let cancelled = false;
    executeLocalAgentAction('list_mac_commands', {})
      .then(result => {
        if (cancelled) return;
        setCommands(Array.isArray(result?.commands)
          ? result.commands.filter((command: any) => command && typeof command.id === 'string' && typeof command.label === 'string')
          : []);
        setPlatform(typeof result?.platform === 'string' ? result.platform : '');
      })
      .catch(() => { if (!cancelled) setLoadError('Start the Jasper helper to see and test Mac controls.'); });
    return () => { cancelled = true; };
  }, []);

  const grouped = useMemo(() => {
    const groups = new Map<string, MacCommand[]>();
    for (const command of commands) {
      groups.set(command.category, [...(groups.get(command.category) || []), command]);
    }
    return CATEGORY_ORDER.filter(id => groups.has(id)).map(id => ({ id, commands: groups.get(id) || [] }));
  }, [commands]);

  const tryCommand = async (id: string) => {
    setNote('Working…');
    const message = await executeMacControl({ command: id });
    setNote(message);
    playEarcon(/blocked|failed|could not|needs macOS/i.test(message) ? 'attention' : 'success', 0.05);
  };

  const openPrivacy = async () => {
    setNote(await executeMacControl({ command: 'open_settings', pane: 'privacy' }));
  };

  return (
    <section id="mac-control" className="jx jx-card overflow-hidden" aria-labelledby="mac-control-title">
      <header className="flex flex-wrap items-start justify-between gap-3 px-5 pb-3 pt-5">
        <div>
          <h2 id="mac-control-title" className="jx-title">Mac Control</h2>
          <p className="jx-caption mt-1 max-w-[560px]">
            Just say what you want. Jasper can change the volume, control music, arrange windows, switch and quit apps, type for you,
            press shortcuts, find files, and more. Sleep, restart, shut down, log out, and emptying the Trash always ask “Are you sure?” first.
          </p>
        </div>
        <button type="button" className="jx-button" onClick={() => openCommandBar()}>
          Try it <kbd className="opacity-80">⌘J</kbd>
        </button>
      </header>

      <div className="mx-5 mb-4 overflow-hidden rounded-[14px]" style={{ background: 'var(--jx-fill)' }}>
        <div className="jx-row">
          <div className="flex-1">
            <div className="jx-headline">Sounds</div>
            <div className="jx-caption">Soft chimes when Jasper hears you, finishes something, or needs you.</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={sounds}
            aria-label="Sounds"
            className="jx-toggle"
            onClick={() => {
              const next = !sounds;
              setSounds(next);
              setEarconsEnabled(next);
              if (next) playEarcon('success');
            }}
          />
        </div>
        <div className="jx-row">
          <div className="flex-1">
            <div className="jx-headline">macOS permissions</div>
            <div className="jx-caption">
              For windows, typing, and shortcuts, turn Jasper on in Privacy &amp; Security › Accessibility. The first time Jasper controls an app,
              macOS asks for Automation permission — click Allow.
            </div>
          </div>
          <button type="button" className="jx-button jx-button-secondary" onClick={() => void openPrivacy()}>Open</button>
        </div>
      </div>

      {loadError && <p className="jx-caption mx-5 mb-4">{loadError}</p>}
      {platform && platform !== 'darwin' && <p className="jx-caption mx-5 mb-4">This helper isn’t running on a Mac, so these commands will explain what they’d do instead of doing it.</p>}
      {note && <p role="status" className="jx-body mx-5 mb-4 rounded-[12px] px-4 py-3" style={{ background: 'var(--jx-accent-soft)', whiteSpace: 'pre-wrap' }}>{note}</p>}

      <div className="grid gap-4 px-5 pb-5 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="grid content-start gap-3 sm:grid-cols-2">
          {!grouped.length && (
            <div role="status" className="rounded-[14px] p-4 jx-caption sm:col-span-2" style={{ background: 'var(--jx-fill)' }}>
              {loadError ? 'Mac controls will appear here once the Jasper helper is running.' : 'Loading Mac controls…'}
            </div>
          )}
          {grouped.map(group => (
            <div key={group.id} className="overflow-hidden rounded-[14px]" style={{ background: 'var(--jx-fill)' }}>
              <div className="px-4 pb-1 pt-3 jx-headline">{CATEGORY_LABELS[group.id] || group.id}</div>
              <ul className="pb-2">
                {group.commands.map(command => (
                  <li key={command.id} className="flex items-center gap-2 px-4 py-1.5">
                    <span className="min-w-0 flex-1 jx-body" title={command.description}>{command.label}</span>
                    {command.requiresConfirmation && <span className="jx-chip jx-chip-orange">asks first</span>}
                    {TRYABLE.has(command.id) && (
                      <button type="button" className="jx-chip jx-chip-blue" onClick={() => void tryCommand(command.id)}>Try</button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <aside className="rounded-[14px] p-4" style={{ background: 'var(--jx-fill)' }}>
          <div className="jx-headline mb-2">Things to say</div>
          <ul className="space-y-1.5">
            {SAY_THIS.map(line => <li key={line} className="jx-caption" style={{ color: 'var(--jx-label)' }}>{line}</li>)}
          </ul>
          <p className="jx-caption mt-3">Turn Mac Control off anytime in Admin Controls, or use the kill switch to stop everything.</p>
        </aside>
      </div>
    </section>
  );
}
