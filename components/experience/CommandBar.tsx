import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { executeLocalAgentAction } from '../../utils/computerAgent';
import { executeMacControl, friendlyAgentError, matchQuickMacCommand, type QuickMacCommand } from '../../utils/macControl';
import { executeFilesTool } from '../../utils/userFiles';
import { dashboardCommand, DASHBOARD_VIEW_LABELS } from '../../utils/dashboardRouting';
import { builtInCapabilityAnswer, capabilityInstructions } from '../../knowledge/jasperCapabilities';
import { playEarcon } from '../../utils/earcons';

export const OPEN_COMMAND_BAR_EVENT = 'jasper-command-bar-open';

export function openCommandBar(initialText = '') {
  window.dispatchEvent(new CustomEvent(OPEN_COMMAND_BAR_EVENT, { detail: { text: initialText } }));
}

type Destination = { id: string; label: string; keywords: string };

const DESTINATIONS: Destination[] = [
  { id: 'settings', label: 'Settings', keywords: 'settings preferences setup options' },
  { id: 'brain', label: 'AI & keys — add an API key and choose the AI', keywords: 'ai keys api key model access connect ai brain' },
  { id: 'brain#ai-models', label: 'AI Models — choose a model for each part of Jasper', keywords: 'ai models brain claude openai gemini ollama groq openrouter provider llm' },
  { id: 'connectors#connectors', label: 'Connectors & plugins', keywords: 'connections connectors plugins apps accounts gmail wave teams' },
  { id: 'trust#mac-permissions', label: 'Mac permissions', keywords: 'permission full disk access automation accessibility screen recording camera microphone CLI checks' },
  { id: 'tools#mac-control', label: 'Mac Control — what Jasper can do on your Mac', keywords: 'mac control computer permissions accessibility automation sounds' },
  { id: 'work-brain', label: 'Work Brain — your 3D map of people, projects and tools', keywords: 'work brain neural work map knowledge graph mind map people projects meetings neurons' },
  { id: 'overview', label: 'Overview', keywords: 'home overview today' },
  { id: 'calendar', label: 'Calendar', keywords: 'calendar schedule events meetings' },
  { id: 'tasks', label: 'Tasks & reminders', keywords: 'tasks todos reminders' },
  { id: 'tasks#habit-coach', label: 'Habit Coach', keywords: 'habit habits coach routines' },
  { id: 'inbox', label: 'Inbox', keywords: 'email inbox gmail mail' },
  { id: 'memory', label: 'Memory', keywords: 'memory remember vault notes' },
  { id: 'voice', label: 'Voice & personality', keywords: 'voice talk speech personality microphone' },
  { id: 'trust', label: 'Privacy & permissions', keywords: 'privacy trust permissions kill switch audit' },
];

const STARTERS: QuickMacCommand[] = [
  'dark mode', 'volume 30', 'left half', 'take a screenshot', "what's playing", 'hide everything',
].map(phrase => matchQuickMacCommand(phrase)).filter((item): item is QuickMacCommand => Boolean(item));

type Fun = { id: string; label: string; test: RegExp };
const FUN: Fun[] = [
  { id: 'barrel-roll', label: 'Do a barrel roll', test: /^(do a )?barrel roll$/ },
  { id: 'party', label: 'Celebrate 🎉', test: /^(party|celebrate|confetti|party mode|🎉)$/ },
  { id: 'surprise', label: 'Surprise me', test: /^surprise me$/ },
];

type Item =
  | { kind: 'mac'; key: string; title: string; subtitle: string; quick: QuickMacCommand }
  | { kind: 'document'; key: string; title: string; subtitle: string }
  | { kind: 'ask'; key: string; title: string; subtitle: string; text: string }
  | { kind: 'go'; key: string; title: string; subtitle: string; destination: string }
  | { kind: 'fun'; key: string; title: string; subtitle: string; fun: string };

type Result = { tone: 'success' | 'attention' | 'info'; text: string } | null;

type CommandBarProps = {
  /** Sends text to the live Jasper session. Returns false when no session is running. */
  onAsk: (text: string) => boolean | undefined;
  onNavigate: (destination: string) => void;
};

function launchConfetti() {
  const colors = ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#007aff', '#af52de'];
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:300;overflow:hidden';
  for (let index = 0; index < 90; index += 1) {
    const piece = document.createElement('span');
    const size = 6 + Math.random() * 6;
    piece.style.cssText = `position:absolute;top:0;left:${Math.random() * 100}vw;width:${size}px;height:${size * 0.45}px;border-radius:2px;background:${colors[index % colors.length]};--jx-drift:${(Math.random() - 0.5) * 240}px;animation:jx-confetti-fall ${1.6 + Math.random() * 1.4}s cubic-bezier(.2,.7,.4,1) ${Math.random() * 0.4}s both`;
    layer.appendChild(piece);
  }
  document.body.appendChild(layer);
  window.setTimeout(() => layer.remove(), 3600);
}

export function CommandBar({ onAsk, onNavigate }: CommandBarProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  const show = useCallback((initial = '') => {
    // Another dialog (setup, a confirmation) owns focus; opening on top of it
    // would leave the command bar unable to take typing.
    if (document.querySelector('[aria-modal="true"]:not([aria-label="Ask Jasper"])')) {
      playEarcon('attention', 0.04);
      return;
    }
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    setText(initial);
    const answer = builtInCapabilityAnswer(initial);
    setResult(answer ? { tone: 'info', text: answer } : null);
    setSelected(0);
    setOpen(true);
    playEarcon('open', 0.05);
  }, []);

  const hide = useCallback(() => {
    setOpen(false);
    setBusy(false);
    playEarcon('close', 0.04);
    window.setTimeout(() => restoreFocusRef.current?.focus?.(), 0);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = Boolean(target?.closest('input, textarea, select, [contenteditable="true"]'));
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'j') {
        event.preventDefault();
        if (open) hide(); else show();
      } else if (!open && !typing && event.key === '/' && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        show();
      }
    };
    const onOpen = (event: Event) => show(String((event as CustomEvent).detail?.text || ''));
    window.addEventListener('keydown', onKey);
    window.addEventListener(OPEN_COMMAND_BAR_EVENT, onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(OPEN_COMMAND_BAR_EVENT, onOpen);
    };
  }, [open, show, hide]);

  // Focus before paint so the first keystrokes land in the field.
  useLayoutEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const items = useMemo<Item[]>(() => {
    const query = text.trim();
    const lower = query.toLowerCase();
    const picker: Item = { kind: 'document', key: 'picker', title: 'Open document…', subtitle: 'Choose a file on this Mac' };
    const canChoose = Boolean((window as any).jasperDesktop?.chooseDocument);
    if (!query) {
      return [
        ...(canChoose ? [picker] : []),
        ...STARTERS.map(quick => ({ kind: 'mac' as const, key: `mac-${quick.label}`, title: quick.label, subtitle: quick.hint, quick })),
        { kind: 'fun' as const, key: 'fun-surprise', title: 'Surprise me', subtitle: 'Just for fun', fun: 'surprise' },
      ];
    }
    const list: Item[] = [];
    if (canChoose && /^(?:(?:choose|pick|open) (?:a |an )?)?(?:document|file)$/i.test(query)) list.push(picker);
    const fun = FUN.find(item => item.test.test(lower));
    if (fun) list.push({ kind: 'fun', key: `fun-${fun.id}`, title: fun.label, subtitle: 'Just for fun', fun: fun.id });
    const navigation = dashboardCommand(query);
    if (navigation?.view) list.push({ kind: 'go', key: 'dashboard-match', title: DASHBOARD_VIEW_LABELS[navigation.view], subtitle: 'Open in Jasper', destination: navigation.view });
    const quick = navigation ? null : matchQuickMacCommand(query);
    if (quick) list.push({ kind: 'mac', key: 'mac-match', title: quick.label, subtitle: `${quick.hint} · runs right away`, quick });
    list.push({ kind: 'ask', key: 'ask', title: `Ask Jasper “${query}”`, subtitle: 'Jasper can answer, remember, or do it for you', text: query });
    for (const destination of DESTINATIONS) {
      if (destination.label.toLowerCase().includes(lower) || destination.keywords.includes(lower)) {
        list.push({ kind: 'go', key: `go-${destination.id}`, title: destination.label, subtitle: 'Open', destination: destination.id });
      }
    }
    return list.slice(0, 8);
  }, [text]);

  useEffect(() => { setSelected(0); }, [text]);

  const runFun = async (id: string) => {
    if (id === 'barrel-roll') {
      document.documentElement.classList.remove('jx-barrel-roll');
      void document.documentElement.offsetWidth;
      document.documentElement.classList.add('jx-barrel-roll');
      window.setTimeout(() => document.documentElement.classList.remove('jx-barrel-roll'), 1100);
      playEarcon('celebrate');
      hide();
      return;
    }
    if (id === 'party') {
      launchConfetti();
      playEarcon('celebrate');
      hide();
      return;
    }
    await ask('Surprise me with one short, delightful thing: a fun fact, a tiny joke, or a clever tip for my Mac. One or two sentences.');
  };

  const ask = async (question: string) => {
    const sent = onAsk(question);
    if (sent) {
      playEarcon('success', 0.05);
      hide();
      return;
    }
    const answer = builtInCapabilityAnswer(question);
    if (answer) {
      setResult({ tone: 'info', text: answer });
      return;
    }
    // No live voice session: answer here with the user's chosen quick-answers model.
    setBusy(true);
    setResult(null);
    try {
      const response = await executeLocalAgentAction('ai_complete', {
        component: 'brain',
        system: 'You are Jasper, a warm, witty, and concise Mac assistant. Answer in plain text in a few sentences.\n' + capabilityInstructions,
        prompt: question,
        maxTokens: 1200,
      });
      setResult({ tone: 'info', text: String(response?.text || 'No answer came back.') });
      playEarcon('success', 0.05);
    } catch (error) {
      const message = friendlyAgentError(error);
      const notRouted = /No model is chosen/i.test(message);
      setResult({
        tone: 'attention',
        text: notRouted
          ? 'Start Jasper’s voice to ask this, or pick a model for “Quick answers” in Settings › AI & keys so you can type questions anytime.'
          : message,
      });
      playEarcon('attention', 0.05);
    } finally {
      setBusy(false);
    }
  };

  const run = async (item: Item | undefined) => {
    if (!item || busy) return;
    if (item.kind === 'document') {
      const bridge = (window as any).jasperDesktop;
      if (!bridge?.chooseDocument) { setResult({ tone: 'attention', text: 'Give Jasper a document filename, or use the picker in the installed Mac app.' }); return; }
      setBusy(true);
      try {
        const path = await bridge.chooseDocument();
        if (path) setResult({ tone: 'info', text: await executeFilesTool({ operation: 'open', path }) });
      } catch (error) { setResult({ tone: 'attention', text: friendlyAgentError(error) }); }
      finally { setBusy(false); }
      return;
    }
    if (item.kind === 'go') {
      onNavigate(item.destination);
      hide();
      return;
    }
    if (item.kind === 'fun') {
      await runFun(item.fun);
      return;
    }
    if (item.kind === 'ask') {
      await ask(item.text);
      return;
    }
    setBusy(true);
    setResult(null);
    const message = await executeMacControl({ command: item.quick.command, ...item.quick.args });
    const failed = /needs a yes|blocked|failed|could not|couldn|isn['’]t|needs macOS|Unknown|permission/i.test(message);
    setResult({ tone: failed ? 'attention' : 'success', text: message });
    playEarcon(failed ? 'attention' : 'success');
    setBusy(false);
    if (!failed) window.setTimeout(() => setOpen(current => (current ? false : current)), 1400);
  };

  if (!open) return null;

  return (
    <div className="jx fixed inset-0 z-[260] flex items-start justify-center px-4 pt-[14vh]" role="presentation">
      <div className="jx-backdrop absolute inset-0 bg-black/25" onClick={hide} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Ask Jasper"
        className="jx-material jx-pop-in relative w-full max-w-[640px] overflow-hidden rounded-[22px]"
        style={{ boxShadow: 'var(--jx-shadow-float)' }}
      >
        <div className="flex items-center gap-3 px-5 py-4">
          <span
            aria-hidden="true"
            className="h-7 w-7 shrink-0 rounded-full"
            style={{
              background: 'radial-gradient(circle at 35% 30%, #fff 0%, #7dd3fc 22%, var(--jx-accent) 58%, var(--jx-purple) 100%)',
              animation: busy ? 'jx-breathe 1.2s ease-in-out infinite' : undefined,
            }}
          />
          <input
            ref={inputRef}
            autoFocus
            value={text}
            onChange={event => setText(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') { event.preventDefault(); hide(); }
              else if (event.key === 'ArrowDown') { event.preventDefault(); setSelected(index => Math.min(items.length - 1, index + 1)); }
              else if (event.key === 'ArrowUp') { event.preventDefault(); setSelected(index => Math.max(0, index - 1)); }
              else if (event.key === 'Enter') { event.preventDefault(); void run(items[selected]); }
            }}
            placeholder="Ask Jasper, or tell your Mac what to do"
            aria-label="Ask Jasper, or tell your Mac what to do"
            aria-controls="jasper-command-results"
            aria-activedescendant={items[selected] ? `jasper-command-${items[selected].key}` : undefined}
            className="min-w-0 flex-1 bg-transparent text-[22px] font-normal outline-none placeholder:text-[color:var(--jx-label-tertiary)]"
            style={{ color: 'var(--jx-label)' }}
            spellCheck={false}
            autoComplete="off"
          />
          <kbd className="jx-chip hidden sm:inline-flex">esc</kbd>
        </div>

        {busy && !result && (
          <div role="status" className="mx-3 mb-2 rounded-[14px] px-4 py-3 jx-body" style={{ background: 'var(--jx-fill)', color: 'var(--jx-label-secondary)' }}>
            Working on it…
          </div>
        )}

        {result && (
          <div
            role="status"
            className="mx-3 mb-2 max-h-[42vh] overflow-y-auto rounded-[14px] px-4 py-3 jx-body"
            style={{
              background: result.tone === 'attention' ? 'color-mix(in srgb, var(--jx-orange) 14%, transparent)' : 'var(--jx-fill)',
              whiteSpace: 'pre-wrap',
            }}
          >
            <span aria-hidden="true" className="mr-2">{result.tone === 'success' ? '✓' : result.tone === 'attention' ? '!' : '✦'}</span>
            {result.text}
          </div>
        )}

        {items.length > 0 && (
          <ul id="jasper-command-results" role="listbox" aria-label="Suggestions" className="max-h-[46vh] overflow-y-auto border-t px-2 py-2" style={{ borderColor: 'var(--jx-separator)' }}>
            {!text.trim() && <li className="px-3 pb-1 pt-1 jx-caption" role="presentation">Try saying or typing</li>}
            {items.map((item, index) => (
              <li
                key={item.key}
                id={`jasper-command-${item.key}`}
                role="option"
                aria-selected={index === selected}
                onMouseEnter={() => setSelected(index)}
                onClick={() => void run(item)}
                className="flex cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2.5"
                style={{ background: index === selected ? 'var(--jx-accent)' : 'transparent', color: index === selected ? '#fff' : 'var(--jx-label)' }}
              >
                <span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] text-[14px]" style={{ background: index === selected ? 'rgba(255,255,255,0.2)' : 'var(--jx-fill)' }}>
                  {item.kind === 'mac' ? '⌘' : item.kind === 'ask' ? '✦' : item.kind === 'fun' ? '✺' : '→'}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-medium">{item.title}</span>
                  <span className="block truncate text-[12px]" style={{ opacity: index === selected ? 0.85 : 0.6 }}>{item.subtitle}</span>
                </span>
                {index === selected && <kbd className="text-[12px] opacity-80">↩</kbd>}
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center justify-between border-t px-5 py-2 jx-caption" style={{ borderColor: 'var(--jx-separator)' }}>
          <span>⌘J to open anywhere · ↑↓ to choose · ↩ to run</span>
          <span>Jasper</span>
        </div>
      </div>
    </div>
  );
}
