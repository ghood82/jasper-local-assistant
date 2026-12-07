import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { shutdownBudget, supervisedTimeoutEnv } from '../server/shutdownBudget.cjs';

const execFileAsync = promisify(execFile);
const action = process.argv[2] || 'status';
const PROJECT_ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const LABEL = 'com.jasper.local-agent';
const HOME = os.homedir();
const PLIST_PATH = path.join(HOME, 'Library', 'LaunchAgents', `${LABEL}.plist`);
const LOG_DIR = path.join(HOME, 'Library', 'Logs', 'JASPER');
const OUT_LOG = path.join(LOG_DIR, 'local-agent.out.log');
const ERR_LOG = path.join(LOG_DIR, 'local-agent.err.log');
const NODE_PATH = process.execPath;
const SERVER_PATH = path.join(PROJECT_ROOT, 'server', 'localAgent.mjs');
const GUI_TARGET = `gui/${process.getuid()}/${LABEL}`;

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function plistContents() {
  const nodeDir = path.dirname(NODE_PATH);
  const pathEnv = `${nodeDir}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(NODE_PATH)}</string>
    <string>${xmlEscape(SERVER_PATH)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(PROJECT_ROOT)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xmlEscape(pathEnv)}</string>
    ${Object.entries(supervisedTimeoutEnv()).map(([key, value]) => `<key>${xmlEscape(key)}</key><string>${xmlEscape(value)}</string>`).join('\n    ')}
    <key>JASPER_AGENT_SUPERVISED</key>
    <string>1</string>
    <key>JASPER_AGENT_LOG_FILES</key>
    <string>${xmlEscape([OUT_LOG, ERR_LOG].join(path.delimiter))}</string>
    <key>JASPER_AUTOSTART_UI</key>
    <string>1</string>
    <key>JASPER_UI_PORT</key>
    <string>3001</string>
    <key>JASPER_AI_PROVIDER</key>
    <string>openai</string>
  </dict>
  <key>ExitTimeOut</key>
  <integer>${Math.ceil(shutdownBudget().supervisorMs / 1000)}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>StandardOutPath</key>
  <string>${xmlEscape(OUT_LOG)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(ERR_LOG)}</string>
</dict>
</plist>
`;
}

async function runLaunchctl(args, ignoreFailure = false) {
  try {
    const { stdout, stderr } = await execFileAsync('launchctl', args, { timeout: 10000 });
    return `${stdout || ''}${stderr || ''}`.trim();
  } catch (error) {
    if (ignoreFailure) return String(error?.stderr || error?.message || error || '').trim();
    throw error;
  }
}

async function install() {
  await fs.mkdir(path.dirname(PLIST_PATH), { recursive: true });
  await fs.mkdir(LOG_DIR, { recursive: true });
  await fs.writeFile(PLIST_PATH, plistContents(), { mode: 0o644 });
  await runLaunchctl(['bootout', `gui/${process.getuid()}`, PLIST_PATH], true);
  await runLaunchctl(['bootstrap', `gui/${process.getuid()}`, PLIST_PATH]);
  await runLaunchctl(['kickstart', '-k', GUI_TARGET], true);
  console.log(`Installed and started ${LABEL}.`);
  console.log(`Local agent should be available at http://127.0.0.1:8787/health`);
  console.log(`Logs: ${LOG_DIR} (Jasper rotates each log at 10 MiB and keeps 3 older copies)`);
}

async function uninstall() {
  await runLaunchctl(['bootout', `gui/${process.getuid()}`, PLIST_PATH], true);
  await fs.rm(PLIST_PATH, { force: true });
  console.log(`Uninstalled ${LABEL}.`);
}

async function status() {
  const exists = await fs.access(PLIST_PATH).then(() => true).catch(() => false);
  const launchStatus = await runLaunchctl(['print', GUI_TARGET], true);
  console.log(JSON.stringify({
    label: LABEL,
    installed: exists,
    plistPath: PLIST_PATH,
    projectRoot: PROJECT_ROOT,
    nodePath: NODE_PATH,
    logDir: LOG_DIR,
    launchctl: launchStatus.slice(0, 4000),
  }, null, 2));
}

if (action === 'render') {
  console.log(plistContents());
} else if (action === 'install') {
  await install();
} else if (action === 'uninstall') {
  await uninstall();
} else if (action === 'status') {
  await status();
} else {
  console.error('Usage: node scripts/local-agent-launch-agent.mjs <install|uninstall|status|render>');
  process.exit(1);
}
