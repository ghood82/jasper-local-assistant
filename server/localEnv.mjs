import fs from 'node:fs/promises';
import path from 'node:path';

import { normalizeProviderSetupValue as localEnvValue } from '../utils/providerSetupValues.js';
export { localEnvValue };

// Same grammar as dotenv's parse(), which Vite uses for the dashboard, so the
// agent and the dashboard agree on quotes, `export`, inline comments and
// duplicate keys (the last line wins).
const LINE = /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/mg;

function parseEnvFile(contents) {
  const parsed = {};
  for (const match of contents.replace(/\r\n?/mg, '\n').matchAll(LINE)) {
    let value = (match[2] || '').trim();
    const quote = value[0];
    value = value.replace(/^(['"`])([\s\S]*)\1$/mg, '$2');
    if (quote === '"') value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r');
    parsed[match[1]] = value;
  }
  return parsed;
}

export async function loadLocalEnv(env = process.env, cwd = process.cwd()) {
  if (env.JASPER_SKIP_LOCAL_ENV === '1') return;
  try {
    const contents = await fs.readFile(path.join(cwd, '.env.local'), 'utf8');
    for (const [key, raw] of Object.entries(parseEnvFile(contents))) {
      const value = localEnvValue(raw);
      if (!localEnvValue(env[key]) && value) env[key] = value;
    }
  } catch {
    // Missing local overrides are normal; saved provider access remains usable.
  }
}
