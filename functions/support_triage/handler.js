'use strict';

const crypto = require('node:crypto');
const { triage, parseMessage, InputError } = require('./triage');
const { describeError } = require('./errors');

const MAX_BYTES = 100 * 1024;
const MIN_SECRET_LENGTH = 32;

const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();

function reply(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    // Keep reading but stop storing. Leaving the loop would close the connection before we reply.
    if (size <= MAX_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BYTES) return null;
  return Buffer.concat(chunks).toString('utf8');
}

function createHandler({ createStore, createModel, env, now = Date.now }) {
  let model;

  return async function handler(req, res) {
    try {
      if (req.method !== 'POST') return reply(res, 405, { error: 'Use POST' }, { Allow: 'POST' });

      const secret = env.TRIAGE_SECRET || '';
      if (secret.length < MIN_SECRET_LENGTH) {
        console.error(`TRIAGE_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
        return reply(res, 503, { error: 'Not configured' });
      }
      // The function URL is public and the store uses admin scope, so this check matters.
      if (!crypto.timingSafeEqual(digest(secret), digest(req.headers['x-triage-secret'] || ''))) {
        return reply(res, 401, { error: 'Missing or wrong x-triage-secret' });
      }

      const raw = await readBody(req);
      if (raw === null) return reply(res, 413, { error: 'Body is too large' });
      const message = parseMessage(raw);

      model ??= createModel(env);
      const allowedHosts = (env.ALLOWED_LINK_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
      const result = await triage(message, { store: await createStore(req), model, allowedHosts, now });

      // Not a 2xx: if the first request died, the sender has to come back later.
      if (result.inProgress) {
        return reply(res, 409, { error: 'This message is being processed' }, { 'Retry-After': '60' });
      }
      return reply(res, 200, result);
    } catch (err) {
      if (err instanceof InputError) return reply(res, 400, { error: err.message });
      console.error('Triage failed:', describeError(err));
      return reply(res, 503, { error: 'Could not process the message. Try again.' }, { 'Retry-After': '60' });
    }
  };
}

module.exports = { createHandler };
