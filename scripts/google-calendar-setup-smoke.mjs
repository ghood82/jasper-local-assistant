import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { resolveConfig } from 'vite';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Execute the actual App callbacks without mounting background services or
// granting a provider/device permission. AST lookup tolerates source movement.
const source = await fs.readFile(new URL('../App.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function callback(name) {
  let found;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) found = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert(found, `Missing App callback ${name}`);
  return ts.transpileModule(`(${found.getText(ast)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
}
// PR68 owns Calendar request cancellation and feedback; execute its real helper
// while keeping presentation, timers and Google's transport synthetic.
const feedbackModule = { exports: {} };
const feedbackSource = await fs.readFile(new URL('../services/calendarConnectFeedback.ts', import.meta.url), 'utf8');
vm.runInNewContext(ts.transpileModule(feedbackSource, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
} }).outputText, {
  module: feedbackModule, exports: feedbackModule.exports,
  require: name => {
    assert.equal(name, '../components/Notifications');
    return { dismissToast() {}, notify: () => 1, notifyError() {}, notifySuccess() {} };
  },
  window: { setTimeout: () => 1, clearTimeout() {} },
});
const connect = callback('handleGoogleCalendarConnect');
const save = callback('handleSaveClientId');
function harness(enabled, stored = '') {
  const state = { prompts: [], logs: [], modal: false, reads: 0, writes: 0, providerCalls: 0 };
  const context = vm.createContext({
    calendarConnectCancelRef: { current: null }, beginCalendarConnect: feedbackModule.exports.beginCalendarConnect,
    process: { env: { JASPER_GOOGLE_DEVELOPER_SETUP: enabled ? '1' : '0', GOOGLE_CLIENT_ID: '' } },
    addLog: message => state.logs.push(message), alert: message => state.prompts.push(message),
    setIsClientIdModalOpen: value => { state.modal = value; }, setTempClientId() {},
    tempClientId: 'synthetic.apps.googleusercontent.com',
    localStorage: { getItem: () => { state.reads += 1; return stored; }, setItem: () => { state.writes += 1; }, removeItem: () => { state.writes += 1; } },
    window: { google: { accounts: { oauth2: { initTokenClient: () => { state.providerCalls += 1; return { requestAccessToken() {} }; } } } } },
    setTimeout() { throw new Error('An unavailable public flow must not schedule a retry.'); }, console,
  });
  return { state, context };
}
for (const stored of ['', 'existing.apps.googleusercontent.com']) {
  const { state, context } = harness(false, stored);
  vm.runInContext(connect, context)();
  vm.runInContext(save, context)();
  assert.equal(state.modal, false, 'Ordinary users must not see client-ID entry');
  assert.equal(state.reads, 0, 'Public setup must not inherit a developer client');
  assert.equal(state.writes, 0, 'Disabled developer setup preserves existing storage');
  assert.equal(state.providerCalls, 0);
  assert(state.prompts.some(message => /not available in this build/i.test(message) && /Mac Calendar/.test(message)));
  assert(!state.prompts.some(message => /while.*completed/i.test(message)), 'unavailable copy must not promise provisioning');
}
const developer = harness(true);
vm.runInContext(connect, developer.context)();
assert.equal(developer.state.modal, true);
const configuredDeveloper = harness(true, 'synthetic.apps.googleusercontent.com');
vm.runInContext(connect, configuredDeveloper.context)();
assert.equal(configuredDeveloper.state.providerCalls, 1);
assert.equal(configuredDeveloper.state.modal, false);
console.log('Google Calendar setup smoke passed (public absent/saved config, disabled save, developer setup/connect).');

const exposureFlags = ['JASPER_EXPOSE_CLIENT_PROVIDER_KEYS', 'JASPER_EXPOSE_CLIENT_OAUTH_CONFIG', 'JASPER_EXPOSE_CLIENT_MAPBOX_CONFIG'];
const savedFlags = Object.fromEntries(exposureFlags.map(key => [key, process.env[key]]));
try {
  for (const key of exposureFlags) process.env[key] = '0';
  for (const mode of ['production', 'staging', 'development']) {
    process.env.JASPER_EXPOSE_CLIENT_OAUTH_CONFIG = '1';
    await assert.rejects(resolveConfig({ mode, envFile: false, logLevel: 'silent' }, 'build'), /Refusing to build/);
    process.env.JASPER_EXPOSE_CLIENT_OAUTH_CONFIG = '0';
    const config = await resolveConfig({ mode, envFile: false, logLevel: 'silent' }, 'build');
    assert.equal(config.define['process.env.JASPER_GOOGLE_DEVELOPER_SETUP'], '"0"', `${mode} build must disable developer setup`);
    assert.equal(config.define['process.env.GOOGLE_CLIENT_ID'], '""');
  }
  process.env.JASPER_EXPOSE_CLIENT_OAUTH_CONFIG = '1';
  const development = await resolveConfig({ mode: 'development', envFile: false, logLevel: 'silent' }, 'serve');
  assert.equal(development.define['process.env.JASPER_GOOGLE_DEVELOPER_SETUP'], '"1"');
} finally {
  for (const key of exposureFlags) {
    if (savedFlags[key] === undefined) delete process.env[key];
    else process.env[key] = savedFlags[key];
  }
}
console.log('Developer OAuth setup is disabled for every artifact build mode.');

// Render the actual widget JSX with both availability states; no helper mount.
const widgetSource = await fs.readFile(new URL('../components/Widgets.tsx', import.meta.url), 'utf8');
const widgetCode = ts.transpileModule(widgetSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText;
const widgetModule = { exports: {} };
vm.runInNewContext(widgetCode, {
  module: widgetModule, exports: widgetModule.exports,
  require: name => {
    if (name === 'react') return React;
    if (name === './Notifications') return { useOwnedConfirmation: () => ({ confirm() { throw new Error('Calendar render fixture cannot confirm actions'); } }) };
    if (name === '../utils/computerAgent') return { executeLocalAgentAction() { throw new Error('Render fixture cannot contact a helper'); } };
    throw new Error(`Unexpected widget runtime dependency: ${name}`);
  },
});
const Widget = widgetModule.exports.CalendarWidget;
for (const available of [undefined, false, true]) {
  const html = renderToStaticMarkup(React.createElement(Widget, {
    events: [], isCalendarConnected: false, isGoogleCalendarAvailable: available,
    onConnectCalendar() {}, onRefreshCalendar() {}, onConnectMacCalendar() {},
  }));
  assert.equal(/>Google<\/button>/.test(html), available === true, 'Public Calendar must have no unavailable Google action');
  assert.match(html, />Mac<\/button>/);
  assert(html.includes(available === true ? 'Connect Mac or Google' : 'Connect Mac Calendar'));
  assert.equal(html.includes('Connect Mac or Google'), available === true);
}
assert.match(source, /isGoogleCalendarAvailable\s*=\s*\{\s*process\.env\.JASPER_GOOGLE_DEVELOPER_SETUP\s*===\s*['"]1['"]\s*\}/);
assert.match(source, /process\.env\.JASPER_GOOGLE_DEVELOPER_SETUP\s*===\s*['"]1['"]\s*&&\s*isClientIdModalOpen\s*&&/);
console.log('Calendar render gate passed (public/default hidden, developer visible, modal gated).');
