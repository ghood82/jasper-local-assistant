export type AgentMissionProjectType = 'app' | 'tool' | 'game' | 'website' | 'design-prototype' | 'demo';

export interface AgentMissionRoute {
  kind: 'agentic_app_creation';
  workflow: 'agentic_app_creation';
  projectName: string;
  projectType: AgentMissionProjectType;
  request: string;
  acknowledgement: string;
  dedupeKey: string;
}

const BUILD_VERB_PATTERN = /\b(build|create|make|generate|develop|code|scaffold|prototype|design)\b/i;
const ARTIFACT_PATTERN = /\b(app|application|tool|game|website|web\s+site|site|dashboard|calculator|prototype|demo|page|interface|widget)\b/i;
const CASUAL_QUESTION_PATTERN = /^(what|why|how|when|where|who|explain|show me how|tell me how|can you explain|can you show me how|can you tell me how|tell me about)\b/i;
const DELEGATION_HINT_PATTERN = /\b(for me|please|start|spin up|put together|mock up|wire up|ship|build me|make me|create me)\b/i;

const PROJECT_TYPE_PATTERNS: Array<[AgentMissionProjectType, RegExp]> = [
  ['game', /\b(game|tetris|snake|pong|breakout|chess|checkers|frogger|flappy\s+bird)\b/i],
  ['website', /\b(website|web\s+site|site|landing page|page)\b/i],
  ['design-prototype', /\b(prototype|mockup|mock-up|interface|ui|screen|design)\b/i],
  ['tool', /\b(tool|utility|calculator|converter|generator)\b/i],
  ['demo', /\b(demo)\b/i],
  ['app', /\b(app|application|dashboard|widget)\b/i],
];

function normalizeText(text: string) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\w\s'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isCasualBuildQuestion(normalized: string) {
  if (!CASUAL_QUESTION_PATTERN.test(normalized)) return false;
  return !DELEGATION_HINT_PATTERN.test(normalized);
}

export function isCasualAgentMissionQuestion(text: string) {
  const normalized = normalizeText(text);
  if (normalized.length < 8) return false;
  if (!BUILD_VERB_PATTERN.test(normalized)) return false;
  if (!ARTIFACT_PATTERN.test(normalized)) return false;
  return isCasualBuildQuestion(normalized);
}

export function shouldBlockAgentMissionWorkflowRequest(latestUserText: string, workflowRequestText = '') {
  const userText = String(latestUserText || '').trim();
  if (userText && isCasualAgentMissionQuestion(userText)) return true;
  const toolText = String(workflowRequestText || '').trim();
  return Boolean(toolText && isCasualAgentMissionQuestion(toolText));
}

function inferProjectType(normalized: string): AgentMissionProjectType {
  for (const [projectType, pattern] of PROJECT_TYPE_PATTERNS) {
    if (pattern.test(normalized)) return projectType;
  }
  return 'app';
}

function cleanupProjectNameCandidate(text: string) {
  return normalizeText(text)
    .replace(/\b(uh|um|hey|please|can you|could you|would you|jasper|for me|with|using|that|this)\b/g, ' ')
    .replace(/\b(run it locally|i can run locally|locally)\b/g, ' ')
    .replace(/\b(build|create|make|generate|develop|code|scaffold|prototype|design|start|spin up|put together|mock up|wire up)\b/g, ' ')
    .replace(/\b(a|an|the|new|simple|quick|small|basic|polished|usable)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugifyProjectName(text: string, fallback: string) {
  const slug = cleanupProjectNameCandidate(text)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}

function inferKnownProjectSubject(normalized: string, projectType: AgentMissionProjectType) {
  const knownSubjects: Array<[string, RegExp, AgentMissionProjectType[]]> = [
    ['frogger', /\bfrogger\b/i, ['game']],
    ['tetris', /\btetris\b/i, ['game']],
    ['snake', /\bsnake\b/i, ['game']],
    ['pong', /\bpong\b/i, ['game']],
    ['breakout', /\bbreakout\b/i, ['game']],
    ['chess', /\bchess\b/i, ['game']],
    ['checkers', /\bcheckers\b/i, ['game']],
    ['flappy-bird', /\bflappy\s+bird\b/i, ['game']],
    ['calculator', /\bcalculator\b/i, ['tool']],
    ['converter', /\bconverter\b/i, ['tool']],
  ];
  const match = knownSubjects.find(([_subject, pattern, types]) => (
    types.includes(projectType) && pattern.test(normalized)
  ));
  return match?.[0] || '';
}

function canonicalMissionSubject(normalized: string, projectType: AgentMissionProjectType) {
  const knownSubject = inferKnownProjectSubject(normalized, projectType);
  if (knownSubject) return knownSubject;
  return cleanupProjectNameCandidate(normalized)
    .replace(/\b(app|application|tool|game|website|web site|site|dashboard|prototype|demo|page|interface|widget)\b/g, ' ')
    .replace(/\b(and|or|to|for|about|called|named|run|open|play)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'jasper-project';
}

function inferProjectName(originalText: string, projectType: AgentMissionProjectType) {
  const normalized = normalizeText(originalText);
  const knownSubject = inferKnownProjectSubject(normalized, projectType);
  if (knownSubject) return slugifyProjectName(`${knownSubject} ${projectType}`, `jasper-${projectType}`);

  const namedMatch = normalized.match(/\b(?:called|named)\s+([a-z0-9][a-z0-9\s'-]{1,48})/i);
  if (namedMatch?.[1]) {
    return slugifyProjectName(namedMatch[1], `jasper-${projectType}`);
  }

  const artifactMatch = normalized.match(/\b(?:app|application|tool|game|website|site|dashboard|calculator|prototype|demo|page|interface|widget)\b(?:\s+(?:for|about|that|to|which)\s+([a-z0-9][a-z0-9\s'-]{1,64}))?/i);
  if (artifactMatch?.[1]) {
    return slugifyProjectName(`${artifactMatch[1]} ${projectType}`, `jasper-${projectType}`);
  }

  return slugifyProjectName(`${normalized} ${projectType}`, `jasper-${projectType}`);
}

export function classifyAgentMissionRequest(text: string): AgentMissionRoute | null {
  const request = String(text || '').trim();
  const normalized = normalizeText(request);
  if (normalized.length < 8) return null;
  if (isCasualAgentMissionQuestion(request)) return null;
  if (!BUILD_VERB_PATTERN.test(normalized)) return null;
  if (!ARTIFACT_PATTERN.test(normalized)) return null;

  const projectType = inferProjectType(normalized);
  const projectName = inferProjectName(request, projectType);
  const missionSubject = canonicalMissionSubject(normalized, projectType);

  return {
    kind: 'agentic_app_creation',
    workflow: 'agentic_app_creation',
    projectName,
    projectType,
    request,
    acknowledgement: "I'll start that in the background and keep the voice session free. I'll ask before anything sensitive.",
    dedupeKey: `agentic_app_creation:${projectType}:${missionSubject}`,
  };
}

export function buildAgentMissionComputerAction(route: AgentMissionRoute) {
  return {
    action: 'start_workflow',
    workflow: route.workflow,
    projectName: route.projectName,
    projectType: route.projectType,
    request: route.request,
    dedupeKey: route.dedupeKey,
    suppressNotifications: true,
  };
}
