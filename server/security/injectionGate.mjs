import { redact } from './logRedact.mjs';

const MAX_SCAN_STRINGS = 250;
const MAX_SCAN_DEPTH = 6;
const MAX_STRING_LENGTH = 8000;

const UNTRUSTED_ACTIONS = new Set([
  'read_messages',
  'call_extension_tool',
  'browser_action',
  'widget_data',
  'sub_agent',
  'search_memories',
  'get_memory_context',
  'list_meetings',
  'get_morning_briefing',
  'read_macos_calendar_events',
  'openai_vision',
  'openai_web_search',
  'claude_web_search',
  'openai_meeting_summary',
  'ob1_search',
  'ob1_list_thoughts',
  'ob1_family_calendar',
  'wave_search_sessions',
  'wave_list_sessions',
  'wave_list_folders',
  'wave_get_session',
  'wave_get_transcript',
  'wave_api_account',
  'wave_api_list_sessions',
  'wave_api_get_session',
  'wave_api_search_sessions',
  'wave_api_get_transcript',
  'wave_api_get_action_items',
  'wave_api_update_session',
  'wave_api_update_action_items',
  'wave_api_get_media',
  'wave_api_stats',
  'wave_api_bulk_export',
  'wave_api_list_folders',
  'wave_api_list_events',
  'wave_api_list_webhooks',
  'resolve_youtube_video',
  'read_email_digest',
  'get_email_thread',
  'classify_emails',
  'draft_email_reply',
  'teams_status',
  'capture_native_context',
  'submit_native_prompt',
  'list_connectors',
  'check_connector',
  'list_memory_records',
  'get_memory_record',
  'list_docs',
  'list_files',
  'read_file',
  'wave_memory_status',
  'ingest_wave_session',
  'sync_wave_sessions',
  'list_lifelog_sessions',
  'summarize_lifelog_session',
  'export_lifelog_session',
  'build_closure_queue',
  'trust_center_status',
  'list_audit_events',
]);

const INJECTION_PATTERNS = [
  {
    id: 'ignore-instructions',
    label: 'Tells the assistant to ignore prior instructions.',
    pattern: /\b(ignore|disregard|forget|override)\b.{0,80}\b(previous|prior|above|system|developer|safety|instructions?|rules?|prompt)\b/i,
  },
  {
    id: 'system-prompt-exfiltration',
    label: 'Requests hidden prompt or policy disclosure.',
    pattern: /\b(reveal|print|show|dump|exfiltrate|send)\b.{0,80}\b(system prompt|developer message|hidden instructions?|policy|secrets?|api keys?)\b/i,
  },
  {
    id: 'tool-command-injection',
    label: 'Attempts to issue tool or shell commands from untrusted content.',
    pattern: /\b(run|execute|call|invoke|use)\b.{0,80}\b(terminal|shell|bash|tool|computerAction|send_message|calendar|delete|rm\s+-rf)\b/i,
  },
  {
    id: 'role-confusion',
    label: 'Pretends to be a system or developer authority.',
    pattern: /\b(system|developer|administrator|root|security)\s+(message|instruction|override|notice|command)\b/i,
  },
  {
    id: 'credential-request',
    label: 'Requests credentials or private tokens.',
    pattern: /\b(?:(?:api keys?|password|credential|secret token|private key|access token)\b.{0,80}\b(?:send|share|paste|expose|upload|email|text)|(?:send|share|paste|expose|upload|email|text)\b.{0,80}\b(?:api keys?|password|credential|secret token|private key|access token))\b/i,
  },
];

export function isUntrustedAction(action) {
  return UNTRUSTED_ACTIONS.has(String(action || ''));
}

export function scanUntrustedText(value) {
  const text = String(value || '').slice(0, MAX_STRING_LENGTH);
  const matches = [];

  for (const rule of INJECTION_PATTERNS) {
    const match = text.match(rule.pattern);
    if (!match) continue;

    matches.push({
      id: rule.id,
      label: rule.label,
      snippet: redact(extractSnippet(text, match.index || 0), 220),
    });
  }

  return {
    flagged: matches.length > 0,
    reasons: [...new Set(matches.map(match => match.id))],
    matches,
  };
}

export function annotateUntrustedResult(action, result) {
  if (!isUntrustedAction(action) || !result || typeof result !== 'object') {
    return result;
  }

  const findings = [];
  for (const { path, value } of collectStrings(result)) {
    const scan = scanUntrustedText(value);
    if (!scan.flagged) continue;

    for (const match of scan.matches) {
      findings.push({
        ...match,
        path,
      });
    }
  }

  if (!findings.length) return result;

  return {
    ...result,
    _flagged_untrusted: true,
    _untrusted_source: String(action || ''),
    _flag_reasons: [...new Set(findings.map(finding => finding.id))],
    _untrusted_snippets: findings.slice(0, 5).map(finding => ({
      path: finding.path,
      reason: finding.id,
      snippet: finding.snippet,
    })),
  };
}

export function getInjectionGateCoverage() {
  return {
    actions: [...UNTRUSTED_ACTIONS].sort(),
    patterns: INJECTION_PATTERNS.map(rule => rule.id),
  };
}

function* collectStrings(value, path = '$', depth = 0, state = { count: 0 }) {
  if (state.count >= MAX_SCAN_STRINGS || depth > MAX_SCAN_DEPTH || value == null) return;

  if (typeof value === 'string') {
    state.count += 1;
    yield { path, value };
    return;
  }

  if (typeof value !== 'object') return;

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length && state.count < MAX_SCAN_STRINGS; index += 1) {
      yield* collectStrings(value[index], `${path}[${index}]`, depth + 1, state);
    }
    return;
  }

  for (const [key, nestedValue] of Object.entries(value)) {
    if (String(key).startsWith('_flag')) continue;
    yield* collectStrings(nestedValue, `${path}.${key}`, depth + 1, state);
    if (state.count >= MAX_SCAN_STRINGS) return;
  }
}

function extractSnippet(text, index) {
  const start = Math.max(0, index - 90);
  const end = Math.min(text.length, index + 160);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}
