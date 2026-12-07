// Making pictures: Jasper must ask for a yes before each paid picture (the
// helper refuses an unconfirmed one), pass the yes through, and follow the
// choices in Settings › AI Models › Making pictures.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { createCompetitiveFeatureStore } from '../server/competitiveExpansion.mjs';
import { classifyActionRisk } from '../server/security/actionSecurity.mjs';

const read = file => fs.readFile(new URL(`../${file}`, import.meta.url), 'utf8');
const bundle = async (file) => {
  const result = await build({
    entryPoints: [new URL(`../${file}`, import.meta.url).pathname],
    bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
};

// A small browser stand-in: storage, events and timers.
const storage = new Map();
const events = new EventTarget();
globalThis.window = Object.assign(events, {
  setTimeout, clearTimeout,
  location: { origin: 'http://localhost:3000', hostname: 'localhost', protocol: 'http:', search: '' },
  localStorage: {
    getItem: key => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, String(value)); },
    removeItem: key => { storage.delete(key); },
  },
});
globalThis.CustomEvent ??= class extends Event { constructor(type, init) { super(type); this.detail = init?.detail; } };

// --- the saved choices ------------------------------------------------------------
{
  const prefs = await bundle('utils/imagePreferences.ts');
  assert.equal(prefs.getImageProvider(), 'auto');
  assert.equal(prefs.getImageSize(), '1K');
  let changes = 0;
  window.addEventListener(prefs.IMAGE_PREFERENCES_EVENT, () => { changes += 1; });
  prefs.setImageProvider('gemini');
  prefs.setImageSize('4K');
  assert.equal(storage.get('jasper-image-provider'), 'gemini');
  assert.equal(storage.get('jasper-image-size'), '4K');
  assert.equal(changes, 2, 'other screens hear about a change');
  prefs.setImageProvider('dall-e');
  prefs.setImageSize('8K');
  assert.equal(prefs.getImageProvider(), 'gemini', 'unknown values are ignored');
  assert.equal(prefs.getImageSize(), '4K');
  storage.set('jasper-image-provider', 'something-else');
  assert.equal(prefs.getImageProvider(), 'auto', 'a damaged value falls back to following the AI mode');
  // Kept by the helper across restarts like Jasper's other settings.
  assert.match(prefs.IMAGE_PROVIDER_KEY, /^jasper-/);
  assert.match(prefs.IMAGE_SIZE_KEY, /^jasper-/);
  assert.equal(prefs.usesOpenAIForImages('auto', true), true);
  assert.equal(prefs.usesOpenAIForImages('auto', false), false);
  assert.equal(prefs.usesOpenAIForImages('openai', false), true);
  assert.equal(prefs.usesOpenAIForImages('gemini', true), false);
  storage.clear();
}

// --- the helper: no picture without a yes, unless the user chose otherwise ------------
{
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-image-making-'));
  try {
    const indexes = {};
    const store = createCompetitiveFeatureStore({
      projectRoot: root,
      storageRoot: path.join(root, 'storage'),
      indexDir: path.join(root, 'index'),
      autonomyDir: path.join(root, 'autonomy'),
      localAgentBaseUrl: 'http://127.0.0.1:8787',
      env: {},
      createId: prefix => `${prefix}-${Math.random().toString(36).slice(2, 8)}`,
      slugify: value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      atomicWriteFile: async (filePath, contents) => {
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, contents);
      },
      readIndex: async name => indexes[name] || [],
      writeIndex: async (name, records) => { indexes[name] = records; },
      appendMemoryLog: async () => {},
      refreshMemoryWikiIndex: async () => {},
      notificationCenter: { queueNotification: async payload => ({ ok: true, notification: payload }) },
      classifyActionRisk,
      getSecurityStatus: () => ({ killSwitch: false, score: 100 }),
      getOrchestrationStatus: async () => ({ adapters: {} }),
      getWaveAdapterStatus: () => ({ ready: false }),
      getWaveApiStatus: () => ({ ready: false }),
      getOB1AdapterStatus: () => ({ ready: false }),
    });
    const unconfirmed = await store.beforeAction('openai_generate_image', { prompt: 'a cat' });
    assert.equal(unconfirmed.allowed, false);
    assert.equal(unconfirmed.status, 'confirmation_required');
    assert.equal((await store.beforeAction('openai_generate_image', { prompt: 'a cat', confirmed: true })).allowed, true);
    // "Make it when I ask" in Settings.
    await store.setActionPermission({ actions: [{ action: 'openai_generate_image', policy: 'allowWhenUserInitiated' }] });
    assert.equal((await store.beforeAction('openai_generate_image', { prompt: 'a cat' })).allowed, true);
    // "Off" stops it even with a yes.
    await store.setActionPermission({ actions: [{ action: 'openai_generate_image', policy: 'disabled' }] });
    assert.equal((await store.beforeAction('openai_generate_image', { prompt: 'a cat', confirmed: true })).allowed, false);
    // Settings can tighten without a Mac approval prompt, but not loosen.
    const loosen = await store.setActionPermission({ actions: [{ action: 'openai_generate_image', policy: 'allowWhenUserInitiated' }] }, { tightenOnly: true });
    assert.notEqual(loosen.ok, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

// --- the picture request carries the yes, and a "needs a yes" reply is recognisable ---
{
  const sent = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    if (body.args.confirmed !== true) {
      return { ok: false, status: 409, json: async () => ({ ok: false, status: 'confirmation_required', message: 'openai_generate_image needs explicit permission.' }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, imageBase64: 'AA==', mimeType: 'image/png', model: 'gpt-image-1' }) };
  };
  const { executeOpenAIImageGeneration } = await bundle('utils/toolLogic.ts');
  const log = () => {};
  const refused = await executeOpenAIImageGeneration('a cat', false, false, null, log, '1K').catch(error => error);
  assert.equal(refused.agentStatus, 'confirmation_required', 'the app can tell a needed yes from a failure');
  assert.equal(sent[0].action, 'openai_generate_image');
  assert.equal('confirmed' in sent[0].args, false, 'no yes is sent before the user gives one');
  const made = await executeOpenAIImageGeneration('a cat', false, false, null, log, '2K', true);
  assert.equal(sent[1].args.confirmed, true);
  assert.equal(sent[1].args.size, '2K');
  assert.equal(made.visualData.type, 'image');
}

// --- wiring -------------------------------------------------------------------------
{
  const [app, jarvis, panel, models] = await Promise.all([
    read('App.tsx'), read('services/jarvisService.ts'), read('components/MakingPicturesSettings.tsx'), read('components/AiModelsPanel.tsx'),
  ]);
  const tool = jarvis.slice(jarvis.indexOf('const generateImageTool'), jarvis.indexOf('const createFileTool'));
  assert.match(tool, /confirmed: \{ type: Type\.BOOLEAN/, 'the voice tool can carry the yes');
  const run = app.slice(app.indexOf('const executeGenerateImageTool'), app.indexOf('const handleToolCallCore'));
  assert.match(run, /const confirmed = imageArgs\?\.confirmed === true;/);
  assert.equal((run.match(/imageSize,\n\s*confirmed\n/g) || []).length, 2, 'both OpenAI picture calls pass the yes');
  assert.match(run, /agentStatus !== 'confirmation_required'\) throw imageError;/);
  assert.match(run, /return IMAGE_CONFIRMATION_REPLY;/);
  assert.match(run, /usesOpenAIForImages\(getImageProvider\(\), isOpenAIToolMode\)/, 'the Settings choice decides who makes the picture');
  assert.doesNotMatch(run, /isOpenAIToolMode\s*\?\s*await executeOpenAIImageGeneration/, 'the AI mode alone no longer decides');
  assert.match(app, /onImageSizeChange=\{changeImageSize\}/, 'the camera panel size is saved too');
  assert.match(panel, /'set_action_permission'/);
  assert.match(panel, /\{ dashboard: true \}/, 'loosening goes through the dashboard and the Mac approval prompt');
  assert.match(models, /<MakingPicturesSettings/);
}

console.log('Image making smoke: ok');
