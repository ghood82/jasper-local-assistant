import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { shellMinimalEnv } from '../security/subprocessEnv.mjs';

function getChromeExecutable() {
  const candidates = [
    process.env.JASPER_CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter(Boolean);
  return candidates.find(candidate => candidate && existsSync(candidate)) || '';
}

async function waitForDebugTarget(host, port, projectUrl, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://${host}:${port}/json`);
      if (response.ok) {
        const pages = await response.json();
        const target = Array.isArray(pages)
          ? pages.find(page => String(page.url || '').startsWith(projectUrl)) || pages[0]
          : null;
        if (target?.webSocketDebuggerUrl) return target;
      }
    } catch {
      // Chrome may still be starting.
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('Timed out waiting for headless Chrome debug target.');
}

async function openCdpSession(wsUrl, { commandTimeoutMs = 15_000 } = {}) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let nextId = 0;
  const settle = (id, value) => {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    entry.resolve(value);
  };
  ws.onmessage = event => {
    let message = null;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message?.id && pending.has(message.id)) settle(message.id, message);
  };
  // If Chrome dies mid-run, resolve everything in flight with an error result
  // instead of leaving the validation awaiting forever.
  ws.onclose = () => {
    for (const id of [...pending.keys()]) {
      settle(id, { error: { message: 'Chrome debug socket closed before the command completed.' } });
    }
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const send = (method, params = {}) => new Promise(resolve => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      settle(id, { error: { message: `Chrome command ${method} timed out after ${commandTimeoutMs}ms.` } });
    }, commandTimeoutMs);
    pending.set(id, { resolve, timer });
    try {
      ws.send(JSON.stringify({ id, method, params }));
    } catch (error) {
      settle(id, { error: { message: `Chrome command ${method} could not be sent: ${error?.message || error}` } });
    }
  });
  return { ws, send };
}

function includesAny(text, terms) {
  return terms.some(term => text.includes(term));
}

function safeArtifactName(projectId) {
  return String(projectId || 'generated-app')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'generated-app';
}

async function captureScreenshot(send, { screenshotsDir, projectId }) {
  if (!screenshotsDir) return {};
  await send('Page.enable');
  const shot = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
  });
  const data = shot?.result?.data;
  if (!data) return {};
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `${safeArtifactName(projectId)}-${timestamp}.png`;
  const screenshotPath = path.join(screenshotsDir, fileName);
  await fs.mkdir(screenshotsDir, { recursive: true });
  await fs.writeFile(screenshotPath, Buffer.from(data, 'base64'));
  return { screenshotPath };
}

function makeCheck(id, label, passed, details = {}, severity = 'critical') {
  return {
    id,
    label,
    status: passed ? 'passed' : 'failed',
    severity,
    details,
  };
}

function inferQualityProfile({ projectId, projectType, metrics }) {
  const text = `${projectType || ''} ${projectId || ''} ${metrics?.title || ''} ${metrics?.textSample || ''}`.toLowerCase();
  if (/\btetris\b/.test(text)) return 'tetris';
  if (/\b(game|snake|pong|breakout|puzzle|arcade)\b/.test(text)) return 'game';
  return 'static-app';
}

export function buildBrowserQualityReport({ projectId, projectType, metrics = {}, beforeMetrics = {}, interacted = false }) {
  const qualityProfile = inferQualityProfile({ projectId, projectType, metrics });
  const text = String(metrics.textSample || '').toLowerCase();
  const largestCanvas = metrics.largestCanvas || {};
  const canvasAspect = Number(largestCanvas.aspect || 0);
  const hasBoardCanvas = Number(metrics.visibleCanvasCount || 0) > 0 && canvasAspect >= 1.25;
  const hasGridBoard = Number(metrics.gridCellCount || 0) >= 100;
  const canvasChanged = Boolean(
    beforeMetrics.canvasSignature
      && metrics.canvasSignature
      && beforeMetrics.canvasSignature !== metrics.canvasSignature,
  );
  const hasRenderedSurface = Number(metrics.paintedPixels || 0) > 500 || Number(metrics.textLength || 0) > 80;
  const hasUsableControls = Number(metrics.buttons || 0) > 0 || Number(metrics.visibleCanvasCount || 0) > 0 || Number(metrics.gridCellCount || 0) > 0;
  const qualityChecks = [
    makeCheck('rendered_surface', 'App renders visible content', hasRenderedSurface, {
      paintedPixels: metrics.paintedPixels || 0,
      textLength: metrics.textLength || 0,
    }),
    makeCheck('usable_controls', 'App exposes controls or an interactive surface', hasUsableControls, {
      buttons: metrics.buttons || 0,
      visibleCanvasCount: metrics.visibleCanvasCount || 0,
      gridCellCount: metrics.gridCellCount || 0,
    }),
    makeCheck('console_health', 'No browser console/runtime errors were captured', !Array.isArray(metrics.consoleErrors) || metrics.consoleErrors.length === 0, {
      consoleErrors: metrics.consoleErrors || [],
    }),
  ];

  if (qualityProfile === 'game' || qualityProfile === 'tetris') {
    qualityChecks.push(
      makeCheck('game_surface', 'Game has a visible play surface', Number(metrics.visibleCanvasCount || 0) > 0 || Number(metrics.gridCellCount || 0) >= 16, {
        visibleCanvasCount: metrics.visibleCanvasCount || 0,
        gridCellCount: metrics.gridCellCount || 0,
      }),
      makeCheck('game_controls', 'Game controls are visible or discoverable', includesAny(text, ['control', 'arrow', 'space', 'start', 'restart', 'pause', 'move', 'rotate', 'tap']), {
        textSample: metrics.textSample || '',
      }),
      makeCheck('game_interaction', 'Game responds after simulated keyboard/start interaction', interacted && (canvasChanged || metrics.overlayHidden === true || Number(metrics.dynamicTextChanges || 0) > 0), {
        interacted,
        canvasChanged,
        overlayHidden: metrics.overlayHidden,
        dynamicTextChanges: metrics.dynamicTextChanges || 0,
      }),
    );
  }

  if (qualityProfile === 'tetris') {
    qualityChecks.push(
      makeCheck('tetris_board', 'Tetris has a tall board or grid playfield', hasBoardCanvas || hasGridBoard, {
        largestCanvas,
        gridCellCount: metrics.gridCellCount || 0,
      }),
      makeCheck('tetris_hud', 'Tetris HUD shows score, lines, and level', includesAny(text, ['score']) && includesAny(text, ['line', 'lines']) && includesAny(text, ['level']), {
        hasScore: includesAny(text, ['score']),
        hasLines: includesAny(text, ['line', 'lines']),
        hasLevel: includesAny(text, ['level']),
      }),
      makeCheck('tetris_next_piece', 'Tetris shows a next-piece preview or queue', includesAny(text, ['next', 'queue', 'preview']), {
        hasNext: includesAny(text, ['next', 'queue', 'preview']),
      }),
      makeCheck('tetris_expected_controls', 'Tetris exposes movement, rotation, drop, and restart/start controls', (
        includesAny(text, ['left', 'right', '\u2190', '\u2192', 'arrow'])
        && includesAny(text, ['rotate', 'rotation', '\u2191', 'up'])
        && includesAny(text, ['drop', 'space', 'down', '\u2193'])
        && includesAny(text, ['start', 'restart', 'reset', 'new game'])
      ), {
        hasMove: includesAny(text, ['left', 'right', '\u2190', '\u2192', 'arrow']),
        hasRotate: includesAny(text, ['rotate', 'rotation', '\u2191', 'up']),
        hasDrop: includesAny(text, ['drop', 'space', 'down', '\u2193']),
        hasRestart: includesAny(text, ['start', 'restart', 'reset', 'new game']),
      }),
      makeCheck('tetris_hold_piece', 'Tetris includes hold-piece support for a polished version', includesAny(text, ['hold']), {
        hasHold: includesAny(text, ['hold']),
      }, 'warning'),
    );
  }

  const qualityFailures = qualityChecks.filter(check => check.status === 'failed' && check.severity === 'critical');
  return {
    qualityProfile,
    qualityChecks,
    qualityFailures,
    canvasChanged,
    ok: qualityFailures.length === 0,
  };
}

function browserMetricsExpression() {
  return `
    (() => {
      const canvases = Array.from(document.querySelectorAll('canvas'));
      let paintedPixels = 0;
      let canvasSignature = '';
      let largestCanvas = null;
      const canvasSummaries = [];
      for (const canvas of canvases) {
        const rect = canvas.getBoundingClientRect();
        const summary = {
          width: canvas.width,
          height: canvas.height,
          clientWidth: Math.round(rect.width),
          clientHeight: Math.round(rect.height),
          aspect: rect.width ? Number((rect.height / rect.width).toFixed(2)) : 0,
          visible: rect.width > 8 && rect.height > 8,
        };
        canvasSummaries.push(summary);
        if (summary.visible && (!largestCanvas || (summary.clientWidth * summary.clientHeight) > (largestCanvas.clientWidth * largestCanvas.clientHeight))) {
          largestCanvas = summary;
        }
        try {
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let hash = 0;
          for (let i = 0; i < data.length; i += 16) {
            hash = ((hash << 5) - hash + data[i] + data[i + 1] + data[i + 2] + data[i + 3]) | 0;
          }
          for (let i = 3; i < data.length; i += 4) if (data[i]) paintedPixels += 1;
          canvasSignature += String(hash) + ':';
        } catch {}
      }
      const bodyText = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
      const buttons = Array.from(document.querySelectorAll('button')).filter(button => !button.disabled);
      const errors = Array.isArray(window.__jasperConsoleErrors) ? window.__jasperConsoleErrors : [];
      const gridCells = Array.from(document.querySelectorAll('[class*="cell"],[class*="block"],[class*="tile"],[class*="square"],[data-row],[data-col]'))
        .filter(el => {
          const rect = el.getBoundingClientRect();
          return rect.width >= 4 && rect.height >= 4;
        });
      return {
        title: document.title || '',
        canvasCount: canvases.length,
        visibleCanvasCount: canvasSummaries.filter(canvas => canvas.visible).length,
        largestCanvas,
        canvasSummaries,
        canvasSignature,
        paintedPixels,
        buttons: buttons.length,
        buttonLabels: buttons.slice(0, 12).map(button => (button.innerText || button.getAttribute('aria-label') || '').trim()).filter(Boolean),
        textLength: bodyText.length,
        textSample: bodyText.slice(0, 900),
        gridCellCount: gridCells.length,
        dynamicTextChanges: Number(window.__jasperDynamicTextChanges || 0),
        consoleErrors: errors.slice(0, 5),
        overlayHidden: document.querySelector('#overlay')?.classList.contains('hidden') ?? null,
        horizontalOverflow: Math.max(0, (document.documentElement.scrollWidth || 0) - (document.documentElement.clientWidth || 0)),
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    })()
  `;
}

async function collectBrowserMetrics(send) {
  const evaluated = await send('Runtime.evaluate', {
    expression: browserMetricsExpression(),
    returnByValue: true,
  });
  return evaluated?.result?.result?.value || {};
}

async function clickStartControls(send) {
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const candidates = Array.from(document.querySelectorAll('button,[role="button"],[data-action]'));
        const target = candidates.find(el => /start|play|resume|begin|restart/i.test(
          [el.innerText, el.getAttribute('aria-label'), el.id, el.className, el.dataset?.action].filter(Boolean).join(' ')
        ));
        if (target && typeof target.click === 'function') {
          target.click();
          return true;
        }
        return false;
      })()
    `,
    returnByValue: true,
  });
}

async function runBrowserValidation({ host, projectId, projectType, running, screenshotsDir, captureScreenshot: shouldCaptureScreenshot }) {
  const chrome = getChromeExecutable();
  if (!chrome) {
    return {
      ok: false,
      message: 'Browser validation unavailable: Google Chrome or Chromium was not found.',
      projectId,
    };
  }

  const debugPort = 9230 + Math.floor(Math.random() * 300);
  const userDataDir = path.join(os.tmpdir(), `jasper-browser-validate-${projectId}-${Date.now()}`);
  const consoleErrors = [];
  const isGameHint = /\b(game|tetris|snake|pong|breakout|puzzle|arcade)\b/i.test(`${projectType || ''} ${projectId}`);
  const child = spawn(chrome, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    '--window-size=1280,900',
    running.url,
  ], { stdio: 'ignore', env: shellMinimalEnv() });

  let session = null;
  try {
    const target = await waitForDebugTarget(host, debugPort, running.url);
    session = await openCdpSession(target.webSocketDebuggerUrl);
    const { send } = session;
    await send('Runtime.enable');
    await send('Log.enable');
    await send('Runtime.evaluate', {
      expression: `
        (() => {
          window.__jasperConsoleErrors = [];
          window.__jasperDynamicTextChanges = 0;
          const originalError = console.error;
          console.error = (...args) => {
            window.__jasperConsoleErrors.push(args.map(String).join(' '));
            originalError.apply(console, args);
          };
          window.addEventListener('error', event => window.__jasperConsoleErrors.push(event.message || 'window error'));
          window.addEventListener('unhandledrejection', event => window.__jasperConsoleErrors.push(String(event.reason || 'unhandled rejection')));
          const observer = new MutationObserver(() => { window.__jasperDynamicTextChanges += 1; });
          if (document.body) observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        })()
      `,
    });
    await new Promise(resolve => setTimeout(resolve, 500));
    const beforeMetrics = await collectBrowserMetrics(send);
    const initialProfile = inferQualityProfile({ projectId, projectType, metrics: beforeMetrics });
    const shouldInteract = isGameHint || initialProfile === 'game' || initialProfile === 'tetris';

    let interacted = false;
    if (shouldInteract) {
      interacted = true;
      await clickStartControls(send);
      const keys = [
        [' ', 'Space', 32],
        ['ArrowLeft', 'ArrowLeft', 37],
        ['ArrowRight', 'ArrowRight', 39],
        ['ArrowUp', 'ArrowUp', 38],
        ['ArrowDown', 'ArrowDown', 40],
        ['x', 'KeyX', 88],
        ['z', 'KeyZ', 90],
        ['c', 'KeyC', 67],
        ['p', 'KeyP', 80],
        ['r', 'KeyR', 82],
      ];
      for (const [key, code, keyCode] of keys) {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
      }
      await new Promise(resolve => setTimeout(resolve, 600));
    }

    const value = await collectBrowserMetrics(send);
    const screenshot = shouldCaptureScreenshot
      ? await captureScreenshot(send, { screenshotsDir, projectId }).catch(() => ({}))
      : {};
    consoleErrors.push(...(Array.isArray(value.consoleErrors) ? value.consoleErrors : []));
    const hasRenderedSurface = Number(value.paintedPixels || 0) > 500 || Number(value.textLength || 0) > 80;
    const hasUsableControls = Number(value.buttons || 0) > 0 || Number(value.visibleCanvasCount || 0) > 0 || Number(value.gridCellCount || 0) > 0;
    const quality = buildBrowserQualityReport({
      projectId,
      projectType,
      metrics: { ...value, consoleErrors },
      beforeMetrics,
      interacted,
    });
    const ok = hasRenderedSurface && hasUsableControls && consoleErrors.length === 0 && quality.ok;
    return {
      ok,
      message: ok
        ? `Browser validation passed for "${projectId}".`
        : `Browser validation failed for "${projectId}"${quality.qualityFailures.length ? `: ${quality.qualityFailures.map(check => check.label).join('; ')}` : '.'}`,
      projectId,
      url: running.url,
      interacted,
      ...value,
      consoleErrors,
      beforeMetrics,
      qualityProfile: quality.qualityProfile,
      qualityChecks: quality.qualityChecks,
      qualityFailures: quality.qualityFailures,
      canvasChanged: quality.canvasChanged,
      ...screenshot,
    };
  } catch (error) {
    return {
      ok: false,
      message: `Browser validation failed: ${error instanceof Error ? error.message : String(error)}`,
      projectId,
      url: running.url,
      consoleErrors,
    };
  } finally {
    try {
      session?.ws?.close();
    } catch {}
    try {
      child.kill('SIGTERM');
    } catch {}
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function createBrowserValidator({ host, generatedProjectId, getRunningProject, serveCodeProject, screenshotsDir }) {
  return async function browserValidateCodeProject(args = {}) {
    const projectId = generatedProjectId(args.projectId || args.projectName || args.name);
    let running = getRunningProject(projectId);
    if (!running && args.autoServe !== false) {
      const started = await serveCodeProject({ projectId, port: args.port });
      if (!started.ok) return started;
      running = getRunningProject(projectId);
    }
    if (!running) return { ok: false, message: `Generated project "${projectId}" is not running.`, projectId };
    return runBrowserValidation({
      host,
      projectId,
      projectType: args.projectType,
      running,
      screenshotsDir,
      captureScreenshot: args.captureScreenshot === true,
    });
  };
}
