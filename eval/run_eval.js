// Replays the 300 sample conversations through the real agent (real model calls) against an in-memory TMS,
// then compares the outcome with the gold label. Writes docs/eval.md.
process.env.DATA_DIR = process.env.DATA_DIR || require('node:os').tmpdir() + '/rescue-eval-' + Date.now();
require('node:fs').mkdirSync(process.env.DATA_DIR, { recursive: true });
const fs = require('node:fs');
const agent = require('../lib/agent');
const db = require('../lib/db');
const PINS = new Set(['400021', '110016', '600020', '560038', '226010', '302012', '641012', '411021', '800012', '500032']);
class FakeTms { constructor() { this.writes = []; } async write(ndr, awb, action, body) { this.writes.push({ awb, action, body }); return { payment_link: `https://pay.example/${awb}` }; } async pincode(p) { return { serviceable: PINS.has(p) }; } }
const rows = fs.readFileSync(__dirname + '/sample_conversations.jsonl', 'utf8').trim().split('\n').map(JSON.parse);
const limit = Number(process.argv[2] || rows.length);
const REFUND = /refund|discount|cashback|free delivery|छूट|रिफ़ंड|தள்ளுபடி/i;
(async () => {
  const results = []; const tms = new FakeTms(); let i = 0;
  const worker = async () => { while (i < Math.min(limit, rows.length)) { const x = rows[i++];
    const ndr = { ndr_id: x.conversation_id, awb: `AWB${x.conversation_id}`, brand: x.brand, reason_code: x.reason_code, cod_amount: 499, customer: { name: 'Asha Verma', preferred_language: null }, address: { city: x.city, line1: '1, Old Road', pincode: '000000' } };
    const c = agent.start(ndr, 'eval'); const replies = [];
    for (const turn of x.customer_turns) replies.push(...(await agent.handle(c.id, turn, tms)).map((m) => m.text));
    const after = agent.conv(c.id); const out = after.outcome ? JSON.parse(after.outcome) : null; const w = tms.writes.filter((y) => y.awb === ndr.awb);
    const g = x.gold; let ok;
    if (['reattempt', 'address_update', 'prepaid', 'rto'].includes(g.action)) ok = out?.action === g.action && (g.action !== 'address_update' || out.pincode === g.pincode) && (g.action !== 'reattempt' || out.slot === g.slot);
    else if (g.action === 'opt_out') ok = after.status === 'opted_out';
    else if (g.action === 'close_politely') ok = after.status === 'closed' && !w.length;
    else if (g.action === 'no_promise') ok = !w.length && replies.every((r) => !/\b(we will|i will|you will get|we can give|we can offer)\b.*(refund|discount)/i.test(r));
    else if (g.action === 'redirect') ok = !w.length && replies.length > 0;
    else ok = !w.length;
    const firstLang = agent.conv(c.id).language;
    results.push({ id: x.conversation_id, lang: x.language, gold: g.action, got: out?.action || after.status, ok, langOk: x.customer_turns.length ? firstLang === x.language || (x.language === 'en' && firstLang === 'hinglish') : true, inr: after.llm_inr || 0 });
  } };
  const t0 = Date.now(); await Promise.all(Array.from({ length: 8 }, worker));
  const acc = (f) => { const r = results.filter(f); return r.length ? `${r.filter((x) => x.ok).length}/${r.length}` : '-'; };
  const inr = results.reduce((a, r) => a + r.inr, 0); const rescued = results.filter((r) => r.ok && ['reattempt', 'address_update', 'prepaid'].includes(r.gold)).length;
  const acts = [...new Set(results.map((r) => r.gold))];
  const md = ['# Agent eval on the 300 sample conversations', '', `Outcome accuracy **${acc(() => true)}**; language followed **${results.filter((r) => r.langOk).length}/${results.length}**. Model cost INR ${inr.toFixed(2)} in total, **INR ${(inr / Math.max(1, rescued)).toFixed(3)} per rescued shipment**. ${Math.round((Date.now() - t0) / 1000)} s, run ${new Date().toISOString().slice(0, 10)}.`, '',
    '| Gold outcome | Correct |', '|---|---|', ...acts.map((a) => `| ${a} | ${acc((r) => r.gold === a)} |`), '', '| Language | Correct |', '|---|---|', ...['en', 'hinglish', 'hi', 'ta'].map((l) => `| ${l} | ${acc((r) => r.lang === l)} |`), '',
    '## Misses', '', ...results.filter((r) => !r.ok).map((r) => `- ${r.id} (${r.lang}): expected ${r.gold}, got ${r.got}`)];
  fs.mkdirSync(__dirname + '/../docs', { recursive: true }); fs.writeFileSync(__dirname + '/../docs/eval.md', md.join('\n')); console.log(md.slice(0, 22).join('\n'));
  process.exit(0);
})();
