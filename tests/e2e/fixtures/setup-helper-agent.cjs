// A health-only helper for the Electron shell test. It executes no Jasper action.
const http = require('node:http');
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Content-Type', 'application/json');
  req.resume();
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  if (req.url === '/ready') {
    const identity = require('../../../desktop/releaseIdentity.cjs');
    res.end(JSON.stringify({ ok: process.env.JASPER_HELPER_FIXTURE_HEALTHY === '1',
      service: 'JASPER Local Agent', instanceId: process.env.JASPER_DESKTOP_INSTANCE_ID,
      build: identity.runtimeIdentity(process.env.JASPER_APP_ROOT) }));
  } else if (req.url === '/health') {
    res.end(JSON.stringify({ ok: process.env.JASPER_HELPER_FIXTURE_HEALTHY === '1', service: 'JASPER Local Agent' }));
  } else {
    res.end(JSON.stringify({ ok: false, message: 'Isolated helper does not execute actions.' }));
  }
});
server.listen(Number(process.env.JASPER_AGENT_PORT), '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(() => process.exit(0)));
