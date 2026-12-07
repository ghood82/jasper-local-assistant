// Terminal commands come from model tool calls. curl is kept for loopback
// health checks only: a header, body, method, config file, cookie, credential
// or output file would let a tool call send its own request to the local agent
// (for example one carrying dashboard or consent headers) or write files.
const CURL_SHORT_FLAGS = /^-[sSfI]+$/;
const CURL_LONG_FLAGS = new Set(['--silent', '--show-error', '--fail', '--head']);
const CURL_TIMEOUT_FLAGS = new Set(['-m', '--max-time']);
const HEALTH_PATHS = new Set(['/health', '/ready']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

const CURL_USAGE = 'Jasper runs curl only as a loopback health check: curl [-s] [-S] [-f] [-I] [--max-time 1-15] http://127.0.0.1:<port>/health (or /ready). Headers, request bodies, methods, config files, cookies, credentials, output files and other URLs are not allowed.';

function healthCheckUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(CURL_USAGE);
  }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || url.username || url.password || url.search || url.hash || !HEALTH_PATHS.has(url.pathname)) {
    throw new Error(CURL_USAGE);
  }
  return url.href;
}

// Returns the arguments to run; -q comes first so no .curlrc can add options.
export function curlHealthCheckArgs(args = []) {
  const safe = [];
  let url = '';
  for (let index = 0; index < args.length; index += 1) {
    const arg = String(args[index]);
    if (CURL_SHORT_FLAGS.test(arg) || CURL_LONG_FLAGS.has(arg)) {
      safe.push(arg);
    } else if (CURL_TIMEOUT_FLAGS.has(arg) && /^(?:[1-9]|1[0-5])$/.test(String(args[index + 1] ?? ''))) {
      safe.push(arg, String(args[index + 1]));
      index += 1;
    } else if (!url && !arg.startsWith('-')) {
      url = healthCheckUrl(arg);
      safe.push(url);
    } else {
      throw new Error(CURL_USAGE);
    }
  }
  if (!url) throw new Error(CURL_USAGE);
  return ['-q', ...safe];
}

// git log/show/diff --output=<file> writes any text the format string produces.
export function assertGitWritesNothing(args = []) {
  if (args.some(arg => /^--output(?:=|$)/.test(String(arg)))) {
    throw new Error('Jasper runs git read-only: --output is not allowed.');
  }
}
