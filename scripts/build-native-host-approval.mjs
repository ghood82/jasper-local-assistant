import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function buildNativeHostApproval({ output = path.join(root, 'desktop/native/.build/jasper-host-approval'), arch = process.arch } = {}) {
  return compileHelper({ output, arch, source: 'hostApproval.swift' });
}

export function buildNativeMacSpeech({ output, arch = process.arch }) {
  const plist = path.join(root, 'desktop/native/macSpeech-Info.plist');
  return compileHelper({ output, arch, source: 'macSpeech.swift',
    flags: ['-parse-as-library', '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', plist] });
}

async function compileHelper({ output, arch, source, flags = [] }) {
  if (process.platform !== 'darwin') throw new Error('The native host approval helper requires macOS.');
  if (!['arm64', 'x64'].includes(arch)) throw new Error('Unsupported native helper architecture.');
  const cache = path.join(path.dirname(output), '.swift-module-cache');
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.mkdir(cache, { recursive: true });
  try {
    await new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/xcrun', ['swiftc', '-module-cache-path', cache,
        '-target', `${arch === 'x64' ? 'x86_64' : 'arm64'}-apple-macos13.0`,
        ...flags, path.join(root, 'desktop/native', source), '-o', output], {
        env: { PATH: '/usr/bin:/bin', TMPDIR: cache, CLANG_MODULE_CACHE_PATH: cache, SWIFT_MODULECACHE_PATH: cache },
        stdio: ['ignore', 'inherit', 'inherit'],
      });
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Native helper compilation exceeded 120 seconds.')); }, 120000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`Native helper compilation failed (${code}).`)); });
    });
    await fs.chmod(output, 0o755);
    return output;
  } finally {
    await fs.rm(cache, { recursive: true, force: true });
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await buildNativeHostApproval());
