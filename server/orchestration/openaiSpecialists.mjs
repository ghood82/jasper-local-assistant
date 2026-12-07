// OpenAI Agents SDK specialist layer.
//
// Each specialist is a small, schema-validated agent that returns structured
// JSON. Specialists never mutate the local computer. They never run shell
// commands. They never call Terminal. The local agent treats their output
// as advisory data — actions still go through the existing dispatcher with
// its allowlists and policies.
//
// Inputs are pre-loaded by the caller (file contents, transcript text, etc.)
// rather than handed to the agent as tools. That keeps the trust boundary
// simple: agents reason over data we already trust ourselves to read.

import fs from 'node:fs/promises';
import path from 'node:path';
import { isOpenAIAgentsReady } from './adapters.mjs';
import { assertActionExecution, actionExecutionSignal } from '../security/executionContext.mjs';

let cachedSdk = null;

async function loadSdk() {
  if (cachedSdk) return cachedSdk;
  if (!(await isOpenAIAgentsReady())) {
    throw new Error('OpenAI Agents SDK is not ready. Install @openai/agents and set OPENAI_API_KEY.');
  }
  const [agents, zodModule] = await Promise.all([
    import('@openai/agents'),
    import('zod'),
  ]);
  const z = zodModule.z || zodModule.default || zodModule;
  if (typeof agents.setDefaultOpenAIKey === 'function' && process.env.OPENAI_API_KEY) {
    agents.setDefaultOpenAIKey(process.env.OPENAI_API_KEY);
  }
  cachedSdk = { Agent: agents.Agent, run: agents.run, z };
  return cachedSdk;
}

// Use a dedicated env var so specialists are not affected by experimental
// values of OPENAI_TEXT_MODEL elsewhere in the project.
const DEFAULT_MODEL = process.env.OPENAI_AGENTS_MODEL || 'gpt-4.1-mini';

// ---------- Specialist: meeting_extractor ----------

async function buildMeetingExtractor() {
  const { Agent, z } = await loadSdk();
  const schema = z.object({
    summary: z.string().describe('Two- to four-sentence neutral summary of the meeting.'),
    decisions: z.array(z.string()).describe('Concrete decisions made during the meeting.'),
    actionItems: z.array(
      z.object({
        owner: z.string().describe('Person responsible, or "unassigned".'),
        task: z.string(),
        dueHint: z.string().describe('Free-form deadline hint, or empty string.'),
      }),
    ),
    openQuestions: z.array(z.string()),
  });
  const agent = new Agent({
    name: 'meeting_extractor',
    model: DEFAULT_MODEL,
    instructions:
      'You extract structured meeting outputs. Be concise. Never fabricate owners or deadlines. ' +
      'If a field is unknown, use an empty string or empty array.',
    outputType: schema,
  });
  return { agent, schema };
}

// ---------- Specialist: memory_fact_extractor ----------

async function buildMemoryFactExtractor() {
  const { Agent, z } = await loadSdk();
  const schema = z.object({
    facts: z.array(
      z.object({
        statement: z.string().describe('Single self-contained factual claim.'),
        category: z
          .enum(['preference', 'person', 'project', 'tool', 'event', 'other'])
          .describe('Best-fit category.'),
        confidence: z.enum(['high', 'medium', 'low']),
      }),
    ),
  });
  const agent = new Agent({
    name: 'memory_fact_extractor',
    model: DEFAULT_MODEL,
    instructions:
      'Extract durable, reusable facts from the input. Skip ephemeral chatter. ' +
      'Each fact must stand alone without the surrounding conversation.',
    outputType: schema,
  });
  return { agent, schema };
}

// ---------- Specialist: generated_app_reviewer ----------

async function buildGeneratedAppReviewer() {
  const { Agent, z } = await loadSdk();
  const schema = z.object({
    overallVerdict: z.enum(['ship', 'fix-then-ship', 'reject']),
    summary: z.string(),
    findings: z.array(
      z.object({
        severity: z.enum(['critical', 'major', 'minor', 'info']),
        file: z.string().describe('Relative path inside the project, or empty string for project-wide notes.'),
        message: z.string(),
        suggestion: z.string().describe('One-sentence concrete suggestion. Empty string if none.'),
      }),
    ),
  });
  const agent = new Agent({
    name: 'generated_app_reviewer',
    model: DEFAULT_MODEL,
    instructions:
      'Review the supplied generated static web app for correctness, accessibility, and obvious bugs. ' +
      'You only see file content snippets — do not assume code that is not shown. ' +
      'Findings must be concrete and actionable.',
    outputType: schema,
  });
  return { agent, schema };
}

// ---------- Specialist: terminal_safety_reviewer ----------

async function buildTerminalSafetyReviewer() {
  const { Agent, z } = await loadSdk();
  const schema = z.object({
    verdict: z.enum(['safe', 'caution', 'blocked']),
    reasons: z.array(z.string()),
    risks: z.array(
      z.object({
        kind: z.enum(['exfiltration', 'destructive', 'sandbox-escape', 'network', 'privilege', 'other']),
        detail: z.string(),
      }),
    ),
  });
  const agent = new Agent({
    name: 'terminal_safety_reviewer',
    model: DEFAULT_MODEL,
    instructions:
      'You are a safety reviewer for terminal commands proposed inside a developer sandbox. ' +
      'Block anything that would mutate state outside the project, exfiltrate credentials, ' +
      'or bypass existing allowlists. Prefer "caution" over "safe" when uncertain.',
    outputType: schema,
  });
  return { agent, schema };
}

// ---------- Generated-app file loader (read-only, sandboxed) ----------

const GENERATED_APPS_DIR_DEFAULT = path.join(process.cwd(), 'generated-apps');
const REVIEWER_FILE_LIMIT = 12;
const REVIEWER_BYTES_PER_FILE = 8000;
const REVIEWER_TEXT_EXTENSIONS = new Set([
  '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.json', '.md', '.txt', '.svg',
]);

function isWithinSandbox(parent, candidate) {
  const resolvedParent = path.resolve(parent);
  const resolvedCandidate = path.resolve(candidate);
  if (resolvedCandidate === resolvedParent) return false;
  const rel = path.relative(resolvedParent, resolvedCandidate);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function safeProjectId(projectId) {
  const trimmed = String(projectId || '').trim();
  if (!trimmed) throw new Error('Specialist requires a non-empty projectId.');
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..') || trimmed.startsWith('.')) {
    throw new Error(`Invalid projectId: ${trimmed}`);
  }
  return trimmed;
}

async function loadGeneratedAppSnapshot(projectId, root) {
  const baseRoot = path.resolve(root || GENERATED_APPS_DIR_DEFAULT);
  const safeId = safeProjectId(projectId);
  const projectRoot = path.resolve(baseRoot, safeId);
  if (!isWithinSandbox(baseRoot, projectRoot)) {
    throw new Error(`Project path escaped sandbox: ${projectId}`);
  }
  const stat = await fs.stat(projectRoot).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error(`Generated project "${projectId}" not found at ${projectRoot}.`);
  }
  const collected = [];
  async function walk(dir) {
    if (collected.length >= REVIEWER_FILE_LIMIT) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (collected.length >= REVIEWER_FILE_LIMIT) return;
      if (entry.name.startsWith('.')) continue;
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (!REVIEWER_TEXT_EXTENSIONS.has(ext)) continue;
      const buf = await fs.readFile(full).catch(() => null);
      if (!buf) continue;
      const text = buf.toString('utf8').slice(0, REVIEWER_BYTES_PER_FILE);
      collected.push({
        path: path.relative(projectRoot, full),
        bytes: buf.length,
        excerpt: text,
      });
    }
  }
  await walk(projectRoot);
  return { projectId, projectRoot, files: collected };
}

function formatSnapshotForPrompt(snapshot) {
  if (!snapshot.files.length) return `Project "${snapshot.projectId}" has no readable text files.`;
  const sections = snapshot.files.map((f) =>
    `--- FILE: ${f.path} (${f.bytes} bytes) ---\n${f.excerpt}\n`,
  );
  return `Project: ${snapshot.projectId}\n\n${sections.join('\n')}`;
}

// ---------- Public dispatch ----------

const SPECIALIST_BUILDERS = {
  meeting_extractor: {
    description: 'Extract summary, decisions, action items, and open questions from a meeting transcript.',
    requiredInput: ['transcript'],
    build: buildMeetingExtractor,
    formatInput: (input) => `Meeting transcript:\n\n${String(input.transcript || '')}`,
  },
  memory_fact_extractor: {
    description: 'Extract durable factual claims from arbitrary text.',
    requiredInput: ['text'],
    build: buildMemoryFactExtractor,
    formatInput: (input) => `Source text:\n\n${String(input.text || '')}`,
  },
  generated_app_reviewer: {
    description: 'Review a generated static web app sandbox and return structured findings.',
    requiredInput: ['projectId'],
    build: buildGeneratedAppReviewer,
    formatInput: async (input) => {
      const snapshot = await loadGeneratedAppSnapshot(
        String(input.projectId),
        input.generatedAppsDir,
      );
      return formatSnapshotForPrompt(snapshot);
    },
  },
  terminal_safety_reviewer: {
    description: 'Review a proposed terminal command (command + argv) for safety inside the project sandbox.',
    requiredInput: ['command'],
    build: buildTerminalSafetyReviewer,
    formatInput: (input) => {
      const argv = Array.isArray(input.args) ? input.args : [];
      return `Proposed command: ${input.command}\nArguments: ${JSON.stringify(argv)}\nWorking directory: ${input.cwd || '(project root)'}`;
    },
  },
};

export function listSpecialists() {
  return Object.entries(SPECIALIST_BUILDERS).map(([name, def]) => ({
    name,
    description: def.description,
    requiredInput: def.requiredInput,
  }));
}

export async function runSpecialist(name, input = {}) {
  const def = SPECIALIST_BUILDERS[name];
  if (!def) {
    return { ok: false, message: `Unknown specialist: ${name}` };
  }
  if (!(await isOpenAIAgentsReady())) {
    return {
      ok: false,
      specialist: name,
      message: 'OpenAI Agents SDK is unavailable. Install @openai/agents and set OPENAI_API_KEY.',
    };
  }
  for (const required of def.requiredInput) {
    if (input[required] === undefined || input[required] === null || input[required] === '') {
      return { ok: false, specialist: name, message: `Missing required input: ${required}` };
    }
  }

  let agent;
  let prompt;
  try {
    const built = await def.build();
    agent = built.agent;
    prompt = await def.formatInput(input);
  } catch (error) {
    return {
      ok: false,
      specialist: name,
      message: `Failed to prepare specialist: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  try {
    const { run } = await loadSdk();
    assertActionExecution();
    const result = await run(agent, prompt, { signal: actionExecutionSignal() });
    const output = result.finalOutput ?? result.output ?? null;
    return {
      ok: true,
      specialist: name,
      message: `Specialist "${name}" completed.`,
      output,
    };
  } catch (error) {
    return {
      ok: false,
      specialist: name,
      message: `Specialist run failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
