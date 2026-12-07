import { expect, test as base, type BrowserContext } from '@playwright/test';

// Every browser test that loads the app runs behind this guard. Requests to the
// app's own origin go through. Every other request is aborted unless a route the
// test registered on the page answers it first (page routes run before this
// context route). Any attempt to reach a host that is not loopback is recorded,
// and the test fails unless it declared that host.

export type NetworkGuard = {
  /** Declares hosts the test expects requests to: it answers them with its own page routes, or they stay aborted. */
  intercept: (...hosts: string[]) => void;
  /** Every attempted request to a non-loopback host, as "METHOD url". */
  externalAttempts: () => string[];
  /** Attempts to non-loopback hosts the test did not declare. */
  undeclared: () => string[];
  /** Returns the undeclared attempts and forgets them, for tests that provoke one on purpose. */
  takeUndeclared: () => string[];
  /** Loopback requests outside the app origin that no test route answered (aborted). */
  blockedLoopback: () => string[];
};

export const isLoopbackHost = (hostname: string) => {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
};

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

const isNetworkUrl = (url: string) => /^(?:https?|wss?):/i.test(url);

export async function installNetworkGuard(
  context: BrowserContext,
  { appOrigins = [], intercepted = [] }: { appOrigins?: string[]; intercepted?: string[] } = {},
): Promise<NetworkGuard> {
  const allowedOrigins = new Set(appOrigins.map(origin => new URL(origin).origin));
  const allowedSocketHosts = new Set(appOrigins.map(origin => new URL(origin).host));
  const declared = new Set(intercepted.map(host => host.toLowerCase()));
  const external: string[] = [];
  const loopbackBlocked: string[] = [];

  const record = (method: string, url: string) => {
    if (!isNetworkUrl(url) || isLoopbackHost(hostOf(url))) return;
    const entry = `${method} ${url}`;
    if (!external.includes(entry)) external.push(entry);
  };
  const isDeclared = (entry: string) => declared.has(hostOf(entry.slice(entry.indexOf(' ') + 1)));

  context.on('request', request => record(request.method(), request.url()));
  context.on('page', page => page.on('websocket', socket => record('WS', socket.url())));

  await context.route(() => true, async route => {
    const url = route.request().url();
    if (allowedOrigins.has(new URL(url).origin)) return route.continue();
    if (isLoopbackHost(hostOf(url))) loopbackBlocked.push(`${route.request().method()} ${url}`);
    return route.abort('blockedbyclient');
  });

  await context.routeWebSocket(url => !allowedSocketHosts.has(url.host), socket => {
    const url = socket.url();
    record('WS', url);
    if (isLoopbackHost(hostOf(url))) loopbackBlocked.push(`WS ${url}`);
    return socket.close({ code: 1008, reason: 'Blocked by the test network guard.' });
  });

  return {
    intercept: (...hosts) => hosts.forEach(host => declared.add(host.toLowerCase())),
    externalAttempts: () => [...external],
    undeclared: () => external.filter(entry => !isDeclared(entry)),
    takeUndeclared: () => {
      const taken = external.filter(entry => !isDeclared(entry));
      for (const entry of taken) external.splice(external.indexOf(entry), 1);
      return taken;
    },
    blockedLoopback: () => [...loopbackBlocked],
  };
}

/** `test` with the guard installed for every test; the test fails on any undeclared external attempt. */
export const test = base.extend<{ networkGuard: NetworkGuard }>({
  networkGuard: [async ({ context, baseURL }, use) => {
    const guard = await installNetworkGuard(context, { appOrigins: baseURL ? [baseURL] : [] });
    await use(guard);
    expect(guard.undeclared(), 'requests to undeclared external hosts').toEqual([]);
  }, { auto: true }],
});

export { expect };
