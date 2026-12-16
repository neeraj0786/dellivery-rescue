# Dellivery NDR rescue

Reaches every customer whose cash-on-delivery attempt failed, on chat, in English, Hindi, Hinglish or Tamil; fixes the problem (new slot, corrected address with pincode check, online payment, confirmed return); writes it back to the TMS idempotently; and gives the NDR desk a live console with takeover and metrics.

Live: see the submission link. `/ops` is the desk console (demo ops key `ops-demo`); every conversation has a customer chat link at `/c/<token>`.

## How it works
```
TMS (poll every 15 min, webhook too) -> lib/tms.js (token bucket 25/min, retries with backoff + Retry-After, pagination, Idempotency-Key per NDR and action)
   -> lib/agent.js (state machine): opening by reason in the customer's language -> customer reply
        STOP? -> opt-out write, stop.   short yes/no to a pending proposal? -> write or undo
        else lib/llm.js: GPT-OSS on Bedrock (Qwen3 fallback) classifies intent and slots from the masked text
        -> validate (date window, Sundays, pincode via TMS) -> read back for confirmation -> write -> reply
   -> lib/i18n.js: every reply is a template in four languages (no improvised promises)
   -> SQLite: conversations, messages, per-shipment timeline -> /ops console and metrics
Reminder loop: one reminder after 2 hours of silence, then hand to the desk.
```
Discovery note: [docs/discovery.md](docs/discovery.md). Agent accuracy on the 300 sample conversations: [docs/eval.md](docs/eval.md) (300/300 outcomes, INR 0.02 model cost per rescue).

## Safety
- Phone, email and name are masked before the model; logs mask phones and emails.
- Replies come from templates; discount and refund requests get a fixed "cannot offer" reply. A test checks no template promises either.
- STOP (and Hindi/Tamil equivalents) writes the opt-out to the TMS; nothing is sent after it.

## Test hooks (EVAL_MODE=true)
`POST /api/eval/conversations {"awb","tms_api_key"}` starts the conversation for that NDR in that TMS sandbox and returns `{conversation_id, messages}`. `POST /api/eval/conversations/{id}/messages {"text"}` returns the agent's replies, status and outcome.

## Run
```
npm install
TMS_URL=https://d1koyi9gmfyw6w.cloudfront.net TMS_API_KEY=<sandbox key> OPS_KEY=<key> AWS_REGION=ap-south-1 npm start
npm test            # TMS client retries/idempotency/pagination, STOP, language detection, PII masking, templates
npm run eval        # replays the 300 sample conversations (needs Bedrock access)
```
