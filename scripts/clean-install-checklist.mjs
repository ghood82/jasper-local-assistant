import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseCleanInstallChecklistText } from '../utils/cleanInstallChecklistValidator.js';

export { parseCleanInstallChecklistText };

export async function readCleanInstallChecklist(checklistPath) {
  const resolved = path.resolve(checklistPath);
  const text = await fs.readFile(resolved, 'utf8');
  return parseCleanInstallChecklistText(text, { sourcePath: resolved });
}

export async function writeCleanInstallChecklistReport(report, outPath) {
  const resolved = path.resolve(outPath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, `${JSON.stringify(report, null, 2)}${os.EOL}`, 'utf8');
  return resolved;
}

function parseArgs(argv) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  return {
    checklistPath: values.get('--checklist') || values.get('--clean-install-checklist') || '',
    outPath: values.get('--out') || '',
    allowNotReady: flags.has('--allow-not-ready'),
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.checklistPath) {
    throw new Error('Missing --checklist=/path/to/completed-checklist.txt');
  }
  const report = await readCleanInstallChecklist(options.checklistPath);
  const reportPath = options.outPath
    ? await writeCleanInstallChecklistReport(report, options.outPath)
    : '';
  console.log(JSON.stringify({
    ok: report.valid,
    valid: report.valid,
    result: report.result,
    checkboxCount: report.checkboxCount,
    checkedCount: report.checkedCount,
    missingMetadata: report.missingMetadata,
    uncheckedItems: report.uncheckedItems,
    issues: report.issues,
    reportPath,
  }, null, 2));
  if (!report.valid && !options.allowNotReady) {
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
