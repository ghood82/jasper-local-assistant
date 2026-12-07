import fs from 'node:fs/promises';
import path from 'node:path';
export const BAREHANDS_BUILD_POLICY = 'jasper-evaluation-policy.json';
export async function assertBarehandsPackagingAllowed(distRoot) {
  let policy;
  try { policy = JSON.parse(await fs.readFile(path.join(distRoot, BAREHANDS_BUILD_POLICY), 'utf8')); } catch {}
  const stageExists = await fs.access(path.join(distRoot, 'barehands/stage.html')).then(() => true, () => false);
  if (policy?.schema !== 'jasper.evaluation-policy.v1' || policy.barehandsEvaluation !== false || stageExists) {
    throw new Error('Barehands is noncommercial evaluation only. Rebuild with evaluation disabled before packaging; the emitted evaluation policy must explicitly confirm a public build.');
  }
}
