import fs from 'node:fs/promises';
import path from 'node:path';

export function publicWorkflowJob(job) {
  const startedAt = new Date(job.createdAt || Date.now()).getTime();
  const finishedAt = job.completedAt
    ? new Date(job.completedAt).getTime()
    : job.status === 'running'
      ? Date.now()
      : new Date(job.updatedAt || Date.now()).getTime();
  const elapsedSeconds = Math.max(0, Math.round((finishedAt - startedAt) / 1000));
  return {
    ok: job.status !== 'failed',
    jobId: job.jobId,
    workflow: job.workflow,
    status: job.status,
    phase: job.phase,
    message: job.message,
    spokenUpdate: job.spokenUpdate,
    projectId: job.projectId,
    url: job.url,
    steps: job.steps || [],
    result: job.result || null,
    error: job.error || '',
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt || '',
    logPath: job.logPath || '',
    elapsedSeconds,
    longRunning: job.status === 'running' && elapsedSeconds >= 45,
    deduped: Boolean(job.deduped),
  };
}

function stepToSpokenUpdate(step) {
  const labels = {
    create_project: 'Codex finished creating the project.',
    serve_project: step.url ? `The app is now running at ${step.url}.` : 'The app is being served locally.',
    smoke_test: step.status === 'passed' ? 'The page loaded successfully.' : 'The first smoke test failed, so I am preparing a repair pass.',
    browser_validate: step.status === 'passed' ? 'Browser validation passed. The app rendered and responded.' : 'Browser validation found a problem, so I am sending it back for repair.',
    review_project: step.status === 'passed' ? 'The OpenAI reviewer approved the app.' : 'The reviewer found an issue, so I am running a bounded repair pass.',
    repair_project: step.status === 'passed' ? 'Codex completed the repair pass.' : 'The repair pass did not complete cleanly.',
    retest_after_repair: step.status === 'passed' ? 'The repaired app passed its retest.' : 'The repaired app still needs attention.',
    browser_validate_after_repair: step.status === 'passed' ? 'The repaired app passed browser validation.' : 'The repaired app still failed browser validation.',
    review_after_repair: step.status === 'passed' ? 'The reviewer approved the repaired app.' : 'The reviewer still found issues after repair.',
  };
  return labels[step.id] || `${step.id} ${step.status}.`;
}

function workflowStartedUpdate(workflow) {
  return workflow === 'agentic_app_creation'
    ? 'I have started app creation. Codex is building the project now.'
    : `I have started ${workflow.replace(/_/g, ' ')}. I will keep you updated as each stage finishes.`;
}

function workflowWaitingUpdate(job) {
  const elapsedSeconds = Math.max(1, Math.round((Date.now() - new Date(job.createdAt).getTime()) / 1000));
  return {
    elapsedSeconds,
    spokenUpdate: 'Codex is still building the project.',
  };
}

function normalizeWorkflowText(value = '') {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\w\s'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function workflowKnownSubject(normalized = '', projectType = '') {
  const subjects = [
    ['frogger', /\bfrogger\b/, ['game', 'static-app', '']],
    ['tetris', /\btetris\b/, ['game', 'static-app', '']],
    ['snake', /\bsnake\b/, ['game', 'static-app', '']],
    ['pong', /\bpong\b/, ['game', 'static-app', '']],
    ['breakout', /\bbreakout\b/, ['game', 'static-app', '']],
    ['chess', /\bchess\b/, ['game', 'static-app', '']],
    ['checkers', /\bcheckers\b/, ['game', 'static-app', '']],
    ['flappy-bird', /\bflappy\s+bird\b/, ['game', 'static-app', '']],
    ['calculator', /\bcalculator\b/, ['tool', 'static-app', '']],
    ['converter', /\bconverter\b/, ['tool', 'static-app', '']],
  ];
  const match = subjects.find(([_subject, pattern, types]) => (
    types.includes(projectType) && pattern.test(normalized)
  ));
  return match?.[0] || '';
}

function fallbackWorkflowSubject(value = '') {
  return normalizeWorkflowText(value)
    .replace(/\b(uh|um|hey|jasper|please|can you|could you|would you|for me|run it locally|i can run locally|locally)\b/g, ' ')
    .replace(/\b(build|create|make|generate|develop|code|scaffold|prototype|design|start|spin up|put together|mock up|wire up|run|open)\b/g, ' ')
    .replace(/\b(a|an|the|new|simple|quick|small|basic|polished|usable|responsive|classic)\b/g, ' ')
    .replace(/\b(app|application|tool|game|website|web site|site|dashboard|prototype|demo|page|interface|widget)\b/g, ' ')
    .replace(/\b(and|or|to|for|about|called|named|play|with|using|that|this)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'workflow';
}

function workflowDedupeKey(workflow, args = {}) {
  const explicit = String(args.dedupeKey || args.dedupe_key || '').trim();
  if (explicit) return explicit;
  if (workflow !== 'agentic_app_creation') return '';
  const projectType = normalizeWorkflowText(args.projectType || args.project_type || '');
  const combined = normalizeWorkflowText([
    args.projectName,
    args.name,
    args.title,
    args.request,
    args.prompt,
    args.description,
  ].filter(Boolean).join(' '));
  const subject = workflowKnownSubject(combined, projectType) || fallbackWorkflowSubject(combined);
  return `${workflow}:${projectType || 'static-app'}:${subject}`;
}

function cleanForLog(value) {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

export function createWorkflowJobStore({
  jobsIndexPath,
  logsDir,
  createId,
  runWorkflow,
  toolBundle,
  atomicWriteFile,
  notify = async () => undefined,
}) {
  const jobs = new Map();

  async function appendWorkflowLog(job, event, data = {}) {
    if (!job.logPath) return;
    const entry = {
      at: new Date().toISOString(),
      jobId: job.jobId,
      workflow: job.workflow,
      event,
      phase: job.phase,
      status: job.status,
      data: cleanForLog(data),
    };
    await fs.mkdir(path.dirname(job.logPath), { recursive: true });
    await fs.appendFile(job.logPath, `${JSON.stringify(entry)}\n`);
  }

  function workflowCompletionNotification(job) {
    const failed = job.status === 'failed';
    return {
      type: failed ? 'workflow.failed' : 'workflow.completed',
      source: 'workflow',
      title: failed ? 'Workflow Failed' : 'Workflow Completed',
      message: job.spokenUpdate || job.message || `Workflow "${job.workflow}" finished.`,
      spokenText: job.spokenUpdate || job.message || `Workflow "${job.workflow}" finished.`,
      priority: failed ? 'time_sensitive' : 'normal',
      dedupeKey: `workflow:${job.jobId}:finished`,
      metadata: {
        jobId: job.jobId,
        workflow: job.workflow,
        projectId: job.projectId || '',
        url: job.url || '',
        status: job.status,
        phase: job.phase || '',
      },
    };
  }

  function workflowStartedNotification(job) {
    return {
      type: 'workflow.started',
      source: 'workflow',
      title: 'Workflow Started',
      message: job.spokenUpdate || job.message || `Workflow "${job.workflow}" started.`,
      spokenText: job.spokenUpdate || job.message || `Workflow "${job.workflow}" started.`,
      priority: 'normal',
      dedupeKey: `workflow:${job.jobId}:started`,
      metadata: {
        jobId: job.jobId,
        workflow: job.workflow,
        projectId: job.projectId || '',
        url: job.url || '',
        status: job.status,
        phase: job.phase || '',
      },
    };
  }

  async function persistJobs() {
    const records = [...jobs.values()]
      .map(publicWorkflowJob)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .slice(0, 50);
    await atomicWriteFile(jobsIndexPath, `${JSON.stringify(records, null, 2)}\n`);
  }

  async function restoreJobs() {
    const text = await fs.readFile(jobsIndexPath, 'utf8').catch(() => '[]');
    let records = [];
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) records = parsed;
    } catch {
      records = [];
    }

    for (const record of records) {
      if (!record?.jobId) continue;
      const wasRunning = record.status === 'running';
      const restored = {
        ...record,
        status: wasRunning ? 'failed' : record.status,
        phase: wasRunning ? 'interrupted' : record.phase,
        message: wasRunning
          ? `Workflow "${record.workflow}" was interrupted when the local agent restarted.`
          : record.message,
        spokenUpdate: wasRunning
          ? `The previous ${String(record.workflow || 'workflow').replace(/_/g, ' ')} run was interrupted when I restarted.`
          : record.spokenUpdate,
        error: wasRunning ? 'Interrupted by local-agent restart.' : (record.error || ''),
        updatedAt: wasRunning ? new Date().toISOString() : record.updatedAt,
        completedAt: wasRunning ? new Date().toISOString() : (record.completedAt || ''),
      };
      jobs.set(restored.jobId, restored);
      if (wasRunning) {
        await appendWorkflowLog(restored, 'interrupted_on_restore');
      }
    }
    if (records.some(record => record?.status === 'running')) {
      await persistJobs().catch(() => {});
    }
  }

  async function startJob(args = {}) {
    const workflow = String(args.workflow || '').trim();
    if (!workflow) return { ok: false, message: 'start_workflow requires a workflow name.' };
    const dedupeKey = workflowDedupeKey(workflow, args);
    if (dedupeKey) {
      const existing = [...jobs.values()].find(job => (
        job.status === 'running' &&
        job.workflow === workflow &&
        job.dedupeKey === dedupeKey
      ));
      if (existing) {
        existing.updatedAt = new Date().toISOString();
        existing.message = `Workflow "${workflow}" is already running.`;
        existing.spokenUpdate = 'I am already building that in the background.';
        await appendWorkflowLog(existing, 'deduped_start', { args, dedupeKey }).catch(() => {});
        await persistJobs().catch(() => {});
        return {
          ...publicWorkflowJob({ ...existing, deduped: true }),
          message: existing.message,
        };
      }
    }
    const jobId = createId('workflow');
    const now = new Date().toISOString();
    const job = {
      jobId,
      workflow,
      status: 'running',
      phase: workflow === 'agentic_app_creation' ? 'create_project' : 'starting',
      message: `Workflow "${workflow}" started.`,
      spokenUpdate: workflowStartedUpdate(workflow),
      projectId: '',
      url: '',
      steps: [],
      result: null,
      error: '',
      createdAt: now,
      updatedAt: now,
      completedAt: '',
      logPath: path.join(logsDir, `${jobId}.jsonl`),
      dedupeKey,
      suppressNotifications: args.suppressNotifications === true || args.suppress_notifications === true,
    };
    jobs.set(jobId, job);
    await appendWorkflowLog(job, 'started', { args });
    if (!job.suppressNotifications) {
      await notify(workflowStartedNotification(job)).catch(() => {});
    }
    await persistJobs().catch(() => {});

    runWorkflow(workflow, args, toolBundle((step, steps) => {
      job.steps = steps;
      job.phase = step.id;
      job.projectId = step.projectId || job.projectId;
      job.url = step.url || job.url;
      job.message = `${step.id} ${step.status}.`;
      job.spokenUpdate = stepToSpokenUpdate(step);
      job.updatedAt = new Date().toISOString();
      appendWorkflowLog(job, 'step', { step }).catch(() => {});
      persistJobs().catch(() => {});
    })).then(result => {
      job.result = result;
      job.status = result.ok ? 'completed' : 'failed';
      job.phase = result.status || job.phase;
      job.projectId = result.projectId || job.projectId;
      job.url = result.url || job.url;
      job.message = result.message || `Workflow "${workflow}" finished.`;
      job.spokenUpdate = result.ok
        ? `Done. The workflow completed${job.url ? ` and the app is ready at ${job.url}` : ''}.`
        : `The workflow stopped with a problem: ${result.error || result.message || 'unknown error'}.`;
      job.error = result.error || '';
      job.updatedAt = new Date().toISOString();
      job.completedAt = job.updatedAt;
      appendWorkflowLog(job, 'completed', { result }).catch(() => {});
      if (!job.suppressNotifications) {
        notify(workflowCompletionNotification(job)).catch(() => {});
      }
      persistJobs().catch(() => {});
    }).catch(error => {
      job.status = 'failed';
      job.phase = 'failed';
      job.message = `Workflow "${workflow}" failed.`;
      job.spokenUpdate = `The workflow failed: ${error instanceof Error ? error.message : String(error)}.`;
      job.error = error instanceof Error ? error.message : String(error);
      job.updatedAt = new Date().toISOString();
      job.completedAt = job.updatedAt;
      appendWorkflowLog(job, 'failed', { error: job.error }).catch(() => {});
      if (!job.suppressNotifications) {
        notify(workflowCompletionNotification(job)).catch(() => {});
      }
      persistJobs().catch(() => {});
    });

    return { ...publicWorkflowJob(job), message: job.message };
  }

  function getStatus(args = {}) {
    const jobId = String(args.jobId || '').trim();
    if (!jobId) return { ok: false, message: 'get_workflow_status requires jobId.' };
    const job = jobs.get(jobId);
    if (!job) return { ok: false, message: `Workflow job "${jobId}" was not found.` };
    if (job.status === 'running' && (!job.steps || job.steps.length === 0)) {
      const waiting = workflowWaitingUpdate(job);
      job.phase = job.phase || 'create_project';
      job.message = `Workflow "${job.workflow}" is still running.`;
      job.spokenUpdate = waiting.spokenUpdate;
      job.updatedAt = new Date().toISOString();
      appendWorkflowLog(job, 'polled_waiting_for_first_step', { elapsedSeconds: waiting.elapsedSeconds }).catch(() => {});
      persistJobs().catch(() => {});
    }
    return { ...publicWorkflowJob(job), message: job.message };
  }

  function listJobs(args = {}) {
    const limit = Math.max(1, Math.min(20, Number(args.limit || 8)));
    const projectId = String(args.projectId || '').trim();
    const records = [...jobs.values()]
      .filter(job => {
        if (!projectId) return true;
        if (job.projectId === projectId || job.result?.projectId === projectId) return true;
        return Array.isArray(job.steps) && job.steps.some(step => step?.projectId === projectId);
      })
      .map(job => {
        if (job.status === 'running' && (!job.steps || job.steps.length === 0)) {
          const waiting = workflowWaitingUpdate(job);
          job.phase = job.phase || 'create_project';
          job.message = `Workflow "${job.workflow}" is still running.`;
          job.spokenUpdate = waiting.spokenUpdate;
        }
        return job;
      })
      .map(publicWorkflowJob)
      .sort((a, b) => {
        if (a.status === 'running' && b.status !== 'running') return -1;
        if (a.status !== 'running' && b.status === 'running') return 1;
        return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      })
      .slice(0, limit);
    return {
      ok: true,
      message: `Found ${records.length} workflow job${records.length === 1 ? '' : 's'}.`,
      jobs: records,
    };
  }

  return {
    startJob,
    getStatus,
    listJobs,
    restoreJobs,
    persistJobs,
    publicWorkflowJob,
  };
}
