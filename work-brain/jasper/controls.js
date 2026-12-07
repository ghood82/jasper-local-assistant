// Jasper's on-screen controls for the Work Brain.
//
// scripts/build-work-brain.mjs puts this file at the end of the map's own
// script, inside its scope, where `state`, `select`, `setLayout` and the rest
// live. Jasper sends one command at a time (window.__wbControl) and gets back a
// small plain object saying what happened, so it can tell the user truthfully.
//
// Every command only looks or navigates: select a neuron, open a panel, change
// the layout, filter, search, close. None of them adds, edits, deletes,
// exports or sends anything, and none presses a button that does.
(function () {
  // What Jasper may call each thing. Names are compared whole, after the map's
  // own norm() (lower case, letters and digits only).
  var TYPE_WORDS = {
    person: 'person|persons|people',
    project: 'project|projects',
    feature: 'feature|features',
    idea: 'idea|ideas',
    platform: 'platform|platforms|tool|tools|platforms and tools|system|systems|app|apps',
    org: 'org|orgs|organization|organizations|organisation|organisations|company|companies',
    source: 'source|sources|meeting|meetings|document|documents|transcript|transcripts',
  };
  var LINK_WORDS = {
    said: 'said|said by someone',
    doc: 'doc|document|documents|in a document',
    you: 'you|mine|added by you|added by me',
    inference: 'inferred|inference|inferred by ai|ai',
    researched: 'research|researched|product research',
    manual: 'manual|by hand|moved by hand|hand offs|handoffs',
    reports: 'reports|reports to|org chart',
    mention: 'mention|mentions|source mentions',
  };
  var OPTION_WORDS = {
    labels: 'labels|label|names|name labels',
    loose: 'unconnected|loose|unlinked|unconnected neurons|loose neurons',
    wide: 'frontline|front line|frontline people|wider org',
  };
  var ALL_WORDS = { all: 'all|everything|every|all of it' };
  var OFF_WORDS = { off: 'off|none|all|everything|show all|clear' };
  var THIS_WORDS = { it: 'this|it|that|selected|this one|that one|the selected one' };
  // Boxes that only show things. A command may close these to get to the map.
  var VIEWERS = ['dlgTodos', 'dlgGuide', 'dlgVoice', 'dlgToday', 'dlgNotes', 'dlgIns', 'dlgExport'];
  // Every other box holds something the user is typing or deciding, so only
  // the user (or an explicit "close") closes it.
  var BOX_NAMES = {
    dlgSource: 'Add a source', dlgWave: 'Import from Wave', dlgTodos: 'All to-dos', dlgGuide: 'Guide', dlgVoice: 'Voice',
    dlgToday: 'Today', dlgNotes: 'Notes', dlgDup: 'Duplicate question', dlgLoose: 'Connect the loose neurons', dlgDoc: 'Create a document',
    dlgIns: 'Insights', dlgSim: 'Follow the path', dlgGov: 'Governance policy', dlgExport: 'Export', dlgNode: 'Add a neuron', dlgLink: 'Add a connection',
  };
  var VIEW_WORDS = {
    map: 'map|the map|3d map|graph',
    today: 'today',
    dashboard: 'dashboard|dash|overview',
    ask: 'ask|ask box|ask panel',
    todos: 'todos|to dos|to do list|all to dos|tasks',
    notes: 'notes|notes and imports',
    insights: 'insights',
    impact: 'what if|impact',
    changes: 'what changed|changes',
    gaps: 'gaps',
    who: 'who knows|who knows what',
    people: 'relationships',
    themes: 'themes',
    meetings: 'meetings|meeting prep',
    ideas: 'ideas',
    tidy: 'tidy|tidy up',
    agents: 'agents|helpers',
    guide: 'guide|help',
    path: 'path|follow the path',
    tabview: 'filters|filter list|view tab',
    tablist: 'neuron list|neurons list|list of neurons|neurons',
    tablinks: 'links|link library',
    tabtodos: 'to do tab|todo tab',
  };
  // The name to say back for each view.
  var VIEW_NAMES = {
    map: 'the map', today: 'Today', dashboard: 'the Dashboard', ask: 'the Ask box', todos: 'All to-dos', notes: 'Notes', insights: 'Insights',
    impact: 'Insights: What if', changes: 'Insights: What changed', gaps: 'Insights: Gaps', who: 'Insights: Who knows', people: 'Insights: Relationships',
    themes: 'Insights: Themes', meetings: 'Insights: Meetings', ideas: 'Insights: Ideas', tidy: 'Insights: Tidy up', agents: 'Agents', guide: 'the Guide',
    path: 'Follow the path', tabview: 'the filters', tablist: 'the neuron list', tablinks: 'the link library', tabtodos: 'the to-do tab',
  };
  var INSIGHT_TABS = ['impact', 'changes', 'gaps', 'who', 'people', 'themes', 'meetings', 'ideas', 'tidy'];
  // The box and the top-bar button behind each view that opens in a box.
  var VIEW_BOX = { today: ['dlgToday', 'btnToday'], todos: ['dlgTodos', 'btnTodos'], notes: ['dlgNotes', 'btnNotes'], guide: ['dlgGuide', 'btnGuide'], path: ['dlgSim', 'btnSim'] };
  var LAYOUTS = { organic: 'organic|free', groups: 'groups|by type|type|grouped', rings: 'rings|ring' };
  var LAYOUT_NAMES = { organic: 'organic', groups: 'by type', rings: 'rings' };
  var SPOTS = { off: 'off|none|clear', manual: 'manual|by hand|hand offs|handoffs|moved by hand', guess: 'guess|guesses|uncertain' };
  var SPOT_NAMES = { manual: 'data moved by hand', guess: 'guesses' };
  var LINK_NAMES = {
    said: 'links someone described', doc: 'links found in a document', you: 'links you added', inference: 'links inferred by AI',
    researched: 'product-research links', manual: 'hand-off links', reports: 'reports-to lines', mention: 'source mentions',
  };

  var text = function (v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 80); };
  // True when the words of `q` appear together, whole, inside `name`.
  var has = function (name, q) { return (' ' + name + ' ').indexOf(' ' + q + ' ') >= 0; };
  // The key in `table` that `raw` names, or null.
  function keyFor(table, raw) {
    var q = norm(raw);
    if (!q) return null;
    for (var k in table) if (table[k].split('|').some(function (w) { return norm(w) === q; })) return k;
    return null;
  }
  function typeFor(raw) { return keyFor(TYPE_WORDS, raw); }
  function linkFor(raw) {
    return keyFor(LINK_WORDS, norm(raw).replace(/\b(links?|lines?|connections?)\b/g, ' '));
  }
  function brief(n) { return { label: text(n.label), type: TYPES[n.type] ? TYPES[n.type].one : '' }; }
  function shownCount() { var c = 0; state.nodes.forEach(function (n) { if (nodeShown(n)) c++; }); return c; }
  function linkCount(n) { return (adj.get(n.id) || []).filter(function (e) { return !isMention(e); }).length; }
  function openTodos(n) { return (todosBy.get(n.id) || []).filter(function (t) { return !t.done; }).length; }

  // ---- finding a neuron by what the user called it ----
  function score(name, q) {
    if (!name) return 0;
    if (name === q) return 100;
    if (name.indexOf(q + ' ') === 0) return 80;
    if (has(name, q)) return 70;
    if (name.indexOf(q) >= 0) return 50;
    if (name.length > 2 && has(q, name)) return 45;
    var slack = q.length >= 8 ? 2 : q.length >= 4 ? 1 : 0;
    if (slack && lev(name, q) <= slack) return 40;
    if (slack && q.indexOf(' ') < 0 && lev(name.split(' ')[0], q) <= 1) return 30;
    return 0;
  }
  function rank(raw, type) {
    var q = norm(raw), out = [];
    if (!q) return out;
    state.nodes.forEach(function (n) {
      if (type && n.type !== type) return;
      var best = 0;
      [n.label].concat(n.aliases || []).forEach(function (name) { best = Math.max(best, score(norm(name), q)); });
      // A person, project or tool wins over the meeting that mentions it.
      if (best && n.type === 'source' && type !== 'source') best -= 5;
      if (best > 0) out.push({ n: n, s: best });
    });
    out.sort(function (a, b) { return b.s - a.s || (adj.get(b.n.id) || []).length - (adj.get(a.n.id) || []).length || a.n.label.localeCompare(b.n.label); });
    return out;
  }
  // "the HDP project" → HDP, among projects.
  function find(raw, typeHint) {
    var type = typeFor(typeHint), found = rank(raw, type);
    if (found.length && found[0].s >= 70) return found;
    var words = norm(raw).split(' ').filter(function (w) { return w && w !== 'the'; });
    var last = words.length > 1 ? typeFor(words[words.length - 1]) : null;
    if (last && !type) { var again = rank(words.slice(0, -1).join(' '), last); if (again.length) return again; }
    return found;
  }
  // One clear winner, or the names to choose between.
  function pick(raw, typeHint) {
    var q = text(raw, 200);
    if (!norm(q)) return { fail: { ok: false, code: 'no_target' } };
    var found = find(q, typeHint);
    if (!found.length) return { fail: { ok: false, code: 'no_match', query: text(q) } };
    var top = found.filter(function (r) { return r.s === found[0].s; });
    if (top.length > 1) return { fail: { ok: false, code: 'ambiguous', query: text(q), names: top.slice(0, 5).map(function (r) { return brief(r.n); }), count: top.length } };
    return { n: found[0].n };
  }

  // ---- boxes ----
  function openBoxes() { return $$('dialog[open]'); }
  function topBox() {
    var open = openBoxes();
    if (!open.length) return null;
    var active = document.activeElement;
    return open.filter(function (d) { return active && d.contains(active); }).pop() || open[open.length - 1];
  }
  function boxName(d) { return d.id === 'dlgIns' ? VIEW_NAMES[INS.tab] || 'Insights' : BOX_NAMES[d.id] || 'A box'; }
  // Closes boxes that only show things. If the user is in the middle of a
  // form or a question, nothing is closed and that box is named instead.
  function clearBoxes(keep) {
    var open = openBoxes();
    var form = open.filter(function (d) { return VIEWERS.indexOf(d.id) < 0 && d.id !== keep; })[0];
    if (form) return { ok: false, code: 'form_open', box: boxName(form) };
    open.forEach(function (d) { if (d.id !== keep) d.close(); });
    return null;
  }
  function toMap() {
    var blocked = clearBoxes();
    if (blocked) return blocked;
    if (DASH.open) closeDash();
    return null;
  }

  // ---- commands ----
  var run = {
    state: function () {
      var box = topBox(), sel = state.selected && state.nodes.get(state.selected), iso = state.isolate && state.nodes.get(state.isolate.id);
      return {
        ok: true, did: 'state', neurons: state.nodes.size, shown: shownCount(), sample: !!state.isSample,
        open: box ? boxName(box) : DASH.open ? 'Dashboard' : '',
        ask: !$('#askPanel').hidden,
        selected: sel ? brief(sel) : null,
        layout: LAYOUT_NAMES[state.layout] || '',
        highlight: SPOT_NAMES[state.spot] || '',
        hidden: ORDER.filter(function (t) { return state.hiddenTypes.has(t); }).map(function (t) { return TYPES[t].label; }),
        isolate: iso ? { label: text(iso.label), depth: state.isolate.depth } : null,
        unconnected: !!state.loose,
        search: text(state.query),
      };
    },

    select: function (c) {
      var p = pick(c.target, c.value);
      if (p.fail) return p.fail;
      var blocked = toMap();
      if (blocked) return blocked;
      var n = p.n;
      select(n.id, true);
      // On a map that has just opened, the neuron has no place yet: fly again once it has.
      if (n.x === undefined) setTimeout(function () { if (state.selected === n.id) select(n.id, true); }, 1500);
      var out = brief(n);
      out.ok = true; out.did = 'select'; out.links = linkCount(n); out.todos = openTodos(n); out.hidden = !nodeShown(n);
      return out;
    },

    deselect: function () {
      if (!state.selected) return { ok: true, did: 'deselect', nothing: true };
      select(null);
      return { ok: true, did: 'deselect' };
    },

    list: function (c) {
      var type = typeFor(c.target);
      if (!type) return { ok: false, code: 'bad_target', want: 'people, projects, features, ideas, platforms, organizations or sources' };
      var rows = [];
      state.nodes.forEach(function (n) { if (n.type === type) rows.push(n); });
      rows.sort(function (a, b) { return (adj.get(b.id) || []).length - (adj.get(a.id) || []).length || a.label.localeCompare(b.label); });
      return { ok: true, did: 'list', what: TYPES[type].label, count: rows.length, names: rows.slice(0, 12).map(function (n) { return text(n.label); }) };
    },

    show: function (c) {
      var key = keyFor(VIEW_WORDS, c.target);
      if (!key) return { ok: false, code: 'bad_target', want: 'map, today, dashboard, ask, to-dos, notes, insights, what if, what changed, gaps, who knows, relationships, themes, meetings, ideas, tidy up, agents, guide, follow the path, filters, neuron list or links' };
      var out = { ok: true, did: 'show', view: VIEW_NAMES[key] }, blocked;
      if (key === 'map') return toMap() || out;
      if (key.indexOf('tab') === 0) {
        blocked = toMap();
        if (blocked) return blocked;
        setTab(key.slice(3)); document.body.classList.add('rail-open');
        return out;
      }
      if (key === 'ask' || key === 'dashboard') {
        blocked = clearBoxes();
        if (blocked) return blocked;
        if (key === 'ask' && $('#askPanel').hidden) $('#btnAsk').click();
        if (key === 'dashboard' && !DASH.open) $('#btnDash').click();
        return out;
      }
      var insight = key === 'insights' || key === 'agents' || INSIGHT_TABS.indexOf(key) >= 0;
      var box = $('#' + (insight ? 'dlgIns' : VIEW_BOX[key][0]));
      blocked = clearBoxes(box.id);
      if (blocked) return blocked;
      if (key === 'insights') { if (!box.open || INS.tab === 'agents') $('#btnIns').click(); }
      else if (key === 'agents') { if (!box.open || INS.tab !== 'agents') $('#btnAgents').click(); }
      else if (insight) openIns(key);
      else if (!box.open) $('#' + VIEW_BOX[key][1]).click();
      // Insights needs something on the map; the map says so itself and stays put.
      if (!box.open) return { ok: false, code: 'empty_map' };
      if (key === 'insights') out.view = boxName(box);
      if (key === 'todos') {
        // "Show Maya's to-dos": the box's own "Show to-dos for" list.
        var sel = $('#tdFor'), want = '';
        if (norm(c.value)) {
          var p = pick(c.value);
          if (p.fail) { p.fail.opened = out.view; return p.fail; }
          if ([].some.call(sel.options, function (o) { return o.value === p.n.id; })) { want = p.n.id; out.who = text(p.n.label); }
          else out.none = text(p.n.label);
        }
        if (sel.value !== want) { sel.value = want; sel.dispatchEvent(new Event('change', { bubbles: true })); }
        out.count = tdList().length;
      }
      return out;
    },

    layout: function (c) {
      var mode = keyFor(LAYOUTS, c.target);
      if (!mode) return { ok: false, code: 'bad_target', want: 'organic, by type or rings' };
      var blocked = toMap();
      if (blocked) return blocked;
      if (state.layout !== mode) $('#segLayout button[data-layout="' + mode + '"]').click();
      return { ok: true, did: 'layout', layout: LAYOUT_NAMES[mode] };
    },

    highlight: function (c) {
      var key = keyFor(SPOTS, c.target);
      if (!key) return { ok: false, code: 'bad_target', want: 'by hand, guesses or off' };
      var blocked = toMap();
      if (blocked) return blocked;
      var spot = key === 'off' ? '' : key;
      if (state.spot !== spot) $('#segSpot button[data-spot="' + spot + '"]').click();
      return { ok: true, did: 'highlight', highlight: SPOT_NAMES[spot] || '', count: spot ? $$('#list .item').length : 0 };
    },

    filter: function (c) {
      var q = norm(c.target), how = norm(c.value) || 'show';
      if (['show', 'hide', 'only'].indexOf(how) < 0) return { ok: false, code: 'bad_value', want: 'show, hide or only' };
      if (!q) return { ok: false, code: 'bad_target', want: 'a kind of neuron, a kind of link, labels, unconnected or frontline' };
      if (keyFor(ALL_WORDS, q)) return how === 'hide' ? { ok: false, code: 'bad_value', want: 'show' } : run.clear();
      var blocked = toMap();
      if (blocked) return blocked;
      var out = { ok: true, did: 'filter', how: how };
      var type = typeFor(q), link = type ? null : linkFor(q), option = type || link ? null : keyFor(OPTION_WORDS, q);
      if (type) {
        if (how === 'only') ORDER.forEach(function (t) { if (t === type) state.hiddenTypes.delete(t); else state.hiddenTypes.add(t); });
        else if (how === 'hide') state.hiddenTypes.add(type);
        else state.hiddenTypes.delete(type);
        out.what = TYPES[type].label;
        applyVisibility(); renderRail(); renderDetail();
        if (how === 'only') setTimeout(fitView, 400);
      } else if (link) {
        if (how === 'only') LINK_ORDER.forEach(function (k) { if (k === link) state.hiddenLinks.delete(k); else state.hiddenLinks.add(k); });
        else if (how === 'hide') state.hiddenLinks.add(link);
        else state.hiddenLinks.delete(link);
        lsSet('nwm.hl', JSON.stringify(Array.from(state.hiddenLinks)));
        out.what = LINK_NAMES[link];
        applyVisibility(); renderRail(); renderDetail();
      } else if (option === 'labels') {
        if (how === 'only') return { ok: false, code: 'bad_value', want: 'show or hide' };
        state.labels = how === 'show'; lsSet('nwm.labels', state.labels ? '1' : '0');
        out.what = 'Name labels';
        paint(); renderRail();
      } else if (option === 'loose') {
        setLoose(how !== 'hide');
        out.what = 'Unconnected neurons'; if (how === 'show') out.how = 'only';
      } else if (option === 'wide') {
        if (how === 'only') return { ok: false, code: 'bad_value', want: 'show or hide' };
        state.wide = how === 'show';
        out.what = 'Frontline people';
        applyVisibility(); renderRail();
      } else {
        return { ok: false, code: 'bad_target', want: 'people, projects, features, ideas, platforms, organizations, sources, a kind of link, labels, unconnected or frontline' };
      }
      out.shown = shownCount();
      return out;
    },

    // Show everything: no type filter, no isolate, no highlight, no search.
    clear: function () {
      var blocked = toMap();
      if (blocked) return blocked;
      state.hiddenTypes.clear(); state.hiddenCats.clear(); state.loose = false; state.isolate = null; state.wide = true;
      if (state.spot) $('#segSpot button[data-spot=""]').click();
      var box = $('#q');
      if (box.value || state.query) { box.value = ''; state.query = ''; }
      if (!$('#hiBar').hidden) $('#hiClear').click();
      applyVisibility(); paint(); renderRail(); renderDetail();
      setTimeout(fitView, 400);
      return { ok: true, did: 'clear', shown: shownCount() };
    },

    isolate: function (c) {
      var q = norm(c.target), current = !q || !!keyFor(THIS_WORDS, q);
      if (keyFor(OFF_WORDS, q)) {
        var blockedOff = toMap();
        if (blockedOff) return blockedOff;
        if (state.isolate) setIsolate(null);
        return { ok: true, did: 'isolate', off: true, shown: shownCount() };
      }
      var n = current ? state.selected && state.nodes.get(state.selected) : null;
      if (!n) {
        if (current) return { ok: false, code: 'no_target' };
        var p = pick(c.target);
        if (p.fail) return p.fail;
        n = p.n;
      }
      var blocked = toMap();
      if (blocked) return blocked;
      var depth = /2|two/.test(String(c.value || '')) ? 2 : 1;
      if (state.selected !== n.id) select(n.id, false);
      setIsolate(n.id, depth);
      return { ok: true, did: 'isolate', label: text(n.label), depth: depth, shown: shownCount() };
    },

    search: function (c) {
      var blocked = toMap();
      if (blocked) return blocked;
      var query = text(c.target, 80), box = $('#q');
      box.value = query; box.dispatchEvent(new Event('input', { bubbles: true }));
      var q = norm(query), rows = [];
      if (q) state.nodes.forEach(function (n) {
        if (nodeShown(n) && (norm(n.label).indexOf(q) >= 0 || (n.aliases || []).some(function (a) { return norm(a).indexOf(q) >= 0; }))) rows.push(n);
      });
      rows.sort(function (a, b) { return (adj.get(b.id) || []).length - (adj.get(a.id) || []).length || a.label.localeCompare(b.label); });
      return { ok: true, did: 'search', query: query, count: rows.length, names: rows.slice(0, 5).map(function (n) { return text(n.label); }) };
    },

    fit: function () {
      var blocked = toMap();
      if (blocked) return blocked;
      $('#btnFit').click();
      return { ok: true, did: 'fit' };
    },

    // Closes the one thing on top. The duplicate question decides an import,
    // so that one is always left for the user.
    close: function () {
      var box = topBox();
      if (box && box.id === 'dlgDup') return { ok: false, code: 'needs_answer', box: boxName(box) };
      if (box) { var name = boxName(box); box.close(); return { ok: true, did: 'close', what: name }; }
      if (!$('#askPanel').hidden) { closeAsk(); return { ok: true, did: 'close', what: 'the Ask box' }; }
      if (DASH.open) { closeDash(); return { ok: true, did: 'close', what: 'the Dashboard' }; }
      if (state.selected) { select(null); return { ok: true, did: 'close', what: 'the neuron panel' }; }
      return { ok: true, did: 'close', nothing: true };
    },
  };

  // The map shows an example first when it has nothing saved here, then loads
  // the real one. A command waits for that, so it never answers from the example.
  var ready = false;
  function isReady() {
    if (!ready && ((!state.loading && store.mode !== 'memory') || performance.now() > 15000)) ready = true;
    return ready;
  }

  window.__wbControl = function (command) {
    var c = command && typeof command === 'object' ? command : {};
    var name = String(c.do || '').toLowerCase();
    return new Promise(function (resolve) {
      if (!Object.prototype.hasOwnProperty.call(run, name)) return resolve({ ok: false, code: 'bad_command' });
      (function go() {
        if (!isReady()) return setTimeout(go, 100);
        try { resolve(run[name]({ target: text(c.target, 200), value: text(c.value, 200) })); }
        catch (e) { resolve({ ok: false, code: 'error' }); }
      })();
    });
  };
  window.__wbControl.commands = Object.keys(run);
})();
