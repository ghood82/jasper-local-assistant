import { BAREHANDS_BUILD_POLICY } from './barehands-package-policy.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';

// Noncommercial upstream files never enter an ordinary production build.
export function barehandsAssets({ enabled, root }) {
  let output;
  let building = false;
  const resolveAsset = async pathname => {
    const threePrefix = '/barehands/vendor/three/';
    const sourceRoot = pathname.startsWith(threePrefix)
      ? path.join(root, 'node_modules/three') : path.join(root, 'vendor/barehands/ui');
    const relative = pathname.slice(pathname.startsWith(threePrefix) ? threePrefix.length : '/barehands/'.length);
    const target = path.resolve(sourceRoot, relative);
    if (!target.startsWith(`${sourceRoot}${path.sep}`)) return null;
    try {
      if (!(await fs.stat(target)).isFile()) return null;
      const real = await fs.realpath(target);
      return real.startsWith(`${await fs.realpath(sourceRoot)}${path.sep}`) ? real : null;
    } catch { return null; }
  };
  return {
    name: 'barehands-evaluation-assets',
    configResolved(config) { output = path.resolve(config.root, config.build.outDir); building = config.command === 'build'; },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        let pathname;
        try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch { return next(); }
        if (!pathname.startsWith('/barehands/')) return next();
        const file = enabled && await resolveAsset(pathname);
        if (!file) { res.statusCode = 404; res.end('Not found'); return; }
        const extension = path.extname(file);
        res.setHeader('Content-Type', extension === '.wasm' ? 'application/wasm' : extension === '.html' ? 'text/html' : ['.js', '.mjs'].includes(extension) ? 'text/javascript' : 'text/plain');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.end(await fs.readFile(file));
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: BAREHANDS_BUILD_POLICY, source: JSON.stringify({ schema: 'jasper.evaluation-policy.v1', barehandsEvaluation: Boolean(enabled) }) });
    },
    async closeBundle() {
      if (!enabled || !output || !building) return;
      await fs.cp(path.join(root, 'vendor/barehands/ui'), path.join(output, 'barehands'), { recursive: true });
      for (const entry of ['build', 'examples/jsm', 'LICENSE']) {
        await fs.cp(path.join(root, 'node_modules/three', entry), path.join(output, 'barehands/vendor/three', entry), { recursive: true });
      }
    },
  };
}
