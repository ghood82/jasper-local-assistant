import { useCallback, useRef } from 'react';
import {
  hasDeliverableMorningBriefing,
  localDateKey,
  shouldSkipMorningWakeRoutine,
} from '../utils/morningBriefing.js';

type LogSource = 'SYSTEM' | 'JARVIS' | 'USER';
type LogFunction = (msg: string, source: LogSource) => void;
type LocalAgentAction = (action: string, args?: any, timeoutMs?: number) => Promise<any>;
const MORNING_CHOICE_WAIT_MS = 45000;

interface MorningBriefingOptions {
  addLog: LogFunction;
  executeLocalAgentAction: LocalAgentAction;
  speakScripted: (text: string) => boolean;
  speakScriptedAndWait: (text: string, timeoutMs?: number, holdSessionUntilTimeout?: boolean) => Promise<boolean>;
  setVisualData: (data: any) => void;
  startIntroAudio: (onGreetingStart: () => void) => Promise<void>;
  stopIntroAudio: () => void;
  getGreetingText: () => string | Promise<string>;
  isConnected: () => boolean;
  timezone: string;
  agentTimeoutMs: number;
  maxPolls: number;
  pollMs: number;
  /** Adapts Jasper's own canned lines to the active voice profile. Never applied to briefing content. */
  localizeLine?: (text: string) => string;
}

const delay = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

const sanitizeMorningBriefingText = (text: string) =>
  String(text || '')
    .trim()
    .replace(/^(good\s+(?:morning|afternoon|evening)(?:,\s*(?:sir|chief))?\.?\s*)/i, '')
    .trim();

const formatMorningBriefingForSpeech = (text: string, localizeLine: (line: string) => string) => {
  const sanitized = sanitizeMorningBriefingText(text);
  const followUp = localizeLine('Want me to dive deeper into any of those, Sir?');
  return sanitized.endsWith('?') ? sanitized : `${sanitized} ${followUp}`;
};

const briefingSpeechTimeoutMs = (text: string) => {
  const words = String(text || '').split(/\s+/).filter(Boolean).length;
  return Math.min(90000, Math.max(30000, words * 700));
};

const morningBriefingStoriesForTool = (briefing: any) => (
  Array.isArray(briefing?.stories)
    ? briefing.stories.slice(0, 5).map((story: any) => ({
      title: story?.title || 'AI news',
      summary: story?.summary || '',
      whyItMatters: story?.whyItMatters || '',
    }))
    : []
);

const morningBriefingToolResult = (briefing: any, spokenText: string, delivered: boolean, message: string, ok = true) => ({
  ok,
  tool: 'morningBriefing',
  status: briefing?.status || (ok ? 'ready' : 'failed'),
  delivered,
  spokenByClient: delivered,
  message,
  briefingText: spokenText,
  stories: morningBriefingStoriesForTool(briefing),
  modelInstruction: delivered
    ? 'The JASPER client already read this briefing aloud. Do not claim the briefing content is missing and do not ask the user to paste it.'
    : 'The JASPER client could not read this aloud. Use briefingText to answer the user directly.',
});

export function useMorningBriefing({
  addLog,
  executeLocalAgentAction,
  speakScripted,
  speakScriptedAndWait,
  setVisualData,
  startIntroAudio,
  stopIntroAudio,
  getGreetingText,
  isConnected,
  timezone,
  agentTimeoutMs,
  maxPolls,
  pollMs,
  localizeLine = (text: string) => text,
}: MorningBriefingOptions) {
  const runningRef = useRef(false);
  const acceptedRef = useRef(false);
  const deliveringRef = useRef(false);
  const attemptedDateKeyRef = useRef('');
  const preloadForChoicePromiseRef = useRef<Promise<void> | null>(null);
  const readyDateKeyRef = useRef('');

  const rememberBriefingState = useCallback((briefing: any) => {
    const todayKey = localDateKey(timezone);
    if (hasDeliverableMorningBriefing(briefing) && briefing?.dateKey === todayKey) {
      readyDateKeyRef.current = todayKey;
    } else if (!briefing || briefing?.dateKey === todayKey) {
      readyDateKeyRef.current = '';
    }
    return briefing;
  }, [timezone]);

  const hasReadyBriefingForToday = useCallback(() => (
    readyDateKeyRef.current === localDateKey(timezone)
  ), [timezone]);

  const showStories = useCallback((briefing: any) => {
    setVisualData({
      type: 'list',
      results: (briefing?.stories || []).map((story: any) => ({
        title: story.title || 'AI news',
        snippet: `${story.summary || ''}${story.whyItMatters ? ` Why it matters: ${story.whyItMatters}` : ''}`.trim(),
      })),
    });
  }, [setVisualData]);

  const prepare = useCallback(async () => {
    try {
      const result = await executeLocalAgentAction('prepare_morning_briefing', {}, agentTimeoutMs);
      addLog(`Morning Briefing: ${result.briefing?.status || 'preparing'}.`, 'SYSTEM');
      return rememberBriefingState(result.briefing);
    } catch (e: any) {
      addLog(`Morning Briefing Preload Failed: ${e.message}`, 'SYSTEM');
      return null;
    }
  }, [addLog, agentTimeoutMs, executeLocalAgentAction, rememberBriefingState]);

  const waitForReady = useCallback(async () => {
    for (let attempt = 0; attempt < maxPolls; attempt += 1) {
      const result = await executeLocalAgentAction('get_morning_briefing', {}, agentTimeoutMs);
      const briefing = result.briefing;
      if (briefing?.status === 'ready' || briefing?.status === 'failed') return rememberBriefingState(briefing);
      await delay(pollMs);
    }
    return null;
  }, [agentTimeoutMs, executeLocalAgentAction, maxPolls, pollMs, rememberBriefingState]);

  const deliver = useCallback(async (announceGathering = true) => {
    if (deliveringRef.current) {
      return morningBriefingToolResult(
        null,
        '',
        true,
        'Morning briefing delivery is already in progress. Do not ask for pasted briefing content.',
      );
    }
    deliveringRef.current = true;

    try {
      let result = await executeLocalAgentAction('get_morning_briefing', {}, agentTimeoutMs);
      let briefing = rememberBriefingState(result.briefing);

      if (!briefing || briefing.status === 'preparing') {
        if (announceGathering) {
          const gatheringText = localizeLine("I'm gathering your AI news, Sir. Naturally, the machines have been busy making themselves everyone's problem.");
          await speakScriptedAndWait(gatheringText, briefingSpeechTimeoutMs(gatheringText));
        }
        briefing = await waitForReady();
      }

      if (hasDeliverableMorningBriefing(briefing)) {
        const briefingText = formatMorningBriefingForSpeech(briefing.briefingText, localizeLine);
        showStories(briefing);
        const delivered = await speakScriptedAndWait(briefingText, briefingSpeechTimeoutMs(briefingText), true);
        return morningBriefingToolResult(
          briefing,
          briefingText,
          delivered,
          delivered
            ? 'Morning briefing was read aloud by the JASPER client.'
            : 'Morning briefing content is ready, but the JASPER voice session was not ready to read it.',
        );
      }

      const message = briefing?.error
        ? `I could not finish the AI briefing: ${briefing.error}`
        : 'I could not finish gathering the AI briefing yet. Apparently even the future is running late.';
      const delivered = speakScripted(message);
      return morningBriefingToolResult(briefing, message, delivered, message, false);
    } catch (e: any) {
      addLog(`Morning Briefing Delivery Failed: ${e.message}`, 'SYSTEM');
      const message = localizeLine("I could not retrieve the AI briefing, Sir. A tragic setback for civilization, I'm sure.");
      const delivered = speakScripted(message);
      return morningBriefingToolResult(null, message, delivered, e.message || message, false);
    } finally {
      deliveringRef.current = false;
    }
  }, [addLog, agentTimeoutMs, executeLocalAgentAction, rememberBriefingState, showStories, speakScripted, speakScriptedAndWait, waitForReady]);

  const preloadForChoice = useCallback(async () => {
    if (preloadForChoicePromiseRef.current) return preloadForChoicePromiseRef.current;

    const preloadPromise = (async () => {
      const briefing = await prepare();
      const readyBriefing = briefing?.status === 'ready' || briefing?.status === 'failed'
        ? briefing
        : await waitForReady();

      if (readyBriefing?.status === 'ready') {
        addLog('Morning Briefing: headlines ready on request.', 'SYSTEM');
      } else if (readyBriefing?.status === 'failed') {
        addLog(`Morning Briefing: preparation failed: ${readyBriefing.error || 'unknown error'}`, 'SYSTEM');
      }
    })().finally(() => {
      if (preloadForChoicePromiseRef.current === preloadPromise) {
        preloadForChoicePromiseRef.current = null;
      }
    });

    preloadForChoicePromiseRef.current = preloadPromise;
    return preloadPromise;
  }, [addLog, prepare, waitForReady]);

  const executeTool = useCallback(async (args: any = {}) => {
    if (args?.action !== 'status') {
      await prepare();
    }
    let result = await executeLocalAgentAction('get_morning_briefing', {}, agentTimeoutMs);
    let briefing = rememberBriefingState(result.briefing);

    if (!briefing) {
      await prepare();
      result = await executeLocalAgentAction('get_morning_briefing', {}, agentTimeoutMs);
      briefing = rememberBriefingState(result.briefing);
    }

    if (hasDeliverableMorningBriefing(briefing)) {
      runningRef.current = false;
      acceptedRef.current = true;
      return deliver(false);
    }

    if (briefing?.status === 'failed') {
      runningRef.current = false;
      const message = `I could not finish the AI briefing: ${briefing.error || 'unknown error'}`;
      return morningBriefingToolResult(briefing, message, false, message, false);
    }

    if (args?.action === 'status') {
      return `Morning briefing status: ${briefing?.status || 'idle'}.`;
    }

    if (!deliveringRef.current) {
      acceptedRef.current = true;
      return deliver(true);
    }
    return morningBriefingToolResult(
      briefing,
      '',
      true,
      'Morning briefing delivery is already in progress. Do not ask for pasted briefing content.',
    );
  }, [agentTimeoutMs, deliver, executeLocalAgentAction, prepare, rememberBriefingState]);

  const runWakeRoutine = useCallback(async () => {
    if (runningRef.current) return true;

    try {
      void preloadForChoice();
      const status = await executeLocalAgentAction('get_morning_briefing', {}, agentTimeoutMs);
      rememberBriefingState(status.briefing);
      const todayKey = localDateKey(timezone);
      if (shouldSkipMorningWakeRoutine(status.briefing, attemptedDateKeyRef.current, todayKey)) {
        addLog('Morning Routine: already played today.', 'SYSTEM');
        return false;
      }

      runningRef.current = true;
      acceptedRef.current = false;
      deliveringRef.current = false;
      try {
        const marker = await executeLocalAgentAction('mark_morning_intro_played', { timezone }, agentTimeoutMs);
        if (marker?.shouldPlay === false) {
          attemptedDateKeyRef.current = todayKey;
          runningRef.current = false;
          addLog('Morning Routine: already marked as played today.', 'SYSTEM');
          return false;
        }
        attemptedDateKeyRef.current = todayKey;
      } catch (markError: any) {
        attemptedDateKeyRef.current = todayKey;
        addLog(`Morning Routine: could not reserve daily marker: ${markError.message}`, 'SYSTEM');
      }
      const greetingTextPromise = Promise.resolve()
        .then(() => getGreetingText())
        .catch((error: any) => {
          addLog(`Morning Routine: greeting preload failed: ${error?.message || 'unknown error'}`, 'SYSTEM');
          return localizeLine('Good morning, Sir. I had trouble reading the schedule, which is rude but not fatal. The AI headlines are being prepared anyway. Would you like me to read them?');
        });

      const startGreeting = () => {
        void (async () => {
          addLog('Morning Routine: greeting requested.', 'SYSTEM');
          const greetingText = await greetingTextPromise;
          await speakScriptedAndWait(greetingText, 26000);
          if (isConnected() && runningRef.current) {
            addLog('Morning Routine: greeting complete; awaiting morning choice.', 'SYSTEM');
            window.setTimeout(() => {
              if (runningRef.current && !acceptedRef.current && !deliveringRef.current) {
                runningRef.current = false;
                addLog('Morning Routine: choice window expired.', 'SYSTEM');
              }
            }, MORNING_CHOICE_WAIT_MS);
          }
        })();
      };

      try {
        await startIntroAudio(startGreeting);
      } catch (e: any) {
        stopIntroAudio();
        addLog(`Morning Intro Failed: ${e.message}`, 'SYSTEM');
        startGreeting();
      }
    } catch (e: any) {
      addLog(`Morning Routine Failed: ${e.message}`, 'SYSTEM');
      setVisualData({
        type: 'info',
        info: {
          title: 'Morning Routine Unavailable',
          description: e.message || 'The JASPER Local Agent is required for the once-per-day morning welcome and AI briefing.',
        },
      });
      return false;
    }
    return true;
  }, [
    addLog,
    agentTimeoutMs,
    executeLocalAgentAction,
    getGreetingText,
    rememberBriefingState,
    isConnected,
    preloadForChoice,
    setVisualData,
    speakScriptedAndWait,
    startIntroAudio,
    stopIntroAudio,
    timezone,
  ]);

  const resetState = useCallback(() => {
    runningRef.current = false;
    acceptedRef.current = false;
    deliveringRef.current = false;
  }, []);

  const clearDailyAttempt = useCallback(() => {
    attemptedDateKeyRef.current = '';
  }, []);

  return {
    acceptedRef,
    clearDailyAttempt,
    deliveringRef,
    runningRef,
    deliver,
    executeTool,
    hasReadyBriefingForToday,
    prepare,
    preloadForChoice,
    resetState,
    runWakeRoutine,
  };
}
