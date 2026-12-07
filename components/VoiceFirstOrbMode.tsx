import { readSimplifiedOrb, persistSimplifiedOrb } from '../utils/orbModePreference';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { openCommandBar } from './experience/CommandBar';
import { ConnectionState } from '../types';
import { JasperEye3D as ProfessionalJasperEye } from './JasperEye3D';
import { RealisticEyeCSS, type JarvisOrbActivity, type RealisticEyeState } from './JarvisOrb';
import type { EyeGlance } from './ProfessionalJasperEye';
import { useHeld } from '../hooks/useHeld';
import { useSemiHeadlessMode } from '../hooks/useSemiHeadlessMode';
import { useVoiceDemo } from '../hooks/useVoiceDemo';
import { parseVoiceDemoMode } from '../utils/syntheticSpeech';
import { SPEAKING_LEVEL } from '../utils/voiceMeter';
import { LiveVoiceLevel, useLiveVoiceLevelAbove } from '../utils/liveVoiceLevel';

interface VoiceFirstOrbModeProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  connectionState: ConnectionState;
  /**
   * Jasper's voice level. Leave it out to follow the live level directly, so
   * only the eye re-renders as Jasper talks rather than the whole Orb.
   */
  audioLevel?: number;
  isProcessing: boolean;
  isWakeListening: boolean;
  isInputMuted: boolean;
  statusText: string;
  voiceProviderLabel: string;
  selectedVoiceLabel: string;
  selectedVoiceProfileLabel: string;
  /** One line describing how the selected profile sounds, such as its accent. */
  selectedVoiceProfileAccent?: string;
  calendarCount: number;
  openTaskCount: number;
  reminderCount: number;
  callAssistActive: boolean;
  meetingStatus: string;
  hasVisual: boolean;
  isCameraInspectionActive?: boolean;
  captions?: { id: number; role: 'user' | 'assistant'; text: string }[];
  captionsEnabled?: boolean;
  onToggleCaptions?: () => void;
  onDismissVisual: () => void;
  onExit: () => void;
  onOpenMemoryMap: () => void;
  onOpenAlerts: () => void;
  onOpenSettings: () => void;
  /** What Jasper is doing right now; gives the eye its mood. */
  activity?: JarvisOrbActivity;
  /** Increments when Jasper hears its wake word. */
  wakePulse?: number;
  onMicToggle: () => void;
  onToggleWake: () => void;
  onToggleInputMute: () => void;
  children?: React.ReactNode;
  streamPanel?: React.ReactNode;
}

const spring = 'cubic-bezier(0.32, 0.72, 0, 1)';

const IconButton = ({
  id,
  label,
  badge,
  pressed,
  onClick,
  children,
}: {
  id?: string;
  label: string;
  badge?: number;
  pressed?: boolean;
  onClick?: () => void;
  children: React.ReactNode;
}) => (
  <button
    id={id}
    type="button"
    onClick={onClick}
    aria-label={label}
    aria-pressed={pressed}
    title={label}
    className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] ${
      pressed
        ? 'bg-[var(--jx-fill-strong)] text-[color:var(--jx-label)]'
        : 'text-[color:var(--jx-label-secondary)] hover:bg-[var(--jx-fill)] hover:text-[color:var(--jx-label)]'
    }`}
  >
    {children}
    {badge !== undefined && badge > 0 && (
      <span className="absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--jx-red)] px-1 text-[12px] font-semibold leading-none text-white">
        {Math.min(badge, 9)}
      </span>
    )}
  </button>
);

const ActivityRow = ({
  title,
  count,
  lines,
}: {
  title: string;
  count?: number | string;
  lines: string[];
}) => (
  <section className="voice-panel-entry border-t-[0.5px] border-[color:var(--jx-separator)] px-4 py-3 first:border-t-0">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-[13px] font-semibold text-[color:var(--jx-label)]">{title}</h3>
      {count !== undefined && <span className="jx-chip">{count}</span>}
    </div>
    <div className="mt-1 space-y-0.5 text-[13px] leading-snug text-[color:var(--jx-label-secondary)]">
      {lines.filter(Boolean).map(line => (
        <p key={line} className="truncate">{line}</p>
      ))}
    </div>
  </section>
);

const MicIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-7 w-7" fill="none">
    <path d="M12 3.75a3.25 3.25 0 0 0-3.25 3.25v5a3.25 3.25 0 0 0 6.5 0v-5A3.25 3.25 0 0 0 12 3.75Z" stroke="currentColor" strokeWidth="1.7" />
    <path d="M5.75 11.5a6.25 6.25 0 0 0 12.5 0M12 17.75v2.5M8.75 20.25h6.5" stroke="currentColor" strokeLinecap="round" strokeWidth="1.7" />
  </svg>
);

const StopIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6" fill="none">
    <rect x="7.25" y="7.25" width="9.5" height="9.5" rx="2" fill="currentColor" />
  </svg>
);

const iconProps = {
  viewBox: '0 0 24 24',
  className: 'h-[18px] w-[18px]',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

export const VoiceFirstOrbMode: React.FC<VoiceFirstOrbModeProps> = ({
  videoRef,
  connectionState,
  audioLevel,
  isProcessing,
  isWakeListening,
  isInputMuted,
  statusText,
  voiceProviderLabel,
  selectedVoiceLabel,
  selectedVoiceProfileLabel,
  selectedVoiceProfileAccent = '',
  calendarCount,
  openTaskCount,
  reminderCount,
  callAssistActive,
  meetingStatus,
  hasVisual,
  isCameraInspectionActive = false,
  captions = [],
  captionsEnabled = false,
  onToggleCaptions,
  onDismissVisual,
  onExit,
  onOpenMemoryMap,
  onOpenAlerts,
  onOpenSettings,
  activity,
  wakePulse,
  onMicToggle,
  onToggleWake,
  onToggleInputMute,
  children,
  streamPanel,
}) => {
  const { requestedDashboardView, requestSeq } = useSemiHeadlessMode();
  // Quiet by default on narrower windows; the eye gets the room.
  const [panelCollapsed, setPanelCollapsed] = useState(() => {
    try {
      return window.innerWidth < 1200;
    } catch {
      return false;
    }
  });
  const [professionalEyeUnavailable, setProfessionalEyeUnavailable] = useState(false);

  const micActive = connectionState === ConnectionState.CONNECTED || connectionState === ConnectionState.CONNECTING;
  // Debug query flags are only honored when developer mode is enabled.
  const devModeEnabled = (() => {
    try {
      return window.localStorage.getItem('jasper.devMode') === '1';
    } catch {
      return false;
    }
  })();
  // ?voice-demo=speaking or =conversation plays a speech-shaped pattern, so
  // the eye's voice reactions can be watched without a live call.
  const voiceDemo = (() => {
    if (!devModeEnabled) return null;
    try {
      return parseVoiceDemoMode(new URLSearchParams(window.location.search).get('voice-demo'));
    } catch {
      return null;
    }
  })();
  const demoLevel = useVoiceDemo(voiceDemo);
  // A given level (the voice demo, or a caller's prop) re-renders the Orb as
  // it changes. Otherwise only the eye follows the live level, and the rest
  // of the Orb re-renders just when Jasper starts or stops speaking.
  const givenLevel = voiceDemo ? demoLevel : audioLevel;
  const liveAboveSpeaking = useLiveVoiceLevelAbove(SPEAKING_LEVEL);
  const withVoiceLevel = (render: (level: number) => React.ReactNode) => (
    givenLevel === undefined
      ? <LiveVoiceLevel>{level => render(level)}</LiveVoiceLevel>
      // The eye levels the voice itself, so it gets the reading as measured.
      : render(Math.min(1, Math.max(0, givenLevel)))
  );
  // Held through the gaps between words, so "Speaking" does not flicker.
  const speaking = useHeld(givenLevel === undefined ? liveAboveSpeaking : givenLevel > SPEAKING_LEVEL, 400);
  const visualVoiceActive = speaking || isProcessing;
  // The simplified eye has no levelling of its own; a fixed gain suits speech.
  const simpleVoiceFor = (level: number) => Math.min(1, level * 2.2);
  const forceLegacyOrb = (() => {
    if (!devModeEnabled) return false;
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('legacy-orb') === '1' || params.get('professional-orb') === '0';
    } catch {
      return false;
    }
  })();
  const [simplifiedOrb, setSimplifiedOrb] = useState(readSimplifiedOrb);
  const toggleSimplifiedOrb = () => {
    const next = !simplifiedOrb;
    persistSimplifiedOrb(next);
    setSimplifiedOrb(next);
  };
  const useProfessionalEye = !simplifiedOrb && !forceLegacyOrb && !professionalEyeUnavailable;
  const handleProfessionalEyeUnavailable = useCallback(() => {
    setProfessionalEyeUnavailable(true);
  }, []);

  const stateLabel = isProcessing
    ? 'Thinking…'
    : visualVoiceActive
      ? 'Speaking'
    : connectionState === ConnectionState.CONNECTING
      ? 'Connecting…'
      : connectionState === ConnectionState.CONNECTED
        ? 'Listening'
        : isWakeListening
          ? 'Listening for “Hey Jasper”'
          : 'Ready';

  const statusDotColor = isProcessing
    ? 'var(--jx-purple)'
    : micActive || visualVoiceActive
      ? 'var(--jx-green)'
      : isWakeListening
        ? 'var(--jx-accent)'
        : 'var(--jx-label-tertiary)';
  const statusDotPulses = micActive || visualVoiceActive || isWakeListening;
  const sessionSignalCount = visualVoiceActive || micActive || isWakeListening ? 'Live' : 'Idle';
  const sessionSignalDetail = voiceDemo ? 'Voice preview' : statusText;
  const activityItemCount = (callAssistActive ? 1 : 0)
    + openTaskCount
    + reminderCount
    + (meetingStatus === 'recording' ? 1 : 0);

  const fallbackEyeState: RealisticEyeState = activity === 'error'
    ? 'error'
    : activity === 'sleeping' && !micActive && !isWakeListening
      ? 'sleeping'
      : activity === 'working'
        ? 'working'
        : isProcessing
    ? 'thinking'
    : visualVoiceActive
      ? 'speaking'
      : micActive || isWakeListening
        ? 'listening'
        : 'idle';
  const fallbackPupilFor = (simpleVoice: number) => (isProcessing
    ? 0.31
    : visualVoiceActive
      ? 0.33 - simpleVoice * 0.06
      : micActive || isWakeListening
        ? 0.43
        : 0.4);

  const hintText = micActive
    ? isProcessing ? 'Thinking…' : 'Tap to stop'
    : isWakeListening
      ? 'Tap to talk, or say “Hey Jasper”'
      : 'Tap to talk';

  const handleMicClick = () => {
    const detail = { active: !micActive, assistant: 'Jasper' };
    window.dispatchEvent(new CustomEvent('jasper:mic-toggle', { detail }));
    // Legacy alias kept for one release so existing 'trillion:*' listeners (App.tsx) keep working.
    window.dispatchEvent(new CustomEvent('trillion:mic-toggle', { detail }));
    onMicToggle();
  };

  // The transcript panel is opt-in. It docks on the left and the eye and
  // docked viewport move over to make room, so nothing is ever covered.
  const showTranscript = Boolean(onToggleCaptions) && captionsEnabled;
  const closeTranscript = () => {
    onToggleCaptions?.();
    // Hand focus back to whichever toggle is visible at this width.
    window.requestAnimationFrame(() => {
      const candidates = ['voice-captions-toggle', 'voice-captions-pill']
        .map(id => document.getElementById(id))
        .filter((element): element is HTMLElement => Boolean(element && element.offsetParent !== null));
      candidates[0]?.focus();
    });
  };
  // A new transcript line draws the eye toward the panel for a moment: to the
  // left on wide windows, above on narrow ones.
  const lastCaptionId = captions.length ? captions[captions.length - 1].id : undefined;
  const transcriptGlance = useMemo<EyeGlance | undefined>(() => {
    if (!showTranscript || lastCaptionId === undefined) return undefined;
    let narrow = false;
    try {
      narrow = window.matchMedia('(max-width: 767px)').matches;
    } catch {
      narrow = false;
    }
    return narrow ? { x: 0, y: 1, id: lastCaptionId } : { x: -1, y: 0.15, id: lastCaptionId };
  }, [showTranscript, lastCaptionId]);
  // The floating display hub keeps itself clear of the panel; tell it when the
  // panel appears or disappears.
  useEffect(() => {
    window.dispatchEvent(new Event('jasper:captions-layout'));
    return () => { window.dispatchEvent(new Event('jasper:captions-layout')); };
  }, [showTranscript]);

  const initialDashboardRequest = useRef(requestSeq);
  useEffect(() => {
    if (requestedDashboardView === 'memory' && requestSeq !== initialDashboardRequest.current) {
      initialDashboardRequest.current = requestSeq;
      onExit();
    }
  }, [requestedDashboardView, requestSeq, onExit]);

  return (
    <main
      className={`jx jx-scheme-dark fixed inset-0 overflow-hidden bg-black ${showTranscript ? 'voice-captions-open' : ''} ${!panelCollapsed && !isCameraInspectionActive ? 'voice-activity-open' : ''}`}
      aria-label="Jasper voice-first orb mode"
    >
      <style>{`
        @keyframes voice-panel-in {
          from { transform: translateY(-6px) scale(0.98); opacity: 0; }
          to { transform: translateY(0) scale(1); opacity: 1; }
        }
        @keyframes voice-mic-ring {
          0% { transform: scale(1); opacity: 0.55; }
          100% { transform: scale(1.45); opacity: 0; }
        }
        @keyframes voice-mic-spin {
          to { transform: rotate(360deg); }
        }
        @keyframes voice-dot-pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.45; }
        }
        .voice-panel-entry,
        .voice-panel {
          animation: voice-panel-in 260ms ${spring} both;
        }
        .voice-dot-pulse {
          animation: voice-dot-pulse 1.8s ease-in-out infinite;
        }
        .voice-mic-active::before {
          animation: voice-mic-ring 1.6s ${spring} infinite;
          background: var(--jx-accent);
          border-radius: 999px;
          content: '';
          inset: 0;
          position: absolute;
          z-index: -1;
        }
        .voice-mic-processing::after {
          animation: voice-mic-spin 1.1s linear infinite;
          border: 2px solid transparent;
          border-top-color: var(--jx-purple);
          border-right-color: color-mix(in srgb, var(--jx-purple) 40%, transparent);
          border-radius: 999px;
          content: '';
          inset: -6px;
          position: absolute;
        }
        .voice-floating-exit {
          display: none;
        }
        @media (max-width: 520px) {
          .voice-header-actions,
          .voice-side-chip {
            display: none !important;
          }
          .voice-floating-exit {
            display: flex;
          }
        }
        @keyframes voice-captions-in {
          from { transform: translateX(-12px); opacity: 0; }
          to { transform: translateX(0); opacity: 1; }
        }
        .voice-eye-stage {
          position: absolute;
          inset: 0;
          z-index: 1;
          transition: left 320ms ${spring}, right 320ms ${spring}, top 320ms ${spring};
        }
        .voice-captions-panel {
          --voice-cap-w: clamp(260px, 24vw, 340px);
          position: fixed;
          left: 16px;
          top: 72px;
          bottom: 196px;
          z-index: 45;
          width: var(--voice-cap-w);
          min-height: 120px;
          animation: voice-captions-in 320ms ${spring} both;
        }
        @media (min-width: 768px) {
          .voice-captions-open .voice-eye-stage { left: calc(clamp(260px, 24vw, 340px) + 32px); }
          /* With the Activity card open on the right too, the eye keeps to the space between the two. */
          .voice-captions-open.voice-activity-open .voice-eye-stage { right: 312px; }
          .voice-captions-open .voice-visual { left: calc(clamp(260px, 24vw, 340px) + 32px); }
        }
        @media (max-width: 767px) {
          .voice-captions-panel {
            left: 12px;
            right: 12px;
            top: 68px;
            bottom: auto;
            width: auto;
            height: min(30vh, 220px);
            min-height: 0;
          }
          .voice-captions-open .voice-eye-stage { top: calc(min(30vh, 220px) + 76px); }
          .voice-captions-open .voice-visual { top: calc(min(30vh, 220px) + 76px); }
        }
        @media (prefers-reduced-motion: reduce) {
          .voice-eye-stage,
          .voice-captions-panel {
            transition: none !important;
            animation: none !important;
          }
          .voice-panel-entry,
          .voice-panel,
          .voice-dot-pulse,
          .voice-mic-active::before,
          .voice-mic-processing::after {
            animation: none !important;
          }
        }
      `}</style>

      <div className="voice-eye-stage" data-testid="voice-eye-stage">
      {useProfessionalEye ? withVoiceLevel(voiceLevel => (
        <ProfessionalJasperEye
          audioLevel={voiceLevel}
          active={visualVoiceActive || micActive || isWakeListening || voiceDemo === 'conversation'}
          isProcessing={isProcessing}
          hasVisual={hasVisual}
          mood={voiceDemo ? undefined : activity}
          wakeSignal={wakePulse}
          glance={transcriptGlance}
          error={activity === 'error'}
          className="absolute inset-0 z-[1] h-full w-full"
          onUnavailable={handleProfessionalEyeUnavailable}
        />
      )) : (
        <>
          <div className="pointer-events-none absolute inset-0 z-[1] flex items-center justify-center">
            <div style={{ width: 'min(84vmin, 720px)', aspectRatio: '1 / 1' }}>
              {withVoiceLevel(voiceLevel => {
                const simpleVoice = simpleVoiceFor(voiceLevel);
                return <RealisticEyeCSS pupil={fallbackPupilFor(simpleVoice)} state={fallbackEyeState} voice={simpleVoice} />;
              })}
            </div>
          </div>
          {professionalEyeUnavailable && (
            <div
              role="status"
              id="orb-graphics-fallback"
              className="jx-material pointer-events-none fixed bottom-44 left-1/2 z-[46] max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-[12px] px-4 py-2 text-center text-[13px] text-[color:var(--jx-label-secondary)] shadow-[var(--jx-shadow-float)]"
            >
              3D graphics unavailable. Using simplified visuals. Exit and reopen Orb to retry.
            </div>
          )}
        </>
      )}
      </div>
      <div className="pointer-events-none absolute inset-0 z-[2] bg-[radial-gradient(ellipse_at_50%_45%,transparent_40%,rgba(0,0,0,0.55)_100%)]" />

      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        aria-hidden="true"
        tabIndex={-1}
        className="pointer-events-none absolute left-0 top-0 h-px w-px opacity-0"
      />

      <header className="pointer-events-none fixed inset-x-0 top-0 z-50 flex items-center justify-between gap-3 px-4 pt-4 sm:px-5">
        <div className="jx-material pointer-events-auto flex h-11 items-center gap-2.5 rounded-full px-4 shadow-[var(--jx-shadow-float)]">
          <span
            aria-hidden="true"
            className={`h-2 w-2 shrink-0 rounded-full ${statusDotPulses ? 'voice-dot-pulse' : ''}`}
            style={{ background: statusDotColor }}
          />
          <span className="text-[15px] font-semibold text-[color:var(--jx-label)]">Jasper</span>
          <span className="hidden text-[13px] text-[color:var(--jx-label-secondary)] sm:inline">{stateLabel}</span>
        </div>
        <div className="voice-header-actions jx-material pointer-events-auto flex h-11 items-center gap-0.5 rounded-full px-1 shadow-[var(--jx-shadow-float)]">
          <button type="button" onClick={toggleSimplifiedOrb} aria-pressed={!useProfessionalEye}
            disabled={professionalEyeUnavailable || forceLegacyOrb}
            aria-describedby={professionalEyeUnavailable ? 'orb-graphics-fallback' : undefined}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[color:var(--jx-label-secondary)] transition-colors hover:bg-[var(--jx-fill)] hover:text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
            aria-label="Simplified visuals" title={professionalEyeUnavailable ? '3D graphics unavailable. Exit and reopen Orb to retry.' : forceLegacyOrb ? 'Developer override forces simplified visuals.' : 'Simplified visuals: reduce graphics effects'}>
            <span aria-hidden="true" className="text-[12px] font-semibold">{useProfessionalEye ? '3D' : '2D'}</span>
          </button>
          <div className="hidden sm:block">
            <IconButton label="Memory neural map" onClick={onOpenMemoryMap}>
              <svg {...iconProps}>
                <circle cx="12" cy="5.5" r="2" />
                <circle cx="5.5" cy="17" r="2" />
                <circle cx="18.5" cy="17" r="2" />
                <path d="M11 7.3 6.6 15.2M13 7.3l4.4 7.9M7.5 17h9" />
              </svg>
            </IconButton>
          </div>
          {onToggleCaptions && (
            <IconButton
              id="voice-captions-toggle"
              label={captionsEnabled ? 'Hide live captions' : 'Show live captions'}
              pressed={captionsEnabled}
              onClick={onToggleCaptions}
            >
              <svg {...iconProps}>
                <rect x="3" y="5" width="18" height="14" rx="3" />
                <path d="M10 10.2a2 2 0 1 0 0 3.6M16.5 10.2a2 2 0 1 0 0 3.6" />
              </svg>
            </IconButton>
          )}
          <button
            type="button"
            onClick={() => openCommandBar()}
            aria-label="Ask Jasper or control your Mac"
            title="Ask Jasper or control your Mac (⌘J)"
            className="mx-0.5 flex h-9 items-center gap-1.5 rounded-full bg-[var(--jx-fill)] px-3 text-[13px] font-medium text-[color:var(--jx-label)] transition hover:bg-[var(--jx-fill-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] active:scale-[0.97]"
          >
            <svg {...iconProps} className="h-4 w-4">
              <circle cx="11" cy="11" r="6.5" />
              <path d="m20 20-4.2-4.2" />
            </svg>
            <span className="hidden sm:inline">Ask</span>
            <kbd className="hidden text-[12px] text-[color:var(--jx-label-tertiary)] md:inline" style={{ fontFamily: 'inherit' }}>⌘J</kbd>
          </button>
          <IconButton label="Alerts" badge={reminderCount} onClick={onOpenAlerts}>
            <svg {...iconProps}>
              <path d="M18 9a6 6 0 0 0-12 0c0 7-2.5 7.5-2.5 7.5h17S18 16 18 9Z" />
              <path d="M9.8 20a2.4 2.4 0 0 0 4.4 0" />
            </svg>
          </IconButton>
          <div className="hidden sm:block">
            <IconButton label="Settings" onClick={onOpenSettings}>
              <svg {...iconProps}>
                <path d="M12 8.4a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 0 0 0-7.2Z" />
                <path d="M18.5 13.4v-2.8l-2-.5a5.9 5.9 0 0 0-.7-1.6l1-1.8-2-2-1.8 1a6.7 6.7 0 0 0-1.7-.7l-.5-2h-2.8l-.5 2a6.7 6.7 0 0 0-1.7.7l-1.8-1-2 2 1 1.8a5.9 5.9 0 0 0-.7 1.6l-2 .5v2.8l2 .5a5.9 5.9 0 0 0 .7 1.6l-1 1.8 2 2 1.8-1a6.7 6.7 0 0 0 1.7.7l.5 2h2.8l.5-2a6.7 6.7 0 0 0 1.7-.7l1.8 1 2-2-1-1.8a5.9 5.9 0 0 0 .7-1.6l2-.5Z" />
              </svg>
            </IconButton>
          </div>
          <span aria-hidden="true" className="mx-1 h-5 w-px bg-[var(--jx-separator)]" />
          <IconButton label="Exit orb mode" onClick={onExit}>
            <svg {...iconProps} strokeWidth={1.8}><path d="M7 7l10 10M17 7 7 17" /></svg>
          </IconButton>
        </div>
      </header>

      <button
        type="button"
        onClick={onExit}
        aria-label="Exit orb mode"
        title="Exit orb mode"
        className="voice-floating-exit jx-material pointer-events-auto fixed right-4 top-4 z-[55] h-11 w-11 items-center justify-center rounded-full text-[color:var(--jx-label-secondary)] shadow-[var(--jx-shadow-float)] transition-colors hover:text-[color:var(--jx-label)]"
      >
        <svg {...iconProps} strokeWidth={1.8}><path d="M7 7l10 10M17 7 7 17" /></svg>
      </button>

      {hasVisual && (
        <section data-testid="voice-visual" className={`voice-visual jx-material absolute z-20 overflow-hidden rounded-[18px] shadow-[var(--jx-shadow-float)] ${
          isCameraInspectionActive
            ? 'bottom-24 left-3 right-3 top-[76px] md:left-8 md:right-8'
            : 'bottom-32 left-4 right-4 top-[76px] md:right-[312px]'
        }`}>
          <button
            type="button"
            onClick={onDismissVisual}
            aria-label="Close display overlay"
            title="Close display overlay"
            className="pointer-events-auto absolute right-3 top-1.5 z-[60] flex h-9 w-9 items-center justify-center rounded-full bg-[var(--jx-fill)] text-[color:var(--jx-label-secondary)] backdrop-blur-xl transition-colors hover:bg-[var(--jx-fill-strong)] hover:text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]"
          >
            <svg {...iconProps} strokeWidth={1.8}>
              <path d="M7 7l10 10M17 7 7 17" />
            </svg>
          </button>
          {children}
        </section>
      )}

      {!isCameraInspectionActive && <aside
        className={`voice-panel jx-material pointer-events-auto fixed right-4 top-[72px] z-[45] hidden max-h-[calc(100vh-220px)] flex-col overflow-hidden rounded-[18px] shadow-[var(--jx-shadow-float)] md:flex ${
          panelCollapsed ? 'w-auto' : 'w-[280px]'
        }`}
      >
        <div className="flex items-center justify-between gap-1 py-1.5 pl-4 pr-1.5">
          {panelCollapsed ? (
            <button
              type="button"
              onClick={() => setPanelCollapsed(false)}
              aria-label={`Expand activity panel (${activityItemCount} items)`}
              aria-expanded={false}
              title="Expand activity panel"
              className="flex items-center gap-2 rounded-full text-[13px] font-semibold text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]"
            >
              Activity
              <span className="jx-chip">{activityItemCount}</span>
            </button>
          ) : (
            <h2 className="text-[13px] font-semibold text-[color:var(--jx-label)]">Activity</h2>
          )}
          <button
            type="button"
            onClick={() => setPanelCollapsed(value => !value)}
            aria-label={panelCollapsed ? 'Expand activity panel' : 'Collapse activity panel'}
            aria-expanded={!panelCollapsed}
            title={panelCollapsed ? 'Expand activity panel' : 'Collapse activity panel'}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--jx-label-secondary)] transition-colors hover:bg-[var(--jx-fill)] hover:text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]"
          >
            <svg {...iconProps} className={`h-4 w-4 transition-transform duration-200 ${panelCollapsed ? '' : 'rotate-180'}`}>
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        </div>
        {!panelCollapsed && (
          <div className="min-h-0 overflow-y-auto overflow-x-hidden border-t-[0.5px] border-[color:var(--jx-separator)]">
            <ActivityRow title="Voice" lines={[voiceProviderLabel, selectedVoiceLabel]} />
            <ActivityRow title="Personality" lines={[selectedVoiceProfileLabel, selectedVoiceProfileAccent]} />
            <ActivityRow title="Status" count={sessionSignalCount} lines={stateLabel === sessionSignalDetail ? [stateLabel] : [stateLabel, sessionSignalDetail]} />
            <ActivityRow title="Replies" count={callAssistActive ? 1 : 0} lines={[callAssistActive ? 'Call assist is live' : 'No reply drafts right now']} />
            <ActivityRow title="Tasks" count={openTaskCount} lines={[`${openTaskCount} open ${openTaskCount === 1 ? 'task' : 'tasks'}`, `${calendarCount} upcoming ${calendarCount === 1 ? 'event' : 'events'}`]} />
            <ActivityRow title="Reminders" count={reminderCount} lines={[`${reminderCount} ${reminderCount === 1 ? 'reminder' : 'reminders'} queued`, isWakeListening ? 'Listening for “Hey Jasper”' : 'Hands-free is off']} />
            <ActivityRow title="Drafts" count={meetingStatus === 'recording' ? 1 : 0} lines={[`Meeting recorder ${meetingStatus}`, isInputMuted ? 'Microphone muted' : 'Microphone on']} />
          </div>
        )}
      </aside>}

      {/* Transcript: an accessible, visual record of the spoken conversation for
          deaf and hard-of-hearing users and anyone in a quiet space. Off by
          default; when on it docks left and the eye and viewport move over. */}
      {showTranscript && (
        <aside
          id="voice-captions-panel"
          data-voice-captions-panel
          data-testid="voice-captions-panel"
          aria-label="Live transcript"
          className="voice-captions-panel jx-material pointer-events-auto flex flex-col overflow-hidden rounded-[18px] shadow-[var(--jx-shadow-float)]"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 py-1.5 pl-4 pr-1.5">
            <h2 className="text-[13px] font-semibold text-[color:var(--jx-label)]">Transcript</h2>
            <button
              type="button"
              onClick={closeTranscript}
              aria-label="Close transcript panel"
              title="Close transcript panel"
              className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--jx-label-secondary)] transition-colors hover:bg-[var(--jx-fill)] hover:text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]"
            >
              <svg {...iconProps} strokeWidth={1.8}><path d="M7 7l10 10M17 7 7 17" /></svg>
            </button>
          </div>
          <div
            role="log"
            aria-live="polite"
            aria-relevant="additions text"
            aria-label="Conversation transcript"
            tabIndex={0}
            className="min-h-0 flex-1 space-y-2 overflow-y-auto overflow-x-hidden border-t-[0.5px] border-[color:var(--jx-separator)] px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[color:var(--jx-accent)]"
          >
            {captions.length === 0 ? (
              <p className="text-[13px] leading-snug text-[color:var(--jx-label-secondary)]">
                Words appear here while you talk with Jasper.
              </p>
            ) : (
              captions.slice(-8).map(line => (
                <p key={line.id} className="text-[14px] leading-snug text-[color:var(--jx-label)]">
                  <span className={`mr-2 text-[12px] font-semibold ${line.role === 'assistant' ? 'text-[color:var(--jx-accent)]' : 'text-[color:var(--jx-label-secondary)]'}`}>
                    {line.role === 'assistant' ? 'Jasper' : 'You'}
                  </span>
                  {line.text}
                </p>
              ))
            )}
          </div>
        </aside>
      )}

      {/* The header controls are hidden on very narrow screens, so offer the
          same toggle here. */}
      {onToggleCaptions && !showTranscript && (
        <button
          id="voice-captions-pill"
          type="button"
          onClick={onToggleCaptions}
          aria-pressed={false}
          aria-label="Show transcript panel"
          className="jx-material pointer-events-auto fixed left-3 top-[68px] z-[46] hidden h-9 items-center gap-2 rounded-full px-3.5 text-[13px] font-medium text-[color:var(--jx-label)] shadow-[var(--jx-shadow-float)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-[520px]:inline-flex"
        >
          Transcript
        </button>
      )}

      {streamPanel}

      <div className="pointer-events-none fixed inset-x-0 bottom-7 z-50 flex flex-col items-center px-4">
        <button
          type="button"
          onClick={handleMicClick}
          aria-pressed={micActive}
          aria-label={micActive ? 'Stop Jasper voice' : 'Start Jasper voice'}
          title={micActive ? 'Stop Jasper voice' : 'Start Jasper voice'}
          className={`pointer-events-auto relative isolate flex h-16 w-16 items-center justify-center rounded-full transition-[transform,background-color,box-shadow] duration-300 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[color:var(--jx-accent-soft)] active:scale-95 ${
            isProcessing
              ? 'voice-mic-processing bg-[var(--jx-surface-raised)] text-[color:var(--jx-label)] shadow-[var(--jx-shadow-float)]'
              : micActive
                ? 'voice-mic-active bg-[var(--jx-accent)] text-white shadow-[0_12px_36px_rgba(10,132,255,0.45)]'
                : 'jx-material text-[color:var(--jx-label)] shadow-[var(--jx-shadow-float)] hover:scale-[1.04]'
          }`}
          style={{ transitionTimingFunction: spring }}
        >
          {micActive ? <StopIcon /> : <MicIcon />}
        </button>
        <p className="mt-3 max-w-full text-center text-[13px] text-[color:var(--jx-label-secondary)]">
          {hintText}
        </p>
        <div className="pointer-events-auto mt-3 flex max-w-[calc(100vw-24px)] flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={onToggleWake}
            aria-pressed={isWakeListening}
            aria-label={isWakeListening ? 'Hands-free: ON' : 'Hands-free: OFF'}
            title={isWakeListening ? 'Hands-free is on: say “Hey Jasper” anytime' : 'Turn on hands-free to use “Hey Jasper”'}
            disabled={connectionState !== ConnectionState.DISCONNECTED}
            className="voice-side-chip jx-material inline-flex h-8 items-center gap-2 rounded-full pl-3 pr-1.5 text-[13px] font-medium text-[color:var(--jx-label)] transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            Hands-free
            <span
              aria-hidden="true"
              className="relative inline-block h-5 w-8 rounded-full transition-colors duration-200"
              style={{ background: isWakeListening ? 'var(--jx-green)' : 'var(--jx-fill-strong)' }}
            >
              <span
                className="absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.3)] transition-transform duration-200"
                style={{ transform: isWakeListening ? 'translateX(12px)' : 'translateX(0)', transitionTimingFunction: spring }}
              />
            </span>
          </button>
          <button
            type="button"
            onClick={onToggleInputMute}
            aria-pressed={isInputMuted}
            className={`voice-side-chip inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] ${
              isInputMuted
                ? 'text-[color:var(--jx-orange)]'
                : 'jx-material text-[color:var(--jx-label-secondary)] hover:text-[color:var(--jx-label)]'
            }`}
            style={isInputMuted ? { background: 'color-mix(in srgb, var(--jx-orange) 18%, transparent)' } : undefined}
          >
            {isInputMuted ? 'Muted' : 'Mute'}
          </button>
        </div>
      </div>
    </main>
  );
};
