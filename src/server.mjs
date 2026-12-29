// ClauseHound (née Paper Trail) — personal agent on a Fly.io Sprite.
// Watches a Box folder through the Sprites connector gateway (the Box
// token never enters this Sprite), remembers obligations, answers with
// quoted evidence, writes an action pack back to Box.
//
// Product integrity (Fred, 27 Dec): every visitor gets their OWN session
// (cookie id) with their own balance/history/memory. Balance starts at
// $0.00 — nobody deposited anything — plus 20 clearly-labelled free
// trial requests. Landing is an empty state: nothing is watched until
// the visitor explicitly connects Box or chooses sample data, and
// sample obligations are labelled SAMPLE everywhere.
import http from 'node:http';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildTimeline, actionPackMarkdown } from './extract.mjs';
import { boxStatus, readBoxFolder, uploadActionPack, discoverConnectors } from './box.mjs';
import { AGENT, Meter, answerAgent, briefing, diffMemory, SUGGESTIONS } from './agent.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = process.env.PORT || 8080;

// ---- per-visitor sessions -------------------------------------------------
const sessions = new Map();
const SESSION_FILE = path.join(ROOT, 'data', 'sessions.json');
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await mkdir(path.join(ROOT, 'data'), { recursive: true });
      const obj = {};
      for (const [id, s] of sessions) obj[id] = { mode: s.mode, docs: s.docs || [], meter: s.meter.toJSON(),
        memory: s.memory, lastScan: s.lastScan, createdAt: s.createdAt };
      await writeFile(SESSION_FILE, JSON.stringify(obj));
    } catch { /* best-effort on a disposable Sprite */ }
  }, 500);
}
async function restore() {
  try {
    const obj = JSON.parse(await readFile(SESSION_FILE, 'utf8'));
    for (const [id, s] of Object.entries(obj)) sessions.set(id, {
      mode: s.mode ?? null, docs: s.docs || [], meter: new Meter(s.meter || {}),
      memory: s.memory ?? null, lastScan: s.lastScan ?? null, createdAt: s.createdAt });
  } catch { /* fresh start */ }
}
restore();

function sessionFor(req, res) {
  const cookie = (req.headers.cookie || '').match(/ch_session=([a-f0-9]{32})/)?.[1];
  let id = cookie && sessions.has(cookie) ? cookie : null;
  if (!id) {
    id = crypto.randomBytes(16).toString('hex');
    sessions.set(id, { mode: null, docs: [], meter: new Meter(), memory: null,
      lastScan: null, createdAt: new Date().toISOString() });
    res.setHeader('set-cookie',
      `ch_session=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`);
    persist();
  }
  return sessions.get(id);
}

// ---- documents: only what this visitor chose ------------------------------
let sampleCache = null, boxCache = null;
async function sampleDocs() {
  if (sampleCache) return sampleCache;
  const dir = path.join(ROOT, 'demo');
  const names = (await readdir(dir)).sort();
  sampleCache = await Promise.all(names.map(async n =>
    ({ name: n, text: await readFile(path.join(dir, n), 'utf8') })));
  return sampleCache;
}
async function docsFor(session, force = false) {
  if (session.mode === 'upload') {
    return { docs: session.docs || [], source: 'upload', sample: false,
      label: 'Your document' };
  }
  if (session.mode === 'sample') {
    return { docs: await sampleDocs(), source: 'sample', sample: true,
      label: 'SAMPLE data — not your documents' };
  }
  if (session.mode === 'box') {
    if (!force && boxCache && Date.now() - boxCache.at < 60_000) return boxCache.value;
    const box = await readBoxFolder()
      .catch(e => ({ docs: [], status: { connected: false, reason: String(e) } }));
    // Never silently substitute sample docs for a Box failure.
    const value = { docs: box.docs, source: 'box', sample: false,
      label: box.docs.length ? 'Connected Box (demo account)' : 'Box connected — no readable documents',
      boxStatus: box.status };
    boxCache = { at: Date.now(), value };
    return value;
  }
  return { docs: [], source: 'none', sample: false, label: 'Nothing connected yet' };
}

const tagSample = (timeline, sample) => sample
  ? { ...timeline, items: timeline.items.map(i => ({ ...i, sample: true })),
      needsYou: timeline.needsYou.map(i => ({ ...i, sample: true })) }
  : timeline;

async function scanSession(session, force = false) {
  if (!session.mode) return null;
  const { docs, source, sample } = await docsFor(session, force);
  const timeline = tagSample(buildTimeline(docs), sample);
  const diff = diffMemory(session.memory, timeline);
  session.memory = diff.memory;
  session.lastScan = { at: new Date().toISOString(), source, sample,
    fresh: diff.fresh.length, escalated: diff.escalated.length,
    briefing: briefing(timeline) };
  persist();
  return timeline;
}
// Watcher: only sessions that explicitly connected/chose sample.
setInterval(() => {
  for (const s of sessions.values()) if (s.mode) scanSession(s, true).catch(() => {});
}, 5 * 60_000).unref?.();

const send = (res, code, type, body) => { res.writeHead(code, { 'content-type': type }); res.end(body); };
const json = (res, code, obj) => send(res, code, 'application/json', JSON.stringify(obj, null, 2));
const readBody = req => new Promise(resolve => {
  let b = ''; req.on('data', c => { b += c; if (b.length > 400000) req.destroy(); });
  req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
});
const sessionState = s => ({ mode: s.mode, meter: s.meter.state(),
  memory: s.memory && { obligationsRemembered: s.memory.obligations, documents: s.memory.documents },
  lastScan: s.lastScan });

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const session = sessionFor(req, res);
  try {
    if (url.pathname === '/') {
      return send(res, 200, 'text/html', await readFile(path.join(ROOT, 'public', 'index.html'), 'utf8'));
    }
    if (url.pathname === '/health') return json(res, 200, { ok: true, app: 'clausehound', legacyName: 'paper-trail' });
    if (url.pathname === '/connected') {
      const d = await discoverConnectors();
      return json(res, 200, { gatewayListStatus: d.status, box: await boxStatus(),
        note: 'No Box token exists in this Sprite; calls go through the Sprites connector gateway.',
        envKeysPresent: Object.keys(process.env).filter(k => /box|token|api_key/i.test(k)) });
    }
    if (url.pathname === '/api/session') {
      return json(res, 200, { ...sessionState(session), box: await boxStatus() });
    }
    if (url.pathname === '/api/mode' && req.method === 'POST') {
      const { mode } = await readBody(req);
      if (![null, 'sample', 'box', 'upload'].includes(mode)) return json(res, 400, { error: 'mode must be sample, box, upload or null' });
      if (mode !== session.mode) { session.mode = mode; session.memory = null; session.lastScan = null; }
      if (mode) await scanSession(session, true);
      persist();
      return json(res, 200, sessionState(session));
    }
    if (url.pathname === '/api/upload' && req.method === 'POST') {
      const { name, text } = await readBody(req);
      const clean = String(text || '').slice(0, 200000).trim();
      if (!clean) return json(res, 400, { error: 'Paste or drop a document with text first.' });
      if (!session.meter.canAfford('scan')) return json(res, 402, {
        error: 'Free trial used up and balance is $0.00 ($0.05/scan).', meter: session.meter.state() });
      session.docs = [{ name: String(name || 'pasted-document.txt').slice(0, 120), text: clean }];
      session.mode = 'upload'; session.memory = null; session.lastScan = null;
      const timeline = await scanSession(session, true);
      const charge = session.meter.charge('scan'); persist();
      return json(res, 200, { mode: 'upload', source: 'upload', sample: false,
        documents: timeline.documents, items: timeline.items, needsYou: timeline.needsYou,
        briefing: briefing(timeline), charge });
    }
    if (url.pathname === '/api/status') {
      return json(res, 200, { agent: AGENT.name, tagline: AGENT.tagline,
        watcher: { intervalMinutes: 5, active: Boolean(session.mode), lastScan: session.lastScan },
        ...sessionState(session) });
    }
    if (url.pathname === '/api/timeline') {
      const { docs, source, sample, label, boxStatus: bs } = await docsFor(session);
      const timeline = tagSample(buildTimeline(docs), sample);
      return json(res, 200, { source, sample, label, boxStatus: bs, mode: session.mode,
        ...timeline, briefing: briefing(timeline),
        meter: session.meter.state(), suggestions: SUGGESTIONS });
    }
    if (url.pathname === '/api/ask') {
      const body = req.method === 'POST' ? await readBody(req) : {};
      const q = body.q ?? url.searchParams.get('q') ?? '';
      // Never dead-end a first-time visitor: asking with nothing connected
      // auto-starts clearly-labelled sample mode and answers immediately.
      let autoSample = false;
      if (!session.mode) {
        session.mode = 'sample'; autoSample = true;
        await scanSession(session, true);
      }
      if (!session.meter.canAfford('ask')) return json(res, 402, {
        answer: 'Free trial used up and balance is $0.00. Add funds to keep asking ($0.05/request).',
        matches: [], meter: session.meter.state() });
      const { docs, sample } = await docsFor(session);
      const answer = answerAgent(docs, tagSample(buildTimeline(docs), sample), q, body.history || []);
      const charge = session.meter.charge('ask'); persist();
      return json(res, 200, { ...answer, sample, mode: session.mode, autoSample,
        answer: sample
          ? `${answer.answer}\n· sample data — drop your document to see yours`
          : answer.answer, charge });
    }
    if (url.pathname === '/api/action-pack' && req.method === 'POST') {
      if (!session.mode) return json(res, 400, { error: 'Connect Box or choose sample data first' });
      if (!session.meter.canAfford('actionPack')) return json(res, 402, {
        error: 'Free trial used up and balance is $0.00 ($0.25/action pack).',
        meter: session.meter.state() });
      const { docs, source, sample } = await docsFor(session);
      const markdown = (sample ? '<!-- SAMPLE data — not your documents -->\n' : '') +
        actionPackMarkdown(tagSample(buildTimeline(docs), sample), AGENT.name);
      // Sample packs are never written into anyone's Box.
      const upload = session.mode === 'box' ? await uploadActionPack(markdown)
        : { uploaded: false, reason: sample ? 'sample mode — pack not written to Box'
            : 'upload mode — connect Box to save packs there' };
      const charge = session.meter.charge('actionPack'); persist();
      return json(res, 200, { source, sample, upload, markdown, charge });
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) { return json(res, 500, { error: String(e.message || e) }); }
}).listen(PORT, () => console.log(`${AGENT.name} on :${PORT}`));
