// Yamadori telemetry collector: stores the game's opt-in, anonymous event batches in SQLite and serves a small
// dashboard. Event list and privacy rules: docs/TELEMETRY.md in the game repo.
//
//   POST /v1/events   {install, session, events: [{name, t, props}]}  → 204
//   GET  /            the dashboard
//   GET  /health      ok
//
// No IP addresses are stored or logged. Settings come from the environment: PORT (8790), DB (./events.db).
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';

const PORT = Number(process.env.PORT ?? 8790);
const db = new DatabaseSync(process.env.DB ?? 'events.db');
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY,
    received INTEGER NOT NULL,   -- server time, ms
    install TEXT NOT NULL,
    session TEXT NOT NULL,
    name TEXT NOT NULL,
    t INTEGER NOT NULL,          -- client time, ms
    props TEXT NOT NULL          -- JSON
  );
  CREATE INDEX IF NOT EXISTS events_name ON events (name, received);
  CREATE INDEX IF NOT EXISTS events_install ON events (install);
`);
const insert = db.prepare('INSERT INTO events (received, install, session, name, t, props) VALUES (?, ?, ?, ?, ?, ?)');

const NAMES = new Set(['session_start', 'session_end', 'day', 'milestone', 'money', 'mode_time', 'idle', 'speed', 'sleep', 'dead_end', 'order', 'error', 'migration', 'frame']);
const MAX_BODY = 512 * 1024, MAX_EVENTS = 500;
// a crude global limit, so a broken or hostile client cannot fill the disk
const PER_MINUTE = 600; let windowStart = 0, inWindow = 0;
const id = (v) => typeof v === 'string' && /^[0-9a-f-]{8,64}$/i.test(v);

function accept(body) {
  let b; try { b = JSON.parse(body); } catch { return 400; }
  if (!b || !id(b.install) || !id(b.session) || !Array.isArray(b.events) || b.events.length > MAX_EVENTS) return 400;
  const now = Date.now();
  if (now - windowStart > 60_000) { windowStart = now; inWindow = 0; }
  if (++inWindow > PER_MINUTE) return 429;
  db.exec('BEGIN');
  try {
    for (const e of b.events) {
      if (!e || !NAMES.has(e.name) || typeof e.t !== 'number' || typeof e.props !== 'object' || e.props === null) continue;
      insert.run(now, b.install, b.session, e.name, Math.round(e.t), JSON.stringify(e.props).slice(0, 8000));
    }
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); console.error('insert failed:', err.message); return 500; }
  return 204;
}

const q = (sql, ...a) => db.prepare(sql).all(...a);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const table = (head, rows) => `<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;
const median = (xs) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

function dashboard() {
  const daily = q(`SELECT date(received / 1000, 'unixepoch') AS d, COUNT(DISTINCT install) AS n FROM events GROUP BY d ORDER BY d DESC LIMIT 30`);
  const lengths = q(`SELECT json_extract(props, '$.seconds') AS s FROM events WHERE name = 'session_end'`).map((r) => r.s);
  const installs = q(`SELECT COUNT(DISTINCT install) AS n FROM events`)[0].n;
  const funnel = q(`SELECT json_extract(props, '$.id') AS m, COUNT(DISTINCT install) AS n FROM events WHERE name = 'milestone' GROUP BY m ORDER BY n DESC`);
  const money = q(`SELECT (json_extract(props, '$.day') / 28) * 28 AS d, ROUND(AVG(json_extract(props, '$.money'))) AS m, COUNT(DISTINCT install) AS n
                   FROM events WHERE name = 'day' GROUP BY d ORDER BY d LIMIT 60`);
  const modes = q(`SELECT json_extract(props, '$.mode') AS m, SUM(json_extract(props, '$.seconds')) AS s FROM events WHERE name = 'mode_time' GROUP BY m ORDER BY s DESC`);
  const speeds = q(`SELECT json_extract(props, '$.speed') AS sp, SUM(json_extract(props, '$.seconds')) AS s FROM events WHERE name = 'speed' GROUP BY sp`);
  const sp = Object.fromEntries(speeds.map((r) => [r.sp, r.s])), spAll = speeds.reduce((a, r) => a + r.s, 0);
  const errors = q(`SELECT json_extract(props, '$.message') AS m, COUNT(*) AS n, COUNT(DISTINCT install) AS i FROM events WHERE name = 'error' GROUP BY m ORDER BY n DESC LIMIT 20`);
  const versions = q(`SELECT json_extract(props, '$.version') AS v, json_extract(props, '$.platform') AS p, COUNT(DISTINCT install) AS n FROM events WHERE name = 'session_start' GROUP BY v, p ORDER BY n DESC`);
  const quits = q(`SELECT json_extract(props, '$.mode') || ' / ' || json_extract(props, '$.view') || COALESCE(' / ' || json_extract(props, '$.dialog'), '') AS w, COUNT(*) AS n
                   FROM events WHERE name = 'session_end' GROUP BY w ORDER BY n DESC LIMIT 10`);
  const deadEnds = q(`SELECT json_extract(props, '$.kind') AS k, COUNT(DISTINCT install) AS n FROM events WHERE name = 'dead_end' GROUP BY k ORDER BY n DESC`);
  const frames = q(`SELECT json_extract(props, '$.scene') AS s, ROUND(AVG(json_extract(props, '$.p50')), 1) AS p50, ROUND(AVG(json_extract(props, '$.p95')), 1) AS p95, COUNT(*) AS n
                    FROM events WHERE name = 'frame' GROUP BY s ORDER BY p95 DESC`);
  return `<!doctype html><meta charset="utf-8"><title>Yamadori telemetry</title>
<style>body{font:14px system-ui;margin:24px;max-width:1100px;color:#222}h2{margin-top:28px;font-size:16px}table{border-collapse:collapse}
td,th{border-bottom:1px solid #ddd;padding:3px 12px 3px 0;text-align:left}.big{font-size:28px;font-weight:600;margin-right:32px}</style>
<h1>Yamadori telemetry</h1>
<p><span class="big">${installs}</span> installs · <span class="big">${lengths.length}</span> sessions · median session <span class="big">${Math.round(median(lengths) / 60)} min</span></p>
<p>Fast-forward share of time: ${spAll ? Math.round(((sp[2] ?? 0) / spAll) * 100) : 0}% (speed 2) · ${spAll ? Math.round(((sp[0] ?? 0) / spAll) * 100) : 0}% paused</p>
<h2>Daily active installs</h2>${table(['Day', 'Installs'], daily.map((r) => [r.d, r.n]))}
<h2>Milestone funnel</h2>${table(['Milestone', 'Installs', 'Share'], funnel.map((r) => [r.m, r.n, `${Math.round((r.n / Math.max(1, installs)) * 100)}%`]))}
<h2>Money over game time (per 28-day season)</h2>${table(['Game day', 'Average money', 'Installs'], money.map((r) => [r.d, r.m, r.n]))}
<h2>Time per mode</h2>${table(['Mode / view', 'Hours'], modes.map((r) => [r.m, (r.s / 3600).toFixed(1)]))}
<h2>Where sessions end</h2>${table(['Mode / view / dialog', 'Sessions'], quits.map((r) => [r.w, r.n]))}
<h2>Dead ends</h2>${table(['Kind', 'Installs'], deadEnds.map((r) => [r.k, r.n]))}
<h2>Top errors</h2>${table(['Message', 'Count', 'Installs'], errors.map((r) => [r.m, r.n, r.i]))}
<h2>Frame times (ms)</h2>${table(['Scene', 'p50', 'p95', 'Reports'], frames.map((r) => [r.s, r.p50, r.p95, r.n]))}
<h2>Versions</h2>${table(['Version', 'Platform', 'Installs'], versions.map((r) => [r.v, r.p, r.n]))}`;
}

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
http.createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  if (req.method === 'OPTIONS' && path === '/v1/events') { res.writeHead(204, cors).end(); return; }
  if (req.method === 'POST' && path === '/v1/events') {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { res.writeHead(413, cors).end(); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (size <= MAX_BODY) res.writeHead(accept(Buffer.concat(chunks).toString('utf8')), cors).end(); });
    return;
  }
  if (req.method === 'GET' && path === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok'); return; }
  if (req.method === 'GET' && path === '/') {
    try { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(dashboard()); }
    catch (err) { console.error('dashboard failed:', err.message); res.writeHead(500).end(); }
    return;
  }
  res.writeHead(404).end();
}).listen(PORT, '127.0.0.1', () => console.log(`yamadori-telemetry on 127.0.0.1:${PORT}`));
