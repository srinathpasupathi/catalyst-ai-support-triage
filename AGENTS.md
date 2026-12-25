# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

One Catalyst Advanced I/O function that triages support messages with Claude.

## Layout

Everything is in `functions/support_triage/`:

- `index.js` connects the parts
- `handler.js` HTTP, secret check, body limit, status codes
- `triage.js` input checks, duplicates, fallback, review rules
- `schema.js` what the model has to return
- `model.js` prompt and Claude call. `createModel(env, { client })` takes a fake client.
- `store.js` the only file that uses the Catalyst SDK

`test/fake-catalyst.js` is a fake Data Store API that the real SDK talks to in tests.

## Commands

- `npm run install:function` then `npm test`. Use Node 24. No test needs a key or the internet.
- `catalyst deploy --only functions:support_triage` deploys. Ask the user first.

## Catalyst rules this code relies on

- Use `@zcatalyst/auth` and `@zcatalyst/datastore`, not `zcatalyst-sdk-node`, which is [deprecated](https://docs.catalyst.zoho.com/en/announcements/2026/js-sdk-launch/).
- Those packages need Node 22 or later. On Node 20, npm silently installs 0.0.x when no version is given. Keep exact 1.x versions and check the lockfile after any install.
- `await zcAuth.init(req, { scope: 'admin' })` reads headers that Catalyst adds to each request, so run it per request. Always give the scope.
- Write `new Datastore(app)`. Always pass the app to the service class, so calls run with the scope you chose.
- `datastore.executeZCQLQuery(sql)` returns rows wrapped by table name: `[{ SupportMessages: {...} }]`. Numbers in them are strings.
- Booleans can be `true` or `'true'` depending on the call. Check for both.
- The SDK rejects with a plain object `{ statusCode, code, message }` for API errors, not an `Error`.
- The SDK resends writes after a dropped connection, so a duplicate error can be about your own row. Read the claim back and compare `claim_token`.
- A conditional `UPDATE` is not a lock. When calls overlap, several can succeed. Only an insert into a unique column lets one through.
- `res` is a plain Node response. Use `writeHead` and `end`, not `res.status().json()`.
- An Advanced I/O function has 30 seconds by default, and its URL has no `/execute` at the end.

## Claude rules this code relies on

- Check `stop_reason` before reading the answer. Only `end_turn` counts.
- The API doesn't enforce string lengths in the schema, so `model.js` checks the answer with zod again.
- The SDK's timeout is per attempt. The timer in `model.js` covers all attempts.

## Don't change

- Save the message before calling the model.
- Only the request that inserted the newest row in `TriageClaims` may call the model. Keep `claim_key` unique and the attempt number in it.
- A model failure is not an HTTP error. It's a saved message with `needs_review`.
- The secret check. The function URL is public and the store uses admin scope.
- Don't give the model tools, and don't send its reply to anyone automatically.
- `describeError`. Logging a whole SDK error can log request headers with secrets.
- `CLAIM_MS` has to stay longer than the 30 seconds a function can run by default.
- Never commit `catalyst-config.json`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
