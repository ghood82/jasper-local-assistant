// Work Brain bridge.
// The Work Brain page (index.html) was built for Claude's artifact runtime, which
// gives it window.claude.use('db' | 'sample' | 'mcp' | 'downloads' | 'user').
// Inside Jasper the page runs in an iframe, and this file provides the same five
// capabilities by asking the Jasper window that hosts it (WorkBrainOverlay.tsx).
// The host holds the dashboard key and talks to the local agent; this page never
// sees a key or token.
(function () {
  'use strict';
  var HOST = window.parent;
  var ORIGIN = window.location.origin;
  var pending = new Map();
  var seq = 0;
  var inJasper = HOST && HOST !== window;
  window.__JASPER_WORK_BRAIN = inJasper;

  function fail(code, message) {
    var e = new Error(message || 'The Work Brain request failed.');
    e.code = code || 'error';
    return e;
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== HOST || ev.origin !== ORIGIN) return;
    var m = ev.data;
    if (!m || m.source !== 'work-brain-host') return;
    // Jasper asks the map to reload (after a voice change) or to fly to a neuron.
    if (m.event === 'reload') { window.location.reload(); return; }
    if (m.event === 'focus') { if (typeof window.__wbFocus === 'function') window.__wbFocus(String(m.query || '').slice(0, 200)); return; }
    // Jasper runs one on-screen command ("select Maya", "show the dashboard")
    // and is told what the map did. The commands are in the page itself
    // (work-brain/jasper/controls.js); this only carries them across.
    if (m.event === 'control') {
      var cid = m.cid;
      var answer = function (result) {
        HOST.postMessage({ source: 'work-brain', id: 0, op: 'control.result', args: { cid: cid, result: result } }, ORIGIN);
      };
      if (typeof window.__wbControl !== 'function') { answer({ ok: false, code: 'not_ready' }); return; }
      Promise.resolve()
        .then(function () { return window.__wbControl(m.command); })
        .then(answer, function () { answer({ ok: false, code: 'error' }); });
      return;
    }
    if (typeof m.id !== 'number') return;
    var p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m);
    else p.reject(fail(m.code, m.message));
  });

  function rpc(op, args, signal) {
    return new Promise(function (resolve, reject) {
      if (!inJasper) return reject(fail('sampling_disabled', 'Open the Work Brain from Jasper.'));
      if (signal && signal.aborted) return reject(fail('cancelled', 'Stopped.'));
      var id = ++seq;
      pending.set(id, { resolve: resolve, reject: reject });
      if (signal) {
        signal.addEventListener('abort', function () {
          if (!pending.has(id)) return;
          pending.delete(id);
          reject(fail('cancelled', 'Stopped.'));
        }, { once: true });
      }
      HOST.postMessage({ source: 'work-brain', id: id, op: op, args: args || {} }, ORIGIN);
    });
  }

  // ---------- db: documents stored as JSON files under Documents/JASPER/Work Brain ----------
  function docRef(path) {
    return {
      path: path,
      id: String(path).split('/').pop(),
      get: function () {
        return rpc('db.get', { path: path }).then(function (r) {
          return { id: String(path).split('/').pop(), exists: !!r.exists, data: function () { return r.data; } };
        });
      },
      set: function (data) { return rpc('db.set', { path: path, data: data }).then(function () {}); },
      update: function (data) { return rpc('db.update', { path: path, data: data }).then(function () {}); },
      delete: function () { return rpc('db.delete', { path: path }).then(function () {}); },
    };
  }
  var db = {
    doc: docRef,
    collection: function (path) {
      return {
        path: path,
        doc: function (id) { return docRef(path + '/' + id); },
        get: function () {
          return rpc('db.list', { collection: path }).then(function (r) {
            var docs = (r.docs || []).map(function (d) {
              return { id: d.id, exists: true, ref: docRef(path + '/' + d.id), data: function () { return d.data; } };
            });
            return { docs: docs, size: docs.length, empty: !docs.length, forEach: function (fn) { docs.forEach(fn); } };
          });
        },
      };
    },
  };

  // ---------- sample: the model Jasper routes "Work brain" to ----------
  function sample(input, opts) {
    opts = opts || {};
    return rpc('sample', { input: input, maxTokens: opts.maxTokens }, opts.signal).then(function (r) {
      var text = String(r.text || '');
      if (typeof opts.onText === 'function') { try { opts.onText({ text: text }); } catch (e) { /* page's own handler */ } }
      return { text: text, truncated: !!r.truncated };
    });
  }
  sample.json = function (input, opts) {
    opts = opts || {};
    return rpc('sample', { input: input, json: true, maxTokens: opts.maxTokens }, opts.signal).then(function (r) { return r.data; });
  };
  // No in-page tools yet: the map packs what it needs into the question instead.
  sample.limits = function () { return Promise.resolve({ tools: null }); };

  // ---------- mcp: Jasper's connectors (and its Wave setup) ----------
  function payloadOf(result) {
    if (!result) return null;
    if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
    var parts = [];
    (result.content || []).forEach(function (b) { if (b && b.type === 'text' && typeof b.text === 'string') parts.push(b.text); });
    try { return JSON.parse(parts.join('')); } catch (e) { return null; }
  }
  var mcp = {
    callTool: function (server, tool, input) {
      return rpc('mcp', { server: server, tool: tool, input: input || {} }).then(function (r) {
        var result = r.result || {};
        var out = { content: Array.isArray(result.content) ? result.content : [] };
        var p = payloadOf(result);
        if (p && typeof p === 'object') out.payload = p;
        return out;
      });
    },
  };

  // ---------- downloads: files land in Documents/JASPER/Work Brain/Exports ----------
  function toBase64(data) {
    if (typeof data === 'string') return Promise.resolve({ text: data });
    var blobP = data instanceof Blob ? data.arrayBuffer() : Promise.resolve(data instanceof ArrayBuffer ? data : (data && data.buffer) || new ArrayBuffer(0));
    return blobP.then(function (buf) {
      var bytes = new Uint8Array(buf), bin = '', CH = 0x8000;
      for (var i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
      return { base64: btoa(bin) };
    });
  }
  var downloads = {
    save: function (o) {
      o = o || {};
      return toBase64(o.data).then(function (body) {
        var args = { filename: o.filename };
        if (body.base64 !== undefined) args.base64 = body.base64; else args.text = body.text;
        return rpc('save', args);
      }).then(function (r) {
        try { HOST.postMessage({ source: 'work-brain', id: 0, op: 'notice', args: { text: 'Saved ' + (r.name || o.filename) + ' to Documents › JASPER › Work Brain › Exports.' } }, ORIGIN); } catch (e) { /* notice only */ }
        return { status: 'saved', path: r.path };
      });
    },
  };

  var user = { id: function () { return 'jasper'; } };
  var caps = { db: db, sample: sample, mcp: mcp, downloads: downloads, user: user };

  window.claude = window.claude || {};
  window.claude.use = function (name) {
    if (!inJasper) return Promise.reject(fail('not_declared', 'Open the Work Brain from Jasper.'));
    if (!caps[name]) return Promise.reject(fail('not_declared', 'Unknown capability: ' + name));
    return Promise.resolve(caps[name]);
  };
})();
