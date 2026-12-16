// Understanding customer replies (intent and slots) with an open model on Bedrock. The model never writes the reply:
// replies come from templates. Phone numbers, emails and the customer's name never reach the model.
const { BedrockRuntimeClient, ConverseCommand } = require('@aws-sdk/client-bedrock-runtime');
const log = require('./log');
const client = new BedrockRuntimeClient({ region: process.env.AWS_REGION || 'ap-south-1' });
const MODELS = [[process.env.NLU_MODEL || 'openai.gpt-oss-120b-1:0', 13, 50], ['qwen.qwen3-235b-a22b-2507-v1:0', 18, 72]]; // INR per 1M tokens in, out
const maskForModel = (s, name) => {
  let out = String(s).replace(/(?<!\d)(\+?91[\s-]?)?[6-9]\d{9}(?!\d)/g, '[PHONE]').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[EMAIL]');
  for (const part of String(name || '').split(/\s+/).filter((x) => x.length > 2)) out = out.replace(new RegExp(`\\b${part}\\b`, 'gi'), '[NAME]');
  return out;
};
const SYSTEM = `You read one WhatsApp reply from an Indian e-commerce customer whose cash-on-delivery parcel failed delivery.
Replies may be English, Hindi (Devanagari), Hinglish (Hindi in Latin letters) or Tamil. Return only JSON:
{"intent": "reschedule|address|prepaid|refuse|abuse|discount|offtopic|confirm|deny|unclear",
 "day_offset": <days from today, 0 = today, 1 = tomorrow (kal, कल, நாளை), 2 = day after (parso, परसों, நாளை மறுநாள்)> or null,
 "weekday": "monday..sunday" or null, "slot": "morning|afternoon|evening" or null (subah/सुबह/காலை = morning, dopahar/दोपहर/மதியம் = afternoon, shaam/शाम/மாலை or "after 5"/"6 baje" = evening),
 "address": {"line1": "...", "landmark": "...", "pincode": "digits exactly as written"} or null}
intent meanings: reschedule = wants delivery at some time; address = gives or corrects an address or pincode; prepaid = wants to pay online/UPI;
refuse = did not order / does not want it / return it; abuse = insults; discount = asks for discount, refund, cashback or free delivery as a condition;
offtopic = unrelated; confirm = yes/correct; deny = no/wrong. A reply with both an address and a time is "address".`;
async function understand(text, ctx) {
  const masked = maskForModel(text, ctx.name);
  const user = `Today is ${ctx.today} (${ctx.weekday}). Failure reason: ${ctx.reason}. ${ctx.pending ? `We just asked the customer to confirm: ${ctx.pending}.` : ''}${ctx.partial ? ` Earlier they gave this address without a valid pincode: ${ctx.partial}.` : ''}\nCustomer reply: """${masked}"""`;
  for (const [model, pin, pout] of MODELS) {
    try {
      const r = await client.send(new ConverseCommand({ modelId: model, system: [{ text: SYSTEM }], messages: [{ role: 'user', content: [{ text: user }] }], inferenceConfig: { maxTokens: 600, temperature: 0 } }));
      const txt = r.output.message.content.map((c) => c.text || '').join('').replace(/<reasoning>[\s\S]*?<\/reasoning>/g, '');
      const out = JSON.parse(txt.match(/\{[\s\S]*\}/)[0]);
      out.inr = ((r.usage.inputTokens || 0) * pin + (r.usage.outputTokens || 0) * pout) / 1e6; out.model = model;
      return out;
    } catch (e) { log.warn('nlu fallback', { model, err: String(e.message).slice(0, 120) }); }
  }
  return { intent: 'unclear', inr: 0 };
}
module.exports = { understand, maskForModel };
