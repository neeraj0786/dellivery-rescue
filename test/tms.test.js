const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { TmsClient } = require('../lib/tms');
test('retries 500s and 429s, sends the same idempotency key on every retry', async () => {
  const seen = []; let n = 0;
  const srv = http.createServer((req, res) => { seen.push(req.headers['idempotency-key']); n++; if (n === 1) { res.writeHead(500); return res.end('{}'); } if (n === 2) { res.writeHead(429, { 'retry-after': '1' }); return res.end('{}'); } res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }).listen(0);
  const c = new TmsClient({ baseUrl: `http://localhost:${srv.address().port}`, apiKey: 'k1', perMin: 600 });
  const r = await c.write('NDR1', 'AWB1', 'reattempt', { date: '2026-12-18', slot: 'evening' });
  srv.close(); assert.deepStrictEqual(r, { ok: true }); assert.strictEqual(n, 3); assert.ok(seen[0] && seen.every((k) => k === seen[0]));
});
test('does not retry 4xx validation errors', async () => {
  let n = 0; const srv = http.createServer((req, res) => { n++; res.writeHead(422, { 'content-type': 'application/json' }); res.end('{"error":{"code":"BAD_DATE","message":"bad"}}'); }).listen(0);
  const c = new TmsClient({ baseUrl: `http://localhost:${srv.address().port}`, apiKey: 'k2', perMin: 600 });
  await assert.rejects(c.write('N', 'A', 'reattempt', {}), /bad/); srv.close(); assert.strictEqual(n, 1);
});
test('walks every page', async () => {
  const srv = http.createServer((req, res) => { const p = Number(new URL(req.url, 'http://x').searchParams.get('page')); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ ndr_id: `N${p}a` }, { ndr_id: `N${p}b` }], next_page: p < 3 ? p + 1 : null })); }).listen(0);
  const c = new TmsClient({ baseUrl: `http://localhost:${srv.address().port}`, apiKey: 'k3', perMin: 600 }); const ids = []; for await (const n of c.openNdrs()) ids.push(n.ndr_id); srv.close();
  assert.strictEqual(ids.length, 6);
});
