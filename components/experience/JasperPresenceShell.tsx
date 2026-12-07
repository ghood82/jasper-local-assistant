import React from 'react';
import { ConnectionState } from '../../types';
import { CapabilityControlCenter, type CapabilityViewId } from '../CapabilityControlCenter';
import type { DashboardViewId, JasperDashboardShellProps } from '../JasperDashboardShell';
import { JasperVoicePresence } from './JasperVoicePresence';
import { OpenAIRealtimePreferences } from './OpenAIRealtimePreferences';
import { SECTION_DEFAULT_VIEW, SECTION_ROUTES, sectionForDashboardView, type JasperSection } from './presenceModel';
import { OPENAI_REALTIME_MODEL_UNAVAILABLE_TITLE } from '../../utils/openAIRealtimeErrors.js';

type PresenceShellProps = JasperDashboardShellProps & { onUseClassic: () => void };

const SECTION_LABELS: Record<JasperSection, string> = {
  today: 'Today', work: 'Work', memory: 'Memory', automations: 'Automations', settings: 'Settings',
};

const VIEW_LABELS: Partial<Record<DashboardViewId, string>> = {
  overview: 'Briefing', calendar: 'Schedule', tasks: 'Tasks', inbox: 'Inbox', recorder: 'Meetings', calls: 'Calls', activity: 'Activity',
  memory: 'Recall', search: 'Research', display: 'Visual context', vision: 'Vision', agents: 'Agents', expansion: 'Routines', tools: 'Tools',
  connectors: 'Connections', voice: 'Voice', brain: 'AI', runtime: 'Health', trust: 'Privacy', costs: 'Costs', advanced: 'Diagnostics', settings: 'General',
};

const isCapabilityView = (view: DashboardViewId): view is CapabilityViewId =>
  ['voice', 'brain', 'tools', 'runtime', 'search', 'memory', 'vision', 'connectors', 'trust', 'costs', 'advanced'].includes(view);

const formatWhen = (value: { date?: string; time?: string }) => [value.date, value.time].filter(Boolean).join(' · ') || 'Time not available';

const PresenceIcon = ({ section }: { section: JasperSection }) => {
  const paths: Record<JasperSection, React.ReactNode> = {
    today: <><path d="M4 5h16v15H4z"/><path d="M8 3v4M16 3v4M4 10h16"/></>,
    work: <><path d="M4 7h16v13H4z"/><path d="M9 7V4h6v3M4 12h16"/></>,
    memory: <><path d="M5 6c0-2 14-2 14 0v12c0 2-14 2-14 0V6Z"/><path d="M5 6c0 2 14 2 14 0M5 12c0 2 14 2 14 0"/></>,
    automations: <><path d="M12 3v4M6 8h12v10H6zM9 12h.01M15 12h.01M9 16h6"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.4 1a7 7 0 0 0-2-1.1L14 3h-4l-.5 2.8a7 7 0 0 0-2 1.1l-2.4-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.4-1a7 7 0 0 0 2 1.1L10 21h4l.5-2.8a7 7 0 0 0 2-1.1l2.4 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2Z"/></>,
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{paths[section]}</svg>;
};

export const JasperPresenceShell: React.FC<PresenceShellProps> = props => {
  const {
    view, onViewChange, events, todos, reminders, logs, panels, visualData, connectionState,
    voiceDockStateLabel, voiceDockConnectionLabel, voiceProviderLabel, selectedVoiceLabel,
    selectedVoiceProfileId, selectedVoiceProfileLabel, selectedVoice, voiceProfileOptions, voiceOptions,
    providerControls, aiRuntimeControls, terminalControls, assistantControls, providerSetupPanel, aiModelsPanel, macControlPanel, connectorsPanel,
    cleanInstallEvidencePanel, adminControlsPanel, offboardingPanel, imageSize, isVisionActive,
    isWakeListening, isInputMuted, isProcessing, hasRecentScreenFrame, lastVisionFrame,
    lastScreenFrame, callAssistActive, meetingRecorderStatus, audioLevel, onOrbPrimaryAction,
    onOpenSetup, setupComplete = false, onVoiceProfileChange, onVoiceModuleChange, onImageSizeChange,
    onSubmitTextCommand, onUseClassic,
  } = props;
  const section = sectionForDashboardView(view);
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [command, setCommand] = React.useState('');
  const paletteButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const paletteInputRef = React.useRef<HTMLInputElement | null>(null);
  const paletteOpenerRef = React.useRef<HTMLElement | null>(null);
  const shellRef = React.useRef<HTMLDivElement | null>(null);
  const voiceSessionActive = connectionState === ConnectionState.CONNECTED || connectionState === ConnectionState.CONNECTING;
  const activeSensors = [
    voiceSessionActive ? (connectionState === ConnectionState.CONNECTING ? 'Microphone connecting' : 'Microphone') : '',
    isVisionActive ? 'Camera' : '',
    meetingRecorderStatus === 'recording' ? 'Recording' : '',
    callAssistActive ? 'Call assist' : '',
  ].filter(Boolean);
  const openTasks = todos.filter(item => item.status !== 'complete');
  const openReminders = reminders.filter(item => item.status !== 'complete');
  const latestLog = [...logs].reverse().find(log => log.source !== 'SYSTEM' && !/diagnostic|manifest|provider|preload|decode|runtime/i.test(log.message));
  const commandEntries = (Object.keys(SECTION_ROUTES) as JasperSection[]).flatMap(group =>
    SECTION_ROUTES[group].map(route => ({ route, group, label: VIEW_LABELS[route] || route })),
  );
  const matches = commandEntries.filter(entry => `${entry.label} ${SECTION_LABELS[entry.group]} ${entry.route}`.toLowerCase().includes(command.toLowerCase())).slice(0, 8);

  const openPalette = React.useCallback(() => {
    paletteOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPaletteOpen(true);
  }, []);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const editing = target?.matches('input, textarea, select, [contenteditable="true"]');
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !editing) {
        event.preventDefault();
        openPalette();
      } else if (event.key === 'Escape' && paletteOpen) {
        event.preventDefault();
        setPaletteOpen(false);
      } else if (event.key === 'Tab' && paletteOpen) {
        const palette = document.getElementById('jasper-command-title')?.parentElement;
        if (!palette) return;
        const focusable = Array.from(palette.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'));
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openPalette, paletteOpen]);

  React.useEffect(() => {
    const palette = document.getElementById('jasper-command-title')?.parentElement;
    const background = shellRef.current
      ? Array.from(shellRef.current.children).filter(element => element !== palette?.parentElement) as HTMLElement[]
      : [];
    if (!paletteOpen) return;
    background.forEach(element => { element.inert = true; element.setAttribute('aria-hidden', 'true'); });
    window.setTimeout(() => paletteInputRef.current?.focus(), 0);
    return () => {
      background.forEach(element => { element.inert = false; element.removeAttribute('aria-hidden'); });
      const opener = paletteOpenerRef.current;
      paletteOpenerRef.current = null;
      window.setTimeout(() => opener?.focus(), 0);
    };
  }, [paletteOpen]);

  const navigate = (next: DashboardViewId) => {
    onViewChange(next);
    setPaletteOpen(false);
    setCommand('');
  };

  const renderCapability = (activeCapability: CapabilityViewId, leadPanel?: React.ReactNode) => (
    <CapabilityControlCenter
      leadPanel={leadPanel}
      activeCapability={activeCapability} providerControls={providerControls} aiRuntimeControls={aiRuntimeControls}
      terminalControls={terminalControls} assistantControls={assistantControls} voiceProfileOptions={voiceProfileOptions}
      voiceOptions={voiceOptions} selectedVoiceProfileId={selectedVoiceProfileId} selectedVoiceProfileLabel={selectedVoiceProfileLabel}
      selectedVoice={selectedVoice} selectedVoiceLabel={selectedVoiceLabel} voiceProviderLabel={voiceProviderLabel}
      imageSize={imageSize} isVisionActive={isVisionActive} lastVisionFrame={lastVisionFrame} lastScreenFrame={lastScreenFrame}
      visualLabel={visualData.type === 'none' ? 'Standby' : visualData.type.replace(/_/g, ' ')} providerSetupPanel={providerSetupPanel}
      adminControlsPanel={adminControlsPanel} productExpansionPanel={panels.productExpansion} agentOpsPanel={panels.agentOps}
      terminalPanel={panels.terminal} visionPanel={panels.vision} cleanInstallEvidencePanel={cleanInstallEvidencePanel}
      offboardingPanel={offboardingPanel} onVoiceProfileChange={onVoiceProfileChange} onVoiceModuleChange={onVoiceModuleChange}
      onImageSizeChange={onImageSizeChange}
    />
  );

  const renderGeneralSettings = () => (
    <div className="space-y-4">
      {aiModelsPanel}
      {connectorsPanel}
      {macControlPanel}
      {providerSetupPanel}
      {adminControlsPanel}
      {cleanInstallEvidencePanel}
      {offboardingPanel}
    </div>
  );

  const renderLeaf = () => {
    if (view === 'voice') return <div className="space-y-4"><OpenAIRealtimePreferences />{renderCapability(view)}</div>;
    // The panels the ⌘J shortcuts and old settings# links point at live on
    // these pages, as in the Classic Settings home.
    if (view === 'brain') return <div className="space-y-4">{renderCapability(view)}{aiModelsPanel}</div>;
    if (view === 'connectors') return renderCapability(view, connectorsPanel);
    if (view === 'tools') return renderCapability(view, macControlPanel);
    if (isCapabilityView(view)) return renderCapability(view);
    if (view === 'calendar') return panels.calendar;
    if (view === 'tasks') return panels.tasks;
    if (view === 'inbox') return panels.email;
    if (view === 'display') return <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]"><div className="min-h-[560px]">{panels.visualDisplay}</div><div className="grid gap-4">{panels.recorder}{panels.callAssist}</div></div>;
    if (view === 'recorder') return panels.recorder;
    if (view === 'calls') return panels.callAssist;
    if (view === 'agents') return <div className="grid gap-4 xl:grid-cols-[380px_minmax(0,1fr)]">{panels.agentOps}<div className="min-h-[520px]">{panels.terminal}</div></div>;
    if (view === 'expansion') return panels.productExpansion;
    if (view === 'activity') return panels.terminal;
    if (view === 'settings') return renderGeneralSettings();
    return panels.visualDisplay;
  };

  const now = events[0];
  const next = events[1] || openTasks[0];
  const needs = !setupComplete ? 'Finish setup to unlock Jasper voice' : openReminders[0]?.title || (isInputMuted ? 'Microphone is muted' : 'Nothing urgent');
  const activityLabel = isProcessing ? 'Working' : connectionState === ConnectionState.CONNECTED ? 'Listening' : connectionState === ConnectionState.CONNECTING ? 'Connecting' : isWakeListening ? 'Wake ready' : 'Ready';
  const modelUnavailable = visualData.type === 'info' && visualData.info?.title === OPENAI_REALTIME_MODEL_UNAVAILABLE_TITLE;
  const stopActiveSensors = () => {
    if (connectionState === ConnectionState.CONNECTED || connectionState === ConnectionState.CONNECTING) onOrbPrimaryAction();
    if (isVisionActive) void assistantControls.find(control => control.id === 'camera')?.onClick();
    if (meetingRecorderStatus === 'recording') void assistantControls.find(control => control.id === 'rec')?.onClick();
    if (callAssistActive) void assistantControls.find(control => control.id === 'call')?.onClick();
  };

  const sectionEyebrow = 'text-[13px] font-semibold text-[color:var(--jx-label-secondary)]';
  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--jx-bg)]';
  const groupCard = 'rounded-[14px] bg-[var(--jx-fill)] p-4';

  return (
    <div ref={shellRef} className="presence-shell jx jx-scheme-dark fixed inset-0 flex overflow-hidden bg-[var(--jx-bg)] text-[color:var(--jx-label)] [color-scheme:dark]">
      <a href="#jasper-main" className="fixed left-3 top-3 z-[200] -translate-y-20 rounded-full bg-[var(--jx-accent)] px-4 py-3 text-[13px] font-semibold text-white shadow-[var(--jx-shadow-float)] focus:translate-y-0">Skip to content</a>
      <aside className="jx-material hidden w-[224px] shrink-0 border-r-[0.5px] border-[color:var(--jx-separator)] px-3 pb-4 pt-5 md:flex md:flex-col">
        <div className="mb-6 flex items-center gap-2.5 px-2">
          <span aria-hidden="true" className="grid h-8 w-8 place-items-center rounded-full bg-[radial-gradient(circle_at_35%_30%,#5ac8fa,var(--jx-accent)_55%,#0040dd)] shadow-[0_2px_8px_rgba(10,132,255,0.35)]">
            <span className="h-2.5 w-2.5 rounded-full bg-white/90" />
          </span>
          <span className="text-[15px] font-semibold">Jasper</span>
        </div>
        <nav aria-label="Primary" className="space-y-0.5">
          {(Object.keys(SECTION_LABELS) as JasperSection[]).map(item => {
            const active = item === section;
            return <button key={item} type="button" aria-current={active ? 'page' : undefined} onClick={() => navigate(SECTION_DEFAULT_VIEW[item])} className={`flex min-h-11 w-full items-center gap-2.5 rounded-[8px] px-2.5 text-[13px] font-medium transition-colors md:min-h-9 ${focusRing} ${active ? 'bg-[var(--jx-accent)] text-white' : 'text-[color:var(--jx-label)] hover:bg-[var(--jx-fill)]'}`}><span className={active ? 'text-white' : 'text-[color:var(--jx-accent)]'}><PresenceIcon section={item}/></span><span>{SECTION_LABELS[item]}</span></button>;
          })}
        </nav>
        <div className="mt-auto space-y-3 px-1 text-[12px] text-[color:var(--jx-label-secondary)]">
          <button ref={paletteButtonRef} type="button" onClick={openPalette} className={`flex min-h-11 w-full items-center justify-between rounded-[8px] bg-[var(--jx-fill)] px-3 text-left text-[13px] text-[color:var(--jx-label-secondary)] transition-colors hover:bg-[var(--jx-fill-strong)] md:min-h-9 ${focusRing}`}><span>Search Jasper</span><kbd className="font-[inherit] text-[12px] text-[color:var(--jx-label-tertiary)]">⌘K</kbd></button>
          <div className="flex items-center gap-2 px-2"><span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: connectionState === ConnectionState.CONNECTED ? 'var(--jx-green)' : 'var(--jx-label-tertiary)' }}/><span>{activityLabel}</span></div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {activeSensors.length > 0 && <div role="status" className="flex min-h-11 items-center justify-between gap-3 border-b-[0.5px] border-[color:var(--jx-separator)] px-4 text-[13px]" style={{ background: 'color-mix(in srgb, var(--jx-orange) 16%, transparent)' }}><span className="flex items-center gap-2"><span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--jx-orange)]" /><span><strong className="font-semibold">Privacy:</strong> {activeSensors.join(', ')} active</span></span><button type="button" onClick={stopActiveSensors} className={`jx-button jx-button-secondary !min-h-11 md:!min-h-8 ${focusRing}`}>Stop</button></div>}
        <header className="jx-material flex min-h-14 items-center gap-3 border-b-[0.5px] border-[color:var(--jx-separator)] px-4 md:px-6">
          <nav aria-label="Mobile primary" className="flex flex-1 gap-1 overflow-x-auto md:hidden">{(Object.keys(SECTION_LABELS) as JasperSection[]).map(item => <button key={item} type="button" aria-current={item === section ? 'page' : undefined} onClick={() => navigate(SECTION_DEFAULT_VIEW[item])} className={`min-h-11 shrink-0 rounded-full px-3.5 text-[13px] font-medium ${focusRing} ${item === section ? 'bg-[var(--jx-accent)] text-white' : 'text-[color:var(--jx-label-secondary)]'}`}>{SECTION_LABELS[item]}</button>)}</nav>
          <button type="button" onClick={openPalette} className={`ml-auto hidden min-h-9 min-w-[220px] items-center justify-between gap-3 rounded-[8px] bg-[var(--jx-fill)] px-3 text-[13px] text-[color:var(--jx-label-tertiary)] transition-colors hover:bg-[var(--jx-fill-strong)] lg:flex ${focusRing}`}><span className="flex items-center gap-2"><svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg>Search or act</span><kbd className="font-[inherit] text-[12px]">⌘K</kbd></button>
        </header>

        <main id="jasper-main" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto px-4 pb-32 pt-6 outline-none md:px-8">
          <div className="mx-auto max-w-[1320px]">
            <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
              <div><p className={sectionEyebrow}>{SECTION_LABELS[section]}</p><h1 className="mt-0.5 text-[26px] font-bold leading-tight tracking-[-0.02em] text-[color:var(--jx-label)]">{view === 'overview' ? 'Your day, ready when you are' : VIEW_LABELS[view] || SECTION_LABELS[section]}</h1></div>
              {view !== 'overview' && <button type="button" onClick={onUseClassic} className={`jx-button jx-button-secondary !min-h-11 md:!min-h-8 ${focusRing}`}>Use classic UI</button>}
            </div>
            <div className="mb-6 flex overflow-x-auto" role="navigation" aria-label={`${SECTION_LABELS[section]} views`}>
              <div className="inline-flex shrink-0 gap-0.5 rounded-[9px] bg-[var(--jx-fill)] p-0.5">
                {SECTION_ROUTES[section].map(route => <button key={route} type="button" aria-current={route === view ? 'page' : undefined} onClick={() => navigate(route)} className={`min-h-11 shrink-0 rounded-[7px] px-3.5 text-[13px] font-medium transition-colors md:min-h-8 ${focusRing} ${route === view ? 'bg-[var(--jx-surface-raised)] text-[color:var(--jx-label)] shadow-[0_1px_3px_rgba(0,0,0,0.3)]' : 'text-[color:var(--jx-label-secondary)] hover:text-[color:var(--jx-label)]'}`}>{VIEW_LABELS[route] || route}</button>)}
              </div>
            </div>

            {props.voiceNotice}
            {view === 'overview' ? (
              <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
                <section className="jx-card overflow-hidden px-5 py-6 text-center sm:px-8">
                  <JasperVoicePresence active={connectionState === ConnectionState.CONNECTED || isWakeListening} processing={isProcessing} audioLevel={audioLevel}/>
                  <p aria-live="polite" className="text-[13px] font-medium text-[color:var(--jx-label-secondary)]">{activityLabel} · {voiceProviderLabel}</p>
                  <h2 className="mt-3 text-[28px] font-bold tracking-[-0.02em] text-[color:var(--jx-label)] sm:text-[34px]">Good {new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 18 ? 'afternoon' : 'evening'}.</h2>
                  <p className="mx-auto mt-2 max-w-xl text-[15px] leading-6 text-[color:var(--jx-label-secondary)]">Jasper is silent until you start. Read the briefing, listen to it, or ask for something else.</p>
                  {!setupComplete && onOpenSetup ? <button type="button" onClick={onOpenSetup} className={`jx-button mt-6 !min-h-11 !px-6 !text-[15px] ${focusRing}`}>Finish core setup</button> : <button type="button" onClick={onOrbPrimaryAction} className={`jx-button mt-6 !min-h-11 !px-6 !text-[15px] ${focusRing}`}>Start my briefing</button>}
                  <div className="mt-8 grid gap-3 text-left sm:grid-cols-3">
                    {[['Now', now?.title || 'No current commitment', now ? formatWhen(now) : 'Your time is clear'], ['Next', next?.title || 'No next priority', 'Open the detail when you are ready'], ['Needs you', needs, !setupComplete ? 'Setup is recoverable and can wait' : 'Review when convenient']].map(([label,title,detail]) => <button key={label} type="button" onClick={() => navigate(label === 'Now' ? 'calendar' : label === 'Next' ? (events[1] ? 'calendar' : 'tasks') : (!setupComplete ? 'settings' : 'tasks'))} className={`min-h-[116px] rounded-[14px] bg-[var(--jx-fill)] p-4 text-left transition-colors hover:bg-[var(--jx-fill-strong)] ${focusRing}`}><span className="text-[12px] font-semibold text-[color:var(--jx-accent)]">{label}</span><span className="mt-2 block text-[15px] font-semibold text-[color:var(--jx-label)]">{title}</span><span className="mt-1 block text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">{detail}</span></button>)}
                  </div>
                </section>
                <aside className="jx-card p-5" aria-label="Jasper status">
                  <p className={sectionEyebrow}>Presence</p><h2 className="mt-0.5 text-[20px] font-bold tracking-[-0.02em] text-[color:var(--jx-label)]">One current state</h2>
                  <div className="mt-4 space-y-3 text-[13px]"><div className={groupCard}><p className="text-[color:var(--jx-label-secondary)]">Voice</p><p className="mt-1 font-semibold text-[color:var(--jx-label)]">{voiceDockConnectionLabel}</p><p className="mt-1 text-[12px] text-[color:var(--jx-label-tertiary)]">{selectedVoiceLabel} · {selectedVoiceProfileLabel}</p></div>{modelUnavailable ? <div className="rounded-[14px] p-4" style={{ background: 'color-mix(in srgb, var(--jx-orange) 16%, transparent)' }}><p className="font-semibold text-[color:var(--jx-orange)]">{OPENAI_REALTIME_MODEL_UNAVAILABLE_TITLE}</p><p className="mt-2 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">{visualData.type === 'info' ? visualData.info?.description : ''}</p><div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={() => navigate('voice')} className={`jx-button !min-h-11 md:!min-h-8 ${focusRing}`}>Open Model Settings</button></div></div> : <div className={groupCard}><p className="text-[color:var(--jx-label-secondary)]">Latest activity</p><p className="mt-1 font-semibold text-[color:var(--jx-label)]">{latestLog?.message || 'No recent activity'}</p></div>}<div className={groupCard}><p className="text-[color:var(--jx-label-secondary)]">Open work</p><p className="mt-1 font-semibold text-[color:var(--jx-label)]">{openTasks.length} tasks · {openReminders.length} reminders</p></div></div>
                </aside>
              </div>
            ) : <section className="presence-legacy-content jx jx-scheme-light min-h-[420px] rounded-[18px] bg-[var(--jx-bg)] p-2 text-[color:var(--jx-label)] shadow-[var(--jx-shadow)] [color-scheme:light] sm:p-4">{renderLeaf()}</section>}
          </div>
        </main>

        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-3 pb-[max(.75rem,env(safe-area-inset-bottom))] md:left-[224px]">
          <form onSubmit={event => { event.preventDefault(); const text = command.trim(); if (!text) return; if (onSubmitTextCommand) onSubmitTextCommand(text); else setPaletteOpen(true); setCommand(''); }} className="jx-material pointer-events-auto mx-auto flex max-w-3xl items-center gap-2 rounded-full border-[0.5px] border-[color:var(--jx-separator)] py-1.5 pl-2 pr-1.5 shadow-[var(--jx-shadow-float)]">
            <label htmlFor="jasper-command" className="sr-only">Ask Jasper</label><input id="jasper-command" value={command} onChange={event => setCommand(event.target.value)} placeholder="Ask Jasper…" className="min-h-11 min-w-0 flex-1 rounded-full bg-transparent px-3 text-[15px] text-[color:var(--jx-label)] outline-none placeholder:text-[color:var(--jx-label-tertiary)] focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent-soft)]"/><button type="submit" className={`jx-button jx-button-secondary !min-h-11 md:!min-h-9 ${focusRing}`}>Send</button><button type="button" onClick={onOrbPrimaryAction} aria-label={voiceSessionActive ? 'Stop voice session' : 'Start voice session'} className={`grid h-11 w-11 shrink-0 place-items-center rounded-full text-white transition-transform active:scale-95 ${focusRing}`} style={{ background: voiceSessionActive ? 'var(--jx-red)' : 'var(--jx-accent)' }}>{voiceSessionActive ? <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg> : <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>}</button>
          </form>
        </div>
      </div>

      {paletteOpen && <div className="jx-backdrop fixed inset-0 z-[100] bg-black/50 p-4 pt-[12vh]" onMouseDown={() => setPaletteOpen(false)}><section role="dialog" aria-modal="true" aria-labelledby="jasper-command-title" onMouseDown={event => event.stopPropagation()} className="jx-material jx-pop-in mx-auto max-w-xl overflow-hidden rounded-[14px] border-[0.5px] border-[color:var(--jx-separator)] shadow-[var(--jx-shadow-float)]"><h2 id="jasper-command-title" className="sr-only">Search Jasper</h2><label htmlFor="jasper-palette" className="sr-only">Search destinations and actions</label><div className="flex items-center gap-3 border-b-[0.5px] border-[color:var(--jx-separator)] px-4"><svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-[color:var(--jx-label-tertiary)]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg><input ref={paletteInputRef} id="jasper-palette" value={command} onChange={event => setCommand(event.target.value)} placeholder="Search destinations and actions…" className="min-h-14 w-full bg-transparent text-[18px] text-[color:var(--jx-label)] outline-none placeholder:text-[color:var(--jx-label-tertiary)]"/></div><div className="max-h-[55vh] overflow-y-auto p-1.5">{matches.map(entry => <button key={entry.route} type="button" onClick={() => navigate(entry.route)} className="flex min-h-11 w-full items-center justify-between rounded-[8px] px-3 text-left text-[color:var(--jx-label)] hover:bg-[var(--jx-accent)] hover:text-white focus-visible:bg-[var(--jx-accent)] focus-visible:text-white focus-visible:outline-none [&:hover>span:last-child]:text-white/80 [&:focus-visible>span:last-child]:text-white/80"><span className="text-[14px] font-medium">{entry.label}</span><span className="text-[12px] text-[color:var(--jx-label-tertiary)]">{SECTION_LABELS[entry.group]}</span></button>)}{matches.length === 0 && <p className="px-4 py-6 text-[13px] text-[color:var(--jx-label-secondary)]">No matching destination. Press Escape and ask Jasper in the composer.</p>}</div></section></div>}
    </div>
  );
};
