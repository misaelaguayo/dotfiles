// Yamadori telemetry collector: stores the game's opt-in, anonymous event batches in SQLite and serves a small
// dashboard. Event list and privacy rules: docs/TELEMETRY.md in the game repo.
//
//   POST /v1/events   {install, session, events: [{name, t, props}]}  → 204
//   GET  /            the dashboard
//   GET  /session?id= one session, event by event (the pulses as a minute-by-minute table)
//   GET  /view/<name> a dashboard described as data: the latest `view` event of that name (see the views section)
//   GET  /agents      the same as /view/agents
//   POST /v1/events/feedback  {install, id, session, t, props: {text, screenshot, state, version, breadcrumbs}} → 204:
//                     a problem a player reported from the game (#177), its screenshot stored as <id>.jpg in FEEDBACK
//   GET  /feedback    the reports, newest first;  GET /feedback/<id>.jpg  one report's screenshot
//   GET  /health      ok
//
// No IP addresses are stored or logged. Settings come from the environment: PORT (8790), DB (./events.db),
// FEEDBACK (the reports' screenshots; default: a feedback folder next to DB).
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const PORT = Number(process.env.PORT ?? 8790);
const DB = process.env.DB ?? 'events.db';
const db = new DatabaseSync(DB);
const SHOTS = process.env.FEEDBACK ?? join(dirname(DB), 'feedback');
mkdirSync(SHOTS, { recursive: true });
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
  CREATE TABLE IF NOT EXISTS feedback (
    id TEXT PRIMARY KEY,         -- the game's id for the report: one sent twice is stored once
    received INTEGER NOT NULL,   -- server time, ms
    install TEXT NOT NULL,
    session TEXT NOT NULL,
    t INTEGER NOT NULL,          -- client time, ms
    text TEXT NOT NULL,
    version TEXT NOT NULL,
    state TEXT NOT NULL,         -- JSON: place, view, mode, day, time, money, tree, dialog, toasts
    breadcrumbs TEXT NOT NULL,   -- JSON: the last events before the report
    shot INTEGER NOT NULL        -- 1 when <id>.jpg was stored
  );
`);
const insert = db.prepare('INSERT INTO events (received, install, session, name, t, props) VALUES (?, ?, ?, ?, ?, ?)');

// Any event name the game sends is stored, so a new event or field needs no change here: the pages below show
// events and fields they don't know about as they come (the event list, "Every event", the extra columns).
const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const MAX_BODY = 512 * 1024, MAX_EVENTS = 500;
// a crude global limit, so a broken or hostile client cannot fill the disk
const PER_MINUTE = 600; let windowStart = 0, inWindow = 0;
// the coding agents log under this one install (scripts/agent-*.mjs in the game repo): never counted as a player
const AGENT_INSTALL = 'a9e470a0-0000-4000-8000-00000000c1a0';
const PLAYER = `install != '${AGENT_INSTALL}'`;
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
      if (!e || typeof e.name !== 'string' || !NAME.test(e.name) || typeof e.t !== 'number' || typeof e.props !== 'object' || e.props === null) continue;
      insert.run(now, b.install, b.session, e.name, Math.round(e.t), JSON.stringify(e.props).slice(0, 8000));
    }
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); console.error('insert failed:', err.message); return 500; }
  return 204;
}

/* ---------- problem reports (#177) ---------- */
// The game sends a report at once, on its own, and again at each start until it gets a 2xx (it keeps at most 10).
// So a duplicate id answers 204, and a full store answers 507: the game keeps the report rather than lose it.
const MAX_REPORT_BODY = 4 * 1024 * 1024, MAX_REPORTS = 5000, REPORTS_PER_MINUTE = 30;
const JPEG = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/;
let reportWindow = 0, reportsInWindow = 0;
const insertReport = db.prepare('INSERT OR IGNORE INTO feedback (id, received, install, session, t, text, version, state, breadcrumbs, shot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
function acceptReport(body) {
  let b; try { b = JSON.parse(body); } catch { return 400; }
  const p = b?.props;
  if (!b || !id(b.install) || !id(b.session) || !id(b.id) || typeof b.t !== 'number' || !p || typeof p.text !== 'string' || !p.text.trim()) return 400;
  if (typeof p.screenshot !== 'string' || (p.screenshot && !JPEG.test(p.screenshot))) return 400;
  const now = Date.now();
  if (now - reportWindow > 60_000) { reportWindow = now; reportsInWindow = 0; }
  if (++reportsInWindow > REPORTS_PER_MINUTE) return 429;
  if (db.prepare('SELECT 1 FROM feedback WHERE id = ?').get(b.id)) return 204;
  if (db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n >= MAX_REPORTS) return 507;
  try {
    const m = JPEG.exec(p.screenshot);
    if (m) writeFileSync(join(SHOTS, `${b.id}.jpg`), Buffer.from(m[1], 'base64')); // id() allows only hex and dashes
    insertReport.run(b.id, now, b.install, b.session, Math.round(b.t), p.text.slice(0, 4000), String(p.version ?? '').slice(0, 40),
      JSON.stringify(p.state ?? {}).slice(0, 8000), JSON.stringify(Array.isArray(p.breadcrumbs) ? p.breadcrumbs.slice(-20) : []).slice(0, 8000), m ? 1 : 0);
  } catch (err) { console.error('report failed:', err.message); return 500; }
  return 204;
}
/** GET /feedback: every report, newest first, as Claude and the owner read them. */
function feedbackPage() {
  const rows = db.prepare('SELECT * FROM feedback ORDER BY received DESC LIMIT 200').all();
  const when = (ms) => new Date(ms).toLocaleString('sv-SE').slice(0, 16);
  const card = (r) => {
    let s = {}; try { s = JSON.parse(r.state); } catch { /* shown raw below */ }
    const where = [s.place, s.view, s.mode].filter(Boolean).join(' / '), day = [s.date, s.time].filter(Boolean).join(' · ');
    return `<tr><td>${esc(when(r.received))}<br><span class="muted">${esc(r.version)}</span><br><a href="session?id=${esc(r.session)}">session</a></td>
<td>${r.shot ? `<a href="feedback/${esc(r.id)}.jpg"><img src="feedback/${esc(r.id)}.jpg" width="240" alt="screenshot"></a>` : '<span class="muted">no screenshot</span>'}</td>
<td><p class="report">${esc(r.text)}</p><p class="muted">${esc(where)}${day ? ` · ${esc(day)}` : ''}${s.dialog ? ` · dialog: ${esc(s.dialog)}` : ''}</p>
<details><summary>state and last events</summary><div class="props">${esc(r.state)}</div><div class="props">${esc(r.breadcrumbs)}</div></details></td></tr>`;
  };
  return `<!doctype html><meta charset="utf-8"><title>Reports · Yamadori</title><base href="/">${STYLE}
<style>.report{white-space:pre-wrap;font-size:15px;margin:0 0 4px}img{border:1px solid #ddd;border-radius:4px;display:block}</style>
<p><a href="./">← player telemetry</a></p><h1>Problem reports</h1>
<p class="muted">Sent by players from the game (/ or Report a problem in the pause menu), newest first. Click a screenshot for the full size.</p>
${rows.length ? `<table><tr><th>Received</th><th>Screenshot</th><th>Report</th></tr>${rows.map(card).join('')}</table>` : '<p class="muted">No reports yet.</p>'}`;
}

const q = (sql, ...a) => db.prepare(sql).all(...a);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const table = (head, rows) => `<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;
const median = (xs) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const pct = (a, b) => `${b ? Math.round((a / b) * 100) : 0}%`;
const mins = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const clock = (m) => `${Math.floor(m / 60) % 24}:${String(m % 60).padStart(2, '0')}`;
const STYLE = `<style>body{font:14px system-ui;margin:24px;max-width:1300px;color:#222}h2{margin-top:28px;font-size:16px}table{border-collapse:collapse}
td,th{border-bottom:1px solid #ddd;padding:3px 12px 3px 0;text-align:left;vertical-align:top}.big{font-size:28px;font-weight:600;margin-right:32px}
.muted{color:#888}.props{font:12px ui-monospace,monospace;color:#555;max-width:700px;word-break:break-word}tr.bored td{background:#fff4e0}tr.away td{color:#aaa}.warn{color:#c0392b;font-weight:600}</style>`;

/** Boredom signs from the pulses (one a minute in a garden or the wild), for all sessions or one. */
function boredom(where = '', ...args) {
  const p = q(`SELECT props FROM events WHERE name = 'pulse' ${where}`, ...args).map((r) => JSON.parse(r.props));
  const on = p.filter((x) => x.focused);
  const idleMin = on.filter((x) => x.actions === 0).length, noInput = on.filter((x) => x.clicks + x.keys + x.wheels === 0).length;
  const nothing = on.filter((x) => x.nothing).length, waiting = on.filter((x) => x.nothing && x.actions === 0).length;
  const fast = on.filter((x) => x.speed === 2).length, paused = on.filter((x) => x.speed === 0).length;
  const rapid = on.reduce((a, x) => a + x.rapid, 0), warns = on.reduce((a, x) => a + x.warns, 0);
  const apm = median(on.map((x) => x.actions)), cpm = median(on.map((x) => x.clicks));
  const scenes = new Map(); for (const x of on) scenes.set(x.scene, (scenes.get(x.scene) ?? 0) + 1);
  const todo = new Map(); for (const x of on) for (const [k, v] of Object.entries(x.todo ?? {})) todo.set(k, (todo.get(k) ?? 0) + v);
  return `<p><span class="big">${on.length}</span> focused minutes · <span class="big">${pct(idleMin, on.length)}</span> with no action · <span class="big">${pct(waiting, on.length)}</span> waiting with nothing to do</p>
<p>Median per minute: ${apm} actions, ${cpm} clicks · no input at all: ${pct(noInput, on.length)} · nothing on any To do list: ${pct(nothing, on.length)} ·
fast-forward: ${pct(fast, on.length)} · paused: ${pct(paused, on.length)} · rapid-click bursts: ${rapid} · warnings shown: ${warns} · minutes in the background: ${p.length - on.length}</p>
${table(['Scene (focused minutes)', 'Minutes', 'Share'], [...scenes].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => [k, v, pct(v, on.length)]))}
<h2>To do jobs waiting (job-minutes)</h2>${table(['Job', 'Tree-minutes waiting'], [...todo].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, v]))}`;
}

function dashboard() {
  const daily = q(`SELECT date(received / 1000, 'unixepoch') AS d, COUNT(DISTINCT install) AS n FROM events WHERE ${PLAYER} GROUP BY d ORDER BY d DESC LIMIT 30`);
  const lengths = q(`SELECT json_extract(props, '$.seconds') AS s FROM events WHERE name = 'session_end'`).map((r) => r.s);
  const installs = q(`SELECT COUNT(DISTINCT install) AS n FROM events WHERE ${PLAYER}`)[0].n;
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
  const actions = q(`SELECT json_extract(props, '$.tool') AS t, SUM(json_extract(props, '$.count')) AS n, COUNT(DISTINCT session) AS s FROM events WHERE name = 'action' GROUP BY t ORDER BY n DESC`);
  const warns = q(`SELECT json_extract(props, '$.text') AS t, SUM(json_extract(props, '$.count')) AS n, COUNT(DISTINCT session) AS s FROM events WHERE name = 'warn' GROUP BY t ORDER BY n DESC LIMIT 25`);
  const dialogs = q(`SELECT json_extract(props, '$.title') AS t, COUNT(*) AS n, SUM(json_extract(props, '$.seconds')) AS s FROM events WHERE name = 'dialog' GROUP BY t ORDER BY n DESC LIMIT 25`);
  const dlgSecs = (t) => q(`SELECT json_extract(props, '$.seconds') AS s FROM events WHERE name = 'dialog' AND json_extract(props, '$.title') = ?`, t).map((r) => r.s);
  const wakes = q(`SELECT COALESCE(NULLIF(json_extract(props, '$.woke'), ''), '(slept through)') AS w, COUNT(*) AS n, ROUND(AVG(json_extract(props, '$.slept')), 1) AS slept, ROUND(AVG(json_extract(props, '$.nights')), 1) AS asked
                   FROM events WHERE name = 'sleep' GROUP BY w ORDER BY n DESC`);
  const meetings = q(`SELECT json_extract(props, '$.activity') AS a, COUNT(*) AS n FROM events WHERE name = 'meeting' GROUP BY a ORDER BY n DESC`);
  const sessions = q(`SELECT session, MIN(received) AS r0, (MAX(t) - MIN(t)) / 1000 AS secs, COUNT(*) AS n,
                       MAX(CASE WHEN name = 'session_start' THEN json_extract(props, '$.version') || ' ' || json_extract(props, '$.platform') END) AS v,
                       SUM(CASE WHEN name = 'action' THEN json_extract(props, '$.count') ELSE 0 END) AS acts,
                       MAX(CASE WHEN name = 'frame' THEN json_extract(props, '$.p95') END) AS p95,
                       SUM(CASE WHEN name = 'frame' THEN COALESCE(json_extract(props, '$.slow'), 0) ELSE 0 END) AS slow,
                       SUM(CASE WHEN name = 'error' THEN 1 ELSE 0 END) AS errs
                       FROM events WHERE ${PLAYER} GROUP BY session ORDER BY MAX(received) DESC LIMIT 25`);
  const kinds = q(`SELECT name, COUNT(*) AS n, COUNT(DISTINCT session) AS s, MAX(received) AS last,
                   (SELECT props FROM events e2 WHERE e2.name = events.name ORDER BY id DESC LIMIT 1) AS ex FROM events WHERE ${PLAYER} GROUP BY name ORDER BY last DESC`);
  const frames = q(`SELECT json_extract(props, '$.scene') AS s, ROUND(AVG(json_extract(props, '$.p50')), 1) AS p50, ROUND(AVG(json_extract(props, '$.p95')), 1) AS p95, COUNT(*) AS n
                    FROM events WHERE name = 'frame' GROUP BY s ORDER BY p95 DESC`);
  return `<!doctype html><meta charset="utf-8"><title>Yamadori telemetry</title>
${STYLE}
<h1>Yamadori telemetry</h1>
<p><a href="feedback">Problem reports (${db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n}) →</a></p>
${viewNames().map((r) => `<p><a href="view/${encodeURIComponent(r.n)}">${esc(r.t ?? r.n)} →</a></p>`).join('')}
<h2>Recent sessions</h2>${sessionsTable(sessions)}
<h2>Boredom (from the minute pulses)</h2>${boredom()}
<p><span class="big">${installs}</span> installs · <span class="big">${lengths.length}</span> sessions · median session <span class="big">${Math.round(median(lengths) / 60)} min</span></p>
<p>Fast-forward share of time: ${spAll ? Math.round(((sp[2] ?? 0) / spAll) * 100) : 0}% (speed 2) · ${spAll ? Math.round(((sp[0] ?? 0) / spAll) * 100) : 0}% paused</p>
<h2>Daily active installs</h2>${table(['Day', 'Installs'], daily.map((r) => [r.d, r.n]))}
<h2>Milestone funnel</h2>${table(['Milestone', 'Installs', 'Share'], funnel.map((r) => [r.m, r.n, `${Math.round((r.n / Math.max(1, installs)) * 100)}%`]))}
<h2>Money over game time (per 28-day season)</h2>${table(['Game day', 'Average money', 'Installs'], money.map((r) => [r.d, r.m, r.n]))}
<h2>Time per mode</h2>${table(['Mode / view', 'Hours'], modes.map((r) => [r.m, (r.s / 3600).toFixed(1)]))}
<h2>Where sessions end</h2>${table(['Mode / view / dialog', 'Sessions'], quits.map((r) => [r.w, r.n]))}
<h2>Actions</h2>${table(['Tool / action', 'Uses', 'Sessions'], actions.map((r) => [r.t, r.n, r.s]))}
<h2>Warnings shown (things refused or going wrong)</h2>${table(['Warning', 'Times', 'Sessions'], warns.map((r) => [r.t, r.n, r.s]))}
<h2>Dialogs</h2>${table(['Dialog', 'Opened', 'Median seconds open', 'Total minutes'], dialogs.map((r) => [r.t, r.n, median(dlgSecs(r.t)), (r.s / 60).toFixed(1)]))}
<h2>Sleep</h2>${table(['Woke because', 'Sleeps', 'Nights slept (avg)', 'Nights asked (avg)'], wakes.map((r) => [r.w, r.n, r.slept, r.asked]))}
<h2>Club meetings</h2>${table(['Activity', 'Times'], meetings.map((r) => [r.a, r.n]))}
<h2>Dead ends</h2>${table(['Kind', 'Installs'], deadEnds.map((r) => [r.k, r.n]))}
<h2>Top errors</h2>${table(['Message', 'Count', 'Installs'], errors.map((r) => [r.m, r.n, r.i]))}
<h2>Frame times (ms)</h2>${table(['Scene', 'p50', 'p95', 'Reports'], frames.map((r) => [r.s, r.p50, r.p95, r.n]))}
<h2>Every event</h2><p class="muted">Every kind of event received, newest first, with its latest fields. New kinds from the game show up here as they arrive.</p>
<table><tr><th>Event</th><th>Count</th><th>Sessions</th><th>Last received</th><th>Latest fields</th></tr>${kinds.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.n}</td><td>${r.s}</td><td>${esc(new Date(r.last).toLocaleString('sv-SE'))}</td><td class="props">${esc(r.ex)}</td></tr>`).join('')}</table>
<h2>Versions</h2>${table(['Version', 'Platform', 'Installs'], versions.map((r) => [r.v, r.p, r.n]))}`;
}

function sessionsTable(rows) {
  return `<table><tr><th>Started</th><th>Length</th><th>Version</th><th>Events</th><th>Actions</th><th>Worst p95 frame</th><th>Hitches</th><th>Errors</th><th></th></tr>${rows.map((r) => `<tr><td>${esc(new Date(r.r0).toLocaleString('sv-SE'))}</td><td>${mins(r.secs)}</td><td>${esc(r.v ?? '')}</td><td>${r.n}</td><td>${r.acts}</td><td${r.p95 > 25 ? ' class="warn"' : ''}>${r.p95 == null ? '<span class="muted">none</span>' : r.p95 + ' ms'}</td><td${r.slow > 0 ? ' class="warn"' : ''}>${r.slow ?? 0}</td><td${r.errs > 0 ? ' class="warn"' : ''}>${r.errs}</td><td><a href="session?id=${encodeURIComponent(r.session)}">open</a></td></tr>`).join('')}</table>`;
}

/** One session: its summary, boredom signs, the pulses minute by minute, and every other event in order. */
function sessionPage(id) {
  const ev = q(`SELECT name, t, received, props FROM events WHERE session = ? ORDER BY t, id`, id);
  if (!ev.length) return null;
  const t0 = ev[0].t, at = (t) => mins(Math.max(0, (t - t0) / 1000));
  const start = ev.find((e) => e.name === 'session_start'), end = ev.find((e) => e.name === 'session_end');
  const pulses = ev.filter((e) => e.name === 'pulse').map((e) => ({ t: e.t, ...JSON.parse(e.props) }));
  const others = ev.filter((e) => e.name !== 'pulse' && e.name !== 'frame');
  const frames = ev.filter((e) => e.name === 'frame').map((e) => ({ t: e.t, ...JSON.parse(e.props) }));
  const sp = start ? JSON.parse(start.props) : {};
  const ms = (v, bad) => v == null ? '' : `<span${v > bad ? ' class="warn"' : ''}>${v}</span>`;
  // thresholds for the fields known today (red when over); any other field is shown as it comes
  const BAD = { p50: 20, p95: 25, max: 100, slow: 0, work50: 8, work95: 14 };
  const LABEL = { frames: 'Frames', p50: 'Gap p50', p95: 'Gap p95', max: 'Longest', slow: 'Hitches', work50: 'Work p50', work95: 'Work p95', calls: 'Draw calls', tris: 'Triangles' };
  const fcols = [...new Set(frames.flatMap((f) => Object.keys(f)))].filter((k) => k !== 't' && k !== 'scene');
  const cell = (k, v) => v == null ? '' : k === 'tris' && typeof v === 'number' ? Math.round(v / 1000) + 'k' : k in BAD ? ms(v, BAD[k]) : esc(typeof v === 'object' ? JSON.stringify(v) : String(v));
  const frow = (f) => `<tr><td>${at(f.t)}</td><td>${esc(f.scene)}</td>${fcols.map((k) => `<td>${cell(k, f[k])}</td>`).join('')}</tr>`;
  // pulse fields the minute table has no column for (added by the game later) go in a last column
  const PULSE = new Set(['t', 'seconds', 'scene', 'tool', 'speed', 'day', 'clock', 'season', 'pace', 'focused', 'money', 'trees', 'todo', 'nothing', 'clicks', 'rapid', 'drags', 'keys', 'wheels', 'actions', 'toolSwitches', 'warns', 'messages', 'onScreen']);
  const extra = (p) => esc(Object.entries(p).filter(([k]) => !PULSE.has(k)).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · '));
  const todo = (o) => Object.entries(o ?? {}).map(([k, v]) => `${k}${v > 1 ? '×' + v : ''}`).join(' ');
  const prow = (p) => `<tr class="${!p.focused ? 'away' : p.actions === 0 && p.nothing ? 'bored' : ''}"><td>${at(p.t)}</td><td>${esc(p.scene)}</td><td>${esc(p.tool)}</td><td>${p.speed}</td><td>${p.day} · ${clock(p.clock)}</td><td>${p.clicks}${p.rapid ? ' (' + p.rapid + ' rapid)' : ''}</td><td>${p.drags}</td><td>${p.keys}</td><td>${p.actions}</td><td>${p.toolSwitches}</td><td>${p.warns}</td><td>${esc(todo(p.todo))}${p.nothing ? ' <b>nothing to do</b>' : ''}</td><td>${p.money}</td><td class="props">${extra(p)}</td></tr>`;
  return `<!doctype html><meta charset="utf-8"><title>Session ${esc(id.slice(0, 8))}</title>${STYLE}
<p><a href="./">← all sessions</a></p><h1>Session ${esc(id.slice(0, 8))}</h1>
<p>${esc(new Date(ev[0].received).toLocaleString('sv-SE'))} · ${start ? esc(JSON.parse(start.props).version + ' ' + JSON.parse(start.props).platform) : 'no session_start'} · ${mins((ev[ev.length - 1].t - t0) / 1000)} long · ${ev.length} events</p>
${end ? `<p class="props">session_end: ${esc(end.props)}</p>` : '<p class="muted">No session_end (still running, or it crashed).</p>'}
${start ? `<p class="props">session_start: ${esc(start.props)}</p>` : ''}
<h2>Frame times (ms)</h2>${frames.length ? `<p class="muted">Gap: time between frames the player saw (16.7 is 60 fps). Work: CPU time to draw one. Hitches: frames over 50 ms. Red: worse than it should be.</p>
<table><tr><th>At</th><th>Scene</th>${fcols.map((k) => `<th>${esc(LABEL[k] ?? k)}</th>`).join('')}</tr>${frames.map(frow).join('')}</table>` : '<p class="muted">No frame reports.</p>'}
<h2>Boredom</h2>${boredom('AND session = ?', id)}
<h2>Minute by minute</h2><p class="muted">Orange: a focused minute with no action and nothing to do. Grey: the window was in the background.</p>
<table><tr><th>At</th><th>Scene</th><th>Tool</th><th>Speed</th><th>Game day · clock</th><th>Clicks</th><th>Drags</th><th>Keys</th><th>Actions</th><th>Tool switches</th><th>Warnings</th><th>To do</th><th>Money</th><th>Other</th></tr>${pulses.map(prow).join('')}</table>
<h2>Events</h2><table><tr><th>At</th><th>Event</th><th>Fields</th></tr>${others.map((e) => `<tr><td>${at(e.t)}</td><td>${esc(e.name)}</td><td class="props">${esc(e.props)}</td></tr>`).join('')}</table>`;
}

/* ---------- views: dashboards as data (GET /view/<name>) ---------- */
// A view is an event named `view` sent by the agents' install, with props {name, title, intro, scope, filter, sections}.
// The latest one for a name is the page, so a dashboard changes by sending a new view (scripts/publish-view.mjs in the
// game repo), never by deploying. Sections are drawn from fixed chart types below, with every value escaped.
//   scope: 'agents' (the agents' install), 'players' (everyone else) or 'all'. filter: a field to pick one value of (?<field>=).
//   Each section: {type, title, note, event, where: {field: value}, unique: [fields] (keep the latest per key)} plus:
//     stats    items: [{label, event, where, agg: 'count' | 'mean' | 'share', field, unique}]
//     running  field (a 0/1 or number): its running mean over time, a point per event; tip: [fields]
//     stack    by: field, counted per time bucket, the 7 commonest values coloured, the rest Other
//     lines    by: field, one line per value (the 7 commonest, the rest Other), counted per time bucket; share: true
//              plots each value's share of its bucket instead (a trend that does not grow with the amount of work)
//     timeline by: field, one row per value, a dot per event; tip: [fields]
//     bars     by: field, counted
//     table    cols: [fields], limit
//     text     text
// An event's time is props.at when it is a number (a back-dated record), else the sender's clock.
const KIND_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2']; // fixed order, never cycled
const OTHER_COLOR = '#a0a0a0'; // values past the seventh, folded together: neutral, not an eighth hue
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const hhmm = (ms) => new Date(ms).toLocaleTimeString('sv-SE').slice(0, 5);
const mmdd = (ms) => new Date(ms).toLocaleDateString('sv-SE').slice(5);
const stamp = (ms) => new Date(ms).toLocaleString('sv-SE').slice(0, 16);
const floorTo = (ms, step) => { const off = new Date(ms).getTimezoneOffset() * MIN; return Math.floor((ms - off) / step) * step + off; };
const show = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function viewPage(name, query) {
  const row = q(`SELECT props FROM events WHERE name = 'view' AND install = ? AND json_extract(props, '$.name') = ? ORDER BY id DESC LIMIT 1`, AGENT_INSTALL, name)[0];
  if (!row) return null;
  const v = JSON.parse(row.props), sections = Array.isArray(v.sections) ? v.sections : [];
  const scope = v.scope === 'players' ? `install != '${AGENT_INSTALL}'` : v.scope === 'all' ? '1' : `install = '${AGENT_INSTALL}'`;
  const pick = v.filter && typeof v.filter === 'string' ? query.get(v.filter) : null;
  const cache = new Map();
  const events = (ev, where, unique) => {
    const key = JSON.stringify([ev, where, unique]); if (cache.has(key)) return cache.get(key);
    let rows = q(`SELECT received, t, props FROM events WHERE name = ? AND ${scope} ORDER BY t, id`, String(ev))
      .map((r) => { const p = JSON.parse(r.props); return { ...p, at: typeof p.at === 'number' ? p.at : r.t || r.received }; })
      .filter((e) => (!pick || show(e[v.filter]) === pick) && Object.entries(where ?? {}).every(([k, x]) => show(e[k]) === show(x)));
    if (Array.isArray(unique) && unique.length) { const m = new Map(); for (const e of rows) m.set(unique.map((k) => show(e[k])).join('|'), e); rows = [...m.values()].sort((a, b) => a.at - b.at); }
    cache.set(key, rows); return rows;
  };
  const of = (s) => events(s.event, s.where, s.unique);

  // one time axis for the whole view: the span of every timed section's events, buckets sized to it (at most 40)
  const timed = sections.filter((s) => ['running', 'stack', 'lines', 'timeline'].includes(s.type)).flatMap((s) => of(s).map((e) => e.at));
  const lo0 = timed.length ? Math.min(...timed) : Date.now() - HOUR, hi0 = timed.length ? Math.max(...timed) : Date.now();
  const pad = Math.max(5 * MIN, (hi0 - lo0) * 0.04);
  const steps = [5 * MIN, 15 * MIN, 30 * MIN, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY];
  const span0 = Math.max(HOUR, hi0 - lo0 + 2 * pad), bucket = steps.find((s) => span0 / s <= 40) ?? 7 * DAY, tick = steps.find((s) => span0 / s <= 9) ?? 7 * DAY;
  const t0 = floorTo(lo0 - pad, bucket), t1 = Math.max(t0 + HOUR, floorTo(hi0 + pad, bucket) + bucket);
  const W = 860, R = 40;
  const multiDay = mmdd(t0) !== mmdd(t1 - 1);
  const tickLabel = (ms) => (tick >= DAY ? mmdd(ms) : multiDay && hhmm(ms) === '00:00' ? mmdd(ms) : hhmm(ms));
  const ticks = []; { const f = floorTo(t0, tick); for (let ms = f < t0 ? f + tick : f; ms <= t1; ms += tick) ticks.push(ms); }
  const bucketName = bucket >= DAY ? `${bucket / DAY} day` : bucket >= HOUR ? `${bucket / HOUR} hour` : `${bucket / MIN} minutes`;
  const xs = (L) => (ms) => L + ((ms - t0) / (t1 - t0)) * (W - L - R);
  const axis = (X, y, gridTop) => ticks.map((ms) => `${gridTop != null ? `<line x1="${X(ms)}" x2="${X(ms)}" y1="${gridTop}" y2="${y}" class="grid"/>` : ''}<line x1="${X(ms)}" x2="${X(ms)}" y1="${y}" y2="${y + 4}" stroke="#bbb"/><text x="${X(ms)}" y="${y + 16}" text-anchor="middle" class="tick">${tickLabel(ms)}</text>`).join('');
  const gridY = (L, vals, fmt, y) => vals.map((val) => `<line x1="${L}" x2="${W - R}" y1="${y(val)}" y2="${y(val)}" class="grid"/><text x="${L - 6}" y="${y(val) + 4}" text-anchor="end" class="tick">${esc(fmt(val))}</text>`).join('');
  const tipOf = (s, e) => esc([stamp(e.at), ...(Array.isArray(s.tip) ? s.tip : []).map((k) => show(e[k])).filter(Boolean)].join('\n'));
  const palette = (vals) => { const n = new Map(); for (const x of vals) n.set(x, (n.get(x) ?? 0) + 1); const ranked = [...n].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).map(([k]) => k);
    const shown = ranked.length > 7 ? [...ranked.slice(0, 7), 'other'] : ranked; return { n, ranked, shown, slot: (k) => (shown.includes(k) ? k : 'other'), color: (k) => (k === 'other' ? OTHER_COLOR : KIND_COLORS[shown.indexOf(k)]) }; };
  const legend = (p) => `<div class="legend">${p.shown.map((k) => `<span class="key"><i style="background:${p.color(k)}"></i>${esc(k)}</span>`).join('')}</div>`;
  const num = (x) => (typeof x === 'boolean' ? (x ? 1 : 0) : Number(x));

  const draw = {
    text: (s) => `<p>${esc(show(s.text))}</p>`,
    stats: (s) => `<p>${(Array.isArray(s.items) ? s.items : []).map((it) => {
      const es = events(it.event ?? s.event, it.where, it.unique), vals = es.map((e) => num(e[it.field])).filter((x) => Number.isFinite(x));
      const val = it.agg === 'mean' ? (vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1) : '–') : it.agg === 'share' ? (vals.length ? pct(vals.filter(Boolean).length, vals.length) : '–') : es.length;
      return `<span class="big">${esc(val)}</span> ${esc(show(it.label))}`; }).join(' · ')}</p>`,
    running: (s) => {
      const L = 44, X = xs(L), H = 230, T = 12, P = H - T - 34, y = (val) => T + P - val * P;
      let n = 0, sum = 0; const pts = of(s).map((e) => { const val = num(e[s.field]); if (!Number.isFinite(val)) return null; n++; sum += val; return { e, val, r: sum / n, n }; }).filter(Boolean);
      if (!pts.length) return '<p class="muted">Nothing logged yet.</p>';
      const last = pts[pts.length - 1];
      return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(show(s.title))}">${gridY(L, [0, 0.25, 0.5, 0.75, 1], (x) => Math.round(x * 100) + '%', y)}${axis(X, T + P)}
        ${pts.length > 1 ? `<polyline fill="none" stroke="${KIND_COLORS[0]}" stroke-width="2" stroke-linejoin="round" points="${pts.map((p) => `${X(p.e.at)},${y(p.r)}`).join(' ')}"/>` : ''}
        ${pts.map((p) => `<g><title>${tipOf(s, p.e)}\n${esc(s.field)}: ${p.val}; running ${Math.round(p.r * 100)}% of ${p.n}</title><circle cx="${X(p.e.at)}" cy="${y(p.r)}" r="12" fill="transparent"/><circle cx="${X(p.e.at)}" cy="${y(p.r)}" r="5" fill="${p.val ? KIND_COLORS[0] : '#fff'}" stroke="${KIND_COLORS[0]}" stroke-width="2"/></g>`).join('')}
        <text x="${X(last.e.at) + 9}" y="${y(last.r) + 4}" class="lbl">${Math.round(last.r * 100)}%</text></svg>`;
    },
    stack: (s) => {
      const es = of(s); if (!es.length) return '<p class="muted">Nothing logged yet.</p>';
      const p = palette(es.map((e) => show(e[s.by]))), L = 44, X = xs(L), H = 220, T = 12, P = H - T - 34;
      const nb = Math.round((t1 - t0) / bucket), per = Array.from({ length: nb }, () => new Map());
      for (const e of es) { const i = Math.min(nb - 1, Math.max(0, Math.floor((e.at - t0) / bucket))), k = p.slot(show(e[s.by])); per[i].set(k, (per[i].get(k) ?? 0) + 1); }
      const maxB = Math.max(1, ...per.map((c) => [...c.values()].reduce((a, b) => a + b, 0))), step = Math.max(1, Math.ceil(maxB / 4)), top = step * Math.ceil(maxB / step), y = (val) => T + P - (val / top) * P;
      const bw = Math.max(3, (W - L - R) / nb - 2);
      const bars = per.map((c, i) => { let acc = 0; const segs = p.shown.filter((k) => c.get(k)), x0 = X(t0 + i * bucket) + 1;
        return segs.map((k, j) => { const val = c.get(k), y0 = y(acc), h = Math.max(1, y0 - y(acc + val) - (j < segs.length - 1 ? 2 : 0)), r = j === segs.length - 1 ? Math.min(4, h / 2, bw / 2) : 0; acc += val;
          return `<path d="M${x0},${y0}V${y0 - h + r}${r ? `Q${x0},${y0 - h} ${x0 + r},${y0 - h}` : ''}H${x0 + bw - r}${r ? `Q${x0 + bw},${y0 - h} ${x0 + bw},${y0 - h + r}` : ''}V${y0}Z" fill="${p.color(k)}"><title>${stamp(t0 + i * bucket)}–${hhmm(t0 + (i + 1) * bucket)}: ${val} ${esc(k)}</title></path>`; }).join(''); }).join('');
      return `<p class="muted small">Per ${bucketName}.</p>${legend(p)}<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(show(s.title))}">${gridY(L, Array.from({ length: top / step + 1 }, (_, k) => k * step), String, y)}${axis(X, T + P)}${bars}</svg>`;
    },
    // one line per value, so each category's trend reads on its own (owner, 2026-12-23: "line graphs per category so we
    // can see trends"); buckets with no events of any kind are skipped, so a quiet night is not a drop to zero
    lines: (s) => {
      const es = of(s); if (!es.length) return '<p class="muted">Nothing logged yet.</p>';
      const p = palette(es.map((e) => show(e[s.by]))), L = 44, X = xs(L), H = 240, T = 12, P = H - T - 34, share = s.share === true;
      const nb = Math.round((t1 - t0) / bucket), per = Array.from({ length: nb }, () => new Map()), tot = new Array(nb).fill(0);
      for (const e of es) { const i = Math.min(nb - 1, Math.max(0, Math.floor((e.at - t0) / bucket))), k = p.slot(show(e[s.by])); per[i].set(k, (per[i].get(k) ?? 0) + 1); tot[i]++; }
      const used = tot.map((n, i) => (n ? i : -1)).filter((i) => i >= 0);
      const val = (k, i) => (share ? (per[i].get(k) ?? 0) / tot[i] : per[i].get(k) ?? 0);
      const maxV = share ? 1 : Math.max(1, ...used.flatMap((i) => p.shown.map((k) => val(k, i))));
      const step = share ? 0.25 : Math.max(1, Math.ceil(maxV / 4)), top = share ? 1 : step * Math.ceil(maxV / step), y = (v0) => T + P - (v0 / top) * P;
      const mid = (i) => X(t0 + (i + 0.5) * bucket), fmt = (v0) => (share ? `${Math.round(v0 * 100)}%` : String(v0));
      const lines = p.shown.map((k) => { const c = p.color(k), pts = used.map((i) => ({ i, v: val(k, i) }));
        return `${pts.length > 1 ? `<polyline fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" points="${pts.map((q0) => `${mid(q0.i)},${y(q0.v)}`).join(' ')}"/>` : ''}`
          + pts.map((q0) => `<g><title>${stamp(t0 + q0.i * bucket)}–${hhmm(t0 + (q0.i + 1) * bucket)}: ${esc(k)} ${share ? `${fmt(q0.v)} of ${tot[q0.i]}` : q0.v}</title><circle cx="${mid(q0.i)}" cy="${y(q0.v)}" r="9" fill="transparent"/><circle cx="${mid(q0.i)}" cy="${y(q0.v)}" r="3.5" fill="${c}"/></g>`).join(''); }).join('');
      const ticksY = share ? [0, 0.25, 0.5, 0.75, 1] : Array.from({ length: top / step + 1 }, (_, k) => k * step);
      return `<p class="muted small">Per ${bucketName}${share ? ', each value as a share of that period' : ''}.</p>${legend(p)}<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(show(s.title))}">${gridY(L, ticksY, fmt, y)}${axis(X, T + P)}${lines}</svg>`;
    },
    timeline: (s) => {
      const es = of(s); if (!es.length) return '<p class="muted">Nothing logged yet.</p>';
      const p = palette(es.map((e) => show(e[s.by]))), rows = p.ranked, RH = 22, T = 6, LW = 180, X = xs(LW), H = T + rows.length * RH + 30;
      return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(show(s.title))}">
        ${rows.map((k, i) => `<text x="${LW - 8}" y="${T + i * RH + RH / 2 + 4}" text-anchor="end" class="tick">${esc(k)} (${p.n.get(k)})</text>`).join('')}${axis(X, T + rows.length * RH, T)}
        ${es.map((e) => { const k = show(e[s.by]), cy = T + rows.indexOf(k) * RH + RH / 2; return `<g><title>${tipOf(s, e)}</title><circle cx="${X(e.at)}" cy="${cy}" r="10" fill="transparent"/><circle cx="${X(e.at)}" cy="${cy}" r="5" fill="${p.color(p.slot(k))}" stroke="#fff" stroke-width="2"/></g>`; }).join('')}</svg>`;
    },
    bars: (s) => {
      const n = new Map(); for (const e of of(s)) n.set(show(e[s.by]), (n.get(show(e[s.by])) ?? 0) + 1);
      const ent = [...n].sort((a, b) => b[1] - a[1]); if (!ent.length) return '<p class="muted">Nothing logged yet.</p>';
      const max = Math.max(...ent.map((e) => e[1])), rowH = 24, h = ent.length * rowH + 8, lw = 180, bwid = 420;
      return `<svg viewBox="0 0 ${lw + bwid + 60} ${h}" width="${lw + bwid + 60}" height="${h}" role="img" aria-label="${esc(show(s.title))}">${ent.map(([k, c], i) => `<g><title>${esc(k)}: ${c}</title><text x="${lw - 8}" y="${i * rowH + 18}" text-anchor="end" class="tick">${esc(k)}</text><rect x="${lw}" y="${i * rowH + 6}" width="${Math.max(2, (c / max) * bwid)}" height="14" rx="4" fill="${KIND_COLORS[0]}"/><text x="${lw + Math.max(2, (c / max) * bwid) + 6}" y="${i * rowH + 18}" class="lbl">${c}</text></g>`).join('')}</svg>`;
    },
    table: (s) => { const cols = Array.isArray(s.cols) ? s.cols : []; return table(['When', ...cols], [...of(s)].reverse().slice(0, Number(s.limit) || 50).map((e) => [stamp(e.at), ...cols.map((k) => show(e[k]))])); },
  };
  const filterBar = v.filter ? (() => {
    const vals = [...new Set(sections.flatMap((s) => [s.event, ...(Array.isArray(s.items) ? s.items.map((i) => i.event) : [])]).filter(Boolean)
      .flatMap((ev) => q(`SELECT DISTINCT json_extract(props, ?) AS x FROM events WHERE name = ? AND ${scope}`, `$.${v.filter}`, String(ev)).map((r) => show(r.x))))].filter(Boolean).sort();
    const link = (x) => `view/${encodeURIComponent(name)}${x ? `?${encodeURIComponent(v.filter)}=${encodeURIComponent(x)}` : ''}`;
    return `<p>${esc(v.filter)}: ${[['', 'all'], ...vals.map((x) => [x, x])].map(([x, label]) => (x === (pick ?? '') ? `<b>${esc(label)}</b>` : `<a href="${link(x)}">${esc(label)}</a>`)).join(' · ')}</p>`;
  })() : '';
  return `<!doctype html><meta charset="utf-8"><title>${esc(show(v.title ?? name))} · Yamadori</title><base href="/">${STYLE}
<style>svg{display:block;margin:6px 0 2px}.grid{stroke:#eee}.tick{font:11px system-ui;fill:#666}.lbl{font:12px system-ui;fill:#222}.small{font-size:12px}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;color:#444}.key i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:-1px}</style>
<p><a href="./">← player telemetry</a></p><h1>${esc(show(v.title ?? name))}</h1>${filterBar}
${v.intro ? `<p class="muted">${esc(show(v.intro))}</p>` : ''}<p class="muted small">${stamp(t0)} to ${stamp(t1)}</p>
${sections.map((s) => `${s.title ? `<h2>${esc(show(s.title))}</h2>` : ''}${(draw[s.type] ?? (() => `<p class="muted">Unknown section type ${esc(show(s.type))}.</p>`))(s)}${s.note ? `<p class="muted small">${esc(show(s.note))}</p>` : ''}`).join('\n')}`;
}
const viewNames = () => q(`SELECT DISTINCT json_extract(props, '$.name') AS n, json_extract(props, '$.title') AS t FROM events WHERE name = 'view' AND install = ? ORDER BY n`, AGENT_INSTALL);

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
http.createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  if (req.method === 'OPTIONS' && (path === '/v1/events' || path === '/v1/events/feedback')) { res.writeHead(204, cors).end(); return; }
  if (req.method === 'POST' && (path === '/v1/events' || path === '/v1/events/feedback')) {
    const report = path === '/v1/events/feedback', max = report ? MAX_REPORT_BODY : MAX_BODY;
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > max) { res.writeHead(413, cors).end(); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (size <= max) { const body = Buffer.concat(chunks).toString('utf8'); res.writeHead(report ? acceptReport(body) : accept(body), cors).end(); } });
    return;
  }
  if (req.method === 'GET' && path === '/feedback') {
    try { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(feedbackPage()); }
    catch (err) { console.error('feedback page failed:', err.message); res.writeHead(500).end(); }
    return;
  }
  const shot = req.method === 'GET' && /^\/feedback\/([0-9a-f-]{8,64})\.jpg$/i.exec(path);
  if (shot) {
    const f = join(SHOTS, `${shot[1]}.jpg`);
    if (existsSync(f)) res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=86400' }).end(readFileSync(f)); else res.writeHead(404).end();
    return;
  }
  if (req.method === 'GET' && path === '/session') {
    try {
      const sid = new URL(req.url ?? '/', 'http://x').searchParams.get('id') ?? '';
      const html = id(sid) ? sessionPage(sid) : null;
      if (html) res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html); else res.writeHead(404).end('no such session');
    } catch (err) { console.error('session page failed:', err.message); res.writeHead(500).end(); }
    return;
  }
  if (req.method === 'GET' && (path === '/agents' || path.startsWith('/view/'))) {
    try {
      const url = new URL(req.url ?? '/', 'http://x'), html = viewPage(path === '/agents' ? 'agents' : decodeURIComponent(path.slice(6)), url.searchParams);
      if (html) res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html); else res.writeHead(404).end('no such view');
    } catch (err) { console.error('view failed:', err.message); res.writeHead(500).end(); }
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
