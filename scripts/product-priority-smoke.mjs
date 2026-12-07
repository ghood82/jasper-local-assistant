import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-product-priority-'));
const storageRoot = path.join(root, 'vault');

const child = spawn(process.execPath, ['server/localAgent.mjs'], {
  cwd: process.cwd(),
  env: {
    PATH: process.env.PATH, HOME: root,
    JASPER_AGENT_PORT: '0',
    JASPER_APP_CONFIG_DIR: path.join(root, 'app-config'),
    JASPER_SKIP_LOCAL_ENV: '1',
    JASPER_RUNTIME_ROOT: path.join(root, 'runtime'),
    JASPER_LOCAL_AGENT_SELF_TEST: 'product-priority',
    JASPER_MEMORY_ROOT: storageRoot,
    JASPER_OBSIDIAN_VAULT: storageRoot,
    JASPER_KILL_SWITCH: 'false',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stdout = '';
let stderr = '';
child.stdout.on('data', chunk => {
  stdout += chunk.toString();
});
child.stderr.on('data', chunk => {
  stderr += chunk.toString();
});

const exitCode = await new Promise(resolve => {
  child.on('exit', resolve);
});

if (exitCode !== 0) {
  console.error(stdout.trim());
  console.error(stderr.trim());
}

assert.equal(exitCode, 0, 'Product-priority smoke self-test should pass.');
const jsonStart = stdout.indexOf('{');
const jsonEnd = stdout.lastIndexOf('}');
assert(jsonStart >= 0 && jsonEnd > jsonStart, 'Self-test should print a JSON payload.');
const parsed = JSON.parse(stdout.slice(jsonStart, jsonEnd + 1));
assert.equal(parsed.ok, true);
assert.equal(parsed.failures.length, 0);
assert.match(parsed.exportPath, /\.docx$/);
assert.equal(parsed.mobilePaired, true);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function requestJson(url, { method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const payload = body === undefined ? '' : JSON.stringify(body);
    const request = http.request({
      hostname: parsedUrl.hostname,
      port: parsedUrl.port,
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      method,
      headers: payload ? {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      } : {},
      timeout: 5000,
    }, response => {
      let raw = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        raw += chunk;
      });
      response.on('end', () => {
        try {
          resolve({
            statusCode: response.statusCode || 0,
            body: raw ? JSON.parse(raw) : {},
          });
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on('error', reject);
    request.on('timeout', () => {
      request.destroy(new Error(`Timed out requesting ${url}`));
    });
    if (payload) request.write(payload);
    request.end();
  });
}

async function waitForHealth(baseUrl, agent) {
  const startedAt = Date.now();
  let lastError = null;
  while (Date.now() - startedAt < 10000) {
    if (agent.exitCode !== null) break;
    try {
      const health = await requestJson(`${baseUrl}/health`);
      if (health.statusCode === 200 && health.body?.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw lastError || new Error('Local agent did not become healthy for HTTP smoke checks.');
}

async function runHttpGateChecks() {
  const httpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-product-priority-http-'));
  const httpStorageRoot = path.join(httpRoot, 'vault');
  const port = await freePort();
  const agent = spawn(process.execPath, ['server/localAgent.mjs'], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH, HOME: httpRoot,
      JASPER_APP_CONFIG_DIR: path.join(httpRoot, 'app-config'),
      JASPER_SKIP_LOCAL_ENV: '1',
      JASPER_RUNTIME_ROOT: path.join(httpRoot, 'runtime'),
      JASPER_HOME_INTERCOM_PORT: '0',
      JASPER_AGENT_PORT: String(port),
      JASPER_UI_PORT: '3999',
      JASPER_MEMORY_ROOT: httpStorageRoot,
      JASPER_OBSIDIAN_VAULT: httpStorageRoot,
      JASPER_KILL_SWITCH: 'false',
      JASPER_AUTOSTART_UI: '0',
      JASPER_CODE_SENTINEL_AUTOSTART: '0',
      JASPER_SKIP_GENERATED_APP_RESTORE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let agentStdout = '';
  let agentStderr = '';
  agent.stdout.on('data', chunk => {
    agentStdout += chunk.toString();
  });
  agent.stderr.on('data', chunk => {
    agentStderr += chunk.toString();
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl, agent);

    const blockedDoc = await requestJson(`${baseUrl}/action`, {
      method: 'POST',
      body: {
        action: 'create_doc',
        args: { title: 'Blocked HTTP Doc', content: '# Blocked' },
      },
    });
    assert.equal(blockedDoc.statusCode, 409);
    assert.equal(blockedDoc.body.status, 'confirmation_required');

    const allowedDoc = await requestJson(`${baseUrl}/action`, {
      method: 'POST',
      body: {
        action: 'create_doc',
        args: { title: 'Allowed HTTP Doc', content: '# Allowed', confirmed: true },
      },
    });
    assert.equal(allowedDoc.statusCode, 200);
    assert.equal(allowedDoc.body.ok, true);
    assert(allowedDoc.body.doc?.id);

    const blockedPairing = await requestJson(`${baseUrl}/action`, {
      method: 'POST',
      body: {
        action: 'create_mobile_pairing_code',
        args: { deviceName: 'HTTP Smoke' },
      },
    });
    assert.equal(blockedPairing.statusCode, 409);
    assert.equal(blockedPairing.body.status, 'confirmation_required');

    const pairing = await requestJson(`${baseUrl}/action`, {
      method: 'POST',
      body: {
        action: 'create_mobile_pairing_code',
        args: { deviceName: 'HTTP Smoke', ttlMinutes: 1, confirmed: true },
      },
    });
    assert.equal(pairing.statusCode, 200);
    assert.equal(pairing.body.ok, true);
    assert.match(String(pairing.body.code || ''), /^\d{6}$/);
    assert(pairing.body.pairing?.id);

    const verified = await requestJson(`${baseUrl}/action`, {
      method: 'POST',
      body: {
        action: 'verify_mobile_pairing_code',
        args: {
          pairingId: pairing.body.pairing.id,
          code: pairing.body.code,
          deviceName: 'HTTP Smoke',
        },
      },
    });
    assert.equal(verified.statusCode, 200);
    assert.equal(verified.body.ok, true);
    assert(verified.body.approvalToken);

    const approvalWithoutConfirmed = await requestJson(`${baseUrl}/action`, {
      method: 'POST',
      body: {
        action: 'approve_staged_action',
        args: {
          pairingId: pairing.body.pairing.id,
          approvalToken: verified.body.approvalToken,
          targetAction: 'create_macos_calendar_event',
          targetArgs: {},
        },
      },
    });
    assert.equal(approvalWithoutConfirmed.statusCode, 409);
    assert.equal(approvalWithoutConfirmed.body.status, 'confirmation_required');

    const approvalWithoutToken = await requestJson(`${baseUrl}/action`, {
      method: 'POST',
      body: {
        action: 'approve_staged_action',
        args: {
          confirmed: true,
          targetAction: 'create_macos_calendar_event',
          targetArgs: {},
        },
      },
    });
    assert.equal(approvalWithoutToken.statusCode, 400);
    assert.equal(approvalWithoutToken.body.ok, false);
    assert.equal(approvalWithoutToken.body.status, 'mobile_approval_required');

    const inlineApproval = await requestJson(`${baseUrl}/action`, {
      method: 'POST',
      body: {
        action: 'approve_staged_action',
        args: {
          confirmed: true,
          pairingId: pairing.body.pairing.id,
          approvalToken: verified.body.approvalToken,
          targetAction: 'create_macos_calendar_event',
          targetArgs: { title: 'Inline event should be blocked', startDate: '2026-05-26T12:00:00-07:00' },
        },
      },
    });
    assert.equal(inlineApproval.statusCode, 400);
    assert.equal(inlineApproval.body.ok, false);
    assert.equal(inlineApproval.body.status, 'staged_action_required');
  } catch (error) {
    console.error(agentStdout.trim());
    console.error(agentStderr.trim());
    throw error;
  } finally {
    if (agent.exitCode === null) {
      agent.kill('SIGTERM');
      await new Promise(resolve => agent.once('exit', resolve));
    }
    await fs.rm(httpRoot, { recursive: true, force: true });
  }
}

try { await runHttpGateChecks(); } finally { await fs.rm(root, { recursive: true, force: true }); }

console.log('Product priority smoke checks passed.');
