// Orchestration adapter registry.
// Detects which optional frameworks (LangGraph, OpenAI Agents SDK, OB1, Wave, Mastra)
// are installed and configured. Never throws on missing optional credentials.
// All framework-specific imports happen lazily via dynamic import() so that
// missing or broken packages cannot break local-agent startup.

const PACKAGE_PROBES = {
  langGraph: ['@langchain/langgraph', '@langchain/core'],
  openaiAgents: ['@openai/agents', 'zod'],
  mastra: ['@mastra/core'],
};

async function probePackage(name) {
  try {
    await import(name);
    return { installed: true };
  } catch (error) {
    return {
      installed: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

async function probePackages(names) {
  const results = {};
  let allInstalled = true;
  let firstFailure = null;
  for (const name of names) {
    const result = await probePackage(name);
    results[name] = result;
    if (!result.installed) {
      allInstalled = false;
      firstFailure = firstFailure || `${name}: ${result.reason}`;
    }
  }
  return { allInstalled, firstFailure, results };
}

async function checkLangGraph() {
  const probe = await probePackages(PACKAGE_PROBES.langGraph);
  if (!probe.allInstalled) {
    return {
      installed: false,
      ready: false,
      reason: `Missing dependency — ${probe.firstFailure}`,
      packages: probe.results,
    };
  }
  return {
    installed: true,
    ready: true,
    packages: probe.results,
  };
}

async function checkOpenAIAgents() {
  const probe = await probePackages(PACKAGE_PROBES.openaiAgents);
  if (!probe.allInstalled) {
    return {
      installed: false,
      ready: false,
      reason: `Missing dependency — ${probe.firstFailure}`,
      packages: probe.results,
    };
  }
  const apiKey = process.env.OPENAI_API_KEY || '';
  if (!apiKey) {
    return {
      installed: true,
      ready: false,
      reason: 'Missing OPENAI_API_KEY in environment.',
      packages: probe.results,
    };
  }
  return {
    installed: true,
    ready: true,
    packages: probe.results,
  };
}

async function checkOB1() {
  const { getOB1AdapterStatus } = await import('./ob1Client.mjs');
  const status = getOB1AdapterStatus();
  if (!status.ready) {
    return {
      ...status,
      ready: false,
      reason: `Missing ${status.missing.join(' and ') || 'OB1 MCP configuration'}.`,
    };
  }
  return {
    ...status,
    ready: true,
  };
}

async function checkWave() {
  const { getWaveAdapterStatus } = await import('./waveClient.mjs');
  const { getWaveApiStatus } = await import('./waveApiClient.mjs');
  const mcp = getWaveAdapterStatus();
  const api = getWaveApiStatus();
  const ready = mcp.ready || api.ready;
  const missing = [
    ...mcp.missing.map(item => `MCP:${item}`),
    ...api.missing.map(item => `API:${item}`),
  ];
  const status = {
    ready,
    configured: ready,
    mode: 'mcp_and_rest_api',
    mcp,
    api,
    missing,
  };
  if (!ready) {
    return {
      ...status,
      ready: false,
      reason: `Missing ${missing.join(' and ') || 'Wave configuration'}.`,
    };
  }
  return {
    ...status,
    ready: true,
  };
}

async function checkMastra() {
  const probe = await probePackages(PACKAGE_PROBES.mastra);
  const mode = (process.env.JASPER_MASTRA_ENABLED || '').trim().toLowerCase();
  const enabled = probe.allInstalled && mode !== '0' && mode !== 'false' && mode !== 'off';
  return {
    installed: probe.allInstalled,
    ready: probe.allInstalled,
    enabled,
    reason: probe.allInstalled
      ? enabled
        ? 'Mastra package is installed and available.'
        : 'Mastra package is installed; adapter explicitly disabled by JASPER_MASTRA_ENABLED.'
      : probe.firstFailure,
    packages: probe.results,
  };
}

export async function getOrchestrationStatus() {
  const [langGraph, openaiAgents, ob1, wave, mastra] = await Promise.all([
    checkLangGraph(),
    checkOpenAIAgents(),
    checkOB1(),
    checkWave(),
    checkMastra(),
  ]);

  return {
    ok: true,
    message: 'Orchestration adapters checked.',
    adapters: {
      langGraph,
      openaiAgents,
      ob1,
      wave,
      mastra,
    },
  };
}

export async function isLangGraphReady() {
  const status = await checkLangGraph();
  return status.ready === true;
}

export async function isOpenAIAgentsReady() {
  const status = await checkOpenAIAgents();
  return status.ready === true;
}

export async function isOB1Ready() {
  const status = await checkOB1();
  return status.ready === true;
}

export async function isWaveReady() {
  const status = await checkWave();
  return status.ready === true;
}
