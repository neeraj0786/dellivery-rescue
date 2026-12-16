// Dellivery NDR rescue: TMS poller and webhook, customer web chat, ops console, eval hooks.
process.env.TZ = 'UTC';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('./lib/db');
const agent = require('./lib/agent');
const { TmsClient } = require('./lib/tms');
const log = require('./lib/log');
const TMS_URL = process.env.TMS_URL || 'https://d1koyi9gmfyw6w.cloudfront.net';
const OPS_KEY = process.env.OPS_KEY || 'ops-demo';
db.exec('CREATE TABLE IF NOT EXISTS tenants (id TEXT PRIMARY KEY, api_key TEXT)');
const tenantOf = (key) => { const id = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16); db.prepare('INSERT OR IGNORE INTO tenants VALUES (?,?)').run(id, key); return id; };
const clientFor = (tenant) => { const r = db.prepare('SELECT api_key FROM tenants WHERE id = ?').get(tenant); return new TmsClient({ baseUrl: TMS_URL, apiKey: r.api_key }); };
const json = (res, s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
const page = (res, f) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(fs.readFileSync(path.join(__dirname, 'public', f))); };
const opsOk = (req) => req.headers['x-ops-key'] === OPS_KEY;
const msgs = (id) => db.prepare('SELECT sender, text, at FROM messages WHERE conversation_id = ? ORDER BY id').all(id);
// One conversation at a time per shipment: replies are processed in order.
const locks = new Map();
const serial = (id, fn) => { const p = (locks.get(id) || Promise.resolve()).then(fn, fn); locks.set(id, p.catch(() => null)); return p; };
function metrics() {
  const all = db.prepare('SELECT status, outcome, created_at, resolved_at, last_customer_at, llm_inr, reason, language FROM conversations').all().map((c) => ({ ...c, action: c.outcome ? JSON.parse(c.outcome).action : null }));
  const rescued = all.filter((c) => ['reattempt', 'address_update', 'prepaid'].includes(c.action));
  const times = all.filter((c) => c.resolved_at).map((c) => (c.resolved_at - c.created_at) / 60000).sort((a, b) => a - b);
  const inr = all.reduce((a, c) => a + (c.llm_inr || 0), 0);
  const by = (k) => Object.fromEntries([...new Set(all.map((c) => c[k]))].map((v) => [v, all.filter((c) => c[k] === v).length]));
  return { contacted: all.length, replied: all.filter((c) => c.last_customer_at).length, rescued: rescued.length, rescued_pct_of_replied: all.filter((c) => c.last_customer_at).length ? rescued.length / all.filter((c) => c.last_customer_at).length : 0,
    rto: all.filter((c) => c.action === 'rto').length, opted_out: all.filter((c) => c.status === 'opted_out').length, needs_human: all.filter((c) => c.status === 'needs_human').length,
    median_minutes_to_resolve: times.length ? Math.round(times[Math.floor(times.length / 2)]) : null, llm_inr: Math.round(inr * 100) / 100, inr_per_rescued: rescued.length ? Math.round((inr / rescued.length) * 100) / 100 : null, by_reason: by('reason'), by_language: by('language'), by_status: by('status') };
}
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); let raw = ''; for await (const c of req) { raw += c; if (raw.length > 1e5) break; }
  let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch { return json(res, 400, { error: 'Body is not JSON' }); }
  const p = url.pathname; let m;
  try {
    if (p === '/' ) return page(res, 'index.html');
    if (p === '/ops') return page(res, 'ops.html');
    if (p === '/s.css') { res.writeHead(200, { 'content-type': 'text/css' }); return res.end(fs.readFileSync(path.join(__dirname, 'public', 'style.css'))); }
    if (p === '/health') return json(res, 200, { ok: true });
    if ((m = p.match(/^\/c\/([\w-]+)$/))) return page(res, 'chat.html');
    if ((m = p.match(/^\/api\/chat\/([\w-]+)$/))) {
      const c = db.prepare('SELECT * FROM conversations WHERE token = ?').get(m[1]); if (!c) return json(res, 404, { error: 'Chat not found' });
      if (req.method === 'POST') { const text = String(body.text || '').trim(); if (!text) return json(res, 400, { error: 'Empty message' }); await serial(c.id, () => agent.handle(c.id, text, clientFor(c.tenant))); }
      return json(res, 200, { brand: c.brand, awb: c.awb, messages: msgs(c.id) });
    }
    // Eval hooks (enabled with EVAL_MODE=true): start a conversation for an AWB in a given TMS sandbox, then play the customer.
    if (process.env.EVAL_MODE === 'true' && req.method === 'POST' && p === '/api/eval/conversations') {
      if (!body.awb || !body.tms_api_key) return json(res, 400, { error: 'awb and tms_api_key are required' });
      const tenant = tenantOf(String(body.tms_api_key)); const tms = clientFor(tenant);
      const r = await tms.request('GET', `/v1/ndr?awb=${encodeURIComponent(body.awb)}`); if (!r.data.length) return json(res, 404, { error: 'No NDR for that AWB' });
      const c = agent.start(r.data[0], tenant);
      return json(res, 201, { conversation_id: c.id, chat_url: `/c/${c.token}`, messages: msgs(c.id) });
    }
    if (process.env.EVAL_MODE === 'true' && req.method === 'POST' && (m = p.match(/^\/api\/eval\/conversations\/([\w-]+)\/messages$/))) {
      const c = agent.conv(m[1]); if (!c) return json(res, 404, { error: 'No such conversation' });
      const out = await serial(c.id, () => agent.handle(c.id, String(body.text || ''), clientFor(c.tenant)));
      const after = agent.conv(c.id);
      return json(res, 200, { messages: out, status: after.status, outcome: after.outcome ? JSON.parse(after.outcome) : null });
    }
    if (req.method === 'POST' && p === '/webhooks/tms') { if (body.event === 'ndr.created' && body.data && process.env.TMS_API_KEY) agent.start(body.data, tenantOf(process.env.TMS_API_KEY)); return json(res, 200, { ok: true }); }
    if (p.startsWith('/api/ops/')) {
      if (!opsOk(req)) return json(res, 401, { error: 'Ops key required' });
      if (p === '/api/ops/metrics') return json(res, 200, metrics());
      if (p === '/api/ops/conversations') {
        const f = []; const a = [];
        for (const k of ['status', 'reason', 'language']) if (url.searchParams.get(k)) { f.push(`${k} = ?`); a.push(url.searchParams.get(k)); }
        if (url.searchParams.get('q')) { f.push('(awb LIKE ? OR brand LIKE ?)'); a.push(`%${url.searchParams.get('q')}%`, `%${url.searchParams.get('q')}%`); }
        return json(res, 200, { conversations: db.prepare(`SELECT id, token, awb, brand, reason, city, language, status, takeover, outcome, created_at, last_customer_at, resolved_at FROM conversations ${f.length ? 'WHERE ' + f.join(' AND ') : ''} ORDER BY coalesce(last_customer_at, created_at) DESC LIMIT 200`).all(...a) });
      }
      if ((m = p.match(/^\/api\/ops\/conversations\/([\w-]+)$/))) { const c = agent.conv(m[1]); if (!c) return json(res, 404, { error: 'Not found' }); return json(res, 200, { ...c, state: undefined, messages: msgs(c.id), timeline: db.prepare('SELECT event, detail, at FROM timeline WHERE conversation_id = ? ORDER BY id').all(c.id) }); }
      if ((m = p.match(/^\/api\/ops\/conversations\/([\w-]+)\/takeover$/)) && req.method === 'POST') { const c = agent.hydrate(agent.conv(m[1])); agent.set(c.id, { takeover: body.on ? 1 : 0, ...(body.on ? { status: 'human' } : { status: 'awaiting_customer' }) }); agent.event(c, body.on ? 'HUMAN_TOOK_OVER' : 'HANDED_BACK_TO_AGENT'); return json(res, 200, { takeover: !!body.on }); }
      if ((m = p.match(/^\/api\/ops\/conversations\/([\w-]+)\/send$/)) && req.method === 'POST') { const c = agent.conv(m[1]); db.prepare('INSERT INTO messages (conversation_id, sender, text, at) VALUES (?,?,?,?)').run(c.id, 'ops', String(body.text || '').slice(0, 1000), Date.now()); return json(res, 200, { sent: true }); }
    }
    return json(res, 404, { error: 'Not found' });
  } catch (e) { log.error('request failed', { path: p, err: e.message }); return json(res, e.status && e.status < 500 ? e.status : 500, { error: e.message }); }
}).listen(Number(process.env.PORT || 8080), () => log.info('rescue up'));
// TMS poller (the webhook drops events, so poll anyway) and the reminder loop.
async function poll() {
  if (!process.env.TMS_API_KEY) return; const tenant = tenantOf(process.env.TMS_API_KEY); const tms = clientFor(tenant); let n = 0;
  try { for await (const ndr of tms.openNdrs()) { if (!db.prepare('SELECT 1 FROM conversations WHERE tenant = ? AND ndr_id = ?').get(tenant, ndr.ndr_id)) { agent.start(ndr, tenant); n++; } if (n >= Number(process.env.POLL_MAX || 300)) break; } log.info('poll done', { new_conversations: n }); }
  catch (e) { log.error('poll failed', { err: e.message }); }
}
if (process.env.TMS_API_KEY) { setTimeout(poll, 5000); setInterval(poll, Number(process.env.POLL_MINUTES || 15) * 60000); }
setInterval(() => agent.remind(Number(process.env.REMINDER_MINUTES || 120)), 60000);
