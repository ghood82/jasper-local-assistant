import { spawn } from 'node:child_process';
import readline from 'node:readline/promises';
import { randomBytes } from 'node:crypto';
import releaseIdentity from '../desktop/releaseIdentity.cjs';
import { fullEnvWithReason, viteClientEnv } from '../server/security/subprocessEnv.mjs';
import { clientKeyFor } from '../server/security/dashboardAuthority.mjs';

const viteArgs = process.argv.slice(2);

function localAgentUrls(value) {
  const url = new URL(value || 'http://127.0.0.1:8787');
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/health$/, '') || '/';
  const base = url.href.replace(/\/$/, '');
  return { base, health: `${base}/health` };
}

function describeBuild(build) {
  if (!build) return 'unknown (no build identity)';
  return `${build.version} at ${String(build.sourceCommit).slice(0, 12)}${build.dirty ? ' with local changes' : ''}`;
}

async function runningAgentHealth(healthUrl) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1000);
  try {
    const response = await fetch(healthUrl, { signal: controller.signal });
    if (!response.ok) return null;
    const body = await response.json().catch(() => null);
    return body && typeof body === 'object' ? body : {};
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function confirmOnTerminal(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await prompt.question(question)).trim());
  } finally {
    prompt.close();
  }
}

async function acceptRunningAgent(base, health) {
  const expected = releaseIdentity.agentRuntimeIdentity(process.cwd(), false).build;
  const running = health.service === 'JASPER Local Agent' ? health.build : null;
  if (expected && releaseIdentity.sameIdentity(running, expected)) {
    console.log(`JASPER Local Agent already running at ${base} with this checkout's build; starting UI only.`);
    return true;
  }
  console.log([
    `JASPER Local Agent at ${base} is not running this checkout's build.`,
    `  Running:  ${describeBuild(running)}`,
    `  Expected: ${describeBuild(expected)}`,
    'Jasper will not stop or restart it. To continue, either:',
    '  - stop or restart that agent yourself, then run npm run dev again (if it is the Jasper LaunchAgent installed from another checkout, npm run agent:install-launcher in this checkout rebinds it here), or',
    '  - run JASPER_ACCEPT_RUNNING_AGENT=1 npm run dev to start the UI against the running agent anyway.',
  ].join('\n'));
  if (process.env.JASPER_ACCEPT_RUNNING_AGENT === '1') {
    console.log('JASPER_ACCEPT_RUNNING_AGENT=1 is set; starting UI only against the running agent.');
    return true;
  }
  return confirmOnTerminal('Start the UI against the running agent anyway? [y/N] ');
}

async function planStartup() {
  let agentUrls;
  try {
    agentUrls = localAgentUrls(process.env.JASPER_LOCAL_AGENT_URL);
  } catch {
    console.error('JASPER_LOCAL_AGENT_URL must be a URL such as http://127.0.0.1:8787.');
    return { exitCode: 1 };
  }
  const health = await runningAgentHealth(agentUrls.health);
  if (!health) return { startAgent: true };
  if (health.service === 'JASPER Local Agent' && health.clientKeyRequired === true) {
    console.error(`The Jasper helper at ${agentUrls.base} belongs to another launch. Open its Jasper window, or quit that launch before running npm run dev.`);
    return { exitCode: 2 };
  }
  if (await acceptRunningAgent(agentUrls.base, health)) return { startAgent: false };
  console.log('Not starting the UI. The running agent was left untouched.');
  return { exitCode: 2 };
}

const plan = await planStartup();
const dashboardCapability = plan.startAgent ? randomBytes(32).toString('base64url') : '';

// The Mac launcher keeps Jasper's helper (the local agent) running after the
// window closes, so reminders and alerts still reach the user, and stops only
// the page server. With JASPER_UI_SIGNALS=1, SIGUSR2 stops the page server and
// SIGHUP starts it again with this launch's dashboard key; SIGTERM still stops
// everything. Only when this process started the agent, since only then does
// it hold the key.
const uiSignals = process.env.JASPER_UI_SIGNALS === '1' && Boolean(plan.startAgent) && process.platform !== 'win32';

let agent = null;
let ui = null;
let uiStopping = false;
let shuttingDown = false;

function stopUi(signal = 'SIGTERM') {
  const child = ui;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    // A UI started in its own process group is stopped as a group, so npm,
    // its shell and Vite all go together.
    if (uiSignals) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    // Already gone.
  }
}

function startUi() {
  if (ui || shuttingDown) return;
  const child = spawn('npm', ['run', 'dev:vite', '--', ...viteArgs], {
    stdio: 'inherit',
    detached: uiSignals,
    env: viteClientEnv(dashboardCapability ? { VITE_JASPER_DASHBOARD_CAPABILITY: dashboardCapability, VITE_JASPER_CLIENT_KEY: clientKeyFor(dashboardCapability) } : {}),
  });
  ui = child;
  child.on('exit', (code, signal) => {
    if (ui === child) ui = null;
    if (shuttingDown) return;
    if (uiSignals) {
      const expected = uiStopping;
      uiStopping = false;
      console.log(expected
        ? 'Jasper page server stopped; the helper keeps running.'
        : `Jasper page server exited (${signal || code}); the helper keeps running.`);
      return;
    }
    stopAll(signal || 'SIGTERM');
    process.exitCode = code ?? 1;
  });
}

function stopAll(signal = 'SIGTERM') {
  if (shuttingDown) return;
  shuttingDown = true;
  stopUi(signal);
  if (agent && !agent.killed) agent.kill(signal);
}

if (plan.exitCode) {
  process.exitCode = plan.exitCode;
} else {
  if (plan.startAgent) {
    agent = spawn('node', ['server/localAgent.mjs'], {
      stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
      env: fullEnvWithReason('The local agent owns provider credentials and tool configuration.', { JASPER_DASHBOARD_CAPABILITY_FD: '3' }),
    });
    agent.stdio[3].on('error', () => {});
    agent.stdio[3].end(dashboardCapability);
    agent.on('exit', (code, signal) => {
      if (shuttingDown) return;
      stopAll(signal || 'SIGTERM');
      process.exitCode = code ?? 1;
    });
  }
  startUi();
}

process.on('SIGINT', () => {
  stopAll('SIGINT');
});

process.on('SIGTERM', () => {
  stopAll('SIGTERM');
});

if (uiSignals) {
  process.on('SIGUSR2', () => {
    if (!ui || shuttingDown) return;
    uiStopping = true;
    stopUi('SIGTERM');
  });
  process.on('SIGHUP', () => {
    startUi();
  });
}
