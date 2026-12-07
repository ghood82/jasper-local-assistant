// LangGraph runtime shell for Jasper.
//
// Owns durable, multi-step workflow orchestration. Workflows compose existing
// local-agent actions (e.g. serveCodeProject, smokeTestCodeProject) — they
// never talk to the filesystem or shell directly. The local agent remains the
// only mutation boundary; LangGraph only sequences calls into it.
//
// All LangGraph imports are dynamic so a missing dependency cannot break the
// local-agent process.

import { isLangGraphReady } from './adapters.mjs';

let cachedRuntime = null;

async function loadLangGraph() {
  if (cachedRuntime) return cachedRuntime;
  if (!(await isLangGraphReady())) {
    throw new Error('LangGraph is not installed or ready.');
  }
  const lg = await import('@langchain/langgraph');
  cachedRuntime = {
    StateGraph: lg.StateGraph,
    Annotation: lg.Annotation,
    START: lg.START,
    END: lg.END,
  };
  return cachedRuntime;
}

function nowIso() {
  return new Date().toISOString();
}

function recordStep(state, id, status, data = {}) {
  const steps = Array.isArray(state.steps) ? state.steps.slice() : [];
  steps.push({ id, status, at: nowIso(), ...data });
  return steps;
}

function makeStepRecorder(tools = {}) {
  return (state, id, status, data = {}) => {
    const steps = recordStep(state, id, status, data);
    const latest = steps[steps.length - 1];
    if (typeof tools.onStep === 'function') {
      try {
        tools.onStep(latest, steps);
      } catch {
        // Progress callbacks are advisory; workflow state remains authoritative.
      }
    }
    return steps;
  };
}

// Workflow: generated_app_check
//
// Composes existing local-agent helpers via the `tools` injection passed by
// the caller. Returns a structured pass/fail report and, on failure, a
// recommendation only — it does not edit files. Repair execution is reserved
// for a later workflow with explicit user approval.

async function buildGeneratedAppCheckGraph(tools) {
  const { StateGraph, Annotation, START, END } = await loadLangGraph();
  const step = makeStepRecorder(tools);

  const stateSchema = Annotation.Root({
    projectId: Annotation(),
    projectType: Annotation(),
    project: Annotation(),
    serve: Annotation(),
    smoke: Annotation(),
    browserValidation: Annotation(),
    steps: Annotation({
      reducer: (left, right) => (Array.isArray(right) ? right : left),
      default: () => [],
    }),
    status: Annotation(),
    url: Annotation(),
    recommendation: Annotation(),
    error: Annotation(),
  });

  const graph = new StateGraph(stateSchema)
    .addNode('load_project', async (state) => {
      const list = await tools.listCodeProjects();
      const projects = Array.isArray(list?.projects) ? list.projects : [];
      const project = projects.find((p) => p.id === state.projectId);
      if (!project) {
        return {
          steps: step(state, 'load_project', 'failed', {
            reason: `Project "${state.projectId}" not found.`,
          }),
          status: 'failed',
          error: `Project "${state.projectId}" not found.`,
        };
      }
      return {
        project,
        projectType: project.type || state.projectType,
        steps: step(state, 'load_project', 'passed', {
          title: project.title,
          path: project.path,
          type: project.type,
        }),
      };
    })
    .addNode('serve_project', async (state) => {
      if (state.status === 'failed') return {};
      const result = await tools.serveCodeProject({ projectId: state.projectId });
      if (!result?.ok) {
        return {
          steps: step(state, 'serve_project', 'failed', { reason: result?.message }),
          status: 'failed',
          error: result?.message || 'Failed to serve project.',
        };
      }
      return {
        serve: result,
        url: result.url,
        steps: step(state, 'serve_project', 'passed', { url: result.url }),
      };
    })
    .addNode('smoke_test', async (state) => {
      if (state.status === 'failed') return {};
      const result = await tools.smokeTestCodeProject({ projectId: state.projectId });
      const passed = Boolean(result?.ok);
      return {
        smoke: result,
        status: passed ? 'passed' : 'failed',
        url: result?.url || state.url,
        error: passed ? state.error : (result?.message || 'Smoke test failed.'),
        steps: step(state, 'smoke_test', passed ? 'passed' : 'failed', {
          httpStatus: result?.status,
          snippet: result?.snippet?.slice?.(0, 160),
        }),
      };
    })
    .addNode('browser_validate', async (state) => {
      if (state.status === 'failed') return {};
      if (typeof tools.browserValidateCodeProject !== 'function') {
        return {
          steps: step(state, 'browser_validate', 'skipped', {
            reason: 'browser validator unavailable',
          }),
        };
      }
      const result = await tools.browserValidateCodeProject({
        projectId: state.projectId,
        projectType: state.projectType,
        autoServe: false,
        captureScreenshot: true,
      });
      const passed = Boolean(result?.ok);
      return {
        browserValidation: result,
        status: passed ? 'passed' : 'failed',
        error: passed ? state.error : (result?.message || 'Browser validation failed.'),
        steps: step(state, 'browser_validate', passed ? 'passed' : 'failed', {
          qualityProfile: result?.qualityProfile,
          qualityFailures: Array.isArray(result?.qualityFailures) ? result.qualityFailures.length : 0,
          paintedPixels: result?.paintedPixels,
          visibleCanvasCount: result?.visibleCanvasCount,
          gridCellCount: result?.gridCellCount,
          canvasChanged: Boolean(result?.canvasChanged),
          consoleErrors: Array.isArray(result?.consoleErrors) ? result.consoleErrors.length : 0,
          interacted: Boolean(result?.interacted),
          screenshotPath: result?.screenshotPath || '',
          screenshotUrl: result?.screenshotUrl || '',
        }),
      };
    })
    .addNode('summarize', async (state) => {
      if (state.status === 'failed') {
        const reasonParts = [];
        if (state.smoke && !state.smoke.ok) {
          reasonParts.push(`smoke test failed (status ${state.smoke.status || 'n/a'})`);
        }
        if (state.browserValidation && !state.browserValidation.ok) {
          const qualityFailures = Array.isArray(state.browserValidation.qualityFailures)
            ? state.browserValidation.qualityFailures.map(check => check.label || check.id).filter(Boolean)
            : [];
          reasonParts.push(`browser validation failed${qualityFailures.length ? ` (${qualityFailures.join('; ')})` : ''}`);
        }
        if (state.error) reasonParts.push(state.error);
        return {
          recommendation: {
            kind: 'repair_recommendation',
            projectId: state.projectId,
            summary: `Generated app "${state.projectId}" failed checks: ${reasonParts.join('; ') || 'unknown reason'}.`,
            suggestedNextSteps: [
              'Inspect project files for syntax or asset errors.',
              'Re-run smoke test after edits.',
              'If repeatedly broken, request a Codex repair pass via the codex_code_project action.',
            ],
          },
        };
      }
      return {};
    });

  graph.addEdge(START, 'load_project');
  graph.addEdge('load_project', 'serve_project');
  graph.addEdge('serve_project', 'smoke_test');
  graph.addEdge('smoke_test', 'browser_validate');
  graph.addEdge('browser_validate', 'summarize');
  graph.addEdge('summarize', END);

  return graph.compile();
}

function clampRepairAttempts(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 1;
  return Math.min(Math.floor(num), 2);
}

function buildRepairRequest(state) {
  const original = String(state.request || '').trim();
  const smoke = state.smoke || {};
  const browserValidation = state.browserValidation || {};
  const review = state.review || {};
  const reason = state.error || smoke.message || 'Generated app failed smoke testing.';
  const snippet = smoke.snippet ? `\n\nSmoke-test response snippet:\n${String(smoke.snippet).slice(0, 700)}` : '';
  const browserNotes = browserValidation.message
    ? `\n\nBrowser validation:\n${browserValidation.message}\n${JSON.stringify({
      qualityProfile: browserValidation.qualityProfile,
      qualityFailures: browserValidation.qualityFailures,
      qualityChecks: Array.isArray(browserValidation.qualityChecks)
        ? browserValidation.qualityChecks.filter(check => check.status === 'failed').slice(0, 8)
        : [],
      paintedPixels: browserValidation.paintedPixels,
      visibleCanvasCount: browserValidation.visibleCanvasCount,
      gridCellCount: browserValidation.gridCellCount,
      canvasChanged: browserValidation.canvasChanged,
      consoleErrors: browserValidation.consoleErrors,
      interacted: browserValidation.interacted,
    }, null, 2)}`
    : '';
  const reviewNotes = review.output
    ? `\n\nReviewer findings:\n${JSON.stringify(review.output, null, 2).slice(0, 1600)}`
    : '';
  return `Repair the existing generated app so it works correctly and feels polished.

Original user request:
${original}

Failure to fix:
${reason}${snippet}${browserNotes}${reviewNotes}

Keep the same project. Fix broken HTML/CSS/JS, missing handlers, layout problems, unplayable interactions, or obvious UX flaws. Do not remove useful existing functionality.`;
}

function reviewRequiresRepair(reviewResult) {
  if (!reviewResult?.ok || !reviewResult.output) return false;
  const output = reviewResult.output;
  if (output.overallVerdict && output.overallVerdict !== 'ship') return true;
  const findings = Array.isArray(output.findings) ? output.findings : [];
  return findings.some(finding => ['critical', 'major'].includes(finding?.severity));
}

function summarizeReviewFailure(reviewResult) {
  const output = reviewResult?.output || {};
  const verdict = output.overallVerdict ? `verdict ${output.overallVerdict}` : 'review requested changes';
  const findings = Array.isArray(output.findings) ? output.findings : [];
  const top = findings.find(finding => ['critical', 'major'].includes(finding?.severity)) || findings[0];
  return top?.message ? `${verdict}: ${top.message}` : verdict;
}

function summarizeBrowserValidation(result) {
  if (!result || typeof result !== 'object') return null;
  const qualityChecks = Array.isArray(result.qualityChecks) ? result.qualityChecks : [];
  const qualityFailures = Array.isArray(result.qualityFailures) ? result.qualityFailures : [];
  return {
    ok: Boolean(result.ok),
    message: result.message || '',
    qualityProfile: result.qualityProfile || '',
    qualityChecks,
    qualityFailures,
    paintedPixels: result.paintedPixels,
    visibleCanvasCount: result.visibleCanvasCount,
    gridCellCount: result.gridCellCount,
    canvasChanged: Boolean(result.canvasChanged),
    consoleErrors: Array.isArray(result.consoleErrors) ? result.consoleErrors : [],
    interacted: Boolean(result.interacted),
    screenshotPath: result.screenshotPath || '',
    screenshotUrl: result.screenshotUrl || '',
  };
}

function summarizeReview(result) {
  if (!result || typeof result !== 'object') return null;
  const output = result.output || {};
  const findings = Array.isArray(output.findings) ? output.findings : [];
  return {
    ok: Boolean(result.ok),
    message: result.message || '',
    verdict: output.overallVerdict || '',
    summary: output.summary || '',
    findings,
  };
}

// Workflow: agentic_app_creation
//
// Creates an app with a local code agent, serves it, smoke-tests it, and performs a
// bounded repair pass if the smoke test fails. This workflow still
// calls only local-agent tools; LangGraph owns sequencing, not raw filesystem or
// shell mutation.

async function buildAgenticAppCreationGraph(tools) {
  const { StateGraph, Annotation, START, END } = await loadLangGraph();
  const step = makeStepRecorder(tools);
  const generatorLabel = String(tools.codeProjectGeneratorLabel || (
    typeof tools.runCodeProject === 'function' || typeof tools.runCodexCodeProject === 'function'
      ? 'Codex'
      : 'Claude Code'
  ));
  const runCodeProject = async (args) => {
    if (typeof tools.runCodeProject === 'function') return tools.runCodeProject(args);
    if (typeof tools.runCodexCodeProject === 'function') return tools.runCodexCodeProject(args);
    return tools.runClaudeCodeProject(args);
  };

  const stateSchema = Annotation.Root({
    projectName: Annotation(),
    projectId: Annotation(),
    projectType: Annotation(),
    request: Annotation(),
    overwrite: Annotation(),
    port: Annotation(),
    create: Annotation(),
    serve: Annotation(),
    smoke: Annotation(),
    browserValidation: Annotation(),
    review: Annotation(),
    repair: Annotation(),
    repairAttempts: Annotation({
      reducer: (_left, right) => Number(right || 0),
      default: () => 0,
    }),
    maxRepairAttempts: Annotation(),
    steps: Annotation({
      reducer: (left, right) => (Array.isArray(right) ? right : left),
      default: () => [],
    }),
    status: Annotation(),
    url: Annotation(),
    error: Annotation(),
    recommendation: Annotation(),
  });

  const graph = new StateGraph(stateSchema)
    .addNode('create_project', async (state) => {
      const result = await runCodeProject({
        projectName: state.projectName,
        projectType: state.projectType || 'static-app',
        request: state.request,
        overwrite: state.overwrite === true,
        modifyExisting: state.modifyExisting === true,
      });
      if (!result?.ok) {
        return {
          create: result,
          projectId: result?.projectId || state.projectId || '',
          status: 'failed',
          error: result?.message || `${generatorLabel} failed to create the project.`,
          steps: step(state, 'create_project', 'failed', {
            reason: result?.message,
            projectId: result?.projectId,
            generator: result?.generator || generatorLabel,
          }),
        };
      }
      return {
        create: result,
        projectId: result.projectId,
        status: 'created',
        steps: step(state, 'create_project', 'passed', {
          projectId: result.projectId,
          generator: result?.generator || generatorLabel,
          files: Array.isArray(result.files) ? result.files.length : undefined,
        }),
      };
    })
    .addNode('serve_project', async (state) => {
      if (state.status === 'failed') return {};
      const result = await tools.serveCodeProject({ projectId: state.projectId, port: state.port });
      if (!result?.ok) {
        return {
          serve: result,
          status: 'failed',
          error: result?.message || 'Failed to serve generated app.',
          steps: step(state, 'serve_project', 'failed', { reason: result?.message }),
        };
      }
      return {
        serve: result,
        url: result.url,
        status: 'served',
        steps: step(state, 'serve_project', 'passed', { url: result.url }),
      };
    })
    .addNode('smoke_test', async (state) => {
      if (state.status === 'failed') return {};
      const result = await tools.smokeTestCodeProject({ projectId: state.projectId, autoServe: false });
      const passed = Boolean(result?.ok);
      return {
        smoke: result,
        status: passed ? 'passed' : 'needs_repair',
        url: result?.url || state.url,
        error: passed ? '' : (result?.message || 'Smoke test failed.'),
        steps: step(state, 'smoke_test', passed ? 'passed' : 'failed', {
          httpStatus: result?.status,
          snippet: result?.snippet?.slice?.(0, 160),
        }),
      };
    })
    .addNode('browser_validate', async (state) => {
      if (state.status !== 'passed') return {};
      if (typeof tools.browserValidateCodeProject !== 'function') {
        return {
          steps: step(state, 'browser_validate', 'skipped', {
            reason: 'browser validator unavailable',
          }),
        };
      }
      const result = await tools.browserValidateCodeProject({
        projectId: state.projectId,
        projectType: state.projectType,
        autoServe: false,
        captureScreenshot: true,
      });
      const passed = Boolean(result?.ok);
      return {
        browserValidation: result,
        status: passed ? 'passed' : 'needs_repair',
        error: passed ? '' : (result?.message || 'Browser validation failed.'),
        steps: step(state, 'browser_validate', passed ? 'passed' : 'failed', {
          qualityProfile: result?.qualityProfile,
          qualityFailures: Array.isArray(result?.qualityFailures) ? result.qualityFailures.length : 0,
          paintedPixels: result?.paintedPixels,
          visibleCanvasCount: result?.visibleCanvasCount,
          gridCellCount: result?.gridCellCount,
          canvasChanged: Boolean(result?.canvasChanged),
          consoleErrors: Array.isArray(result?.consoleErrors) ? result.consoleErrors.length : 0,
          interacted: Boolean(result?.interacted),
          screenshotPath: result?.screenshotPath || '',
          screenshotUrl: result?.screenshotUrl || '',
        }),
      };
    })
    .addNode('review_project', async (state) => {
      if (state.status !== 'passed') return {};
      if (typeof tools.runOpenAISpecialist !== 'function') {
        return {
          steps: step(state, 'review_project', 'skipped', {
            reason: 'OpenAI specialist tool is unavailable',
          }),
        };
      }
      const result = await tools.runOpenAISpecialist('generated_app_reviewer', {
        projectId: state.projectId,
      });
      if (!result?.ok) {
        return {
          review: result,
          steps: step(state, 'review_project', 'skipped', {
            reason: result?.message || 'reviewer unavailable',
          }),
        };
      }
      const needsRepair = reviewRequiresRepair(result);
      return {
        review: result,
        status: needsRepair ? 'needs_repair' : 'passed',
        error: needsRepair ? summarizeReviewFailure(result) : '',
        steps: step(state, 'review_project', needsRepair ? 'failed' : 'passed', {
          verdict: result.output?.overallVerdict || 'unknown',
          findings: Array.isArray(result.output?.findings) ? result.output.findings.length : 0,
        }),
      };
    })
    .addNode('repair_project', async (state) => {
      if (state.status !== 'needs_repair') return {};
      const attempts = Number(state.repairAttempts || 0);
      const maxAttempts = clampRepairAttempts(state.maxRepairAttempts);
      if (attempts >= maxAttempts) {
        return {
          status: 'failed',
          recommendation: {
            kind: 'repair_limit_reached',
            projectId: state.projectId,
            summary: `Generated app "${state.projectId}" failed smoke testing after ${attempts} repair attempt${attempts === 1 ? '' : 's'}.`,
            suggestedNextSteps: [
              'Inspect the generated app manually.',
              `Run a focused ${generatorLabel} repair with the smoke-test failure details.`,
            ],
          },
          steps: step(state, 'repair_project', 'skipped', {
            reason: 'repair limit reached',
            attempts,
            maxAttempts,
          }),
        };
      }

      const result = await runCodeProject({
        projectName: state.projectId || state.projectName,
        projectType: state.projectType || 'static-app',
        request: buildRepairRequest(state),
        modifyExisting: true,
      });
      if (!result?.ok) {
        return {
          repair: result,
          repairAttempts: attempts + 1,
          status: 'failed',
          error: result?.message || `${generatorLabel} repair failed.`,
          steps: step(state, 'repair_project', 'failed', {
            reason: result?.message,
            attempts: attempts + 1,
            generator: result?.generator || generatorLabel,
          }),
        };
      }
      return {
        repair: result,
        repairAttempts: attempts + 1,
        status: 'repaired',
        steps: step(state, 'repair_project', 'passed', {
          attempts: attempts + 1,
          generator: result?.generator || generatorLabel,
          files: Array.isArray(result.files) ? result.files.length : undefined,
        }),
      };
    })
    .addNode('retest_after_repair', async (state) => {
      if (state.status !== 'repaired') return {};
      const result = await tools.smokeTestCodeProject({ projectId: state.projectId, autoServe: false });
      const passed = Boolean(result?.ok);
      return {
        smoke: result,
        status: passed ? 'passed_after_repair' : 'failed',
        url: result?.url || state.url,
        error: passed ? '' : (result?.message || 'Smoke test still failed after repair.'),
        steps: step(state, 'retest_after_repair', passed ? 'passed' : 'failed', {
          httpStatus: result?.status,
          snippet: result?.snippet?.slice?.(0, 160),
        }),
        recommendation: passed ? null : {
          kind: 'manual_review_recommended',
          projectId: state.projectId,
          summary: `Generated app "${state.projectId}" still failed smoke testing after repair.`,
          suggestedNextSteps: [
            'Run generated_app_reviewer for a structured review.',
            `Ask ${generatorLabel} for a focused repair using the latest failure snippet.`,
          ],
        },
      };
    })
    .addNode('browser_validate_after_repair', async (state) => {
      if (state.status !== 'passed_after_repair') return {};
      if (typeof tools.browserValidateCodeProject !== 'function') {
        return {
          steps: step(state, 'browser_validate_after_repair', 'skipped', {
            reason: 'browser validator unavailable',
          }),
        };
      }
      const result = await tools.browserValidateCodeProject({
        projectId: state.projectId,
        projectType: state.projectType,
        autoServe: false,
        captureScreenshot: true,
      });
      const passed = Boolean(result?.ok);
      return {
        browserValidation: result,
        status: passed ? 'passed_after_repair' : 'failed',
        error: passed ? '' : (result?.message || 'Browser validation still failed after repair.'),
        steps: step(state, 'browser_validate_after_repair', passed ? 'passed' : 'failed', {
          qualityProfile: result?.qualityProfile,
          qualityFailures: Array.isArray(result?.qualityFailures) ? result.qualityFailures.length : 0,
          paintedPixels: result?.paintedPixels,
          visibleCanvasCount: result?.visibleCanvasCount,
          gridCellCount: result?.gridCellCount,
          canvasChanged: Boolean(result?.canvasChanged),
          consoleErrors: Array.isArray(result?.consoleErrors) ? result.consoleErrors.length : 0,
          interacted: Boolean(result?.interacted),
          screenshotPath: result?.screenshotPath || '',
          screenshotUrl: result?.screenshotUrl || '',
        }),
        recommendation: passed ? state.recommendation : {
          kind: 'manual_review_recommended',
          projectId: state.projectId,
          summary: `Generated app "${state.projectId}" still failed browser validation after repair.`,
          suggestedNextSteps: [
            'Inspect the generated app in the browser.',
            `Run a focused ${generatorLabel} repair using the browser validation failure details.`,
          ],
        },
      };
    })
    .addNode('review_after_repair', async (state) => {
      if (state.status !== 'passed_after_repair') return {};
      if (typeof tools.runOpenAISpecialist !== 'function') {
        return {
          steps: step(state, 'review_after_repair', 'skipped', {
            reason: 'OpenAI specialist tool is unavailable',
          }),
        };
      }
      const result = await tools.runOpenAISpecialist('generated_app_reviewer', {
        projectId: state.projectId,
      });
      if (!result?.ok) {
        return {
          review: result,
          steps: step(state, 'review_after_repair', 'skipped', {
            reason: result?.message || 'reviewer unavailable',
          }),
        };
      }
      const needsRepair = reviewRequiresRepair(result);
      return {
        review: result,
        status: needsRepair ? 'failed' : 'passed_after_repair',
        error: needsRepair ? summarizeReviewFailure(result) : '',
        steps: step(state, 'review_after_repair', needsRepair ? 'failed' : 'passed', {
          verdict: result.output?.overallVerdict || 'unknown',
          findings: Array.isArray(result.output?.findings) ? result.output.findings.length : 0,
        }),
        recommendation: needsRepair ? {
          kind: 'manual_review_recommended',
          projectId: state.projectId,
          summary: `Generated app "${state.projectId}" still had reviewer findings after repair.`,
          suggestedNextSteps: [
            'Inspect reviewer findings.',
            'Run another focused repair only with explicit approval.',
          ],
        } : state.recommendation,
      };
    });

  graph.addEdge(START, 'create_project');
  graph.addEdge('create_project', 'serve_project');
  graph.addEdge('serve_project', 'smoke_test');
  graph.addEdge('smoke_test', 'browser_validate');
  graph.addEdge('browser_validate', 'review_project');
  graph.addEdge('review_project', 'repair_project');
  graph.addEdge('repair_project', 'retest_after_repair');
  graph.addEdge('retest_after_repair', 'browser_validate_after_repair');
  graph.addEdge('browser_validate_after_repair', 'review_after_repair');
  graph.addEdge('review_after_repair', END);

  return graph.compile();
}

const WORKFLOWS = {
  generated_app_check: {
    description: 'Load → serve → smoke-test a generated app and recommend repair on failure.',
    requiredArgs: ['projectId'],
    build: buildGeneratedAppCheckGraph,
  },
  agentic_app_creation: {
    description: 'Create with Codex → serve locally → smoke-test → repair once if needed → retest.',
    requiredArgs: ['projectName', 'request'],
    build: buildAgenticAppCreationGraph,
  },
};

export function listWorkflows() {
  return Object.entries(WORKFLOWS).map(([name, def]) => ({
    name,
    description: def.description,
    requiredArgs: def.requiredArgs,
  }));
}

export async function runWorkflow(name, args = {}, tools = {}) {
  const def = WORKFLOWS[name];
  if (!def) {
    return { ok: false, message: `Unknown workflow: ${name}` };
  }
  if (!(await isLangGraphReady())) {
    return {
      ok: false,
      message: 'LangGraph runtime not available. Install @langchain/langgraph and @langchain/core.',
      workflow: name,
    };
  }
  for (const required of def.requiredArgs) {
    if (!args[required]) {
      return { ok: false, message: `Missing required argument: ${required}`, workflow: name };
    }
  }

  let app;
  try {
    app = await def.build(tools);
  } catch (error) {
    return {
      ok: false,
      message: `Failed to build workflow "${name}": ${error instanceof Error ? error.message : String(error)}`,
      workflow: name,
    };
  }

  try {
    const initial = { ...args, status: 'running', steps: [] };
    const result = await app.invoke(initial);
    const ok = result.status !== 'failed';
    return {
      ok,
      workflow: name,
      status: result.status || (ok ? 'passed' : 'failed'),
      projectId: result.projectId || args.projectId || '',
      message: ok
        ? `Workflow "${name}" completed.`
        : `Workflow "${name}" failed: ${result.error || 'unknown error'}`,
      steps: result.steps || [],
      url: result.url || '',
      projectType: result.projectType || args.projectType || '',
      browserValidation: summarizeBrowserValidation(result.browserValidation),
      review: summarizeReview(result.review),
      repairAttempts: Number(result.repairAttempts || 0),
      recommendation: result.recommendation || null,
      error: result.error || '',
    };
  } catch (error) {
    return {
      ok: false,
      workflow: name,
      status: 'failed',
      message: `Workflow "${name}" threw: ${error instanceof Error ? error.message : String(error)}`,
      steps: [],
    };
  }
}
