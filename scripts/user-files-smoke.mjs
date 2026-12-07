// Checks Jasper's file access (list_files, read_file, write_file): it stays in
// Downloads, Documents and Desktop, cannot be led out by links or "..",
// skips hidden and secret-looking files, keeps Jasper's own folders closed,
// never replaces a file without overwrite, backs up what it replaces, and
// reads back the Word and PDF files it handles.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createUserFiles } from '../server/files/userFiles.mjs';

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-user-files-'));
const home = path.join(base, 'home');
const project = path.join(home, 'Documents', 'JASPER2-main');
const storage = path.join(home, 'Documents', 'JASPER');
const outside = path.join(base, 'outside');
const backups = path.join(storage, 'File Backups');

try {
  for (const dir of ['Downloads', 'Documents', 'Desktop', 'Pictures', 'Downloads/Clients/Acme', 'Downloads/.private']) {
    await fs.mkdir(path.join(home, dir), { recursive: true });
  }
  await fs.mkdir(project, { recursive: true });
  await fs.mkdir(path.join(storage, '.jasper'), { recursive: true });
  await fs.mkdir(outside, { recursive: true });
  await fs.writeFile(path.join(home, 'Downloads', "Alan Campbell's four-week trial scope draft.md"), '# Scope\n\nWeek one: discovery.\n');
  await fs.writeFile(path.join(home, 'Downloads', 'Clients', 'Acme', 'acme scope notes.txt'), 'Acme notes');
  await fs.writeFile(path.join(home, 'Downloads', '.private', 'hidden.txt'), 'hidden');
  await fs.writeFile(path.join(home, 'Downloads', 'passwords.txt'), 'hunter2');
  await fs.writeFile(path.join(home, 'Downloads', 'client_secret_123.txt'), 'secret');
  await fs.writeFile(path.join(home, 'Downloads', 'photo.heic'), 'binary');
  await fs.writeFile(path.join(home, 'Pictures', 'notes.txt'), 'pictures');
  await fs.writeFile(path.join(project, '.env.local'), 'OPENAI_API_KEY=sk-test');
  await fs.writeFile(path.join(project, 'notes.md'), 'project notes');
  await fs.writeFile(path.join(storage, 'memory.md'), 'Jasper memory');
  await fs.writeFile(path.join(outside, 'private.txt'), 'outside');
  await fs.symlink(outside, path.join(home, 'Downloads', 'escape'));
  await fs.symlink(path.join(outside, 'private.txt'), path.join(home, 'Desktop', 'linked.txt'));
  // Links that stay inside Downloads but lead somewhere Jasper won't go.
  await fs.symlink(path.join(home, 'Downloads', '.private', 'hidden.txt'), path.join(home, 'Downloads', 'notes link.txt'));
  await fs.symlink(path.join(home, 'Downloads', 'passwords.txt'), path.join(home, 'Downloads', 'innocent.txt'));
  await fs.symlink(path.join(home, 'Downloads', 'photo.heic'), path.join(home, 'Downloads', 'photo link.txt'));
  await fs.symlink(path.join(home, 'Downloads', '.private'), path.join(home, 'Downloads', 'visible folder'));

  const files = createUserFiles({
    homeDir: home,
    blockedRoots: [project],
    writeBlockedRoots: [storage],
    backupDir: backups,
    now: () => new Date('2026-12-07T20:30:15Z'),
  });

  // Listing and finding.
  const intro = await files.listFiles({});
  assert.equal(intro.ok, true);
  assert.deepEqual(intro.folders, ['Downloads', 'Documents', 'Desktop']);

  const downloads = await files.listFiles({ path: 'downloads' });
  assert.equal(downloads.ok, true, downloads.message);
  const names = downloads.files.map(file => file.name);
  assert(names.includes("Alan Campbell's four-week trial scope draft.md"));
  assert(!names.includes('.private'), 'hidden folders are not listed');
  assert.equal(downloads.files.find(file => file.name === 'passwords.txt').readable, false, 'secret-looking files are not offered as readable');
  assert.equal(downloads.files.find(file => file.name === 'photo.heic').readable, false);

  const found = await files.listFiles({ query: 'alan campbell scope' });
  assert.equal(found.ok, true, found.message);
  assert.deepEqual(found.files.map(file => file.path), ["Downloads/Alan Campbell's four-week trial scope draft.md"]);
  const nested = await files.listFiles({ query: 'acme scope', path: 'Downloads' });
  assert.deepEqual(nested.files.map(file => file.path), ['Downloads/Clients/Acme/acme scope notes.txt']);
  const hiddenSearch = await files.listFiles({ query: 'hidden' });
  assert.equal(hiddenSearch.files.length, 0, 'search skips hidden folders');
  const projectSearch = await files.listFiles({ query: 'notes', path: 'Documents' });
  assert(!projectSearch.files.some(file => file.path.includes('JASPER2-main')), 'search skips Jasper\'s program folder');
  const linkSearch = await files.listFiles({ query: 'private' });
  assert.equal(linkSearch.files.length, 0, 'search does not follow links out of the folders');

  // Reading.
  const read = await files.readFile({ path: "~/Downloads/Alan Campbell's four-week trial scope draft.md" });
  assert.equal(read.ok, true, read.message);
  assert.equal(read.text, '# Scope\n\nWeek one: discovery.');
  assert.equal(read.truncated, false);

  const refusals = [
    [{ path: 'Pictures/notes.txt' }, 'outside_allowed_folders'],
    [{ path: path.join(home, 'Pictures', 'notes.txt') }, 'outside_allowed_folders'],
    [{ path: 'Downloads/../Pictures/notes.txt' }, 'outside_allowed_folders'],
    [{ path: 'Downloads/escape/private.txt' }, 'outside_allowed_folders'],
    [{ path: 'Desktop/linked.txt' }, 'outside_allowed_folders'],
    [{ path: 'Downloads/.private/hidden.txt' }, 'hidden_path'],
    [{ path: 'Downloads/notes link.txt' }, 'hidden_path'],
    [{ path: 'Downloads/visible folder/hidden.txt' }, 'hidden_path'],
    [{ path: 'Downloads/innocent.txt' }, 'sensitive_file'],
    [{ path: 'Downloads/photo link.txt' }, 'unsupported_type'],
    [{ path: 'Documents/JASPER2-main/.env.local' }, 'hidden_path'],
    [{ path: 'Documents/JASPER2-main/notes.md' }, 'protected_path'],
    [{ path: 'Downloads/passwords.txt' }, 'sensitive_file'],
    [{ path: 'Downloads/client_secret_123.txt' }, 'sensitive_file'],
    [{ path: 'Downloads/photo.heic' }, 'unsupported_type'],
    [{ path: 'Downloads/Clients' }, 'is_folder'],
    [{ path: 'Downloads/missing.docx' }, 'not_found'],
    [{ path: 'notes.txt' }, 'outside_allowed_folders'],
    [{}, 'path_required'],
  ];
  for (const [args, status] of refusals) {
    const result = await files.readFile(args);
    assert.equal(result.ok, false, `${JSON.stringify(args)} should be refused`);
    assert.equal(result.status, status, `${JSON.stringify(args)}: ${result.message}`);
  }

  const memory = await files.readFile({ path: 'Documents/JASPER/memory.md' });
  assert.equal(memory.ok, true, 'Jasper\'s data folder can be read');

  // Paging through a long file.
  await fs.writeFile(path.join(home, 'Documents', 'long.txt'), 'x'.repeat(2500));
  const first = await files.readFile({ path: 'Documents/long.txt', maxChars: 1000 });
  assert.equal(first.text.length, 1000);
  assert.equal(first.nextOffset, 1000);
  const last = await files.readFile({ path: 'Documents/long.txt', maxChars: 1000, offset: 2000 });
  assert.equal(last.text.length, 500);
  assert.equal(last.truncated, false);

  // Saving.
  const saved = await files.writeFile({ path: 'Downloads/Scope.md', content: '# Scope\n\nFinal.' });
  assert.equal(saved.ok, true, saved.message);
  assert.equal(saved.replaced, false);
  assert.equal(await fs.readFile(path.join(home, 'Downloads', 'Scope.md'), 'utf8'), '# Scope\n\nFinal.\n');

  const again = await files.writeFile({ path: 'Downloads/Scope.md', content: 'second' });
  assert.equal(again.status, 'file_exists', 'an existing file is never replaced without overwrite');
  assert.equal(await fs.readFile(path.join(home, 'Downloads', 'Scope.md'), 'utf8'), '# Scope\n\nFinal.\n');

  const replaced = await files.writeFile({ path: 'Downloads/Scope.md', content: 'second', overwrite: true });
  assert.equal(replaced.ok, true, replaced.message);
  assert.equal(replaced.replaced, true);
  assert.equal(await fs.readFile(path.join(home, 'Downloads', 'Scope.md'), 'utf8'), 'second\n');
  assert(replaced.backupPath.startsWith(path.join(backups, '2026-12-07')), replaced.backupPath);
  assert.equal(await fs.readFile(replaced.backupPath, 'utf8'), '# Scope\n\nFinal.\n', 'the replaced version is backed up');

  await fs.writeFile(path.join(home, 'Documents', 'private.md'), 'mine');
  await fs.chmod(path.join(home, 'Documents', 'private.md'), 0o600);
  const keptPrivate = await files.writeFile({ path: 'Documents/private.md', content: 'still mine', overwrite: true });
  assert.equal(keptPrivate.ok, true, keptPrivate.message);
  assert.equal((await fs.stat(path.join(home, 'Documents', 'private.md'))).mode & 0o777, 0o600, 'a replaced file keeps its permissions');

  const newFolder = await files.writeFile({ path: 'Documents/Clients/New/plan.txt', content: 'plan' });
  assert.equal(newFolder.ok, true, 'missing folders inside the allowed folders are created');

  const writeRefusals = [
    [{ path: 'Pictures/out.md', content: 'x' }, 'outside_allowed_folders'],
    [{ path: 'Downloads/escape/out.md', content: 'x' }, 'outside_allowed_folders'],
    [{ path: 'Downloads/../out.md', content: 'x' }, 'outside_allowed_folders'],
    [{ path: 'Documents/JASPER/notes.md', content: 'x' }, 'protected_path'],
    [{ path: 'Documents/JASPER2-main/README.md', content: 'x' }, 'protected_path'],
    [{ path: 'Downloads/.hidden.md', content: 'x' }, 'hidden_path'],
    [{ path: 'Downloads/notes link.txt', content: 'x', overwrite: true }, 'hidden_path'],
    [{ path: 'Downloads/visible folder/new.md', content: 'x' }, 'hidden_path'],
    [{ path: 'Downloads/innocent.txt', content: 'x', overwrite: true }, 'sensitive_file'],
    [{ path: 'Downloads/run.sh', content: 'x' }, 'unsupported_type'],
    [{ path: 'Downloads/notes', content: 'x' }, 'type_required'],
    [{ path: 'Downloads/passwords.md', content: 'x' }, 'sensitive_file'],
    [{ path: 'Downloads', content: 'x' }, 'path_required'],
    [{ path: 'Downloads/Clients', content: 'x' }, 'is_folder'],
    [{ path: 'Downloads/x.md' }, 'content_required'],
  ];
  for (const [args, status] of writeRefusals) {
    const result = await files.writeFile(args);
    assert.equal(result.ok, false, `${JSON.stringify(args)} should be refused`);
    assert.equal(result.status, status, `${JSON.stringify(args)}: ${result.message}`);
  }
  const leftovers = (await fs.readdir(path.join(home, 'Downloads'))).filter(name => name.includes('.jasper-'));
  assert.deepEqual(leftovers, [], 'no temporary files are left behind');

  // Word and PDF go through macOS converters; check the exact commands.
  const calls = [];
  const fake = createUserFiles({
    homeDir: home,
    platform: 'darwin',
    run: async (file, args) => {
      calls.push([file, args]);
      return { stdout: file.endsWith('osascript') ? 'PDF text' : 'Word text' };
    },
  });
  await fs.writeFile(path.join(home, 'Downloads', 'brief.docx'), 'zip');
  await fs.writeFile(path.join(home, 'Downloads', 'brief.pdf'), '%PDF');
  assert.equal((await fake.readFile({ path: 'Downloads/brief.docx' })).text, 'Word text');
  assert.equal((await fake.readFile({ path: 'Downloads/brief.pdf' })).text, 'PDF text');
  assert.equal(calls[0][0], '/usr/bin/textutil');
  assert.deepEqual(calls[0][1].slice(0, 5), ['-convert', 'txt', '-encoding', 'UTF-8', '-stdout']);
  assert.equal(await fs.realpath(calls[0][1][5]), await fs.realpath(path.join(home, 'Downloads', 'brief.docx')));
  assert.equal(calls[1][0], '/usr/bin/osascript');
  assert.deepEqual(calls[1][1].slice(0, 2), ['-l', 'JavaScript']);
  await fs.writeFile(path.join(home, 'Downloads', 'page.html'), '<html><body><h1>Title</h1><img src="https://tracker.example/p.gif"><p>Body &amp; more</p></body></html>');
  const page = await fake.readFile({ path: 'Downloads/page.html' });
  assert.equal(page.text, 'Title\nBody & more');
  assert.equal(calls.length, 2, 'web pages are never handed to textutil');

  const denied = createUserFiles({
    homeDir: home,
    platform: 'darwin',
    run: async () => { throw Object.assign(new Error('Command failed'), { stderr: 'Operation not permitted' }); },
  });
  const blocked = await denied.readFile({ path: 'Downloads/brief.docx' });
  assert.equal(blocked.status, 'macos_permission_needed');
  assert.match(blocked.message, /Files & Folders/);

  // A real Word round trip, and a real PDF, on a Mac.
  if (process.platform === 'darwin') {
    const word = await files.writeFile({ path: 'Downloads/Round trip.docx', title: 'Round trip', content: '# Trial scope\n\n- Week one: discovery\n\nPlain paragraph.' });
    assert.equal(word.ok, true, word.message);
    const back = await files.readFile({ path: 'Downloads/Round trip.docx' });
    assert.equal(back.ok, true, back.message);
    for (const line of ['Trial scope', 'Week one: discovery', 'Plain paragraph.']) assert(back.text.includes(line), back.text);

    const pdfPath = path.join(home, 'Downloads', 'tiny.pdf');
    await fs.writeFile(pdfPath, minimalPdf('Hello from a PDF'));
    const pdf = await files.readFile({ path: 'Downloads/tiny.pdf' });
    assert.equal(pdf.ok, true, pdf.message);
    assert.match(pdf.text, /Hello from a PDF/);
  }

  await agentRoundTrip();
  console.log('user files smoke ok');
} finally {
  await fs.rm(base, { recursive: true, force: true });
}

// The real agent: the actions are dispatched, reads run straight away, and a
// save is refused until the user's yes arrives as confirmed: true.
async function agentRoundTrip() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-user-files-agent-'));
  for (const dir of ['Downloads', 'Documents', 'Desktop']) await fs.mkdir(path.join(root, dir), { recursive: true });
  await fs.writeFile(path.join(root, 'Downloads', 'Trial scope draft.md'), '# Trial scope\n\nWeek one: discovery.\n');
  const child = childProcess.spawn(process.execPath, ['server/localAgent.mjs'], {
    cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], env: {
      PATH: process.env.PATH, HOME: root, NODE_ENV: 'test',
      JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file', JASPER_AGENT_PORT: '0', JASPER_HOME_INTERCOM_PORT: '0',
      JASPER_APP_CONFIG_DIR: path.join(root, 'config'), JASPER_RUNTIME_ROOT: path.join(root, 'runtime'),
      JASPER_MEMORY_ROOT: path.join(root, 'vault'), JASPER_OBSIDIAN_VAULT: path.join(root, 'vault'),
      JASPER_SKIP_GENERATED_APP_RESTORE: '1', JASPER_OB1_MIRROR_MODE: 'off', OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '',
      JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0', JASPER_PROACTIVE_WATCH: '0',
    },
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  try {
    const deadline = Date.now() + 30000;
    while (!/Local Agent listening on (http:\/\/127\.0\.0\.1:\d+)/.test(output)) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`Agent did not start:\n${output.slice(-2000)}`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const url = output.match(/Local Agent listening on (http:\/\/127\.0\.0\.1:\d+)/)[1];
    const post = async (action, args = {}) => {
      const response = await fetch(`${url}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3001' },
        body: JSON.stringify({ action, args }),
        signal: AbortSignal.timeout(15000),
      });
      return { http: response.status, ...await response.json() };
    };

    const found = await post('list_files', { query: 'trial scope' });
    assert.equal(found.ok, true, found.message);
    assert.deepEqual(found.files.map(file => file.path), ['Downloads/Trial scope draft.md']);

    const read = await post('read_file', { path: 'Downloads/Trial scope draft.md' });
    assert.equal(read.ok, true, read.message);
    assert.equal(read.text, '# Trial scope\n\nWeek one: discovery.');

    const outsideRead = await post('read_file', { path: '../.ssh/config' });
    assert.equal(outsideRead.ok, false);
    assert.equal(outsideRead.status, 'outside_allowed_folders');

    const unasked = await post('write_file', { path: 'Downloads/Trial scope.md', content: '# Final' });
    assert.equal(unasked.ok, false, 'a save needs the user\'s yes');
    assert.equal(unasked.status, 'confirmation_required');
    await assert.rejects(fs.stat(path.join(root, 'Downloads', 'Trial scope.md')), 'nothing is written before the yes');

    const saved = await post('write_file', { path: 'Downloads/Trial scope.md', content: '# Final', confirmed: true });
    assert.equal(saved.ok, true, saved.message);
    assert.equal(await fs.readFile(path.join(root, 'Downloads', 'Trial scope.md'), 'utf8'), '# Final\n');

    const replaced = await post('write_file', { path: 'Downloads/Trial scope.md', content: '# Final v2', confirmed: true, overwrite: true });
    assert.equal(replaced.ok, true, replaced.message);
    assert(replaced.backupPath.startsWith(path.join(root, 'vault', 'File Backups')), replaced.backupPath);

    const intoVault = await post('write_file', { path: 'Documents/x.md', content: 'x', confirmed: true });
    assert.equal(intoVault.ok, true, 'Documents is writable when Jasper\'s data lives elsewhere');

    const audit = (await post('list_audit_events', { limit: 50 })).auditEvents || [];
    assert(audit.some(event => event.action === 'write_file'), 'saves are recorded in the audit log');
    assert(audit.some(event => event.action === 'read_file'), 'reads are recorded in the audit log');
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited.finally(() => clearTimeout(timer));
    }
    await fs.rm(root, { recursive: true, force: true });
  }
}

function minimalPdf(text) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 18 Tf 20 80 Td (${text}) Tj ET`;
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let body = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return body;
}
