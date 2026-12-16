# Discovery: NDR rescue pilot at Dellivery

## Users
- **Customers** with a failed cash-on-delivery attempt. On their phone, replying in English, Hinglish, Hindi or Tamil. Some angry, some never ordered.
- **NDR desk** (40 agents, led by Fatima): today they call from a spreadsheet and reach about 35% of customers, often after the shipment is already marked for return.
- **Ritu (ops head)**: owns RTO rate and cost. Needs numbers on Friday and a cost per rescue under INR 10.
- **Karan (TMS)**: owns a fragile legacy API. Care about load (30 calls a minute) and double reschedules.

## Today's process
Courier marks NDR, it appears in the TMS feed, the desk calls within about a day, outcome typed into the TMS by hand. No record of what was said. Re-attempts are sometimes booked twice when two agents work the same shipment.

## Success metrics
| Metric | Baseline | Week-4 target | How we measure |
|---|---|---|---|
| RTO rate on pilot brands | 31% | below 24% | TMS status 14 days after NDR |
| Re-attempt success | not tracked | above 70% | delivered on the booked attempt |
| Customers reached | about 35% | above 60% replying | replied conversations / NDRs |
| Median time to resolve | about 1 day | under 2 hours | NDR to TMS write-back |
| Cost per rescued shipment | desk time | under INR 10 | model cost + messaging / rescues (model cost today: about INR 0.02) |
| Double reschedules | happens | zero | TMS audit per shipment |

## Scope (pilot)
In: all five NDR reasons; chat in four languages; re-attempt, address fix with pincode check, switch to prepaid, confirmed return; one reminder then hand to the desk; STOP opt-out; desk console with takeover; write-back with idempotency keys.
Out: voice calls, WhatsApp Business API onboarding (web chat now, same engine later), refunds or any compensation, changing order contents, brands' own CRMs.

## Decisions and trade-offs
- **The model classifies, it never writes the reply.** Every customer message comes from reviewed templates in four languages, so the agent cannot promise refunds or invent policy. Cost: less natural wording; worth it in week 1.
- **Confirm before every write.** One extra message per rescue, in exchange for no wrong reschedules.
- **Idempotency key per NDR and action.** Retries after TMS 500s never double-book.
- **PII:** phone, email and name are masked before the model; addresses must be read to be corrected, so they go to Bedrock in ap-south-1 with invocation logging off, and never to logs (logs mask phones and emails).
- **Poll and webhook both:** the webhook drops events, polling catches up within 15 minutes, under the TMS rate limit.

## Risks
| Risk | Mitigation |
|---|---|
| Wrong slot or address booked | Read-back confirmation, desk can take over, full timeline per shipment |
| TMS outage | Retries with backoff; after 5 failures the customer is told it is saved and the desk sees it |
| Customer says "not ordered" but family did | Confirm before RTO; desk can reverse |
| Messaging consent | STOP honoured instantly, opt-out written to TMS, no messages after |
| Model misreads Tamil or Hinglish | Measured on 300 conversations (docs/eval.md); unclear 3 times goes to the desk |

## Week 1 of a real rollout
Two brands, one city per language. Daily: replies, rescues, wrong bookings found by couriers, desk takeovers and why, cost. Listen to 20 conversations a day with Fatima.
