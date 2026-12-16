// Dellivery TMS client: token bucket under the 30/min limit, retries with exponential backoff and jitter on 429/5xx/timeouts
// (honours Retry-After), pagination, and idempotent writes (Idempotency-Key = ndr_id:action:payload hash).
const crypto = require('node:crypto');
const log = require('./log');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Bucket {
  constructor(perMin) { this.cap = perMin; this.tokens = perMin; this.last = Date.now(); this.queue = Promise.resolve(); }
  take() { this.queue = this.queue.then(async () => { for (;;) { const now = Date.now(); this.tokens = Math.min(this.cap, this.tokens + ((now - this.last) / 60000) * this.cap); this.last = now; if (this.tokens >= 1) { this.tokens -= 1; return; } await sleep(((1 - this.tokens) * 60000) / this.cap); } }); return this.queue; }
}
const buckets = new Map();
class TmsClient {
  constructor({ baseUrl, apiKey, perMin = 25, maxRetries = 5 }) { this.base = baseUrl.replace(/\/$/, ''); this.key = apiKey; this.maxRetries = maxRetries; const id = crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12); if (!buckets.has(id)) buckets.set(id, new Bucket(perMin)); this.bucket = buckets.get(id); }
  async request(method, path, body, { idempotencyKey } = {}) {
    let lastErr;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      await this.bucket.take();
      try {
        const r = await fetch(this.base + path, { method, headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json', ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000) });
        const data = await r.json().catch(() => ({}));
        if (r.ok) return data;
        if (r.status === 429 || r.status >= 500) {
          lastErr = Object.assign(new Error(data.error?.message || `TMS ${r.status}`), { status: r.status });
          const ra = Number(r.headers.get('retry-after')); const wait = ra ? ra * 1000 : Math.min(30000, 500 * 2 ** attempt) * (0.5 + Math.random());
          log.warn('tms retry', { path, status: r.status, attempt, wait_ms: Math.round(wait) }); await sleep(wait); continue;
        }
        throw Object.assign(new Error(data.error?.message || `TMS ${r.status}`), { status: r.status, code: data.error?.code });
      } catch (e) {
        if (e.status && e.status < 500 && e.status !== 429) throw e;
        lastErr = e; if (!e.status) { log.warn('tms network retry', { path, attempt, err: e.message }); await sleep(Math.min(30000, 500 * 2 ** attempt) * (0.5 + Math.random())); }
      }
    }
    throw lastErr;
  }
  async *openNdrs(perPage = 50) { for (let page = 1; page; ) { const r = await this.request('GET', `/v1/ndr?status=open&page=${page}&per_page=${perPage}`); for (const n of r.data) yield n; page = r.next_page; } }
  shipment(awb) { return this.request('GET', `/v1/shipments/${awb}`); }
  pincode(pin) { return this.request('GET', `/v1/pincodes/${pin}`); }
  write(ndrId, awb, action, body) {
    const key = `${ndrId}:${action}:${crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 10)}`;
    return this.request('POST', `/v1/shipments/${awb}/${action}`, body, { idempotencyKey: key });
  }
}
module.exports = { TmsClient };
