import { MutableRefObject, useCallback, useEffect, useRef, useState } from 'react';
// @google/genai is dynamically imported where used to keep it out of the main bundle.
import { GEMINI_TEXT_MODEL, IS_OPENAI_CONTEST_BUILD, JASPER_TIMEZONE, OPENAI_REALTIME_MODEL, OPENAI_REALTIME_VOICE } from '../constants';
import { LazyOpenAIRealtimeService } from '../services/lazyOpenAIRealtimeService';
import type { JarvisDisconnectInfo } from '../services/liveVoiceTypes';
import { MeetingActionItem, MeetingRecorderStatus, VisualData } from '../types';
import { filterTranscriptLines } from '../utils/transcriptFilters';

type LogFunction = (msg: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;
type LocalAgentAction = (action: string, args?: any, timeoutMs?: number) => Promise<any>;

interface MeetingRecorderOptions {
  addLog: LogFunction;
  executeLocalAgentAction: LocalAgentAction;
  refreshTasks: (silent?: boolean) => Promise<void>;
  setVisualData: (data: VisualData) => void;
  isWakeListening: () => boolean;
  stopWakeListener: () => void;
  isActiveSessionConnected: () => boolean;
  disconnectActiveSession: () => Promise<void>;
  startWakeListener: () => void;
  serviceRef: MutableRefObject<any>;
}

const blobToBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onloadend = () => resolve(String(reader.result || ''));
  reader.onerror = reject;
  reader.readAsDataURL(blob);
});

const defaultMeetingTitle = () => `Meeting ${new Date().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short', timeZone: JASPER_TIMEZONE })}`;

const shouldStopMeetingFromTranscript = (text: string) => {
  const normalized = text.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const hasWake = ['hey jasper', 'ok jasper', 'jasper'].some(phrase => normalized.includes(phrase));
  const hasStop = [
    'stop recording',
    'end recording',
    'finish recording',
    'save recording',
    'stop the recording',
    'end the recording',
    'save the recording',
  ].some(phrase => normalized.includes(phrase));
  return hasWake && hasStop;
};

const summarizeRealtimeDisconnect = (info?: JarvisDisconnectInfo) => {
  if (!info) return 'no disconnect info';
  return [
    `reason=${info.reason}`,
    `unexpected=${info.unexpected}`,
    `recoverable=${info.recoverable ?? false}`,
    info.sessionMode ? `mode=${info.sessionMode}` : '',
    info.message ? `message=${String(info.message).slice(0, 120)}` : '',
  ].filter(Boolean).join(' ');
};

export function useMeetingRecorder({
  addLog,
  executeLocalAgentAction,
  refreshTasks,
  setVisualData,
  isWakeListening,
  stopWakeListener,
  isActiveSessionConnected,
  disconnectActiveSession,
  startWakeListener,
  serviceRef,
}: MeetingRecorderOptions) {
  const [isRecording, setIsRecording] = useState(false);
  const [status, setStatus] = useState<MeetingRecorderStatus>('idle');
  const [title, setTitle] = useState('');
  const [transcript, setTranscript] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [lastSummary, setLastSummary] = useState('');
  const [lastActionItems, setLastActionItems] = useState<MeetingActionItem[]>([]);

  const isRecordingRef = useRef(false);
  const statusRef = useRef<MeetingRecorderStatus>('idle');
  const transcriptRef = useRef('');
  const titleRef = useRef('');
  const startedAtRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recognitionRef = useRef<any>(null);
  const realtimeTranscriptServiceRef = useRef<LazyOpenAIRealtimeService | null>(null);
  const recognitionStopExpectedRef = useRef(false);
  const stopRequestedRef = useRef(false);
  const silentModeRef = useRef(false);

  const setRecorderStatus = useCallback((next: MeetingRecorderStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const setRecorderTitle = useCallback((next: string) => {
    titleRef.current = next;
    setTitle(next);
  }, []);

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        recognitionRef.current.onend = null;
        recognitionRef.current.abort();
      }
      realtimeTranscriptServiceRef.current?.disconnect('meeting recorder cleanup').catch(() => undefined);
      streamRef.current?.getTracks().forEach(track => track.stop());
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, []);

  const startTimer = useCallback(() => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    startedAtRef.current = Date.now();
    setElapsedSeconds(0);
    timerRef.current = window.setInterval(() => {
      if (!startedAtRef.current) return;
      setElapsedSeconds(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 1000);
  }, []);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const appendTranscript = useCallback((lines: string[]) => {
    if (!lines.length) return;

    const existingLines = transcriptRef.current
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);
    const newLines = filterTranscriptLines(lines)
      .filter(line => line.length >= 3)
      .filter(line => existingLines[existingLines.length - 1] !== line);
    if (!newLines.length) return;

    const nextText = `${transcriptRef.current}${transcriptRef.current ? '\n' : ''}${newLines.join('\n')}`;
    transcriptRef.current = nextText;
    setTranscript(nextText);
  }, []);

  const restartRecognition = useCallback(() => {
    const recognition = recognitionRef.current;
    if (!recognition) return false;

    try {
      recognition.start();
      return true;
    } catch {
      return false;
    }
  }, []);

  const stopRealtimeTranscription = useCallback(async (reason: string) => {
    const service = realtimeTranscriptServiceRef.current;
    realtimeTranscriptServiceRef.current = null;
    if (service) {
      await service.disconnect(reason).catch(error => {
        addLog(`Meeting Transcript: Realtime stop failed (${error?.message || error}).`, 'SYSTEM');
      });
    }
  }, [addLog]);

  const startRealtimeTranscription = useCallback(async (
    stream: MediaStream,
    label: string,
    onTranscript: (text: string) => void,
  ) => {
    await stopRealtimeTranscription(`${label} replacing previous transcription session`);

    const service = new LazyOpenAIRealtimeService();
    realtimeTranscriptServiceRef.current = service;

    try {
      await service.connect(
        '',
        OPENAI_REALTIME_VOICE,
        null,
        addLog,
        async () => 'Transcription-only session; tool calls are disabled.',
        info => {
          addLog(`Meeting Transcript: Realtime disconnected (${summarizeRealtimeDisconnect(info)}).`, 'SYSTEM');
        },
        undefined,
        (role, text) => {
          if (role === 'user') onTranscript(text);
        },
        undefined,
        {
          transcriptionOnly: true,
          transcriptionLabel: label,
          mediaStream: stream,
        },
      );
      addLog(`Meeting Transcript: OpenAI Realtime (${OPENAI_REALTIME_MODEL}).`, 'SYSTEM');
      return true;
    } catch (error: any) {
      realtimeTranscriptServiceRef.current = null;
      await service.disconnect(`${label} failed`).catch(() => undefined);
      addLog(`Meeting Transcript: OpenAI Realtime unavailable (${error?.message || error}); falling back to browser speech recognition.`, 'SYSTEM');
      return false;
    }
  }, [addLog, stopRealtimeTranscription]);

  const summarizeMeeting = useCallback(async (rawTranscript: string) => {
    if (!rawTranscript.trim()) {
      return { transcript: rawTranscript, summary: 'No transcript captured.', actionItems: [] };
    }

    const hasMeetingRoute = async () => {
      const status = await executeLocalAgentAction('model_routes_status', {});
      const component = Array.isArray(status?.components)
        ? status.components.find((entry: { id?: string } | null) => entry?.id === 'meetings')
        : null;
      if (component?.route === null) return false;
      if (typeof component?.route?.provider === 'string' && component.route.provider) return true;
      throw new Error('Could not confirm the Meeting notes route. Keeping the original transcript.');
    };
    const routed = await hasMeetingRoute();
    let apiKey = process.env.API_KEY || '';
    if (routed || IS_OPENAI_CONTEST_BUILD || !apiKey) {
      try {
        const result = await executeLocalAgentAction('openai_meeting_summary', {
          transcript: rawTranscript,
          ...(routed ? { routeOnly: true } : {}),
        });
        if (!result?.summary) throw new Error('The Meeting notes model returned no summary.');
        return {
          transcript: result.transcript || rawTranscript,
          summary: result.summary,
          actionItems: Array.isArray(result.actionItems) ? result.actionItems : [],
        };
      } catch (error) {
        // stop() saves the raw transcript when the selected provider fails.
        const uncertainDelivery = error instanceof Error && ('timeoutMs' in error || 'localAgentReachable' in error);
        if (routed || IS_OPENAI_CONTEST_BUILD || uncertainDelivery || await hasMeetingRoute()) throw error;
        addLog('Meeting Summary: the default OpenAI summary was unavailable. Trying the saved Gemini key.', 'SYSTEM');
      }
      try {
        const config = await executeLocalAgentAction('get_provider_client_config', { provider: 'gemini' });
        apiKey = String(config?.apiKey || '').trim();
      } catch {
        apiKey = '';
      }
    }
    if (!apiKey) {
      addLog('Meeting Summary: no AI model is set up for meeting notes. Pick one in Settings > AI Models.', 'SYSTEM');
      return { transcript: rawTranscript, summary: 'Meeting transcript saved without AI summary.', actionItems: [] };
    }

    const { GoogleGenAI } = await import('@google/genai');
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model: GEMINI_TEXT_MODEL,
      contents: `Clean this meeting transcript, summarize it, and extract action items. Return exactly this format:
CLEAN_TRANSCRIPT:
<same meeting transcript with punctuation, obvious speech-recognition cleanup, and stop-recorder command phrases removed. Preserve meaning. Do not invent content.>

SUMMARY:
<concise summary>

ACTION_ITEMS_JSON:
[{"title":"...", "priority":3, "dueDate":"", "notes":"..."}]

Transcript:
${rawTranscript}`,
    });

    const text = response.text || '';
    const cleanedTranscript = text.match(/CLEAN_TRANSCRIPT:\s*([\s\S]*?)SUMMARY:/)?.[1]?.trim() || rawTranscript;
    const summary = text.match(/SUMMARY:\s*([\s\S]*?)ACTION_ITEMS_JSON:/)?.[1]?.trim() || text.trim();
    const actionJson = text.match(/ACTION_ITEMS_JSON:\s*([\s\S]*)/)?.[1]?.trim() || '[]';
    let actionItems: any[] = [];
    try {
      actionItems = JSON.parse(actionJson.replace(/```json|```/g, '').trim());
      if (!Array.isArray(actionItems)) actionItems = [];
    } catch {
      actionItems = [];
    }

    return { transcript: cleanedTranscript, summary, actionItems };
  }, [addLog, executeLocalAgentAction]);

  const stop = useCallback(async () => {
    if (!recorderRef.current) return;

    const wasSilentMode = silentModeRef.current;
    const recorder = recorderRef.current;
    // A recorder whose tracks already ended (mic unplugged/revoked) is
    // 'inactive' and will never fire onstop — do not wait on it.
    const stopped = recorder.state === 'inactive'
      ? Promise.resolve()
      : new Promise<void>(resolve => {
          recorder.onstop = () => resolve();
        });

    recognitionStopExpectedRef.current = true;
    if (recorder.state !== 'inactive') recorder.stop();
    recognitionRef.current?.stop();
    await stopRealtimeTranscription('meeting recorder stopped');
    streamRef.current?.getTracks().forEach(track => track.stop());
    isRecordingRef.current = false;
    setIsRecording(false);
    setRecorderStatus('processing');
    stopTimer();
    addLog('Meeting Recorder: PROCESSING', 'SYSTEM');
    await stopped;

    try {
      const audioBlob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
      const audioBase64 = await blobToBase64(audioBlob);
      const rawTranscript = transcriptRef.current.trim();
      let cleanedTranscript = rawTranscript;
      let summary = rawTranscript ? 'Meeting transcript saved. AI summary was unavailable.' : 'Meeting audio saved. No transcript was captured.';
      let actionItems: MeetingActionItem[] = [];

      try {
        const result = await summarizeMeeting(rawTranscript);
        cleanedTranscript = result.transcript || rawTranscript;
        summary = result.summary;
        actionItems = result.actionItems;
      } catch (summaryError: any) {
        addLog(`Meeting Summary Failed: ${summaryError.message}`, 'SYSTEM');
      }

      const meetingTitle = titleRef.current.trim() || defaultMeetingTitle();

      await executeLocalAgentAction('save_meeting', {
        title: meetingTitle,
        transcript: cleanedTranscript,
        rawTranscript,
        summary,
        actionItems,
        audioBase64,
        audioMimeType: audioBlob.type,
        source: 'meeting-recorder',
      });

      setLastSummary(summary);
      setLastActionItems(actionItems);
      setVisualData({
        type: 'info',
        info: {
          title: 'Meeting Saved',
          description: `${summary}\n\nAction items: ${actionItems.length}`,
        },
      });
      addLog(`Meeting Recorder: SAVED (${actionItems.length} action items)`, 'SYSTEM');
      await refreshTasks(true);
    } catch (e: any) {
      addLog(`Meeting Save Failed: ${e.message}`, 'SYSTEM');
    } finally {
      serviceRef.current?.setOutputMuted(false);
      setRecorderStatus('idle');
      recognitionStopExpectedRef.current = false;
      stopRequestedRef.current = false;
      silentModeRef.current = false;
      recorderRef.current = null;
      streamRef.current = null;
      recognitionRef.current = null;
      chunksRef.current = [];

      if (wasSilentMode) {
        await disconnectActiveSession().catch(() => undefined);
        window.setTimeout(() => startWakeListener(), 500);
      }
    }
  }, [
    addLog,
    disconnectActiveSession,
    executeLocalAgentAction,
    refreshTasks,
    serviceRef,
    setRecorderStatus,
    setVisualData,
    startWakeListener,
    stopTimer,
    stopRealtimeTranscription,
    summarizeMeeting,
  ]);

  const requestStopFromTranscript = useCallback(() => {
    if (stopRequestedRef.current || !isRecordingRef.current) return;
    stopRequestedRef.current = true;
    addLog('Meeting Recorder: STOP PHRASE DETECTED', 'SYSTEM');
    void stop();
  }, [addLog, stop]);

  const start = useCallback(async (titleOverride?: string, options: { silentMode?: boolean } = {}) => {
    try {
      if (isWakeListening()) stopWakeListener();

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      transcriptRef.current = '';
      recognitionStopExpectedRef.current = false;
      stopRequestedRef.current = false;
      silentModeRef.current = Boolean(options.silentMode);
      const nextTitle = String(titleOverride || titleRef.current || defaultMeetingTitle()).trim();
      setRecorderTitle(nextTitle);
      setTranscript('');
      setLastSummary('');
      setLastActionItems([]);

      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;
      recorder.ondataavailable = event => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.start(1000);

      const useActiveSessionTranscript = Boolean(options.silentMode && isActiveSessionConnected());
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (useActiveSessionTranscript) {
        addLog(IS_OPENAI_CONTEST_BUILD ? `Meeting Transcript: active OpenAI Realtime (${OPENAI_REALTIME_MODEL}).` : 'Meeting Transcript: active Gemini Live.', 'SYSTEM');
      } else {
        const usingRealtimeTranscription = await startRealtimeTranscription(stream, 'meeting-recorder', text => {
          if (statusRef.current !== 'recording' || !isRecordingRef.current) return;
          if (shouldStopMeetingFromTranscript(text)) {
            requestStopFromTranscript();
            return;
          }
          appendTranscript([text]);
        });

        if (!usingRealtimeTranscription && SpeechRecognition) {
          const recognition = new SpeechRecognition();
          recognitionRef.current = recognition;
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.lang = 'en-US';
          recognition.maxAlternatives = 1;
          recognition.onresult = (event: any) => {
            const lines: string[] = [];
            const stopCheckLines: string[] = [];
            for (let i = event.resultIndex; i < event.results.length; i++) {
              const line = event.results[i][0]?.transcript || '';
              if (line) stopCheckLines.push(line);
              if (event.results[i].isFinal && !shouldStopMeetingFromTranscript(line)) lines.push(line);
            }
            if (shouldStopMeetingFromTranscript(stopCheckLines.join(' '))) {
              requestStopFromTranscript();
              return;
            }
            if (lines.length) appendTranscript(lines);
          };
          recognition.onerror = (event: any) => addLog(`Meeting Transcript Error: ${event.error || 'unknown'}`, 'SYSTEM');
          recognition.onend = () => {
            if (
              isRecordingRef.current &&
              statusRef.current === 'recording' &&
              !recognitionStopExpectedRef.current &&
              !stopRequestedRef.current
            ) {
              window.setTimeout(() => restartRecognition(), 250);
            }
          };
          recognition.start();
        } else if (!usingRealtimeTranscription) {
          addLog('Meeting Transcript: browser speech recognition unavailable.', 'SYSTEM');
        }
      }

      isRecordingRef.current = true;
      setIsRecording(true);
      setRecorderStatus('recording');
      startTimer();
      addLog(options.silentMode ? 'Meeting Recorder: SILENT RECORDING' : 'Meeting Recorder: RECORDING', 'SYSTEM');
    } catch (e: any) {
      // Release anything acquired before the failure so the mic indicator
      // does not stay on with no way to stop it.
      streamRef.current?.getTracks().forEach(track => track.stop());
      streamRef.current = null;
      recorderRef.current = null;
      recognitionRef.current = null;
      if (options.silentMode) serviceRef.current?.setOutputMuted(false);
      silentModeRef.current = false;
      setRecorderStatus('idle');
      addLog(`Meeting Recorder Failed: ${e.message}`, 'SYSTEM');
    }
  }, [
    addLog,
    appendTranscript,
    isActiveSessionConnected,
    isWakeListening,
    requestStopFromTranscript,
    restartRecognition,
    serviceRef,
    setRecorderStatus,
    setRecorderTitle,
    startTimer,
    startRealtimeTranscription,
    stopWakeListener,
  ]);

  const pause = useCallback(() => {
    if (!recorderRef.current || statusRef.current !== 'recording') {
      return 'Meeting recorder is not recording.';
    }

    if (recorderRef.current.state === 'recording') recorderRef.current.pause();
    recognitionStopExpectedRef.current = true;
    recognitionRef.current?.stop();
    realtimeTranscriptServiceRef.current?.setInputMuted(true);
    setRecorderStatus('paused');
    addLog('Meeting Recorder: PAUSED', 'SYSTEM');
    return 'Meeting recorder paused.';
  }, [addLog, setRecorderStatus]);

  const resume = useCallback(() => {
    if (!recorderRef.current || statusRef.current !== 'paused') {
      return 'Meeting recorder is not paused.';
    }

    if (recorderRef.current.state === 'paused') recorderRef.current.resume();
    recognitionStopExpectedRef.current = false;
    realtimeTranscriptServiceRef.current?.setInputMuted(false);
    restartRecognition();
    setRecorderStatus('recording');
    addLog('Meeting Recorder: RESUMED', 'SYSTEM');
    return 'Meeting recorder resumed.';
  }, [addLog, restartRecognition, setRecorderStatus]);

  const toggle = useCallback(() => {
    if (isRecordingRef.current) void stop();
    else void start();
  }, [start, stop]);

  const executeCommand = useCallback(async (args: any = {}) => {
    const action = String(args?.action || 'toggle').toLowerCase();
    addLog(`Meeting_Recorder: ${action}`, 'SYSTEM');

    if (action === 'status') return `Meeting recorder status: ${statusRef.current}.`;
    if (action === 'start') {
      if (isRecordingRef.current) return 'Meeting recorder is already recording.';
      serviceRef.current?.setOutputMuted(true);
      await start(args?.title, { silentMode: true });
      return 'Recording started. Do not speak again until the recording has stopped.';
    }
    if (action === 'pause') return pause();
    if (action === 'resume') return resume();
    if (action === 'stop') {
      if (!isRecordingRef.current) return 'Meeting recorder is not recording.';
      await stop();
      await refreshTasks(true);
      return 'Meeting recorder stopped and saved.';
    }

    if (isRecordingRef.current) {
      await stop();
      await refreshTasks(true);
      return 'Meeting recorder stopped and saved.';
    }

    serviceRef.current?.setOutputMuted(true);
    await start(args?.title, { silentMode: true });
    return 'Recording started. Do not speak again until the recording has stopped.';
  }, [addLog, pause, refreshTasks, resume, serviceRef, start, stop]);

  const handleConversationMessage = useCallback((role: 'user' | 'assistant', content: string) => {
    if (!silentModeRef.current || !(isRecordingRef.current || statusRef.current === 'processing')) return false;
    if (role === 'user') {
      if (shouldStopMeetingFromTranscript(content)) {
        requestStopFromTranscript();
        return true;
      }
      if (!shouldStopMeetingFromTranscript(content)) appendTranscript([content]);
    }
    return true;
  }, [appendTranscript, requestStopFromTranscript]);

  return {
    elapsedSeconds,
    executeCommand,
    handleConversationMessage,
    isRecording,
    isRecordingRef,
    lastActionItems,
    lastSummary,
    pause,
    resume,
    setTitle: setRecorderTitle,
    start,
    status,
    statusRef,
    stop,
    title,
    toggle,
    transcript,
  };
}
