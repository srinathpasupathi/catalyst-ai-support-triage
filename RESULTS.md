# Test results

What happened when this function ran on a live Catalyst project.
I work on Catalyst at Zoho. The tests were run with Claude Code.

**No Claude API key was available, so the live call to Claude was not tested.** These results cover everything around it.

## Setup

| | |
|---|---|
| Test date | 25 December 2026, about 09:00 to 09:15 IST |
| Catalyst environment | Development |
| Data centre | India |
| Function | Advanced I/O, stack `node24`, 256 MB |
| CLI | `zcatalyst-cli` 1.27.2 |
| Data | Made-up messages |

This was one short session, so treat it as what happened, not a guarantee.

## Deploy

```bash
npm run install:function
npm test
catalyst deploy --only functions:support_triage
```

```
ℹ tests 41
ℹ pass 41
ℹ fail 0

✔ DEPLOYMENT SUCCESSFUL: support_triage
```

## Without a working Claude key

| `ANTHROPIC_API_KEY` | Result |
|---|---|
| Not set | 200, message saved, `needs_review: true`, `review_reason: "model_error"` |
| Set to `replace-me` | The same |

The curl example from the README, sent twice with no key, with the ID replaced:

```json
{"id":"ROW_ID","duplicate":false,"category":"other","priority":"normal","summary":"Charged twice","suggested_reply":"","needs_review":true,"review_reason":"model_error"}
{"id":"ROW_ID","duplicate":true,"category":"other","priority":"normal","summary":"Charged twice","suggested_reply":"","needs_review":true,"review_reason":"model_error"}
```

A query on the table afterwards showed the original message text, `triage_status` set to `done` and `needs_review` set to true.

The first request after a deploy took about 2.4 seconds. Later ones took about 0.2 seconds, or 0.1 for a duplicate. None of this includes an answer from Claude.

## Requests

| Request | Result |
|---|---|
| No secret or a wrong one | 401 |
| GET | 405 |
| Body that isn't JSON, or has no `message_id` or `body` | 400 |
| `body` of 10,001 characters | 400 |
| 110 KB request | 413 |
| `body` of 10,000 Chinese characters, or 5,000 emoji | 200, saved |
| Quotes in the message ID, subject and body | 200, saved |

## Requests that overlap

20 requests for one message were started together inside one function, with the real tables and a stand-in for the model that took 1.5 seconds. Each case ran 6 times.

| Case | Each time |
|---|---|
| New message | 1 model call, 19 told to wait, 1 saved message, 1 claim |
| Message left behind after 10 dead attempts | 1 model call, 19 told to wait, 1 new claim |

8 copies sent at once over HTTPS, 3 rounds: one new result and seven 409s each time.

The first version of this function took over dead requests with a conditional update. The same kind of test showed why that is wrong. 20 calls of `UPDATE ... SET claimed_at = new WHERE ... AND claimed_at = old` were started together, and each should have had one winner:

| Round | Calls that got the row back |
|---|---|
| 1 | 8 of 20 |
| 2 | 20 of 20 |
| 3 | 18 of 20 |

The code for these overlap tests isn't in this repo.

## Only tested locally

- Claude's answers: timeouts, refusals, bad output, suspicious messages and links in the draft
- Data Store errors and dropped connections

## Not tested

- A real answer from Claude, and how good the triage is
- App User permissions on the tables
- Production environment and other data centres
- Large bursts of messages
