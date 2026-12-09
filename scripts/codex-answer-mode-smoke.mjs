// Inspect the installed Codex binary's actual model request without signing in or using a network provider.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createModelRouter, normalizeRoute } from '../server/ai/modelRouter.mjs';

const run = promisify(execFile);
const root = await mkdtemp(path.join(os.tmpdir(), 'jasper-codex-contract-'));
const env = { PATH: process.env.PATH, HOME: root, CODEX_HOME: root };
const requests = [];
const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (req.url === '/v1/responses') requests.push(body);

  const message = { type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Fixture answer.' }] };
  const events = [
    { type: 'response.created', response: { id: 'r1' } },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response: { id: 'r1', status: 'completed', output: [message] } },
  ];
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
});

try {
  const version = await run('codex', ['--version'], { env }).catch(() => null);
  if (version?.stdout?.trim() !== 'codex-cli 0.174.0') {
    if (process.env.JASPER_REQUIRE_CODEX_SMOKE === '1') throw new Error('Codex CLI 0.174.0 is required for this contract test.');
    console.log('Codex binary contract skipped (0.174.0 unavailable).');
  } else {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const unrelated = 'unrelated-personal-instructions-fixture';
    if (process.platform === 'darwin') await writeFile(path.join(root, 'AGENTS.md'), unrelated);
    const skill = path.join(root, 'skills', 'unrelated');
    await mkdir(skill, { recursive: true });
    await writeFile(path.join(skill, 'SKILL.md'), '---\nname: unrelated\ndescription: ' + unrelated + '\n---\n');
    const router = createModelRouter({
      cliEnvSource: env,
      runCliMetadata: (cmd, args, opts) => args.includes('login')
        ? Promise.resolve({ stderr: 'Logged in using ChatGPT' })
        : run(cmd, args, { ...opts, env }),
      spawnImpl: (cmd, args, opts) => {
        const provider = [
          '-c', 'model_provider="fixture"',
          '-c', 'model_providers.fixture.name="Loopback fixture"',
          '-c', 'model_providers.fixture.base_url="http://127.0.0.1:' + server.address().port + '/v1"',
          '-c', 'model_providers.fixture.wire_api="responses"',
        ];
        const execIndex = args.indexOf('exec');
        assert(execIndex >= 0);
        return spawn(cmd, [...args.slice(0, execIndex + 1), ...provider, ...args.slice(execIndex + 1)], { ...opts, env });
      },
    });
    const png = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP438BAEiJN9aiGUQ1DSgMAnHV/EBlpJJcAAAAASUVORK5CYII=';
    for (const model of ['default', 'gpt-6.2-sol']) {
      const text = await router.completeWithRoute(normalizeRoute({ provider: 'chatgpt-subscription', model }), {
        prompt: 'Describe the fixture.', images: [{ mimeType: 'image/png', data: png }],
      });
      assert.equal(text, 'Fixture answer.');
      const request = requests.at(-1);
      assert(!JSON.stringify(request).includes(unrelated), 'Private Codex instructions must stay out of Jasper answers');
      assert.deepEqual(request.tools || [], [], 'Answer mode must advertise zero tools.');
      assert(request.input.some(item => item.content?.some?.(part => part.type === 'input_image')));
    }
    console.log('Installed Codex binary passed isolated tool-list, image, stdin, and answer checks.');
  }
} finally {
  if (server.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await rm(root, { recursive: true, force: true });
}
