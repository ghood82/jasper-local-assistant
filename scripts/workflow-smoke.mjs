import assert from 'node:assert/strict';
import { runWorkflow } from '../server/orchestration/langGraphRuntime.mjs';

function baseTools(overrides = {}) {
  const calls = {
    create: 0,
    repair: 0,
    serve: 0,
    smoke: 0,
    browser: 0,
    review: 0,
    steps: [],
  };

  const tools = {
    calls,
    onStep: step => calls.steps.push(`${step.id}:${step.status}`),
    codeProjectGeneratorLabel: 'Codex',
    runCodeProject: async args => {
      if (args.modifyExisting) calls.repair += 1;
      else calls.create += 1;
      return { ok: true, projectId: args.projectName || 'workflow-test', generator: 'codex', files: ['index.html', 'styles.css', 'app.js'] };
    },
    serveCodeProject: async () => {
      calls.serve += 1;
      return { ok: true, url: 'http://127.0.0.1:4199/' };
    },
    smokeTestCodeProject: async () => {
      calls.smoke += 1;
      return { ok: true, status: 200, message: 'smoke passed', snippet: '<!doctype html>' };
    },
    browserValidateCodeProject: async () => {
      calls.browser += 1;
      return { ok: true, message: 'browser passed', paintedPixels: 1200, consoleErrors: [], interacted: true };
    },
    runOpenAISpecialist: async () => {
      calls.review += 1;
      return { ok: true, output: { overallVerdict: 'ship', findings: [] } };
    },
    ...overrides,
  };

  return tools;
}

async function runAgentic(args = {}, overrides = {}) {
  const tools = baseTools(overrides);
  const result = await runWorkflow('agentic_app_creation', {
    projectName: 'workflow-test',
    projectType: 'tool',
    request: 'Create a test app.',
    maxRepairAttempts: 1,
    ...args,
  }, tools);
  return { result, calls: tools.calls };
}

function stepIds(result) {
  return result.steps.map(step => `${step.id}:${step.status}`);
}

{
  const { result, calls } = await runAgentic();
  assert.equal(result.ok, true);
  assert.equal(result.status, 'passed');
  assert.equal(result.browserValidation.ok, true);
  assert.equal(result.review.verdict, 'ship');
  assert.equal(result.repairAttempts, 0);
  assert.deepEqual(stepIds(result), [
    'create_project:passed',
    'serve_project:passed',
    'smoke_test:passed',
    'browser_validate:passed',
    'review_project:passed',
  ]);
  assert.equal(calls.repair, 0);
}

{
  let smokeCalls = 0;
  const { result, calls } = await runAgentic({}, {
    smokeTestCodeProject: async () => {
      smokeCalls += 1;
      return smokeCalls === 1
        ? { ok: false, status: 200, message: 'intentional smoke failure', snippet: 'bad page' }
        : { ok: true, status: 200, message: 'fixed', snippet: '<!doctype html>' };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'passed_after_repair');
  assert.equal(calls.repair, 1);
  assert.ok(stepIds(result).includes('smoke_test:failed'));
  assert.ok(stepIds(result).includes('repair_project:passed'));
  assert.ok(stepIds(result).includes('retest_after_repair:passed'));
  assert.ok(stepIds(result).includes('browser_validate_after_repair:passed'));
  assert.ok(stepIds(result).includes('review_after_repair:passed'));
}

{
  let browserCalls = 0;
  const { result, calls } = await runAgentic({}, {
    browserValidateCodeProject: async () => {
      browserCalls += 1;
      return browserCalls === 1
        ? { ok: false, message: 'intentional browser failure', paintedPixels: 0, consoleErrors: ['boom'], interacted: false }
        : { ok: true, message: 'browser fixed', paintedPixels: 1400, consoleErrors: [], interacted: true };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'passed_after_repair');
  assert.equal(calls.repair, 1);
  assert.ok(stepIds(result).includes('browser_validate:failed'));
  assert.ok(stepIds(result).includes('browser_validate_after_repair:passed'));
  assert.ok(stepIds(result).includes('review_after_repair:passed'));
}

{
  let browserCalls = 0;
  let repairCalls = 0;
  let repairRequest = '';
  const { result } = await runAgentic({}, {
    browserValidateCodeProject: async () => {
      browserCalls += 1;
      return browserCalls === 1
        ? {
          ok: false,
          message: 'Tetris quality checks failed.',
          qualityProfile: 'tetris',
          qualityFailures: [
            { id: 'tetris_hud', label: 'Tetris HUD shows score, lines, and level', status: 'failed', severity: 'critical' },
            { id: 'tetris_next_piece', label: 'Tetris shows a next-piece preview or queue', status: 'failed', severity: 'critical' },
          ],
          qualityChecks: [
            { id: 'tetris_hud', label: 'Tetris HUD shows score, lines, and level', status: 'failed', severity: 'critical' },
            { id: 'tetris_next_piece', label: 'Tetris shows a next-piece preview or queue', status: 'failed', severity: 'critical' },
          ],
          paintedPixels: 1200,
          visibleCanvasCount: 1,
          gridCellCount: 0,
          consoleErrors: [],
          canvasChanged: false,
          interacted: true,
        }
        : { ok: true, message: 'browser fixed', qualityProfile: 'tetris', qualityFailures: [], paintedPixels: 1800, consoleErrors: [], interacted: true };
    },
    runCodeProject: async args => {
      if (args.modifyExisting) {
        repairCalls += 1;
        repairRequest = args.request;
      }
      return { ok: true, projectId: args.projectName || 'workflow-test', generator: 'codex', files: ['index.html', 'styles.css', 'app.js'] };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(repairCalls, 1);
  assert.match(repairRequest, /qualityFailures/);
  assert.match(repairRequest, /Tetris HUD shows score, lines, and level/);
  assert.match(repairRequest, /Tetris shows a next-piece preview or queue/);
  assert.ok(stepIds(result).includes('browser_validate:failed'));
  assert.ok(stepIds(result).includes('browser_validate_after_repair:passed'));
}

{
  let reviewCalls = 0;
  const { result, calls } = await runAgentic({}, {
    runOpenAISpecialist: async () => {
      reviewCalls += 1;
      return reviewCalls === 1
        ? { ok: true, output: { overallVerdict: 'fix-then-ship', findings: [{ severity: 'major', message: 'missing control' }] } }
        : { ok: true, output: { overallVerdict: 'ship', findings: [] } };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'passed_after_repair');
  assert.equal(calls.repair, 1);
  assert.ok(stepIds(result).includes('review_project:failed'));
  assert.ok(stepIds(result).includes('browser_validate_after_repair:passed'));
  assert.ok(stepIds(result).includes('review_after_repair:passed'));
}

{
  let browserCalls = 0;
  const { result, calls } = await runAgentic({}, {
    browserValidateCodeProject: async () => {
      browserCalls += 1;
      return browserCalls === 1
        ? { ok: false, message: 'initial browser failure', paintedPixels: 0, consoleErrors: ['boom'], interacted: false }
        : { ok: false, message: 'still broken after repair', paintedPixels: 0, consoleErrors: ['boom'], interacted: false };
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.equal(calls.repair, 1);
  assert.ok(stepIds(result).includes('browser_validate_after_repair:failed'));
}

{
  let reviewCalls = 0;
  const { result, calls } = await runAgentic({}, {
    runOpenAISpecialist: async () => {
      reviewCalls += 1;
      return { ok: true, output: { overallVerdict: 'fix-then-ship', findings: [{ severity: 'major', message: `review fail ${reviewCalls}` }] } };
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.equal(calls.repair, 1);
  assert.ok(stepIds(result).includes('review_after_repair:failed'));
}

{
  const { result, calls } = await runAgentic({ maxRepairAttempts: 0 }, {
    smokeTestCodeProject: async () => ({ ok: false, status: 500, message: 'always broken', snippet: 'broken' }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.equal(calls.repair, 0);
  assert.equal(result.recommendation?.kind, 'repair_limit_reached');
}

{
  const tools = baseTools({
    listCodeProjects: async () => ({ ok: true, projects: [{ id: 'existing-app', title: 'Existing App', path: '/tmp/existing-app' }] }),
  });
  const result = await runWorkflow('generated_app_check', { projectId: 'existing-app' }, tools);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'passed');
  assert.equal(result.browserValidation.ok, true);
  assert.deepEqual(stepIds(result), ['load_project:passed', 'serve_project:passed', 'smoke_test:passed', 'browser_validate:passed']);
}

{
  const tools = baseTools({
    listCodeProjects: async () => ({ ok: true, projects: [{ id: 'weak-tetris', title: 'Weak Tetris', path: '/tmp/weak-tetris', type: 'game' }] }),
    browserValidateCodeProject: async () => ({
      ok: false,
      message: 'Browser validation failed for weak-tetris: Tetris HUD shows score, lines, and level',
      qualityProfile: 'tetris',
      qualityFailures: [
        { id: 'tetris_hud', label: 'Tetris HUD shows score, lines, and level', status: 'failed', severity: 'critical' },
      ],
      paintedPixels: 900,
      visibleCanvasCount: 1,
      consoleErrors: [],
      interacted: true,
    }),
  });
  const result = await runWorkflow('generated_app_check', { projectId: 'weak-tetris' }, tools);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.ok(stepIds(result).includes('browser_validate:failed'));
  assert.equal(result.recommendation?.kind, 'repair_recommendation');
  assert.match(result.recommendation?.summary || '', /Tetris HUD shows score, lines, and level/);
}

console.log('Workflow smoke checks passed.');
