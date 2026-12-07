import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const appSource = fs.readFileSync(path.resolve('App.tsx'), 'utf8');
const jarvisServiceSource = fs.readFileSync(path.resolve('services/jarvisService.ts'), 'utf8');
const openAIRealtimeSource = fs.readFileSync(path.resolve('services/openAIRealtimeService.ts'), 'utf8');
const liveVoiceTypesSource = fs.readFileSync(path.resolve('services/liveVoiceTypes.ts'), 'utf8');

const {
  buildAgentMissionComputerAction,
  classifyAgentMissionRequest,
  isCasualAgentMissionQuestion,
  shouldBlockAgentMissionWorkflowRequest,
} = await import('../utils/agentMissionRouter.ts');

const tetrisRoute = classifyAgentMissionRequest('Build me a Tetris game I can play locally');
assert.equal(tetrisRoute?.workflow, 'agentic_app_creation');
assert.equal(tetrisRoute?.projectType, 'game');
assert.match(tetrisRoute?.projectName || '', /tetris/);
assert.match(tetrisRoute?.acknowledgement || '', /background/i);

const action = buildAgentMissionComputerAction(tetrisRoute);
assert.deepEqual(action, {
  action: 'start_workflow',
  workflow: 'agentic_app_creation',
  projectName: tetrisRoute.projectName,
  projectType: 'game',
  request: 'Build me a Tetris game I can play locally',
  dedupeKey: tetrisRoute.dedupeKey,
  suppressNotifications: true,
});

const froggerRouteA = classifyAgentMissionRequest('uh create a frogger game and run it locally');
const froggerRouteB = classifyAgentMissionRequest('Hey Jasper, can you create a Frogger game and run it locally?');
assert.equal(froggerRouteA?.projectName, 'frogger-game');
assert.equal(froggerRouteB?.projectName, 'frogger-game');
assert.equal(froggerRouteA?.dedupeKey, froggerRouteB?.dedupeKey);

assert.equal(classifyAgentMissionRequest('How do I build a React app?'), null);
assert.equal(classifyAgentMissionRequest('What do you think about app design?'), null);
assert.equal(classifyAgentMissionRequest('Remind me to call Matt'), null);
assert.equal(isCasualAgentMissionQuestion('How do I build a React app?'), true);
assert.equal(isCasualAgentMissionQuestion('Can you explain how to create a website?'), true);
assert.equal(isCasualAgentMissionQuestion('Can you show me how to build a React app?'), true);
assert.equal(isCasualAgentMissionQuestion('Build me a React app'), false);
assert.equal(isCasualAgentMissionQuestion('Can you build me a React app?'), false);
assert.equal(
  shouldBlockAgentMissionWorkflowRequest(
    'How do I build a React app?',
    'Create a simple, dependency-free static React application interface.',
  ),
  true,
);
assert.equal(
  shouldBlockAgentMissionWorkflowRequest(
    'Build me a React app.',
    'Create a simple, dependency-free static React application interface.',
  ),
  false,
);

assert.match(appSource, /classifyAgentMissionRequest/);
assert.match(appSource, /shouldBlockAgentMissionWorkflowRequest/);
assert.match(appSource, /shouldBlockStartWorkflowToolCall/);
assert.match(appSource, /agent_mission:casual_tool_call_blocked/);
assert.match(appSource, /tryQueueAgentMission\(request,\s*source\)/);
assert.match(appSource, /tryQueueAgentMission\(text,\s*'text'\)/);
assert.match(appSource, /startWorkflowMonitor\(jobId,\s*computerResult\)/);
assert.match(appSource, /suppressGenericAssistantOutput\(12000,\s*'agent mission handled directly'\)/);
assert.match(appSource, /suppressNotifications:\s*true/);
assert.match(appSource, /function shouldSpeakWorkflowUpdate|const shouldSpeakWorkflowUpdate/);
assert.match(appSource, /isWorkflowWaitingForFirstStep/);
assert.match(jarvisServiceSource, /Do not start a workflow for educational, explanatory, or opinion questions/);
assert.match(jarvisServiceSource, /How do I build a React app/);

for (const [label, source] of [
  ['jarvisService', jarvisServiceSource],
  ['openAIRealtimeService', openAIRealtimeSource],
  ['liveVoiceTypes', liveVoiceTypesSource],
]) {
  if (/agentMissionRouter|classifyAgentMissionRequest|tryQueueAgentMission/.test(source)) {
    throw new Error(`${label} must not depend on the agent mission router.`);
  }
}

console.log('Agent mission handoff smoke checks passed.');
