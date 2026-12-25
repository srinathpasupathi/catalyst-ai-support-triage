'use strict';

// A small stand-in for the Catalyst Data Store API. The tests point the real SDK at it, so
// they check the requests the SDK sends. It only knows the ZCQL shapes this repo uses and
// answers 400 to anything else. It is not proof of how the real service behaves.
//
// It refuses every UPDATE on purpose. On a live project, several overlapping
// "UPDATE ... WHERE state = old" calls all succeeded, so that is not a safe claim. A unique
// column is: one insert wins and the others get DUPLICATE_VALUE.
const http = require('node:http');

function parseCondition(text) {
  let m;
  if ((m = /^(\w+) = '([^']*)'$/.exec(text))) return (row) => String(row[m[1]]) === m[2];
  if ((m = /^(\w+) = (\d+)$/.exec(text))) return (row) => String(row[m[1]]) === m[2];
  if ((m = /^(\w+) LIKE '\*([^'*?]*)\*'$/.exec(text))) return (row) => String(row[m[1]]).includes(m[2]);
  throw new Error(`Unknown condition: ${text}`);
}

// Measured on a live project: a query returns numbers as text, but booleans as real booleans.
const fromQuery = (value) => (typeof value === 'number' ? String(value) : value ?? null);

function runSelect(sql, tables) {
  const m = /^SELECT ([\w, ]+) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY (\w+) DESC)?(?: LIMIT (?:(\d+),)?(\d+))?$/.exec(sql);
  if (!m) throw new Error(`Unknown query: ${sql}`);
  const [, columns, table, where, orderBy, start, count] = m;
  const tests = where ? where.split(' AND ').map(parseCondition) : [];
  let rows = tables[table].rows.filter((row) => tests.every((t) => t(row)));
  // Newest first, then by the column when it holds numbers.
  if (orderBy) rows = [...rows].reverse().sort((a, b) => Number(b[orderBy]) - Number(a[orderBy]) || 0);
  // Measured on a live project: LIMIT counts from 1, and 0 means the same as 1.
  const from = Math.max(Number(start || 1), 1) - 1;
  if (count) rows = rows.slice(from, from + Number(count));
  return rows.map((row) => ({ [table]: Object.fromEntries(columns.split(', ').map((c) => [c, fromQuery(row[c])])) }));
}

async function startFakeCatalyst(uniqueColumns) {
  const tables = Object.fromEntries(
    Object.entries(uniqueColumns).map(([name, unique]) => [name, { unique, rows: [] }]));
  // dropReply(call): return true to do the work but cut the connection instead of answering.
  const fake = { tables, queries: [], requests: [], before: null, dropReply: null };
  let nextId = 1000;

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    const reply = (status, data) => {
      if (fake.dropReply?.(call)) return req.socket.resetAndDestroy();
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: status < 300 ? 'success' : 'failure', data }));
    };
    const call = { method: req.method, url: req.url, headers: req.headers, body, reply };
    fake.requests.push(call);
    if (fake.before && (await fake.before(call))) return;

    if (req.url.endsWith('/query')) {
      fake.queries.push(body.query);
      try {
        return reply(200, runSelect(body.query, tables));
      } catch (err) {
        return reply(400, { error_code: 'INVALID_QUERY', message: err.message });
      }
    }
    const table = tables[/\/table\/(\w+)\/row$/.exec(req.url)?.[1]];
    if (!table) return reply(404, { error_code: 'INVALID_ID', message: 'No such table' });
    if (req.method === 'POST') {
      const row = { ...body[0] };
      if (table.unique.some((c) => table.rows.some((r) => r[c] === row[c]))) {
        return reply(409, { error_code: 'DUPLICATE_VALUE', message: 'Duplicate value' });
      }
      Object.assign(row, { ROWID: String(nextId++), CREATEDTIME: '2026-01-01 10:00:00:000' });
      table.rows.push(row);
      return reply(200, [row]);
    }
    if (req.method === 'PATCH') {
      const row = table.rows.find((r) => r.ROWID === String(body[0].ROWID));
      if (!row) return reply(404, { error_code: 'INVALID_ID', message: 'No such row' });
      return reply(200, [Object.assign(row, body[0])]);
    }
    reply(405, { error_code: 'METHOD', message: 'Unsupported' });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // The SDK reads its API address from this variable.
  process.env.X_ZOHO_CATALYST_CONSOLE_URL = `http://127.0.0.1:${server.address().port}`;
  fake.stop = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  return fake;
}

// Headers that Catalyst adds to each request before it reaches your code.
const catalystHeaders = {
  'x-zc-projectid': '1',
  'x-zc-project-key': 'test',
  'x-zc-environment': 'Development',
  'x-zc-admin-cred-type': 'token',
  'x-zc-admin-cred-token': 'fake-admin-token',
  'x-zc-user-type': 'admin',
};

module.exports = { startFakeCatalyst, catalystHeaders };
