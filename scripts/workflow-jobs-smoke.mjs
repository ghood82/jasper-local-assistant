import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorkflowJobStore } from '../server/workflows/workflowJobs.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-workflow-jobs-'));
const jobsIndexPath = path.join(root, 'workflow-jobs.json');
const logsDir = path.join(root, 'logs');
let seq = 0;
const notifications = [];

const store = createWorkflowJobStore({
  jobsIndexPath,
  logsDir,
  createId: prefix => `${prefix}_${++seq}`,
  runWorkflow: async workflow => {
    if (workflow === 'slow_workflow' || workflow === 'agentic_app_creation') {
      return new Promise(() => {});
    }
    return {
      ok: true,
      workflow,
      status: 'passed',
      projectId: 'done-project',
      message: 'done',
      steps: [{ id: 'complete', status: 'passed' }],
      url: 'http://127.0.0.1:4100/',
    };
  },
  toolBundle: onStep => ({ onStep }),
  atomicWriteFile: async (filePath, content) => {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content);
  },
  notify: async payload => {
    notifications.push(payload);
  },
});

const slow = await store.startJob({ workflow: 'slow_workflow' });
const fast = await store.startJob({ workflow: 'fast_workflow' });
await new Promise(resolve => setTimeout(resolve, 20));

const listed = store.listJobs({ limit: 5 });
assert.equal(listed.ok, true);
assert.equal(listed.jobs[0].jobId, slow.jobId);
assert.equal(listed.jobs[0].status, 'running');
assert.match(listed.jobs[0].spokenUpdate, /Codex is still building/);
assert.equal(listed.jobs.some(job => job.workflow === 'fast_workflow' && job.status === 'completed'), true);

const projectJobs = store.listJobs({ projectId: 'done-project', limit: 5 });
assert.equal(projectJobs.ok, true);
assert.equal(projectJobs.jobs.length, 1);
assert.equal(projectJobs.jobs[0].projectId, 'done-project');
assert.equal(notifications.some(notification => (
  notification.type === 'workflow.completed' &&
  notification.dedupeKey === `workflow:${fast.jobId}:finished` &&
  /app is ready/.test(notification.spokenText)
)), true);

const missingProjectJobs = store.listJobs({ projectId: 'missing-project', limit: 5 });
assert.equal(missingProjectJobs.ok, true);
assert.equal(missingProjectJobs.jobs.length, 0);

const beforeQuietNotifications = notifications.length;
const quiet = await store.startJob({
  workflow: 'fast_workflow',
  suppressNotifications: true,
});
await new Promise(resolve => setTimeout(resolve, 20));
assert.equal(quiet.ok, true);
assert.equal(notifications.length, beforeQuietNotifications);

const froggerA = await store.startJob({
  workflow: 'agentic_app_creation',
  projectType: 'game',
  projectName: 'uh-frogger-game-and-run-it-locally-game',
  request: 'uh create a frogger game and run it locally',
  suppressNotifications: true,
});
const froggerB = await store.startJob({
  workflow: 'agentic_app_creation',
  projectType: 'game',
  projectName: 'hey-frogger-game-and-run-it-locally-game',
  request: 'Hey Jasper, can you create a Frogger game and run it locally?',
  suppressNotifications: true,
});
assert.equal(froggerB.jobId, froggerA.jobId);
assert.equal(froggerB.deduped, true);

console.log('Workflow job smoke checks passed.');
