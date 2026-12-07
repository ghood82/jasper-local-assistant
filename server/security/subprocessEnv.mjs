const BASE_ENV_KEYS = [
  'HOME',
  'PATH',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'SHELL',
  'PWD',
  'TERM',
  'SSH_AUTH_SOCK',
];

const VITE_PUBLIC_KEYS = [
  'JASPER_AI_PROVIDER',
  'JASPER_DEFAULT_VOICE_PROVIDER',
  'JASPER_LOCAL_AGENT_URL',
  'JASPER_MAPBOX_STYLE_URL',
  'JASPER_MAPBOX_ACCESS_TOKEN',
  'JASPER_TIMEZONE',
  'JASPER_WEATHER_LOCATION',
  'OPENAI_TEXT_MODEL',
  'OPENAI_IMAGE_MODEL',
  'OPENAI_REALTIME_MODEL',
  'OPENAI_REALTIME_FALLBACK_MODEL',
  'OPENAI_REALTIME_REASONING_EFFORT',
  'OPENAI_REALTIME_VOICE',
  'GOOGLE_CLIENT_ID',
  'ELEVENLABS_VOICE_ID',
  'ELEVENLABS_TTS_MODEL',
  'ELEVENLABS_OUTPUT_FORMAT',
  'ELEVENLABS_SPEED',
  'ELEVENLABS_OPTIMIZE_STREAMING_LATENCY',
];

export function shellMinimalEnv(extra = {}, source = process.env) {
  return buildEnv(BASE_ENV_KEYS, extra, source);
}

export function withEnvKeys(keys = [], extra = {}, source = process.env) {
  return buildEnv([...BASE_ENV_KEYS, ...keys], extra, source);
}

export function viteClientEnv(extra = {}, source = process.env) {
  return buildEnv([...BASE_ENV_KEYS, ...VITE_PUBLIC_KEYS], extra, source);
}

export function fullEnvWithReason(reason, extra = {}, source = process.env) {
  if (!String(reason || '').trim()) {
    throw new Error('fullEnvWithReason requires a non-empty reason.');
  }
  return {
    ...source,
    ...extra,
  };
}

export function envKeyList(env = {}) {
  return Object.keys(env).sort();
}

export function getSubprocessEnvCoverage() {
  return {
    baseKeys: [...BASE_ENV_KEYS],
    viteClientKeys: [...VITE_PUBLIC_KEYS],
    presets: ['shellMinimalEnv', 'withEnvKeys', 'viteClientEnv', 'fullEnvWithReason'],
  };
}

function buildEnv(keys, extra, source) {
  const env = {};
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) env[key] = source[key];
  }
  return {
    ...env,
    ...extra,
  };
}
