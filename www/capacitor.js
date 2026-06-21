/**
 * capacitor.js — Browser mock of the Capacitor native bridge.
 *
 * Used for local development in a browser (npx serve / python -m http.server).
 * In a real Android WebView the native shell intercepts this URL and serves
 * the real Capacitor bridge, so this file is never used on-device.
 *
 * Storage: IndexedDB (key = "DIRECTORY/path"), so data persists across reloads.
 * Share:   Triggers a browser download.
 * Browser: Opens URLs in a new tab.
 */
(function () {
  "use strict";

  // ── IndexedDB wrapper ─────────────────────────────────────────────────

  const DB_NAME    = "abrain-dev";
  const STORE_NAME = "files";
  let _db = null;

  function _openDB() {
    if (_db) return Promise.resolve(_db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = e => e.target.result.createObjectStore(STORE_NAME);
      req.onsuccess = e => { _db = e.target.result; resolve(_db); };
      req.onerror   = e => reject(e.target.error);
    });
  }

  async function _dbGet(key) {
    const db = await _openDB();
    return new Promise((resolve, reject) => {
      const tx  = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = e => resolve(e.target.result);
      req.onerror   = e => reject(e.target.error);
    });
  }

  async function _dbPut(key, value) {
    const db = await _openDB();
    return new Promise((resolve, reject) => {
      const tx  = db.transaction(STORE_NAME, "readwrite");
      const req = tx.objectStore(STORE_NAME).put(value, key);
      req.onsuccess = () => resolve();
      req.onerror   = e => reject(e.target.error);
    });
  }

  async function _dbDelete(key) {
    const db = await _openDB();
    return new Promise((resolve, reject) => {
      const tx  = db.transaction(STORE_NAME, "readwrite");
      const req = tx.objectStore(STORE_NAME).delete(key);
      req.onsuccess = () => resolve();
      req.onerror   = e => reject(e.target.error);
    });
  }

  function _fileKey(path, directory) {
    return `${directory || "DATA"}/${path}`;
  }

  // ── Filesystem plugin mock ─────────────────────────────────────────────

  const Filesystem = {
    async mkdir() {
      // Directories are implicit in our flat key-value store — no-op
      return {};
    },

    async readFile({ path, directory, encoding }) {
      const key  = _fileKey(path, directory);
      const data = await _dbGet(key);
      if (data === undefined) {
        throw new Error(`File not found: ${key}`);
      }
      return { data };
    },

    async writeFile({ path, directory, data, encoding, recursive }) {
      const key = _fileKey(path, directory);
      await _dbPut(key, data);
      return { uri: `mock://${key}` };
    },

    async deleteFile({ path, directory }) {
      await _dbDelete(_fileKey(path, directory));
      return {};
    },

    async getUri({ path, directory }) {
      // Return a pseudo-URI; the Share mock will re-read the file by key
      const key = _fileKey(path, directory);
      return { uri: `mock-share://${key}` };
    },
  };

  // ── Share plugin mock ──────────────────────────────────────────────────

  const Share = {
    async share({ title, url, text, dialogTitle }) {
      if (url && url.startsWith("mock-share://")) {
        // Reconstruct the key and read from IndexedDB, then trigger download
        const key  = url.replace("mock-share://", "");
        const data = await _dbGet(key);
        if (data !== undefined) {
          const filename   = key.split("/").pop() || title || "export";
          const isBase64   = !key.endsWith(".json") && !key.endsWith(".md");
          let blob;
          if (isBase64) {
            const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
            blob = new Blob([bytes], { type: "image/png" });
          } else {
            blob = new Blob([data], { type: "text/plain" });
          }
          const a  = document.createElement("a");
          a.href   = URL.createObjectURL(blob);
          a.download = filename;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 5000);
          return {};
        }
      }
      if (text) {
        // Fallback: copy text to clipboard and alert
        try { await navigator.clipboard.writeText(text); }
        catch (_) {}
        alert(`[Dev] Share: ${title || dialogTitle}\n\n${text.slice(0, 200)}`);
      }
      return {};
    },
  };

  // ── Browser plugin mock ────────────────────────────────────────────────

  const Browser = {
    async open({ url }) {
      window.open(url, "_blank", "noopener,noreferrer");
      return {};
    },
    async close() { return {}; },
  };

  // ── Expose window.Capacitor ────────────────────────────────────────────

  window.Capacitor = {
    Plugins:         { Filesystem, Share, Browser },
    isNativePlatform: () => false,
    getPlatform:      () => "web",
    isPluginAvailable: name => ["Filesystem", "Share", "Browser"].includes(name),
  };

  console.info(
    "%c[ABrain Dev] Browser mock active — data stored in IndexedDB (%s)",
    "color:#89b4fa;font-weight:bold",
    DB_NAME,
  );
})();
