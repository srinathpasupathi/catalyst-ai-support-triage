'use strict';

// Real handler, real Catalyst SDK, a fake Data Store API and a fake model.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startFakeCatalyst, catalystHeaders } = require('./fake-catalyst');
const { createHandler } = require('../functions/support_triage/handler');
const { createStore } = require('../functions/support_triage/store');
const { ModelError } = require('../functions/support_triage/model');
const { hostsIn, CLAIM_MS } = require('../functions/support_triage/triage');

const SECRET = 'secret-for-tests-0123456789abcdefghij';
const good = {
  category: 'billing', priority: 'high', summary: 'Charged twice.', suggested_reply: 'We are looking into it.', suspicious: false,
};
const message = { message_id: 'mail-1', from: 'ann@customer.example', subject: 'Help', body: 'I was charged twice.' };

let fake;
let server;
let env;
let clock;
let calls;
let classify;
let errors;
const realConsoleError = console.error;

before(async () => {
  fake = await startFakeCatalyst({ SupportMessages: ['dedupe_key'], TriageClaims: ['claim_key'] });
  env = {};
  const model = { name: 'test-model', classify: (m) => { calls.push(m); return classify(m); } };
  server = http.createServer(createHandler({ createStore, createModel: () => model, env, now: () => clock }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
});
after(async () => {
  console.error = realConsoleError;
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  await fake.stop();
});
beforeEach(() => {
  fake.tables.SupportMessages.rows.length = 0;
  fake.tables.TriageClaims.rows.length = 0;
  fake.requests.length = 0;
  fake.queries.length = 0;
  fake.before = null;
  fake.dropReply = null;
  Object.assign(env, { TRIAGE_SECRET: SECRET, ALLOWED_LINK_HOSTS: 'help.example.com' });
  clock = 1_800_000_000_000;
  calls = [];
  classify = async () => good;
  errors = [];
  console.error = (...args) => errors.push(args.join(' '));
});

async function send(body, { headers = {}, method = 'POST' } = {}) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/`, {
    method,
    headers: { 'content-type': 'application/json', 'x-triage-secret': SECRET, ...catalystHeaders, ...headers },
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}
const rows = () => fake.tables.SupportMessages.rows;
const claims = () => fake.tables.TriageClaims.rows;
const isInsertInto = (table) => ({ method, url }) => method === 'POST' && url.endsWith(`/table/${table}/row`);
// Holds inserts into a table until `count` of them have arrived, so that all of them have
// already looked and found nothing.
function holdInserts(table, count) {
  const waiting = [];
  fake.before = async (call) => {
    if (!isInsertInto(table)(call)) return false;
    await new Promise((resolve) => {
      waiting.push(resolve);
      if (waiting.length === count) waiting.forEach((go) => go());
    });
    return false;
  };
  return waiting;
}
const failOn = (method, times = Infinity) => {
  fake.before = (call) => {
    if (call.method !== method || call.url.endsWith('/query') || times-- <= 0) return false;
    call.reply(500, { error_code: 'INTERNAL', message: 'internal detail' });
    return true;
  };
};

test('a message is triaged and saved', async () => {
  const { status, body } = await send(message);
  assert.equal(status, 200);
  const { suspicious, ...fields } = good;
  assert.deepEqual(body, { id: rows()[0].ROWID, duplicate: false, ...fields, needs_review: false, review_reason: '' });
  assert.equal(rows()[0].triage_status, 'done');
  assert.equal(rows()[0].triage_priority, 'high');
  assert.equal(rows()[0].model_name, 'test-model');
  assert.equal(rows()[0].message_body, message.body);
  assert.deepEqual(calls, [{ from: message.from, subject: message.subject, body: message.body }]);
});

test('the message is saved before the model is called', async () => {
  classify = async () => {
    assert.equal(rows()[0].triage_status, 'pending');
    return good;
  };
  assert.equal((await send(message)).body.category, 'billing');
});

test('sending it again returns the first result without calling the model', async () => {
  const first = await send(message);
  classify = async () => ({ ...good, category: 'technical' });
  const second = await send({ ...message, body: 'other text' });
  assert.deepEqual(second.body, { ...first.body, duplicate: true });
  assert.equal(calls.length, 1);
  assert.equal(rows().length, 1);
});

// These tests hold requests back. The timeout makes a broken rule fail instead of hang.
for (const table of ['SupportMessages', 'TriageClaims']) {
  test(`20 copies that insert into ${table} together give one row and one model call`, { timeout: 5000 }, async () => {
    const waiting = holdInserts(table, 20);
    const all = await Promise.all(Array.from({ length: 20 }, () => send(message)));
    assert.equal(waiting.length, 20);
    // A slow loser can find the finished result, so it may get a 200 marked as a duplicate.
    for (const { status, headers, body } of all) {
      if (status === 409) assert.equal(headers.get('retry-after'), '60');
      else assert.equal(status, 200, JSON.stringify(body));
    }
    assert.equal(all.filter(({ body }) => body.duplicate === false).length, 1);
    assert.equal(rows().length, 1);
    assert.equal(claims().length, 1);
    assert.equal(calls.length, 1);
  });
}

test('a request that died is taken over after the claim runs out, not before', async () => {
  failOn('PATCH');
  assert.equal((await send(message)).status, 503);
  assert.equal(rows()[0].triage_status, 'pending');
  fake.before = null;

  clock += CLAIM_MS - 1;
  assert.equal((await send(message)).status, 409);
  clock += 1;
  const retry = await send({ ...message, body: 'changed text' });
  assert.equal(retry.status, 200);
  assert.equal(calls.at(-1).body, message.body);
  assert.equal(rows()[0].triage_status, 'done');
  assert.equal(rows().length, 1);
});

test('when 20 retries try to take over together, only one calls the model', { timeout: 5000 }, async () => {
  failOn('PATCH');
  await send(message);
  clock += CLAIM_MS;
  calls = [];
  const waiting = holdInserts('TriageClaims', 20);
  const all = await Promise.all(Array.from({ length: 20 }, () => send(message)));
  assert.equal(waiting.length, 20);
  assert.equal(all.filter(({ body }) => body.duplicate === false).length, 1);
  assert.equal(all.filter(({ status }) => status === 409).length, 19);
  assert.equal(calls.length, 1);
  assert.deepEqual(claims().map((c) => c.attempt_no), [1, 2]);
});

test('attempts are counted as numbers, so 10 comes after 9', async () => {
  failOn('PATCH');
  for (let i = 0; i < 11; i++) {
    assert.equal((await send(message)).status, 503);
    clock += CLAIM_MS;
  }
  assert.deepEqual(claims().map((c) => c.attempt_no), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
});

// The write goes through, but the connection drops before the reply. The SDK may send it again.
const dropOnce = (matches) => {
  let dropped = false;
  fake.dropReply = (call) => !dropped && matches(call) && (dropped = true);
  return () => dropped;
};

test('a lost reply to our own insert does not look like someone else has the message', async () => {
  const dropped = dropOnce(isInsertInto('SupportMessages'));
  const { status, body } = await send(message);
  assert.ok(dropped());
  assert.equal(status, 200);
  assert.equal(body.duplicate, false);
  assert.equal(rows().length, 1);
  assert.equal(calls.length, 1);
});

test('a lost reply to our own takeover does not look like someone else won', async () => {
  failOn('PATCH');
  await send(message);
  fake.before = null;
  clock += CLAIM_MS;
  const dropped = dropOnce(isInsertInto('TriageClaims'));
  assert.equal((await send(message)).status, 200);
  assert.ok(dropped());
  assert.equal(rows()[0].triage_status, 'done');
});

test('a takeover that fails is reported and logged', async () => {
  failOn('PATCH');
  await send(message);
  clock += CLAIM_MS;
  errors = [];
  fake.before = (call) => {
    if (!isInsertInto('TriageClaims')(call)) return false;
    call.reply(403, { error_code: 'NO_ACCESS', message: 'internal detail' });
    return true;
  };
  assert.equal((await send(message)).status, 503);
  assert.match(errors[0], /NO_ACCESS/);
});

test('a takeover starts a new claim, so a third request waits', async () => {
  failOn('PATCH');
  await send(message);
  fake.before = null;
  clock += CLAIM_MS;
  let third;
  classify = async () => {
    third = await send(message);
    return good;
  };
  assert.equal((await send(message)).status, 200);
  assert.equal(third.status, 409);
  assert.equal(calls.length, 2);
});

for (const reason of ['timeout', 'refused', 'bad_output', 'model_error']) {
  test(`when the model fails with ${reason}, a person gets the message`, async () => {
    classify = async () => { throw new ModelError(reason); };
    const { status, body } = await send(message);
    assert.equal(status, 200);
    assert.deepEqual(body, {
      id: rows()[0].ROWID, duplicate: false, category: 'other', priority: 'normal', summary: 'Help',
      suggested_reply: '', needs_review: true, review_reason: reason,
    });
    assert.equal(rows()[0].needs_review, true);
    assert.equal((await send(message)).body.needs_review, true);
  });
}

test('an unexpected error in the model code also falls back', async () => {
  classify = async () => { throw new TypeError('bug'); };
  assert.equal((await send({ ...message, subject: '', body: 'x'.repeat(900) })).body.review_reason, 'model_error');
  assert.equal(rows()[0].triage_summary.length, 500);
});

test('a boolean that comes back as text is read correctly', async () => {
  await send(message);
  rows()[0].needs_review = 'false';
  assert.equal((await send(message)).body.needs_review, false);
  rows()[0].needs_review = 'true';
  assert.equal((await send(message)).body.needs_review, true);
});

test('a message the model finds suspicious goes to review', async () => {
  classify = async () => ({ ...good, suspicious: true });
  const { body } = await send(message);
  assert.equal(body.needs_review, true);
  assert.equal(body.review_reason, 'suspicious_message');
});

test('a link in the reply goes to review unless its host is allowed', async () => {
  const cases = [
    ['See https://help.example.com/refunds.', false],
    ['See https://evil.example/pay', true],
    ['See https://help.example.com@evil.example/pay', true],
    ['See [this](https://help.example.com.evil.example)', true],
    ['Go to evil.example today', true],
    ['Write to pay@evil.example', true],
    ['See http://203.0.113.9/pay', true],
  ];
  for (const [i, [text, review]] of cases.entries()) {
    classify = async () => ({ ...good, suggested_reply: text });
    const { body } = await send({ ...message, message_id: `link-${i}` });
    assert.equal(body.needs_review, review, text);
    assert.equal(body.review_reason, review ? 'link_in_reply' : '', text);
  }
  assert.deepEqual(hostsIn('Thanks for writing, e.g. about version 2.5. Bye'), []);
});

test('a wrong or missing secret is refused before anything else happens', async () => {
  for (const value of ['', 'wrong', `${SECRET}x`]) {
    assert.equal((await send(message, { headers: { 'x-triage-secret': value } })).status, 401);
  }
  assert.equal(fake.requests.length, 0);
  assert.equal(calls.length, 0);
});

test('a missing or short secret in the settings closes the endpoint', async () => {
  for (const value of [undefined, '', 'replace-me']) {
    env.TRIAGE_SECRET = value;
    assert.equal((await send(message, { headers: { 'x-triage-secret': value || '' } })).status, 503);
  }
});

test('bad input gets a 400 or 413 and is not saved', async () => {
  for (const body of ['{', '[]', 'null', { ...message, message_id: '' }, { ...message, message_id: 7 },
    { ...message, body: '  ' }, { ...message, body: 'x'.repeat(10001) }, { ...message, subject: 'x'.repeat(256) }]) {
    assert.equal((await send(body)).status, 400);
  }
  assert.equal((await send({ ...message, body: 'x'.repeat(300 * 1024) })).status, 413);
  assert.equal((await send(null, { method: 'GET' })).status, 405);
  assert.equal(fake.requests.length, 0);
});

test('quotes in the message never reach a query', async () => {
  await send({ message_id: "1' OR '1'='1", from: "o'neil@customer.example", subject: "it's", body: "can't log in" });
  assert.ok(fake.queries.length > 0);
  for (const query of fake.queries) {
    assert.match(query, /^SELECT [\w, ]+ FROM (SupportMessages WHERE dedupe_key|TriageClaims WHERE message_key) = '[0-9a-f]{64}'( ORDER BY attempt_no DESC LIMIT 1)?$/);
  }
  assert.equal(rows()[0].message_id, "1' OR '1'='1");
});

test('if the message cannot be saved the sender gets a 503 and the model is not called', async () => {
  failOn('POST');
  const { status, body } = await send(message);
  assert.equal(status, 503);
  assert.doesNotMatch(JSON.stringify(body), /internal detail/);
  assert.match(errors[0], /INTERNAL/);
  assert.equal(calls.length, 0);
});

test('without the Catalyst headers it fails and the secret is not logged', async () => {
  const blank = Object.fromEntries(Object.keys(catalystHeaders).map((name) => [name, '']));
  assert.equal((await send(message, { headers: blank })).status, 503);
  assert.match(errors[0], /Invalid project details/);
  assert.doesNotMatch(errors.join(), new RegExp(SECRET));
});

test('the SDK is called with admin scope on the right table', async () => {
  await send(message);
  const insert = fake.requests.find((r) => r.url === '/baas/v1/project/1/table/SupportMessages/row');
  assert.equal(insert.headers['x-catalyst-user'], 'admin');
  assert.equal(insert.method, 'POST');
});
