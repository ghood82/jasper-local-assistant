// DNS-rebinding defence for Jasper's loopback servers. A page on an attacker's
// domain that resolves to 127.0.0.1 is same-origin with itself, so Origin
// checks and CORS do not stop it reading responses, but its requests still
// name the attacker's domain in Host. Loopback names cannot be rebound, so only
// they, plus host names the user configured explicitly, are answered.

// RFC 7230 Host: a bracketed IPv6 literal or a plain name, then an optional port.
// Userinfo, paths, spaces, empty ports and extra colons never match.
const HOST_HEADER = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9._-]+))(?::(\d{1,5}))?$/i;
const LOOPBACK_IPV4 = /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

// The lower-case host name (IPv6 in canonical bracketed form), or '' when the
// value is not a well-formed Host header.
function hostHeaderName(value) {
  const match = typeof value === 'string' ? HOST_HEADER.exec(value) : null;
  if (!match) return '';
  if (match[3] !== undefined && (Number(match[3]) < 1 || Number(match[3]) > 65535)) return '';
  if (match[1] === undefined) return match[2].toLowerCase();
  try {
    return new URL(`http://[${match[1]}]/`).hostname;
  } catch {
    return '';
  }
}

function isLoopbackHostName(name) {
  return name === 'localhost' || name === '[::1]' || LOOPBACK_IPV4.test(name);
}

// configuredUrls: agent URLs the user set explicitly (for example a reverse
// proxy in front of the loopback agent). Values that are not URLs add nothing.
export function createHostPolicy({ configuredUrls = [] } = {}) {
  const configuredNames = new Set();
  for (const url of configuredUrls) {
    try {
      const name = new URL(String(url || '').trim()).hostname.toLowerCase();
      if (name) configuredNames.add(name);
    } catch {
      // Not a URL, so it cannot name this agent.
    }
  }
  return {
    allowsRequest(req) {
      // Exactly one Host header; a request without one cannot be attributed.
      const values = req.headersDistinct?.host || (req.headers?.host === undefined ? [] : [req.headers.host]);
      if (values.length !== 1) return false;
      const name = hostHeaderName(values[0]);
      return Boolean(name) && (isLoopbackHostName(name) || configuredNames.has(name));
    },
  };
}

const loopbackOnly = createHostPolicy();
export const isLoopbackHostRequest = req => loopbackOnly.allowsRequest(req);

// 421 Misdirected Request: this server does not answer for that host name.
// The rejected Host is never echoed.
export function sendMisdirectedRequest(res) {
  res.writeHead(421, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
  res.end(JSON.stringify({
    ok: false,
    status: 'host_not_allowed',
    message: 'Jasper only answers requests addressed to 127.0.0.1, localhost or [::1], or to an agent host set in VITE_JASPER_LOCAL_AGENT_URL, JASPER_LOCAL_AGENT_URL or JASPER_GMAIL_REDIRECT_URI.',
  }));
}
