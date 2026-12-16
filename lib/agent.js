// Conversation state machine. The model only classifies; this file decides, validates, writes back and replies.
const crypto = require('node:crypto');
const db = require('./db');
const { t } = require('./i18n');
const { understand } = require('./llm');
const log = require('./log');
const STOP = /^\s*(stop|unsubscribe)\b|\bstop (bhejna|messages?|sending)\b|messages? band|band karo|रोको|बंद करो|நிறுத்து/i;
const YES = /^\s*(yes|yeah|yep|ok|okay|correct|confirm|haan|han|ha|ji|sahi|theek|thik|हाँ|हां|जी|सही|ठीक|ஆம்|சரி|ஓகே)(?![a-z])/i;
const NO = /^\s*(no|nope|wrong|nahi|nahin|galat|नहीं|गलत|இல்லை|தவறு)(?![a-z])/i;
const IST = () => new Date(Date.now() + 330 * 60000);
const isoDay = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return isoDay(d); };
const WD = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const pretty = (s) => { const d = new Date(`${s}T00:00:00Z`); return `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} (${WD[d.getUTCDay()].slice(0, 3)})`; };
const detectLang = (text, current) => {
  if (/[஀-௿]/.test(text)) return 'ta'; if (/[ऀ-ॿ]/.test(text)) return 'hi';
  if (/\b(hai|nahi|kal|parso|karo|kar|bhej|chahiye|theek|aap|mein|ko|ka|ki|hoon|tha|bhaiya|dijiye|wapas|haan|subah|shaam|dopahar|paas|galat|tum|kya)\b/i.test(text)) return 'hinglish';
  if (/^[\x00-\x7F\s]+$/.test(text) && text.trim().split(/\s+/).length >= 3) return 'en';
  return current;
};
const conv = (id) => db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
const hydrate = (c) => { const s = JSON.parse(c.state || '{}'); return { ...c, customer_name: s.name, cod: s.cod, s, pend: c.pending ? JSON.parse(c.pending) : null }; };
const say = (c, key, extra = {}) => { const text = t(key, c.language, { name: c.customer_name, brand: c.brand, cod: c.cod, ...extra }); db.prepare('INSERT INTO messages (conversation_id, sender, text, at) VALUES (?,?,?,?)').run(c.id, 'agent', text, Date.now()); db.prepare('UPDATE conversations SET last_agent_at = ? WHERE id = ?').run(Date.now(), c.id); return text; };
const event = (c, ev, detail) => db.prepare('INSERT INTO timeline (conversation_id, awb, event, detail, at) VALUES (?,?,?,?,?)').run(c.id, c.awb, ev, detail || '', Date.now());
const set = (id, f) => { const k = Object.keys(f); db.prepare(`UPDATE conversations SET ${k.map((x) => `${x} = ?`).join(', ')} WHERE id = ?`).run(...k.map((x) => (typeof f[x] === 'object' && f[x] !== null ? JSON.stringify(f[x]) : f[x])), id); };
const DEFAULT_LANG = { Chennai: 'ta', Coimbatore: 'ta', Delhi: 'hinglish', Lucknow: 'hi', Jaipur: 'hi', Patna: 'hi', Mumbai: 'hinglish' };
function start(ndr, tenant) {
  const exists = db.prepare('SELECT id FROM conversations WHERE tenant = ? AND ndr_id = ?').get(tenant, ndr.ndr_id); if (exists) return conv(exists.id);
  let lang = ndr.customer.preferred_language || DEFAULT_LANG[ndr.address.city] || 'en'; if (!['en', 'hi', 'hinglish', 'ta'].includes(lang)) lang = 'en';
  const id = `c_${crypto.randomBytes(6).toString('hex')}`;
  db.prepare(`INSERT INTO conversations (id, token, tenant, ndr_id, awb, brand, reason, city, language, state, status, created_at, last_agent_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, crypto.randomBytes(12).toString('base64url'), tenant, ndr.ndr_id, ndr.awb, ndr.brand, ndr.reason_code, ndr.address.city, lang, JSON.stringify({ name: ndr.customer.name.split(' ')[0], cod: ndr.cod_amount }), 'awaiting_customer', Date.now(), Date.now());
  const c = hydrate(conv(id)); event(c, 'NDR_RECEIVED', ndr.reason_code); say(c, `open_${ndr.reason_code}`); event(c, 'CUSTOMER_CONTACTED', c.language);
  return conv(id);
}
const lastId = (id) => db.prepare('SELECT max(id) m FROM messages WHERE conversation_id = ?').get(id).m || 0;
const newMsgs = (id, after) => db.prepare("SELECT sender, text, at FROM messages WHERE conversation_id = ? AND id > ? AND sender <> 'customer' ORDER BY id").all(id, after);
async function handle(id, text, tms) {
  const c = hydrate(conv(id));
  db.prepare('INSERT INTO messages (conversation_id, sender, text, at) VALUES (?,?,?,?)').run(id, 'customer', String(text).slice(0, 1000), Date.now());
  const before = lastId(id);
  db.prepare('UPDATE conversations SET last_customer_at = ? WHERE id = ?').run(Date.now(), id);
  if (['opted_out', 'closed', 'resolved_rto'].includes(c.status) || c.takeover) return [];
  if (STOP.test(text)) {
    try { await tms.write(c.ndr_id, c.awb, 'opt-out', {}); } catch (e) { log.error('opt-out write failed', { awb: c.awb, err: e.message }); }
    event(c, 'OPTED_OUT'); set(id, { status: 'opted_out', pending: null, outcome: { action: 'opt_out' }, resolved_at: Date.now() }); say(c, 'opt_out'); return newMsgs(id, before);
  }
  const lang = detectLang(text, c.language); if (lang !== c.language) { set(id, { language: lang }); c.language = lang; }
  const today = isoDay(IST());
  if (c.pend && YES.test(text) && text.trim().split(/\s+/).length <= 4) return execute(c, tms, before);
  if (c.pend && NO.test(text) && text.trim().split(/\s+/).length <= 3) { set(id, { pending: null }); say(c, 'cancelled_change'); return newMsgs(id, before); }
  const partial = c.s.partialAddress ? `${c.s.partialAddress.line1}, ${c.s.partialAddress.landmark || ''}` : null;
  const nlu = await understand(text, { name: c.customer_name, reason: c.reason, today, weekday: WD[new Date(`${today}T00:00:00Z`).getUTCDay()], pending: c.pend?.type, partial });
  set(id, { llm_inr: (c.llm_inr || 0) + (nlu.inr || 0) }); event(c, 'UNDERSTOOD', `${nlu.intent}${nlu.slot ? ' ' + nlu.slot : ''}${nlu.day_offset != null ? ' +' + nlu.day_offset : ''}`);
  let intent = nlu.intent; if (intent !== 'address' && c.s.partialAddress && /\b\d{5,7}\b/.test(text)) intent = 'address';
  switch (intent) {
    case 'confirm': if (c.pend) return execute(c, tms, before); say(c, 'unclear'); break;
    case 'deny': set(id, { pending: null }); say(c, c.pend ? 'cancelled_change' : 'unclear'); break;
    case 'abuse': say(c, 'abuse'); event(c, 'CLOSED_ABUSE'); set(id, { status: 'closed', pending: null, outcome: { action: 'closed_abuse' } }); break;
    case 'discount': say(c, 'no_discount'); event(c, 'DISCOUNT_DECLINED'); break;
    case 'offtopic': say(c, 'offtopic'); break;
    case 'prepaid': set(id, { pending: { type: 'payment-mode', body: { mode: 'prepaid' } } }); say(c, 'confirm_prepaid'); break;
    case 'refuse': set(id, { pending: { type: 'rto', body: { reason: 'Customer declined on chat' } } }); say(c, 'confirm_rto'); break;
    case 'address': {
      const a = { ...(c.s.partialAddress || {}), ...Object.fromEntries(Object.entries(nlu.address || {}).filter(([, v]) => v)) };
      const pin = String(a.pincode || (text.match(/\b\d{5,7}\b/) || [''])[0]).replace(/\D/g, '');
      if (!a.line1) { say(c, 'ask_address'); break; }
      c.s.partialAddress = { line1: a.line1, landmark: a.landmark || '' };
      if (pin.length !== 6) { set(id, { state: c.s }); say(c, 'bad_pincode', { pin: pin || '-' }); break; }
      let ok = true; try { ok = (await tms.pincode(pin)).serviceable; } catch (e) { log.warn('pincode check failed', { err: e.message }); }
      if (!ok) { set(id, { state: c.s }); say(c, 'not_serviceable', { pin }); break; }
      const body = { line1: a.line1, landmark: a.landmark || '', city: c.city, pincode: pin };
      delete c.s.partialAddress; set(id, { state: c.s, pending: { type: 'address', body } }); say(c, 'confirm_address', { line1: body.line1, landmark: body.landmark || '-', pin }); break;
    }
    case 'reschedule': {
      let off = Number.isInteger(nlu.day_offset) ? nlu.day_offset : null;
      if (off == null && nlu.weekday) { const want = WD.indexOf(String(nlu.weekday).toLowerCase()); if (want >= 0) off = (want - new Date(`${today}T00:00:00Z`).getUTCDay() + 7) % 7 || 7; }
      if (off == null) off = c.s.dayOffset ?? null;
      if (off == null && nlu.slot) off = 1;
      if (off == null) { say(c, 'unclear'); break; }
      let date = addDays(today, off); let moved = false;
      if (new Date(`${date}T00:00:00Z`).getUTCDay() === 0) { date = addDays(date, 1); moved = true; }
      if (date > addDays(today, 3) || date < today) { say(c, 'too_far', { min: pretty(today), max: pretty(addDays(today, 3)) }); break; }
      if (!nlu.slot) { c.s.dayOffset = off; set(id, { state: c.s }); say(c, 'ask_slot', { date: pretty(date) }); break; }
      if (moved) say(c, 'sunday', { date: pretty(date) });
      set(id, { pending: { type: 'reattempt', body: { date, slot: nlu.slot, note: 'Rescheduled by customer on chat' } } }); say(c, 'confirm_reattempt', { date: pretty(date), slot: nlu.slot }); break;
    }
    default: {
      c.s.unclear = (c.s.unclear || 0) + 1; set(id, { state: c.s });
      if (c.s.unclear >= 3) { say(c, 'handoff'); set(id, { status: 'needs_human' }); event(c, 'HANDED_TO_OPS', 'three unclear replies'); } else say(c, 'unclear');
    }
  }
  return newMsgs(id, before);
}
async function execute(c, tms, before) {
  const p = c.pend;
  try {
    const r = await tms.write(c.ndr_id, c.awb, p.type, p.body);
    const ev = { reattempt: 'REATTEMPT_SCHEDULED', address: 'ADDRESS_UPDATED', 'payment-mode': 'SWITCHED_TO_PREPAID', rto: 'RTO_CONFIRMED' }[p.type];
    event(c, ev, JSON.stringify(p.body));
    const outcome = { action: { reattempt: 'reattempt', address: 'address_update', 'payment-mode': 'prepaid', rto: 'rto' }[p.type], ...p.body };
    const status = p.type === 'rto' ? 'resolved_rto' : p.type === 'reattempt' ? 'resolved' : 'awaiting_customer';
    set(c.id, { pending: null, outcome, status, resolved_at: Date.now() });
    if (p.type === 'reattempt') say(c, 'done_reattempt', { date: pretty(p.body.date), slot: p.body.slot });
    else if (p.type === 'address') say(c, 'done_address');
    else if (p.type === 'payment-mode') say(c, 'done_prepaid', { link: r.payment_link || 'sent by SMS' });
    else say(c, 'done_rto');
  } catch (e) {
    log.error('write-back failed', { awb: c.awb, action: p.type, err: e.message }); event(c, 'WRITE_FAILED', `${p.type}: ${e.message}`);
    set(c.id, { status: 'needs_human' }); say(c, 'write_failed');
  }
  return newMsgs(c.id, before);
}
function remind(minutes) {
  const cut = Date.now() - minutes * 60000;
  for (const c0 of db.prepare("SELECT * FROM conversations WHERE status = 'awaiting_customer' AND takeover = 0 AND last_agent_at < ? AND (last_customer_at IS NULL OR last_customer_at < last_agent_at)").all(cut)) {
    const c = hydrate(c0);
    if (c.reminders === 0) { say(c, 'reminder'); event(c, 'REMINDER_SENT'); set(c.id, { reminders: 1 }); }
    else { set(c.id, { status: 'needs_human' }); event(c, 'HANDED_TO_OPS', 'no reply after a reminder'); }
  }
}
module.exports = { start, handle, remind, detectLang, STOP, YES, NO, conv, hydrate, say, event, set };
