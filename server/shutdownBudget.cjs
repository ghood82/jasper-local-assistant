// One budget for the agent and its owned supervisors. Explicit supervised
// timeout values prevent a later .env.local load from extending only the child.
const MAX_OPERATION_MS = 2_147_000_000;
function operationTimeout(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.min(MAX_OPERATION_MS, Math.ceil(number)) : fallback;
}
function shutdownBudget(env = process.env) {
  const providerMs = operationTimeout(env.JASPER_AUTONOMY_PROVIDER_TIMEOUT_MS, 180000);
  const buildMs = operationTimeout(env.JASPER_AUTONOMY_BUILD_TIMEOUT_MS, 120000);
  const drainMs = Math.max(180000, providerMs, buildMs) + 5000;
  return { providerMs, buildMs, drainMs, supervisorMs: drainMs + 5000 };
}
function supervisedTimeoutEnv(env = process.env) {
  const { providerMs, buildMs } = shutdownBudget(env);
  return { JASPER_AUTONOMY_PROVIDER_TIMEOUT_MS: String(providerMs), JASPER_AUTONOMY_BUILD_TIMEOUT_MS: String(buildMs) };
}
module.exports = { shutdownBudget, supervisedTimeoutEnv };
