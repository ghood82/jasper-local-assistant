// Builds Jasper's copy of the Work Brain page from the Neural Work Map source.
//
//   work-brain/source/neural-work-map.html   the map, exactly as published in Claude
//   public/work-brain/index.html             what Jasper serves (this script's output)
//
// The map is developed and published in Claude. When it gains a feature, copy
// the new page over the source file and run `npm run build:work-brain`. The
// changes below adapt it to Jasper; if one no longer applies, the build stops
// and names it instead of shipping a half-adapted page.
//
//   node scripts/build-work-brain.mjs           write the output
//   node scripts/build-work-brain.mjs --check   fail if the output is out of date
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(root, 'work-brain/source/neural-work-map.html');
const OUTPUT = path.join(root, 'public/work-brain/index.html');
const CONTROLS = path.join(root, 'work-brain/jasper/controls.js');

const MODEL_HINT = 'Pick a model for "Work brain" in Jasper’s Settings › AI Models.';

// [find, replace, exact count or null for "at least one"]
const CHANGES = [
  ['<title>Neural Work Map</title>', '<title>Work Brain</title>\n<script src="./bridge.js"></script>', 1],
  ['your Claude connector settings', 'Jasper’s Settings › Connectors & plugins', null],
  ['Open the map in Claude and allow it to use Claude when asked.', MODEL_HINT, null],
  ['Open the map in Claude to use it.', MODEL_HINT, null],
  ['Open the map in Claude to export.', 'Restart Jasper and try again.', null],
  ['Open the map in Claude to download documents.', 'Restart Jasper and try again.', null],
  [' Open the map in Claude.', ` ${MODEL_HINT}`, null],
  ['Open this map in Claude and connect Google Calendar in your connector settings.', 'Connect Google Calendar in Jasper’s Settings › Connectors & plugins.', null],
  // Jasper's own message for a missing model or a model error is more useful than the generic one.
  ['function sampleFail(e) { const code = e && e.code;',
    "function sampleFail(e) { const code = e && e.code; if (window.__JASPER_WORK_BRAIN && e && e.message && ['sampling_disabled', 'model_error', 'too_large'].includes(code)) { if (code === 'sampling_disabled') sampleOff = true; return e.message; }", 1],
  // Jasper does the listening. Reading answers aloud still works here.
  ['const CAN_LISTEN = !!SR && MIC_OK;', 'const CAN_LISTEN = !!SR && MIC_OK && !window.__JASPER_WORK_BRAIN;', 1],
  ['const noListenMsg = () => !SR ?', "const noListenMsg = () => window.__JASPER_WORK_BRAIN ? 'Inside Jasper, talk to Jasper to use your voice. Reading answers aloud still works here.' : !SR ?", 1],
  // Erase map: a row in the Export box (ERASE_HOOK below does the work).
  ['Nothing here changes the map except Restore, which only adds what is missing.',
    'Nothing here changes the map except Restore, which only adds what is missing, and Erase map.', 1],
  ['<label class="btn" for="exFile">Choose file</label><input type="file" id="exFile" accept=".json,application/json" hidden></div>',
    '<label class="btn" for="exFile">Choose file</label><input type="file" id="exFile" accept=".json,application/json" hidden></div>\n'
    + '  <div class="exrow"><div><b>Erase map</b><span id="exEraseText">Removes everything from the map so you can start blank. A backup is saved to your Exports folder first.</span></div>'
    + '<button class="btn danger" type="button" id="exErase">Erase map…</button><button class="btn quiet" type="button" id="exEraseNo" hidden>Cancel</button></div>', 1],
];

// Erase map (Jasper only). The first click only asks; the second saves a
// backup to Exports and then removes every item through the map's own store,
// so each delete is saved (and synced) like any other delete. If the backup
// cannot be saved, nothing is erased. The backup also carries the recent
// documents and activity log, which Restore does not read but which are
// cleared here too. It goes inside the map's own scope.
const ERASE_HOOK = `
(function () {
  var btn = $('#exErase'), no = $('#exEraseNo'), text = $('#exEraseText');
  if (!btn || !no || !text) return;
  var about = text.textContent, armed = false;
  var plural = function (n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); };
  function reset() { armed = false; btn.textContent = 'Erase map…'; btn.disabled = false; no.hidden = true; text.textContent = about; }
  $('#btnExport').addEventListener('click', reset);
  no.addEventListener('click', function () { reset(); showNote($('#exNote')); });
  btn.addEventListener('click', async function () {
    var note = $('#exNote');
    if (state.isSample) { reset(); return showNote(note, 'This is the example map, so there is nothing to erase. Click Start empty to begin a blank map.'); }
    if (state.busy) { reset(); return showNote(note, 'The map is still working on something. Stop it or let it finish, then erase.'); }
    var total = state.nodes.size + state.edges.size + state.facts.size + state.links.size + state.todos.size + state.ideas.size;
    if (!total && !state.gov) { reset(); return showNote(note, 'The map is already empty.'); }
    if (!armed) {
      armed = true; showNote(note);
      text.textContent = 'This removes all ' + plural(state.nodes.size, 'neuron') + ', ' + plural(state.edges.size, 'connection') + ' and ' + plural(state.facts.size, 'note')
        + ', plus your to-dos, links, ideas, agent rules, recent documents and activity log. A backup is saved first. Erase everything?';
      btn.textContent = 'Yes, erase everything'; no.hidden = false;
      return;
    }
    btn.disabled = true; no.hidden = true;
    var saved = null;
    try {
      var copy = JSON.parse(buildBackup()); copy.recentDocuments = recentDocs(); copy.activity = agLog;
      if (downloads) saved = await downloads.save({ filename: 'work-map-backup-before-erase-' + stamp() + '.json', data: JSON.stringify(copy) });
    } catch (e) { saved = null; }
    if (!saved || saved.status !== 'saved') { reset(); return showNote(note, 'The backup could not be saved, so nothing was erased.'); }
    if (state.busy) { reset(); return showNote(note, 'The map started working on something, so nothing was erased. The backup was still saved.'); }
    store.del('e', Array.from(state.edges.keys())); store.del('f', Array.from(state.facts.keys())); store.del('l', Array.from(state.links.keys()));
    store.del('t', Array.from(state.todos.keys())); store.del('i', Array.from(state.ideas.keys())); store.del('n', Array.from(state.nodes.keys()));
    if (state.gov) store.setGov(null);
    state.nodes.clear(); state.edges.clear(); state.facts.clear(); state.links.clear(); state.todos.clear(); state.ideas.clear();
    agLog = []; INS.themes = null;
    lsSet('nwm.aglog', '[]'); lsSet('nwm.docs', '[]'); lsSet('nwm.themes', '{}'); lsSet('nwm.tidyskip', '[]'); lsSet('nwm.has', '0');
    state.isolate = null; select(null); syncGraph();
    reset();
    var file = String(saved.path || '').split(/[\\\\/]/).pop();
    showNote(note, 'The map is now blank. The backup' + (file ? ' (' + file + ')' : '') + ' is in Documents › JASPER › Work Brain › Exports, and Restore from a backup brings the map back. While the map is empty, opening the Work Brain shows the example map.');
  });
})();
`;

// Lets Jasper fly the map to a neuron ("open the Work Brain on HDP"). It goes
// inside the map's own scope, where state and select live.
const FOCUS_HOOK = `
window.__wbFocus = function (query) {
  var q = String(query || '').toLowerCase().trim(), tries = 0;
  if (!q) return;
  (function go() {
    try {
      if (!state.nodes.size) { if (tries++ < 40) setTimeout(go, 250); return; }
      var best = null, top = 0;
      state.nodes.forEach(function (n) {
        if (n.type === 'source') return;
        [n.label].concat(n.aliases || []).forEach(function (raw) {
          var nm = String(raw).toLowerCase();
          var s = nm === q ? 100 : nm.indexOf(q) === 0 ? 60 : nm.indexOf(q) >= 0 ? 40 : (nm.length > 2 && q.indexOf(nm) >= 0) ? 30 : 0;
          if (s > top) { top = s; best = n; }
        });
      });
      if (!best) { var box = document.getElementById('q'); if (box) { box.value = query; box.dispatchEvent(new Event('input', { bubbles: true })); } return; }
      select(best.id, true);
      if (best.x === undefined) setTimeout(function () { select(best.id, true); }, 1500);
    } catch (e) { /* the map is still starting */ }
  })();
};
})();
</script>
</body>`;
const PAGE_END = '\n})();\n</script>\n</body>';

// Jasper's on-screen controls ("select Maya", "show the dashboard", "switch to
// rings"). The code is work-brain/jasper/controls.js; it goes inside the map's
// own scope and calls the map's own functions and buttons, which are listed
// here so the build stops if the map renames or drops one.
const CONTROL_HOOK = `\n${fs.readFileSync(CONTROLS, 'utf8').trim()}\n`;
const CONTROL_NEEDS = {
  names: ['state', 'store', 'TYPES', 'ORDER', 'LINK_ORDER', 'INS', 'DASH', 'adj', 'todosBy', 'norm', 'lsSet', 'isMention', '$', '$$',
    'select', 'nodeShown', 'applyVisibility', 'paint', 'renderRail', 'renderDetail', 'setTab', 'setIsolate', 'setLoose', 'fitView',
    'openIns', 'closeDash', 'closeAsk', 'tdList', 'lev'],
  ids: ['q', 'list', 'segLayout', 'segSpot', 'askPanel', 'hiBar', 'hiClear', 'tdFor',
    'btnToday', 'btnDash', 'btnAsk', 'btnTodos', 'btnNotes', 'btnSim', 'btnIns', 'btnAgents', 'btnGuide', 'btnFit',
    'dlgSource', 'dlgWave', 'dlgTodos', 'dlgGuide', 'dlgVoice', 'dlgToday', 'dlgNotes', 'dlgDup', 'dlgLoose', 'dlgDoc', 'dlgIns', 'dlgSim', 'dlgGov', 'dlgExport', 'dlgNode', 'dlgLink'],
  text: ['data-layout="organic"', 'data-layout="groups"', 'data-layout="rings"', 'data-spot=""', 'data-spot="manual"', 'data-spot="guess"',
    'hiddenTypes', 'hiddenLinks', 'hiddenCats', "lsSet('nwm.hl'", "lsSet('nwm.labels'", 'get mode()', 'state.loading',
    ...['said', 'doc', 'you', 'inference', 'researched', 'manual', 'reports', 'mention'].map(kind => `'${kind}'`),
    ...['impact', 'changes', 'gaps', 'who', 'people', 'themes', 'meetings', 'ideas', 'tidy', 'agents'].map(tab => `['${tab}', '`)],
};

function missingControlNeeds(source) {
  const defined = name => {
    const n = name.replace(/\$/g, '\\$');
    return new RegExp(`(?:^|[\\s;{(,])(?:function ${n}\\(|(?:const|let|var) (?:[\\w$]+ = [^;\\n]*?, )*${n} = )`, 'm').test(source);
  };
  return [
    ...CONTROL_NEEDS.names.filter(name => !defined(name)).map(name => `${name} (a name in the map's script)`),
    ...CONTROL_NEEDS.ids.filter(id => !source.includes(`id="${id}"`)).map(id => `#${id}`),
    ...CONTROL_NEEDS.text.filter(text => !source.includes(text)),
  ];
}

export function buildWorkBrainPage(source) {
  let page = source;
  for (const [find, replace, count] of CHANGES) {
    const found = page.split(find).length - 1;
    if (!found || (count !== null && found !== count)) {
      throw new Error(`Work Brain build: expected ${count ?? 'at least one'} of ${JSON.stringify(find.slice(0, 80))}, found ${found}. The map changed; update CHANGES in scripts/build-work-brain.mjs.`);
    }
    page = page.split(find).join(replace);
  }
  if (page.split(PAGE_END).length !== 2) throw new Error('Work Brain build: the end of the map script changed; update FOCUS_HOOK placement.');
  const missing = missingControlNeeds(page);
  if (missing.length) throw new Error(`Work Brain build: the map no longer has ${missing.join(', ')}. Jasper's controls use it; update work-brain/jasper/controls.js and CONTROL_NEEDS in scripts/build-work-brain.mjs.`);
  return page.replace(PAGE_END, () => `\n${ERASE_HOOK}${CONTROL_HOOK}${FOCUS_HOOK}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const built = buildWorkBrainPage(fs.readFileSync(SOURCE, 'utf8'));
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(OUTPUT) ? fs.readFileSync(OUTPUT, 'utf8') : '';
    if (current !== built) {
      console.error('public/work-brain/index.html is out of date. Run: npm run build:work-brain');
      process.exit(1);
    }
    console.log('Work Brain page is up to date.');
  } else {
    fs.writeFileSync(OUTPUT, built);
    console.log(`Built public/work-brain/index.html (${built.length.toLocaleString()} bytes).`);
  }
}
