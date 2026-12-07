import assert from 'node:assert/strict';
import { getOrchestrationStatus } from '../server/orchestration/adapters.mjs';

const status = await getOrchestrationStatus();

assert.equal(status.ok, true);
assert.equal(status.message, 'Orchestration adapters checked.');
assert(status.adapters?.langGraph?.installed, 'LangGraph should remain bundled for workflow orchestration.');
assert(status.adapters?.openaiAgents?.installed, 'OpenAI Agents SDK should remain bundled for specialist adapters.');
assert.equal(status.adapters?.mastra?.installed, false, 'Mastra should not be bundled in the direct-download alpha dependency graph.');
assert.match(String(status.adapters?.mastra?.reason || ''), /@mastra\/core|Cannot find package|Cannot find module/i);

console.log(JSON.stringify({
  ok: true,
  langGraphInstalled: status.adapters.langGraph.installed,
  openaiAgentsInstalled: status.adapters.openaiAgents.installed,
  mastraInstalled: status.adapters.mastra.installed,
}, null, 2));
