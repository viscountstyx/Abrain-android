/**
 * android-api.js — Capacitor platform bridge for ABrain Android.
 *
 * Sets up window.pywebview = { api: { ... } } using Capacitor plugins,
 * so all other JS modules (state.js, maps.js, bridge.js, etc.) work
 * without modification.
 *
 * Plugin dependencies (bundled by Capacitor):
 *   @capacitor/filesystem  — JSON file storage in private app data dir
 *   @capacitor/share       — share exports via system share sheet
 *   @capacitor/browser     — in-app browser for URLs
 *
 * NOTE: This file is Android-specific. The desktop app uses api.py instead.
 * Keep this in sync with api.py when adding/changing features.
 */

(function setupAndroidBridge() {
  "use strict";

  const DATA_DIR       = "abrain";
  const SCHEMA_VERSION = 1;

  // ── Capacitor plugin accessors ────────────────────────────────────────

  function _fs()      { return window.Capacitor.Plugins.Filesystem; }
  function _share()   { return window.Capacitor.Plugins.Share; }
  function _browser() { return window.Capacitor.Plugins.Browser; }

  // ── Helpers ────────────────────────────────────────────────────────────

  function _now() {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  function _uuid() {
    return crypto.randomUUID();
  }

  async function _ensureDataDir() {
    try {
      await _fs().mkdir({ path: DATA_DIR, directory: "DATA", recursive: true });
    } catch (_) {
      // Directory already exists — ignore
    }
  }

  async function _readJson(filename) {
    const result = await _fs().readFile({
      path:      `${DATA_DIR}/${filename}`,
      directory: "DATA",
      encoding:  "utf8",
    });
    return JSON.parse(result.data);
  }

  async function _writeJson(filename, data) {
    await _ensureDataDir();
    await _fs().writeFile({
      path:      `${DATA_DIR}/${filename}`,
      directory: "DATA",
      encoding:  "utf8",
      data:      JSON.stringify(data, null, 2),
      recursive: true,
    });
  }

  async function _deleteFile(filename) {
    try {
      await _fs().deleteFile({ path: `${DATA_DIR}/${filename}`, directory: "DATA" });
    } catch (_) {
      // File may not exist — ignore
    }
  }

  function _migrate(data) {
    data.schemaVersion = SCHEMA_VERSION;
    return data;
  }

  // ── ICS calendar parser (no RRULE expansion — v1) ────────────────────

  function _parseICSDate(value, params) {
    if ((params && params["VALUE"] === "DATE") || value.length === 8) {
      return new Date(`${value.slice(0,4)}-${value.slice(4,6)}-${value.slice(6,8)}T00:00:00Z`);
    }
    const y  = value.slice(0, 4);
    const mo = value.slice(4, 6);
    const d  = value.slice(6, 8);
    const h  = value.slice(9, 11);
    const mi = value.slice(11, 13);
    const s  = value.slice(13, 15) || "00";
    const tz = value.endsWith("Z") ? "Z" : "+00:00";
    return new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${tz}`);
  }

  function _decodeICSText(v) {
    return (v || "")
      .replace(/\\,/g, ",")
      .replace(/\\n/g, "\n")
      .replace(/\\;/g, ";")
      .replace(/\\\\/g, "\\");
  }

  function _parseICS(text, windowStart, windowEnd) {
    // Unfold continuation lines (RFC 5545)
    const lines = [];
    for (const line of text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n")) {
      if (/^\s/.test(line) && lines.length > 0) {
        lines[lines.length - 1] += line.trim();
      } else {
        lines.push(line);
      }
    }

    const events = [];
    let inEvent = false;
    let ev = null;

    for (const rawLine of lines) {
      const line = rawLine.trim();

      if (line === "BEGIN:VEVENT") {
        inEvent = true;
        ev = { declined: false };
        continue;
      }
      if (line === "END:VEVENT") {
        inEvent = false;
        if (ev && ev.start) events.push(ev);
        ev = null;
        continue;
      }
      if (!inEvent || !ev) continue;

      const colonIdx = line.indexOf(":");
      if (colonIdx === -1) continue;
      const propFull = line.slice(0, colonIdx);
      const value    = line.slice(colonIdx + 1);
      const parts    = propFull.split(";");
      const propName = parts[0].toUpperCase();
      const params   = {};
      parts.slice(1).forEach(p => {
        const eq = p.indexOf("=");
        if (eq !== -1) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).toUpperCase();
      });

      switch (propName) {
        case "UID":     ev.uid      = value; break;
        case "SUMMARY": ev.summary  = _decodeICSText(value); break;
        case "LOCATION":ev.location = _decodeICSText(value); break;
        case "DTSTART":
          ev.allDay = params["VALUE"] === "DATE" || value.length === 8;
          try { ev.start = _parseICSDate(value, params); } catch (_) {}
          break;
        case "DTEND":
          try { ev.end = _parseICSDate(value, params); } catch (_) {}
          break;
        case "ATTENDEE":
          if (params["PARTSTAT"] === "DECLINED") ev.declined = true;
          break;
      }
    }

    return events
      .filter(e => {
        if (e.declined || !e.start) return false;
        const end = e.end || e.start;
        return e.start <= windowEnd && end >= windowStart;
      })
      .sort((a, b) => a.start - b.start)
      .map(e => ({
        uid:      (e.uid || "") + "@" + e.start.toISOString(),
        summary:  e.summary  || "",
        start:    e.start.toISOString(),
        end:      e.end ? e.end.toISOString() : null,
        allDay:   e.allDay   || false,
        location: e.location || "",
        declined: false,
      }));
  }

  // ── Jira helper ────────────────────────────────────────────────────────

  function _mapJiraIssues(items, base) {
    return items.map(item => {
      const f = item.fields || {};
      return {
        key:       item.key,
        summary:   f.summary  || "",
        status:    (f.status    || {}).name || "",
        priority:  f.priority  ? (f.priority.name  || "") : "",
        issueType: f.issuetype ? (f.issuetype.name || "") : "",
        url:       `${base}/browse/${item.key}`,
      };
    });
  }

  // ── Share helper ──────────────────────────────────────────────────────

  async function _shareFile(filename, data, encoding, dialogTitle) {
    try {
      const Filesystem = _fs();
      await Filesystem.writeFile({ path: filename, directory: "CACHE", data, encoding });
      const { uri } = await Filesystem.getUri({ path: filename, directory: "CACHE" });
      await _share().share({ title: filename, url: uri, dialogTitle });
    } catch (e) {
      console.error("_shareFile failed:", e);
    }
  }

  // ── API ────────────────────────────────────────────────────────────────

  const api = {

    // ── Map index ──────────────────────────────────────────────────────

    async load_maps() {
      try {
        return _migrate(await _readJson("maps.json"));
      } catch (_) {
        const def = { schemaVersion: SCHEMA_VERSION, maps: [], activeMapId: null };
        await _writeJson("maps.json", def);
        return def;
      }
    },

    async save_maps_index(data) {
      await _writeJson("maps.json", data);
      return { ok: true };
    },

    async create_map(name) {
      const mapId  = _uuid();
      const rootId = _uuid();
      const now    = _now();
      const mapData = {
        schemaVersion: SCHEMA_VERSION,
        mapId,
        mapName:    name,
        rootNodeId: rootId,
        nodes: {
          [rootId]: {
            id: rootId, title: name, parentId: null, childIds: [],
            status: null, notes: "", tags: [], dueDate: null,
            priority: null, color: null, attachments: [],
            crossMapLinks: [], relatedLinks: [],
            nodeType: null, calStart: null, calEnd: null,
            recurrenceType: null, recurrenceInterval: null, recurrenceUnit: null,
            hiddenUntil: null, createdAt: now, updatedAt: now,
          },
        },
      };
      await _writeJson(`${mapId}.json`, mapData);
      const index   = await this.load_maps();
      const mapMeta = { id: mapId, name, createdAt: now, updatedAt: now };
      index.maps.push(mapMeta);
      await _writeJson("maps.json", index);
      return { mapMeta, mapData };
    },

    async delete_map(mapId) {
      await _deleteFile(`${mapId}.json`);
      const index = await this.load_maps();
      index.maps  = index.maps.filter(m => m.id !== mapId);
      if (index.activeMapId === mapId) {
        index.activeMapId = index.maps[0] ? index.maps[0].id : null;
      }
      await _writeJson("maps.json", index);
      return { ok: true };
    },

    async rename_map(mapId, name) {
      const index = await this.load_maps();
      for (const m of index.maps) {
        if (m.id === mapId) { m.name = name; m.updatedAt = _now(); break; }
      }
      await _writeJson("maps.json", index);
      try {
        const data   = await _readJson(`${mapId}.json`);
        data.mapName = name;
        await _writeJson(`${mapId}.json`, data);
      } catch (_) {}
      return { ok: true };
    },

    // ── Map data ───────────────────────────────────────────────────────

    async load_map(mapId) {
      try {
        return _migrate(await _readJson(`${mapId}.json`));
      } catch (_) {
        return { error: "Map not found" };
      }
    },

    async save_map(mapId, data) {
      await _writeJson(`${mapId}.json`, data);
      const index = await this.load_maps();
      for (const m of index.maps) {
        if (m.id === mapId) { m.updatedAt = _now(); break; }
      }
      await _writeJson("maps.json", index);
      return { ok: true };
    },

    // ── Export ─────────────────────────────────────────────────────────
    // On Android we share files instead of presenting a save-path dialog.

    async pick_save_path(filename) {
      return { path: filename };
    },

    async export_json(path, data) {
      const filename = path.split("/").pop() || path;
      await _shareFile(filename, JSON.stringify(data, null, 2), "utf8", "Export JSON");
      return { ok: true };
    },

    async export_markdown(path, data) {
      const nodes  = data.nodes  || {};
      const rootId = data.rootNodeId;
      const lines  = [];
      function walk(nodeId, depth) {
        const node = nodes[nodeId];
        if (!node) return;
        const prefix    = depth === 0 ? "#".repeat(Math.min(depth + 1, 6)) : "  ".repeat(depth - 1) + "-";
        const statusStr = node.status ? ` \`${node.status}\`` : "";
        lines.push(`${prefix} ${node.title}${statusStr}`);
        if (node.notes) {
          for (const l of node.notes.split("\n")) lines.push("  ".repeat(depth) + "  " + l);
        }
        (node.childIds || []).forEach(cid => walk(cid, depth + 1));
      }
      if (rootId) walk(rootId, 0);
      const filename = path.split("/").pop() || path;
      await _shareFile(filename, lines.join("\n") + "\n", "utf8", "Export Markdown");
      return { ok: true };
    },

    async export_png(path, pngB64) {
      const filename = path.split("/").pop() || path;
      // Write base64 without encoding specifier (raw base64 → binary file)
      await _shareFile(filename, pngB64, undefined, "Export PNG");
      return { ok: true };
    },

    // ── File / URL helpers ─────────────────────────────────────────────

    async open_url(url) {
      if (!url.startsWith("http://") && !url.startsWith("https://")) {
        return { error: "Only http/https URLs are supported" };
      }
      try {
        await _browser().open({ url });
      } catch (_) {
        window.open(url, "_blank");
      }
      return { ok: true };
    },

    async open_file(_path) {
      // Not supported on Android v1
      return { ok: true };
    },

    async pick_file() {
      // Local file attachments not supported in Android v1
      return { path: null };
    },

    // ── Node lookup ────────────────────────────────────────────────────

    async get_node_title(mapId, nodeId) {
      try {
        const data = await _readJson(`${mapId}.json`);
        const node = (data.nodes || {})[nodeId];
        return { title: node ? node.title : null };
      } catch (_) {
        return { title: null };
      }
    },

    // ── Tasks ──────────────────────────────────────────────────────────

    async load_tasks() {
      try {
        return await _readJson("tasks.json");
      } catch (_) {
        const def = { schemaVersion: SCHEMA_VERSION, tasks: [], order: [] };
        await _writeJson("tasks.json", def);
        return def;
      }
    },

    async add_task(title, recurrence = "none") {
      title = (title || "").trim();
      if (!title) return { error: "Title is required" };
      const data = await this.load_tasks();
      const rec  = ["daily", "weekly", "monthly"].includes(recurrence) ? recurrence : "none";
      const task = {
        id:         _uuid(),
        title,
        done:       false,
        recurrence: rec,
        dueDate:    rec !== "none" ? new Date().toISOString().slice(0, 10) : null,
        createdAt:  _now(),
      };
      data.tasks.push(task);
      data.order.push(task.id);
      await _writeJson("tasks.json", data);
      return task;
    },

    async delete_task(taskId) {
      const data = await this.load_tasks();
      data.tasks  = data.tasks.filter(t => t.id !== taskId);
      data.order  = data.order.filter(id => id !== taskId);
      await _writeJson("tasks.json", data);
      return { ok: true };
    },

    async toggle_task(taskId) {
      const data    = await this.load_tasks();
      let newTask   = null;
      const deltas  = { daily: 1, weekly: 7, monthly: 30 };
      for (const task of data.tasks) {
        if (task.id !== taskId) continue;
        task.done = !task.done;
        if (task.done && task.recurrence !== "none") {
          const d = deltas[task.recurrence];
          if (d) {
            const base = task.dueDate ? new Date(task.dueDate) : new Date();
            base.setDate(base.getDate() + d);
            newTask = {
              id:         _uuid(),
              title:      task.title,
              done:       false,
              recurrence: task.recurrence,
              dueDate:    base.toISOString().slice(0, 10),
              createdAt:  _now(),
            };
          }
        }
        break;
      }
      if (newTask) {
        data.tasks.push(newTask);
        data.order.push(newTask.id);
      }
      await _writeJson("tasks.json", data);
      return { ok: true, newTask };
    },

    async save_task_order(order) {
      const data = await this.load_tasks();
      data.order  = order;
      await _writeJson("tasks.json", data);
      return { ok: true };
    },

    // ── Config ─────────────────────────────────────────────────────────

    async load_config() {
      try {
        return await _readJson("config.json");
      } catch (_) {
        return {
          firstRun: true,
          jira:     { url: "", username: "", token: "" },
          calendar: { icsUrl: "", email: "" },
        };
      }
    },

    async save_config(data) {
      await _writeJson("config.json", data);
      return { ok: true };
    },

    // ── Data tools ─────────────────────────────────────────────────────

    async get_map_stats() {
      const index = await this.load_maps();
      const stats = [];
      for (const m of index.maps) {
        let nodeCount = 0;
        try {
          const data = await _readJson(`${m.id}.json`);
          nodeCount  = Object.keys(data.nodes || {}).length;
        } catch (_) {}
        stats.push({
          id:        m.id,
          name:      m.name,
          nodeCount,
          createdAt: m.createdAt || "",
          updatedAt: m.updatedAt || "",
        });
      }
      return { maps: stats };
    },

    async scan_broken_links() {
      const index      = await this.load_maps();
      const knownMaps  = new Set(index.maps.map(m => m.id));
      const nameById   = Object.fromEntries(index.maps.map(m => [m.id, m.name]));
      const validNodes = {};
      for (const m of index.maps) {
        try {
          const data         = await _readJson(`${m.id}.json`);
          validNodes[m.id]   = new Set(Object.keys(data.nodes || {}));
        } catch (_) {}
      }
      const broken = [];
      for (const m of index.maps) {
        if (!validNodes[m.id]) continue;
        let mapData;
        try { mapData = await _readJson(`${m.id}.json`); } catch (_) { continue; }
        for (const node of Object.values(mapData.nodes || {})) {
          for (const link of (node.crossMapLinks || [])) {
            const { mapId: tMap, nodeId: tNode } = link;
            if (!knownMaps.has(tMap)) {
              broken.push({
                sourceMapId: m.id, sourceMapName: m.name,
                sourceNodeId: node.id, sourceNodeTitle: node.title || "",
                targetMapId: tMap, targetMapName: null,
                targetNodeId: tNode, reason: "map_missing",
              });
            } else if (!(validNodes[tMap] && validNodes[tMap].has(tNode))) {
              broken.push({
                sourceMapId: m.id, sourceMapName: m.name,
                sourceNodeId: node.id, sourceNodeTitle: node.title || "",
                targetMapId: tMap, targetMapName: nameById[tMap] || null,
                targetNodeId: tNode, reason: "node_missing",
              });
            }
          }
        }
      }
      return { broken };
    },

    async fix_broken_links() {
      const index      = await this.load_maps();
      const knownMaps  = new Set(index.maps.map(m => m.id));
      const validNodes = {};
      for (const m of index.maps) {
        try {
          const data       = await _readJson(`${m.id}.json`);
          validNodes[m.id] = new Set(Object.keys(data.nodes || {}));
        } catch (_) {}
      }
      let fixed = 0;
      for (const m of index.maps) {
        if (!validNodes[m.id]) continue;
        let mapData;
        try { mapData = await _readJson(`${m.id}.json`); } catch (_) { continue; }
        let changed = false;
        for (const node of Object.values(mapData.nodes || {})) {
          const orig     = node.crossMapLinks || [];
          const filtered = orig.filter(lnk =>
            knownMaps.has(lnk.mapId) &&
            validNodes[lnk.mapId] && validNodes[lnk.mapId].has(lnk.nodeId)
          );
          if (filtered.length !== orig.length) {
            fixed           += orig.length - filtered.length;
            node.crossMapLinks = filtered;
            changed          = true;
          }
        }
        if (changed) await _writeJson(`${m.id}.json`, mapData);
      }
      return { fixed };
    },

    async get_old_maps(days) {
      const index    = await this.load_maps();
      const activeId = index.activeMapId;
      const cutoff   = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const old      = [];
      for (const m of index.maps) {
        if (m.id === activeId) continue;
        const updated = new Date(m.updatedAt || m.createdAt || 0);
        if (updated >= cutoff) continue;
        let nodeCount = 0;
        try {
          const data = await _readJson(`${m.id}.json`);
          nodeCount  = Object.keys(data.nodes || {}).length;
        } catch (_) {}
        old.push({ id: m.id, name: m.name, nodeCount, updatedAt: m.updatedAt || "", createdAt: m.createdAt || "" });
      }
      return { maps: old };
    },

    async open_data_dir() {
      // No-op on Android
      return { ok: true };
    },

    // ── Jira ──────────────────────────────────────────────────────────

    async fetch_jira_issues() {
      const cfg = (await this.load_config()).jira || {};
      const { url = "", username = "", token = "" } = cfg;
      if (!url || !username || !token) return { issues: [], error: "Jira not configured" };
      const base   = url.replace(/\/$/, "");
      const jql    = "assignee = currentUser() AND resolution = Unresolved ORDER BY priority ASC, created DESC";
      const fields = "summary,status,priority,issuetype";
      const apiUrl = `${base}/rest/api/2/search?jql=${encodeURIComponent(jql)}&fields=${fields}&maxResults=50`;
      try {
        const resp = await fetch(apiUrl, { headers: { "Authorization": `Bearer ${token}`, "Accept": "application/json" } });
        if (!resp.ok) return { issues: [], error: `HTTP ${resp.status}` };
        const data = await resp.json();
        return { issues: _mapJiraIssues(data.issues || [], base) };
      } catch (e) {
        return { issues: [], error: String(e) };
      }
    },

    async search_jira_issues(query) {
      const cfg = (await this.load_config()).jira || {};
      const { url = "", username = "", token = "" } = cfg;
      if (!url || !username || !token) return { issues: [], error: "Jira not configured" };
      query = (query || "").trim();
      if (!query) return { issues: [] };
      const base    = url.replace(/\/$/, "");
      const headers = { "Authorization": `Bearer ${token}`, "Accept": "application/json" };
      const fields  = "summary,status,priority,issuetype";
      try {
        if (/^[A-Z]+-\d+$/.test(query)) {
          const resp = await fetch(`${base}/rest/api/2/issue/${query}?fields=${fields}`, { headers });
          if (!resp.ok) {
            if (resp.status === 404) return { issues: [], error: `${query} not found` };
            return { issues: [], error: `HTTP ${resp.status}` };
          }
          const item = await resp.json();
          return { issues: _mapJiraIssues([item], base) };
        }
        const safe   = query.replace(/"/g, '\\"');
        const jql    = `text ~ "${safe}" ORDER BY updated DESC`;
        const apiUrl = `${base}/rest/api/2/search?jql=${encodeURIComponent(jql)}&fields=${fields}&maxResults=20`;
        const resp   = await fetch(apiUrl, { headers });
        if (!resp.ok) return { issues: [], error: `HTTP ${resp.status}` };
        const data = await resp.json();
        return { issues: _mapJiraIssues(data.issues || [], base) };
      } catch (e) {
        return { issues: [], error: String(e) };
      }
    },

    async test_jira_connection(url, username, token) {
      if (!url || !username || !token) return { ok: false, error: "All fields are required" };
      const base   = url.replace(/\/$/, "");
      const jql    = "assignee = currentUser() AND resolution = Unresolved ORDER BY priority ASC, created DESC";
      const apiUrl = `${base}/rest/api/2/search?jql=${encodeURIComponent(jql)}&fields=summary&maxResults=1`;
      try {
        const resp = await fetch(apiUrl, { headers: { "Authorization": `Bearer ${token}`, "Accept": "application/json" } });
        if (resp.status === 401) return { ok: false, error: "Authentication failed. Check your username and token." };
        if (resp.status === 403) return { ok: false, error: "Access denied. Check your token permissions." };
        if (!resp.ok)            return { ok: false, error: `HTTP ${resp.status}` };
        const data  = await resp.json();
        const count = data.total || 0;
        return { ok: true, message: `Connected. ${count} open ${count === 1 ? "issue" : "issues"} assigned to you.` };
      } catch (e) {
        return { ok: false, error: `Connection failed: ${e.message || e}` };
      }
    },

    // ── Calendar ──────────────────────────────────────────────────────

    async fetch_calendar_events() {
      const cfg      = (await this.load_config()).calendar || {};
      const icsUrl   = cfg.icsUrl || "";
      if (!icsUrl) return { events: [], error: "Calendar not configured" };
      const lookahead = parseInt(cfg.lookaheadDays || 7, 10);
      const now       = new Date();
      const dayStart  = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const windowEnd = new Date(dayStart.getTime() + lookahead * 24 * 60 * 60 * 1000);
      try {
        const resp = await fetch(icsUrl);
        if (!resp.ok) return { events: [], error: `HTTP ${resp.status}` };
        const text   = await resp.text();
        const events = _parseICS(text, dayStart, windowEnd);
        return { events };
      } catch (e) {
        return { events: [], error: `Connection failed: ${e.message || e}` };
      }
    },

    async test_calendar_connection(icsUrl) {
      if (!icsUrl) return { ok: false, error: "ICS URL is required" };
      try {
        const resp = await fetch(icsUrl);
        if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
        const text = await resp.text();
        if (!text.includes("BEGIN:VCALENDAR")) return { ok: false, error: "Not a valid ICS file" };
        const count = (text.match(/BEGIN:VEVENT/g) || []).length;
        return { ok: true, message: `Calendar loaded. ${count} ${count === 1 ? "event" : "events"} found.` };
      } catch (e) {
        return { ok: false, error: `Connection failed: ${e.message || e}` };
      }
    },
  };

  // ── Expose as the pywebview shim ──────────────────────────────────────
  window.pywebview = { api };

})();
