import { builtInCapabilityAnswer, capabilityInstructions } from '../knowledge/jasperCapabilities';
import { NativeMacRecognition, nativeSpeechBridge } from './nativeMacRecognition';
import { voiceProfileAllowsTools } from '../constants';
import { ToolName } from '../types';
import { executeLocalAgentAction } from '../utils/computerAgent';
import { publishMicLevel } from '../utils/eyeSignals';
import { friendlyAgentError, matchQuickMacCommand } from '../utils/macControl';
import { documentCommand } from '../utils/userFiles';
import { dashboardCommand } from '../utils/dashboardRouting';
import { userAddressInstruction } from '../utils/personalSettings';
import { syntheticSyllables } from '../utils/syntheticSpeech';
import { AudioSinkError } from './liveVoiceTypes';
import type { JarvisConnectOptions, LiveVoiceService } from './liveVoiceTypes';

const TYPED_FALLBACK = 'Use ⌘J to type, or dictate into the command bar with macOS Dictation.';
const SPEECH_SYSTEM = 'You are Jasper. Give a short spoken answer in plain text.';
const TOOL_INSTRUCTIONS = `For a requested lookup, reply with a single JSON object {"tool":"name","args":{...}}. Available lookups:
readCalendarEvents {} reads upcoming events.
listTodos {"status":"open"|"complete"|"all"} reads tasks.
memoryAction {"action":"search_memories","query":"words"} searches saved memories.
performGoogleSearch {"query":"words"} searches the web.
Do not claim to have performed an action without a tool result.`;

// The live tools also accept mutating operations. Build fresh lookup arguments from the
// narrower voice contract so a model response cannot supply an action or approval flag.
function parseLookup(reply: string) {
  const json = reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  if (!json.startsWith('{')) return null;
  const invalid = () => new Error('Mac Voice could not run that lookup.');
  let directive;
  try { directive = JSON.parse(json); } catch { throw invalid(); }
  const { tool, args } = directive;
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalid();
  const keys = Object.keys(args);
  if (tool === ToolName.READ_CALENDAR && !keys.length) return { tool, args: {} };
  if (tool === ToolName.LIST_TODOS && keys.every(key => key === 'status') &&
      ['open', 'complete', 'all'].includes(args.status ?? 'open')) {
    return { tool, args: { status: args.status ?? 'open' } };
  }
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query || query.length > 500) throw invalid();
  if (tool === ToolName.PERFORM_SEARCH && keys.length === 1) return { tool, args: { query } };
  if (tool === ToolName.MEMORY_ACTION && keys.length === 2 && args.action === 'search_memories') {
    return { tool, args: { action: 'search_memories', query } };
  }
  throw invalid();
}

// These deterministic commands describe reversible Mac controls or read-only status.
// Only an exact user phrase matched by matchQuickMacCommand can invoke them.
const QUICK_COMMANDS = new Set(['volume_up', 'volume_down', 'set_volume', 'mute', 'unmute', 'media',
  'now_playing', 'dark_mode', 'brightness', 'tile_window', 'show_desktop', 'battery_status', 'codex_draft', 'open_settings', 'focus_app']);

type VoiceCallbacks = Parameters<LiveVoiceService['connect']>;
interface VoiceSession {
  onLog: VoiceCallbacks[3];
  onToolCall: VoiceCallbacks[4];
  onAudioLevel?: VoiceCallbacks[6];
  onTranscript?: VoiceCallbacks[7];
  onSpeechComplete?: VoiceCallbacks[8];
}
type SpeechResult = { isFinal: boolean; 0?: { transcript: string } };
interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<SpeechResult> }) => void) | null;
  onerror: ((event: { error?: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}

function recognitionConstructor() {
  if (nativeSpeechBridge()) return NativeMacRecognition;
  const speechWindow = window as Window & {
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  return speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
}

export class LocalCliVoiceService implements LiveVoiceService {
  private connected = false;
  private options: JarvisConnectOptions = {};
  private session?: VoiceSession;
  private inputMuted = false;
  private inputGated = false;
  private outputMuted = false;
  private recognition: Recognition | null = null;
  private startListening?: () => void;
  private cancelStartup?: (error: Error) => void;
  private listenTimer = 0;
  private startupTimer = 0;
  private utterance: SpeechSynthesisUtterance | null = null;
  private speechLevelTimer = 0;
  private history: { role: 'user' | 'assistant'; text: string }[] = [];
  private turnCounter = 0;
  private turnLifetime = new AbortController();

  private beginNextTurn() {
    this.turnLifetime.abort();
    this.turnLifetime = new AbortController();
    return ++this.turnCounter;
  }
  private suppressUntilMs = 0;

  async connect(...callbacks: VoiceCallbacks) {
    this.close();
    const [, , , onLog, onToolCall, onDisconnect, onAudioLevel, onTranscript, onSpeechComplete, options = {}] = callbacks;
    if (options.audioSinkId && options.audioSinkId !== 'default') {
      throw new AudioSinkError('Mac Voice plays through the system default output. Choose the default output or another voice.');
    }
    if (options.mediaStream) throw new Error('Mac Voice requires the default microphone and cannot transcribe a supplied audio stream.');
    if (this.inputMuted) throw new Error(`Unmute the microphone to start Mac Voice. ${TYPED_FALLBACK}`);
    const Constructor = typeof window !== 'undefined' && recognitionConstructor();
    if (!Constructor) throw new Error(`Speech recognition is unavailable in this window. ${TYPED_FALLBACK}`);
    if (!options.wakeOnly && !options.transcriptionOnly && (!window.speechSynthesis || !window.SpeechSynthesisUtterance)) {
      throw new Error(`Spoken replies are unavailable in this window. ${TYPED_FALLBACK}`);
    }
    this.session = { onLog, onToolCall, onAudioLevel, onTranscript, onSpeechComplete };
    this.options = options;
    this.history = [];
    this.suppressUntilMs = 0;
    let shortSessions = 0;
    await new Promise<void>((resolve, reject) => {
      this.cancelStartup = reject;
      const fail = (message: string) => {
        const wasConnected = this.connected;
        const detail = `${message} ${TYPED_FALLBACK}`;
        this.close(new Error(detail));
        if (wasConnected) onDisconnect({ unexpected: true, reason: 'error', message: detail, recoverable: false });
      };
      this.startListening = () => {
        if (this.recognition || this.inputMuted || this.utterance || !this.startListening) return;
        let recognizer: Recognition;
        try {
          recognizer = new Constructor();
          this.recognition = recognizer;
          recognizer.continuous = true;
          recognizer.interimResults = true;
          recognizer.lang = 'en-US';
          let started = 0;
          let hearingSpeech = false;
          recognizer.onstart = () => {
            if (this.recognition !== recognizer) return;
            started = Date.now();
            window.clearTimeout(this.startupTimer);
            if (this.connected) return;
            this.connected = true;
            this.cancelStartup = undefined;
            onLog('Mac Voice microphone is listening.', 'SYSTEM');
            options.onReady?.();
            resolve();
          };
          recognizer.onresult = event => {
            if (this.recognition !== recognizer || !this.connected || this.inputGated || this.inputMuted) return;
            let finalText = '';
            for (let i = event.resultIndex; i < event.results.length; i++) {
              const result = event.results[i];
              if (result.isFinal) finalText += ' ' + (result[0]?.transcript || '');
            }
            publishMicLevel(finalText.trim() ? 0 : 0.35);
            options.onUserSpeechActivity?.();
            if (!hearingSpeech) {
              hearingSpeech = true;
              this.beginNextTurn();
              options.onUserSpeechStart?.();
            }
            if (!finalText.trim()) return;
            hearingSpeech = false;
            options.onUserSpeechEnd?.();
            this.acceptTranscript(finalText.trim());
          };
          recognizer.onerror = event => {
            if (this.recognition !== recognizer || (event.error === 'no-speech' && this.connected)) return;
            if (event.error === 'native') { fail(event.message || 'The Mac speech service stopped.'); return; }
            const permission = event.error === 'not-allowed' || event.error === 'service-not-allowed';
            fail(permission ? 'Allow microphone and speech recognition access to use Mac Voice.' :
              `Mac Voice speech recognition failed (${event.error || 'unknown error'}).`);
          };
          recognizer.onend = () => {
            if (this.recognition !== recognizer) return;
            this.recognition = null;
            window.clearTimeout(this.startupTimer);
            shortSessions = Date.now() - started < 1000 ? shortSessions + 1 : 0;
            if (!started || shortSessions >= 3) { fail('Mac Voice speech recognition stopped.'); return; }
            this.scheduleListening();
          };
          this.startupTimer = window.setTimeout(() => fail('Mac Voice could not start speech recognition.'), Constructor === NativeMacRecognition ? 90000 : 10000);
          recognizer.start();
        } catch {
          fail('Mac Voice could not open the microphone.');
        }
      };
      this.startListening();
    });
  }

  private pauseListening() {
    window.clearTimeout(this.listenTimer);
    window.clearTimeout(this.startupTimer);
    const recognizer = this.recognition;
    this.recognition = null;
    if (recognizer) {
      recognizer.onstart = recognizer.onresult = recognizer.onerror = recognizer.onend = null;
      try { recognizer.abort(); } catch { /* already stopped */ }
    }
    publishMicLevel(0);
  }

  private scheduleListening() {
    window.clearTimeout(this.listenTimer);
    if (!this.connected || this.inputMuted || this.utterance) return;
    this.listenTimer = window.setTimeout(() => this.startListening?.(), 250);
  }

  private acceptTranscript(text: string) {
    const session = this.session;
    if (!session || !this.connected) return;
    const turn = this.beginNextTurn();
    session.onTranscript?.('user', text);
    // App can take ownership synchronously during transcription (e.g. morning briefing).
    if (turn !== this.turnCounter || this.options.wakeOnly || this.options.transcriptionOnly) return;
    void this.answerUserTurn(text, turn, session);
  }

  private async answerUserTurn(userText: string, turn: number, session: VoiceSession) {
    const toolsAllowed = voiceProfileAllowsTools(this.options.voiceProfileId);
    const quick = toolsAllowed && matchQuickMacCommand(userText);
    const capabilityAnswer = toolsAllowed && builtInCapabilityAnswer(userText);
    try {
      let reply: string;
      const navigation = toolsAllowed && dashboardCommand(userText);
      const file = toolsAllowed && documentCommand(userText);
      if (capabilityAnswer) {
        reply = capabilityAnswer;
      } else if (file) {
        reply = String(await session.onToolCall(ToolName.FILES, file));
      } else if (navigation) {
        reply = String(await session.onToolCall(ToolName.DASHBOARD, navigation));
      } else if (quick && QUICK_COMMANDS.has(quick.command)) {
        reply = String(await session.onToolCall(ToolName.MAC_CONTROL, { command: quick.command, ...quick.args }) || quick.label);
      } else {
        const context = this.history.slice(-6).map(entry => `${entry.role}: ${entry.text}`).join('\n');
        const response = await executeLocalAgentAction('ai_complete', {
          component: 'brain', maxTokens: 700,
          system: [SPEECH_SYSTEM, userAddressInstruction(), toolsAllowed ? capabilityInstructions + '\n' + TOOL_INSTRUCTIONS : 'Answer conversationally. You have no tools.'].join('\n'),
          prompt: context ? `${context}\nuser: ${userText}` : userText,
        });
        if (turn !== this.turnCounter) return;
        reply = String(response?.text || '').trim();
        const lookup = toolsAllowed && parseLookup(reply);
        if (lookup) reply = String(await session.onToolCall(lookup.tool, lookup.args, this.turnLifetime.signal) || 'No result.');
      }
      if (turn !== this.turnCounter) return;
      if (!reply.trim()) throw new Error('Your CLI returned an empty answer.');
      this.history.push({ role: 'user', text: userText }, { role: 'assistant', text: reply.slice(0, 1200) });
      this.history = this.history.slice(-6);
      this.speak(reply);
    } catch (error) {
      if (turn !== this.turnCounter) return;
      const message = friendlyAgentError(error);
      session.onLog(`Mac Voice: ${message}`, 'SYSTEM');
      this.speak(message);
    }
  }

  private stopSpeaking() {
    const current = this.utterance;
    if (!current) return;
    this.utterance = null;
    current.onend = current.onerror = null;
    window.clearInterval(this.speechLevelTimer);
    this.session?.onAudioLevel?.(0);
    window.speechSynthesis.cancel();
    this.scheduleListening();
  }

  private speak(rawText: string, scripted = false) {
    const text = rawText.replace(/```[\s\S]*?```/g, ' ').replace(/[*#_`~]+/g, '').replace(/\s+/g, ' ').trim();
    if (!text || !this.connected || this.options.transcriptionOnly || (!scripted && Date.now() < this.suppressUntilMs)) return false;
    // Speech synthesis has no echo-cancelled input. Stop the recognizer before audio starts,
    // and create a fresh one after playback so delayed results cannot trigger another turn.
    this.stopSpeaking();
    this.session?.onTranscript?.('assistant', text);
    if (this.outputMuted) {
      this.session?.onSpeechComplete?.();
      return true;
    }
    if (!window.SpeechSynthesisUtterance || !window.speechSynthesis) return false;
    const utterance = new window.SpeechSynthesisUtterance(text);
    this.pauseListening();
    this.utterance = utterance;
    const preferred = window.speechSynthesis.getVoices().find(v => v.localService && /^en/i.test(v.lang));
    if (preferred) utterance.voice = preferred;
    const started = performance.now();
    this.speechLevelTimer = window.setInterval(() => this.session?.onAudioLevel?.(syntheticSyllables((performance.now() - started) / 1000)), 33);
    const finish = () => {
      if (this.utterance !== utterance) return;
      this.utterance = null;
      window.clearInterval(this.speechLevelTimer);
      this.session?.onAudioLevel?.(0);
      this.scheduleListening();
      this.session?.onSpeechComplete?.();
    };
    utterance.onend = utterance.onerror = finish;
    try { window.speechSynthesis.speak(utterance); } catch { finish(); return false; }
    return true;
  }

  private close(error = new Error('Mac Voice connection cancelled.')) {
    this.connected = false;
    this.beginNextTurn();
    this.startListening = undefined;
    if (typeof window !== 'undefined') this.pauseListening();
    this.stopSpeaking();
    this.cancelStartup?.(error);
    this.cancelStartup = undefined;
    this.session = undefined;
    this.history = [];
  }

  async disconnect(_reason?: string) { this.close(); }
  isAssistantAudioActive() { return Boolean(this.utterance); }
  setInputMuted(muted: boolean) {
    this.inputMuted = muted;
    if (!this.startListening) return;
    if (muted && this.cancelStartup) this.close(new Error('Mac Voice startup was muted.'));
    else if (muted) this.pauseListening();
    else this.scheduleListening();
  }
  setInputGated(gated: boolean) {
    this.inputGated = gated;
    if (gated) publishMicLevel(0);
  }
  setOutputMuted(muted: boolean) {
    this.outputMuted = muted;
    if (muted) this.stopSpeaking();
  }
  stopVideoStream() {}
  speakScripted(text: string) { return this.speak(text, true); }
  speakText(text: string) { return this.speak(text, true); }
  suppressGenericAssistantOutput(ms = 3000) {
    this.suppressUntilMs = Date.now() + ms;
    this.beginNextTurn();
    this.stopSpeaking();
  }
  sendTextCommand(text: string) {
    if (!this.connected || this.options.wakeOnly || this.options.transcriptionOnly || !text.trim()) return false;
    this.stopSpeaking();
    this.acceptTranscript(text.trim());
    return true;
  }
}
