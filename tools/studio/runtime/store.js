/* Tiny IndexedDB store shared by the studio and its live-test page:
 * one project (JSON) plus its asset blobs, kept in this browser only.
 *   MINDARC_STORE.save(project, {name: Blob, ...}) -> Promise
 *   MINDARC_STORE.load() -> Promise<{project, blobs} | null>
 */
(function () {
  'use strict';
  var DB = 'mindar-cylinder-studio', STORE = 'kv';
  function open() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DB, 1);
      r.onupgradeneeded = function () { r.result.createObjectStore(STORE); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  function tx(mode, fn) {
    return open().then(function (db) {
      return new Promise(function (res, rej) {
        var t = db.transaction(STORE, mode), s = t.objectStore(STORE), out = fn(s);
        t.oncomplete = function () { res(out && out.result !== undefined ? out.result : out); db.close(); };
        t.onerror = function () { rej(t.error); db.close(); };
      });
    });
  }
  window.MINDARC_STORE = {
    save: function (project, blobs) {
      return tx('readwrite', function (s) { s.put({project: project, blobs: blobs || {}}, 'current'); });
    },
    load: function () {
      return tx('readonly', function (s) { return s.get('current'); }).then(function (v) { return v || null; });
    }
  };
})();
