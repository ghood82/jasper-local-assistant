import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const wizardSource = await fs.readFile(path.join(projectRoot, 'components', 'FirstRunSetupWizard.tsx'), 'utf8');
const appSource = await fs.readFile(path.join(projectRoot, 'App.tsx'), 'utf8');
// Server behavior is covered by support-diagnostics-smoke. Keep every current
// renderer entry point explicit, including newly added panels.
const sourcePaths = ['App.tsx'];
for (const directory of ['components', 'services', 'hooks', 'utils']) {
  for (const file of await fs.readdir(path.join(projectRoot, directory), { recursive: true })) {
    if (/\.tsx?$/.test(file)) sourcePaths.push(path.join(directory, file));
  }
}
// Inspect literal and statically named action calls, including missing args and
// either quote style. Dynamic dispatch remains protected by the server default.
function countSafeSupportCalls(text, file) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const strings = new Map();
  function declarations(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isStringLiteralLike(node.initializer)) strings.set(node.name.text, node.initializer.text);
    ts.forEachChild(node, declarations);
  }
  declarations(source);
  let count = 0;
  function visit(node) {
    if (ts.isCallExpression(node) && (ts.isIdentifier(node.expression) ? node.expression.text : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : '') === 'executeLocalAgentAction') {
      const action = node.arguments[0];
      const value = action && (ts.isStringLiteralLike(action) ? action.text : ts.isIdentifier(action) ? strings.get(action.text) : undefined);
      if (value === 'collect_support_bundle') {
        count++;
        const args = node.arguments[1];
        assert(args && ts.isObjectLiteralExpression(args), `${file}: support collection requires an explicit argument object`);
        let safe = false;
        for (const prop of args.properties) {
          if (ts.isSpreadAssignment(prop)) safe = false;
          else if (prop.name?.getText(source).replace(/^['"]|['"]$/g, '') === 'setupDiagnostics') safe = ts.isPropertyAssignment(prop) && prop.initializer.kind === ts.SyntaxKind.FalseKeyword;
        }
        assert(safe, `${file}: ordinary support collection must explicitly skip deeper connection setup probes`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source); return count;
}
for (const bad of [
  `executeLocalAgentAction('collect_support_bundle')`,
  `executeLocalAgentAction("collect_support_bundle", {})`,
  `executeLocalAgentAction("collect_support_bundle", {setupDiagnostics: true})`,
  `const action = "collect_support_bundle"; executeLocalAgentAction(action)`,
  `executeLocalAgentAction('collect_support_bundle', {setupDiagnostics: false, ...unknown})`,
]) assert.throws(() => countSafeSupportCalls(bad, 'synthetic.tsx'), /support collection/);
assert.equal(countSafeSupportCalls(`executeLocalAgentAction("collect_support_bundle", {setupDiagnostics: false})`, 'synthetic.tsx'), 1);
let supportCalls = 0;
for (const file of sourcePaths) supportCalls += countSafeSupportCalls(await fs.readFile(path.join(projectRoot, file), 'utf8'), file);
assert(supportCalls >= 3, 'Support collection entry points are missing.');
assert.match(wizardSource, /nothing is uploaded/i, 'Setup must explain local collection and deliberate sharing.');

assert.match(
  wizardSource,
  /const \[actionNotice, setActionNotice\]/,
  'First-run setup actions should have a visible success/result notice.',
);
assert.match(
  wizardSource,
  /openViewAndClose\('settings'\)/,
  'Model Access and controls buttons should close the wizard and reveal Settings.',
);
assert.match(
  wizardSource,
  /openViewAndClose\('expansion'\)/,
  'Connector Center should close the wizard and reveal Product Expansion.',
);
assert.match(
  wizardSource,
  /Checking Mac Calendar now/i,
  'Calendar setup should show immediate progress guidance while the check is running.',
);
assert.doesNotMatch(
  wizardSource,
  /onOpenView\('calendar'\)/,
  'Calendar check should report inside the modal without changing the covered view.',
);
assert.match(
  wizardSource,
  /firstUnfinishedRequired !== activeIndex/,
  'Go to required step should not render as a no-op on the current required step.',
);
assert.match(
  wizardSource,
  /Choose your Claude, Codex, or Gemini CLI login.*in Step 1 before testing voice/i,
  'Voice step should direct users back to Step 1 CLI login or API key setup.',
);
assert.match(
  wizardSource,
  /Choose a CLI login on this Mac or enter an API key/i,
  'AI access step should make 1-click CLI login or API key actionable.',
);
assert.match(
  wizardSource,
  /Use existing Gemini login/,
  'AI access step should expose Google Gemini CLI 1-click login.',
);
assert.match(
  wizardSource,
  /save_provider_credential/,
  'AI access step should save provider credentials directly from the setup wizard.',
);
assert.match(
  wizardSource,
  /saveAiAccess\(aiSetupMode\)/,
  'AI access step should include a direct save button for the selected provider.',
);
assert.match(
  wizardSource,
  /aiSetupMode === 'gemini' \? 'Gemini' : aiSetupMode === 'compatible' \? 'compatible API' : 'OpenAI'/,
  'AI access save button should name the selected provider.',
);
assert.match(
  wizardSource,
  /Gemini API key/,
  'AI access step should include a Gemini key field.',
);
assert.match(
  wizardSource,
  /Compatible API/,
  'AI access step should expose an OpenAI-compatible provider option.',
);
assert.match(
  wizardSource,
  /Provider charges/,
  'AI access step should explain what the required API powers.',
);
assert.match(
  wizardSource,
  /Use existing Codex login/,
  'AI access step should expose optional Codex CLI login reuse.',
);
assert.match(
  wizardSource,
  /Use existing Claude login/,
  'AI access step should expose optional Claude Code login reuse.',
);
assert.match(
  wizardSource,
  /A CLI login powers answers, vision, meeting notes, and memory/i,
  'AI access step should explain provider routing when multiple AIs are connected.',
);
assert.match(
  wizardSource,
  /API cost calculator/,
  'AI access step should include a provider cost calculator.',
);
assert.match(
  wizardSource,
  /Open full Model Access/,
  'AI access step should still offer the full advanced Model Access panel.',
);
assert.match(
  wizardSource,
  /Cloud voice streaming and image generation require a provider API key/i,
  'AI access step should keep OAuth/device-code login marked as planned.',
);
assert.doesNotMatch(
  appSource,
  /routeDashboardTo\('settings', 'setup:openai'/,
  'Selecting OpenAI in the setup wizard should not navigate behind the modal.',
);
assert.doesNotMatch(
  appSource,
  /routeDashboardTo\('settings', 'setup:google'/,
  'Selecting Gemini in the setup wizard should not navigate behind the modal.',
);
assert.match(
  appSource,
  /handleSetupConnectMacCalendar/,
  'Setup wizard should use a dedicated Mac Calendar handler.',
);
assert.match(
  appSource,
  /Calendar checked\. \$\{count\} upcoming Mac event/,
  'Calendar setup action should report a visible event-count result.',
);
assert.match(
  appSource,
  /Safe terminal mode is active/i,
  'Safety setup action should report a visible confirmation.',
);

// Execute the actual save callback and App selection callbacks. Only the local
// credential-store response, React setters and asynchronous voice boundary are
// synthetic; this never loads a provider or touches a user profile.
const preferenceExports = {};
vm.runInNewContext(ts.transpileModule(await fs.readFile(path.join(projectRoot, 'utils/voiceProviderPreference.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { exports: preferenceExports }, { timeout: 1000 });
const { resolveGoogleSetupVoiceProvider } = preferenceExports;
function actualCallback(text, file, name, context) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) declaration = node;
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert(declaration?.initializer, `Missing actual setup callback ${name}`);
  const code = ts.transpileModule(`module.exports = ${declaration.initializer.getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return vm.runInNewContext(code, { module: {}, ...context }, { timeout: 1000 });
}
for (const mode of ['openai', 'gemini', 'compatible']) {
  for (const interrupted of mode === 'compatible' ? [false] : [false, true]) {
    const state = { busy: '', error: '', notices: [], clears: [], saves: [], switches: [], refreshes: 0 };
    const voiceProviderRef = { current: mode === 'gemini' ? 'openai-realtime' : 'gemini-live' };
    const originalVoice = voiceProviderRef.current;
    let releaseSwitch;
    const switchFinished = new Promise(resolve => { releaseSwitch = resolve; });
    const context = {
      voiceProviderRef, DEFAULT_VOICE_PROVIDER: 'gemini-live-31', resolveGoogleSetupVoiceProvider,
      handleAiRuntimeModeChange: value => { state.runtime = value; },
      handleVoiceProviderChange: async value => {
        state.switches.push(value); await switchFinished;
        if (!interrupted) voiceProviderRef.current = value;
      },
      openAISetupKey: 'synthetic-key', geminiSetupKey: 'synthetic-key', compatibleSetupKey: 'synthetic-key',
      compatibleBaseUrl: 'https://fixture.example.test/v1', compatibleTextModel: 'fixture-model',
      setBusyAction: value => { state.busy = value; }, setActionError: value => { state.error = value; },
      setActionNotice: value => state.notices.push(value),
      setGeminiSetupKey: value => state.clears.push(value), setOpenAISetupKey: value => state.clears.push(value),
      setCompatibleSetupKey: value => state.clears.push(value),
      executeLocalAgentAction: async (action, args) => {
        assert.equal(action, 'save_provider_credential'); state.saves.push(args);
        return { ok: true, message: 'Synthetic access saved.' };
      },
      refresh: async () => { state.refreshes++; },
    };
    context.onUseOpenAI = actualCallback(appSource, 'App.tsx', 'handleSetupUseOpenAI', context);
    context.onUseGoogle = actualCallback(appSource, 'App.tsx', 'handleSetupUseGoogle', context);
    let settled = false;
    const save = actualCallback(wizardSource, 'FirstRunSetupWizard.tsx', 'saveAiAccess', context)(mode).finally(() => { settled = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.saves.length, 1, 'Setup saves access once before selecting voice');
    if (mode === 'compatible') {
      await save;
      assert.deepEqual(state.switches, [], 'Compatible text setup must not change voice');
      assert.equal(voiceProviderRef.current, originalVoice);
    } else {
      assert.equal(settled, false, 'Setup cannot report success while atomic voice selection is still pending');
      assert.equal(state.busy, `save-ai:${mode}`);
      assert.equal(state.refreshes, 0);
      assert.deepEqual(state.clears, []);
      releaseSwitch(); await save;
      if (interrupted) {
        assert.match(state.error, /AI access was saved, but voice selection was interrupted/);
        assert.equal(voiceProviderRef.current, originalVoice, 'Interrupted setup preserves the current selection');
        assert.deepEqual(state.clears, [], 'Interrupted selection must not masquerade as a completed setup save');
        assert(!state.notices.includes('Synthetic access saved.'));
        assert.equal(state.refreshes, 0);
      } else {
        assert.equal(voiceProviderRef.current, mode === 'gemini' ? 'gemini-live-31' : 'openai-realtime');
      }
    }
    assert.equal(state.busy, '');
    if (!interrupted) {
      assert.equal(state.error, ''); assert.deepEqual(state.clears, ['']);
      assert.equal(state.refreshes, 1); assert(state.notices.includes('Synthetic access saved.'));
    }
  }
}

// Exercise the actual voice selection boundary for a usable existing cloud voice, or no key.
for (const [current, access, expected] of [
  ['gemini-live-31', { openai: true, gemini: false }, 'cli-voice'],
  ['gemini-live-31', { gemini: true }, 'gemini-live-31'],
  ['openai-realtime', { openai: true }, 'openai-realtime'],
  ['openai-realtime-elevenlabs', { openai: true, elevenlabs: false }, 'cli-voice'],
]) {
  const voiceProviderRef = { current };
  await actualCallback(appSource, 'App.tsx', 'handleSetupUseCliVoice', {
    voiceProviderRef, isGeminiVoiceProvider: value => value.startsWith('gemini'),
    handleVoiceProviderChange: async value => { voiceProviderRef.current = value; },
  })(access);
  assert.equal(voiceProviderRef.current, expected);
}
console.log('First-run setup wizard checks passed.');
