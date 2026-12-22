// Yamadori telemetry collector: stores the game's opt-in, anonymous event batches in SQLite and serves a small
// dashboard. Event list and privacy rules: docs/TELEMETRY.md in the game repo.
//
//   POST /v1/events   {install, session, events: [{name, t, props}]}  → 204
//   GET  /            the dashboard
//   GET  /session?id= one session, event by event (the pulses as a minute-by-minute table)
//   GET  /agents      the coding agents: success rate and mistakes over time (?agent= one agent)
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
<p><a href="agents">Agents: success rate and mistakes →</a></p>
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

/* ---------- /agents: how the coding agents do (agent_task and agent_mistake events, from scripts/agent-*.mjs) ---------- */
// A task is clean when it was done and no mistake was logged against it (same agent, same task). The success rate is
// the share of done tasks that were clean. Every chart runs on one real time axis spanning the data, with buckets sized
// to the span (5 minutes for a few hours, an hour for a couple of days, days beyond: at most 40 buckets). Event time is the agent's clock (t).
// Charts are inline SVG: nothing is loaded from outside.
const KIND_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2']; // fixed order, never cycled
const OTHER_COLOR = '#a0a0a0'; // the kinds past the seventh, folded together: neutral, not an eighth hue
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** A bucket and a tick step for a time span: about 12-40 buckets and 6-10 ticks. */
function timeScale(span) {
  const steps = [5 * MIN, 15 * MIN, 30 * MIN, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY];
  const bucket = steps.find((s) => span / s <= 40) ?? 7 * DAY, tick = steps.find((s) => span / s <= 9) ?? 7 * DAY;
  return { bucket, tick };
}
const hhmm = (ms) => new Date(ms).toLocaleTimeString('sv-SE').slice(0, 5);
const mmdd = (ms) => new Date(ms).toLocaleDateString('sv-SE').slice(5);
const stamp = (ms) => new Date(ms).toLocaleString('sv-SE').slice(0, 16);
/** Floor to a step in local time (so hour and day ticks fall on the clock). */
const floorTo = (ms, step) => { const off = new Date(ms).getTimezoneOffset() * MIN; return Math.floor((ms - off) / step) * step + off; };
function agentsPage(agent) {
  const load = (name) => q(`SELECT received, t, props FROM events WHERE name = ? AND install = ? ORDER BY t`, name, AGENT_INSTALL)
    .map((r) => ({ at: r.t || r.received, ...JSON.parse(r.props) }))
    .filter((e) => !agent || e.agent === agent);
  const allAgents = [...new Set(q(`SELECT DISTINCT json_extract(props, '$.agent') AS a FROM events WHERE install = ? AND name IN ('agent_task', 'agent_mistake')`, AGENT_INSTALL).map((r) => r.a).filter(Boolean))].sort();
  const mistakes = load('agent_mistake'), tasks = load('agent_task');
  const keyOf = (e) => `${e.agent}|${e.task ?? (e.issue ? '#' + e.issue : '')}`;
  const against = new Map(); for (const m of mistakes) if (m.task || m.issue) against.set(keyOf(m), (against.get(keyOf(m)) ?? 0) + 1);
  for (const t of tasks) { t.mistakes = Math.max(t.mistakes ?? 0, against.get(keyOf(t)) ?? 0); t.clean = t.outcome === 'done' && t.mistakes === 0; }
  const done = tasks.filter((t) => t.outcome === 'done'), clean = done.filter((t) => t.clean);

  // the time axis: the data's span, padded a little, at least an hour
  const times = [...mistakes, ...tasks].map((e) => e.at);
  const lo0 = times.length ? Math.min(...times) : Date.now() - HOUR, hi0 = times.length ? Math.max(...times) : Date.now();
  const pad = Math.max(5 * MIN, (hi0 - lo0) * 0.04), span0 = Math.max(HOUR, hi0 - lo0 + 2 * pad);
  const { bucket, tick } = timeScale(span0);
  const t0 = floorTo(lo0 - pad, bucket), t1 = Math.max(t0 + HOUR, floorTo(hi0 + pad, bucket) + bucket);
  const W = 860, L = 44, R = 40, pw = W - L - R;
  const X = (ms) => L + ((ms - t0) / (t1 - t0)) * pw;
  const multiDay = mmdd(t0) !== mmdd(t1 - 1);
  const tickLabel = (ms) => (tick >= DAY ? mmdd(ms) : multiDay && hhmm(ms) === '00:00' ? mmdd(ms) : hhmm(ms));
  const ticks = []; for (let ms = floorTo(t0, tick) + (floorTo(t0, tick) < t0 ? tick : 0); ms <= t1; ms += tick) ticks.push(ms);
  const axisX = (y) => ticks.map((ms) => `<line x1="${X(ms)}" x2="${X(ms)}" y1="${y}" y2="${y + 4}" stroke="#bbb"/><text x="${X(ms)}" y="${y + 16}" text-anchor="middle" class="tick">${tickLabel(ms)}</text>`).join('');
  const gridY = (vals, fmt, y, T, H) => vals.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" class="tick">${fmt(v)}</text>`).join('');
  const bucketName = bucket >= DAY ? `${bucket / DAY} day` : bucket >= HOUR ? `${bucket / HOUR} hour` : `${bucket / MIN} minutes`;

  // kinds: the seven most common get their own colour, the rest are Other
  const kindN = new Map(); for (const m of mistakes) kindN.set(m.kind, (kindN.get(m.kind) ?? 0) + 1);
  const ranked = [...kindN].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
  const shown = ranked.length > 7 ? [...ranked.slice(0, 7), 'other'] : ranked;
  const slot = (k) => (shown.includes(k) ? k : 'other');
  const color = (k) => (k === 'other' ? OTHER_COLOR : KIND_COLORS[shown.indexOf(k)]);
  const legend = `<div class="legend">${shown.map((k) => `<span class="key"><i style="background:${color(k)}"></i>${esc(k)}</span>`).join('')}</div>`;

  // 1. success rate: the running share of done tasks that were clean, a point at each task as it finished
  const H1 = 230, T1 = 12, P1 = H1 - T1 - 34, yR = (v) => T1 + P1 - v * P1;
  let n = 0, c = 0; const run = done.map((t) => { n++; if (t.clean) c++; return { t, v: c / n, n, c }; });
  const rateSvg = `<svg viewBox="0 0 ${W} ${H1}" width="${W}" height="${H1}" role="img" aria-label="Running success rate">
    ${gridY([0, 0.25, 0.5, 0.75, 1], (v) => Math.round(v * 100) + '%', yR)}${axisX(T1 + P1)}
    ${run.length > 1 ? `<polyline fill="none" stroke="${KIND_COLORS[0]}" stroke-width="2" stroke-linejoin="round" points="${run.map((p) => `${X(p.t.at)},${yR(p.v)}`).join(' ')}"/>` : ''}
    ${run.map((p) => `<g><title>${stamp(p.t.at)} ${esc(p.t.agent)} ${esc(p.t.task)}: ${p.t.clean ? 'clean' : `${p.t.mistakes} mistake${p.t.mistakes === 1 ? '' : 's'}`}. ${esc(p.t.what ?? '')}\nRunning rate ${p.c} of ${p.n} (${pct(p.c, p.n)})</title>
      <circle cx="${X(p.t.at)}" cy="${yR(p.v)}" r="12" fill="transparent"/>
      <circle cx="${X(p.t.at)}" cy="${yR(p.v)}" r="5" fill="${p.t.clean ? KIND_COLORS[0] : '#fff'}" stroke="${KIND_COLORS[0]}" stroke-width="2"/></g>`).join('')}
    ${run.length ? `<text x="${X(run[run.length - 1].t.at) + 9}" y="${yR(run[run.length - 1].v) + 4}" class="lbl">${pct(run[run.length - 1].c, run[run.length - 1].n)}</text>` : ''}
  </svg><p class="muted small">Filled point: a clean task. Hollow: a task with mistakes. The line is the share clean so far.</p>`;

  // 2. mistakes per bucket, stacked by kind (2px gaps between segments, rounded top)
  const H2 = 220, T2 = 12, P2 = H2 - T2 - 34;
  const nb = Math.round((t1 - t0) / bucket), per = Array.from({ length: nb }, () => new Map());
  for (const m of mistakes) { const i = Math.min(nb - 1, Math.max(0, Math.floor((m.at - t0) / bucket))); per[i].set(slot(m.kind), (per[i].get(slot(m.kind)) ?? 0) + 1); }
  const maxB = Math.max(1, ...per.map((cnt) => [...cnt.values()].reduce((a, b) => a + b, 0)));
  const step = Math.max(1, Math.ceil(maxB / 4)), top = step * Math.ceil(maxB / step), yM = (v) => T2 + P2 - (v / top) * P2;
  const bw = Math.max(3, (pw / nb) - 2);
  const bars = per.map((cnt, i) => {
    let acc = 0; const segs = shown.filter((k) => cnt.get(k)), x0 = X(t0 + i * bucket) + 1, out = [];
    segs.forEach((k, j) => {
      const v = cnt.get(k), y0 = yM(acc), y1 = yM(acc + v), h = Math.max(1, y0 - y1 - (j < segs.length - 1 ? 2 : 0)), r = j === segs.length - 1 ? Math.min(4, h / 2, bw / 2) : 0;
      const d = `M${x0},${y0}V${y0 - h + r}${r ? `Q${x0},${y0 - h} ${x0 + r},${y0 - h}` : ''}H${x0 + bw - r}${r ? `Q${x0 + bw},${y0 - h} ${x0 + bw},${y0 - h + r}` : ''}V${y0}Z`;
      out.push(`<path d="${d}" fill="${color(k)}"><title>${stamp(t0 + i * bucket)}–${hhmm(t0 + (i + 1) * bucket)}: ${v} ${esc(k)}</title></path>`); acc += v;
    });
    return out.join('');
  }).join('');
  const perSvg = `${legend}<svg viewBox="0 0 ${W} ${H2}" width="${W}" height="${H2}" role="img" aria-label="Mistakes over time by kind">
    ${gridY(Array.from({ length: top / step + 1 }, (_, k) => k * step), String, yM)}${axisX(T2 + P2)}${bars}</svg>`;

  // 3. every mistake on the timeline, one row per kind (all kinds, Other split out again here)
  const rows = ranked, RH = 22, T3 = 6, H3 = T3 + rows.length * RH + 30, LW = 170;
  const X3 = (ms) => LW + ((ms - t0) / (t1 - t0)) * (W - LW - R);
  const axis3 = ticks.map((ms) => `<line x1="${X3(ms)}" x2="${X3(ms)}" y1="${T3}" y2="${T3 + rows.length * RH}" class="grid"/><text x="${X3(ms)}" y="${T3 + rows.length * RH + 16}" text-anchor="middle" class="tick">${tickLabel(ms)}</text>`).join('');
  const dots = mistakes.map((m) => { const r = rows.indexOf(m.kind), cy = T3 + r * RH + RH / 2;
    return `<g><title>${stamp(m.at)} · ${esc(m.agent)} · ${esc(m.kind)}${m.task || m.issue ? ` · ${esc(m.task ?? '#' + m.issue)}` : ''}\n${esc(m.what)}\nCaught by ${esc(m.caught)}</title>
      <circle cx="${X3(m.at)}" cy="${cy}" r="10" fill="transparent"/><circle cx="${X3(m.at)}" cy="${cy}" r="5" fill="${color(slot(m.kind))}" stroke="#fff" stroke-width="2" fill-opacity="0.9"/></g>`; }).join('');
  const timeline = `<svg viewBox="0 0 ${W} ${H3}" width="${W}" height="${H3}" role="img" aria-label="Every mistake over time">
    ${rows.map((k, i) => `<text x="${LW - 8}" y="${T3 + i * RH + RH / 2 + 4}" text-anchor="end" class="tick">${esc(k)} (${kindN.get(k)})</text>`).join('')}${axis3}${dots}</svg>`;

  // 4 and 5. totals: horizontal bars, one hue, value labels in text ink
  const hbars = (entries, label) => {
    const max = Math.max(1, ...entries.map((e) => e[1])), rowH = 24, h = entries.length * rowH + 8, lw = 170, bwid = 420;
    return `<svg viewBox="0 0 ${lw + bwid + 60} ${h}" width="${lw + bwid + 60}" height="${h}" role="img" aria-label="${label}">${entries.map(([k, v], i) =>
      `<g><title>${esc(k)}: ${v}</title><text x="${lw - 8}" y="${i * rowH + 18}" text-anchor="end" class="tick">${esc(k)}</text>
       <rect x="${lw}" y="${i * rowH + 6}" width="${Math.max(2, (v / max) * bwid)}" height="14" rx="4" fill="${KIND_COLORS[0]}"/>
       <text x="${lw + Math.max(2, (v / max) * bwid) + 6}" y="${i * rowH + 18}" class="lbl">${v}</text></g>`).join('')}</svg>`;
  };
  const caughtN = new Map(); for (const m of mistakes) caughtN.set(m.caught, (caughtN.get(m.caught) ?? 0) + 1);

  const filter = `<p>Agent: ${[['', 'all'], ...allAgents.map((a) => [a, a])].map(([v, nm]) => v === (agent ?? '') ? `<b>${esc(nm)}</b>` : `<a href="agents${v ? '?agent=' + encodeURIComponent(v) : ''}">${esc(nm)}</a>`).join(' · ')}</p>`;
  return `<!doctype html><meta charset="utf-8"><title>Agents · Yamadori</title>${STYLE}
<style>svg{display:block;margin:6px 0 2px}.grid{stroke:#eee}.tick{font:11px system-ui;fill:#666}.lbl{font:12px system-ui;fill:#222}.small{font-size:12px}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;color:#444}.key i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:-1px}</style>
<p><a href="./">← player telemetry</a></p><h1>Agents</h1>${filter}
<p><span class="big">${done.length ? pct(clean.length, done.length) : '–'}</span> success rate · <span class="big">${clean.length}/${done.length}</span> tasks clean · <span class="big">${mistakes.length}</span> mistakes · <span class="big">${done.length ? (mistakes.length / done.length).toFixed(1) : '–'}</span> per task done</p>
<p class="muted">${stamp(t0)} to ${stamp(t1)}. A task is clean when it was done with no mistake logged against it (same agent and task). Mistakes not tied to a task count below but not in the rate.</p>
<h2>Success rate over time</h2>${run.length ? rateSvg : '<p class="muted">No tasks logged yet.</p>'}
<h2>Mistakes over time, by kind <span class="muted small">(per ${bucketName})</span></h2>${mistakes.length ? perSvg : '<p class="muted">No mistakes logged.</p>'}
<h2>Every mistake</h2>${mistakes.length ? timeline + '<p class="muted small">Hover a dot for what happened and who caught it.</p>' : ''}
<h2>Mistakes by kind</h2>${hbars([...kindN].sort((a, b) => b[1] - a[1]), 'Mistakes by kind')}
<h2>Who caught them</h2>${hbars([...caughtN].sort((a, b) => b[1] - a[1]), 'Who caught the mistakes')}
<h2>Tasks</h2>${table(['When', 'Agent', 'Task', 'What', 'Outcome', 'Mistakes', 'Clean'], [...tasks].reverse().slice(0, 60).map((t) => [stamp(t.at), t.agent, t.task ?? '', t.what ?? '', t.outcome, t.mistakes, t.clean ? '✓ clean' : t.outcome === 'done' ? '✗ not clean' : '–']))}
<h2>Mistakes</h2>${table(['When', 'Agent', 'Kind', 'What', 'Caught by', 'Task'], [...mistakes].reverse().slice(0, 100).map((m) => [stamp(m.at), m.agent, m.kind, m.what, m.caught, m.task ?? (m.issue ? '#' + m.issue : '')]))}
<h2>Mistakes over time (table)</h2>${table(['From', ...shown], per.map((cnt, i) => [stamp(t0 + i * bucket), ...shown.map((k) => cnt.get(k) ?? 0)]).filter((r) => r.slice(1).some((v) => v)))}`;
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
  if (req.method === 'GET' && path === '/session') {
    try {
      const sid = new URL(req.url ?? '/', 'http://x').searchParams.get('id') ?? '';
      const html = id(sid) ? sessionPage(sid) : null;
      if (html) res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html); else res.writeHead(404).end('no such session');
    } catch (err) { console.error('session page failed:', err.message); res.writeHead(500).end(); }
    return;
  }
  if (req.method === 'GET' && path === '/agents') {
    try { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(agentsPage(new URL(req.url ?? '/', 'http://x').searchParams.get('agent') || null)); }
    catch (err) { console.error('agents page failed:', err.message); res.writeHead(500).end(); }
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
