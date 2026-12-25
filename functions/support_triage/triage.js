'use strict';

const crypto = require('node:crypto');
const { z } = require('zod');
const { describeError } = require('./errors');

// How long one request may hold a message before a retry can take it over. It has to be
// longer than the 30 seconds a function can run.
const CLAIM_MS = 60000;

class InputError extends Error {}

const MessageSchema = z.object({
  message_id: z.string().trim().min(1).max(200),
  from: z.string().trim().max(255).default(''),
  subject: z.string().trim().max(255).default(''),
  body: z.string().trim().min(1).max(10000),
});

function parseMessage(raw) {
  let json;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new InputError('Body is not valid JSON');
  }
  const parsed = MessageSchema.safeParse(json);
  if (!parsed.success) {
    throw new InputError(parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  }
  return parsed.data;
}

// Hosts of all links, bare domains and email addresses in a text.
function hostsIn(text) {
  const hosts = [];
  const rest = text.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s<>"')\]]+/gi, (link) => {
    hosts.push(URL.canParse(link) ? new URL(link).hostname : link);
    return ' ';
  });
  hosts.push(...(rest.match(/(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/gu) || []));
  return hosts.map((h) => h.toLowerCase());
}

const shorten = (text, max) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

function fallback(message, reason) {
  return {
    category: 'other',
    priority: 'normal',
    summary: shorten(message.subject || message.body, 500),
    suggested_reply: '',
    needs_review: true,
    review_reason: reason,
  };
}

// Never throws for a model problem. A person looks at the message instead.
async function classify(message, { model, allowedHosts }) {
  let answer;
  try {
    answer = await model.classify(message);
  } catch (err) {
    console.error('Model failed:', err.reason, describeError(err));
    return fallback(message, err.reason || 'model_error');
  }
  const { suspicious, ...fields } = answer;
  let reason = '';
  if (suspicious) reason = 'suspicious_message';
  else if (hostsIn(fields.suggested_reply).some((h) => !allowedHosts.includes(h))) reason = 'link_in_reply';
  return { ...fields, needs_review: Boolean(reason), review_reason: reason };
}

// Returns the saved row. If two requests save the same message, the unique dedupe_key lets
// only one row in, and it doesn't matter whose it is.
async function save(key, message, store) {
  const existing = await store.find(key);
  if (existing) return existing;
  let insertError;
  try {
    await store.insertPending(key, message);
  } catch (err) {
    insertError = err;
  }
  const row = await store.find(key);
  if (!row) throw insertError || new Error('Saved message was not found');
  return row;
}

// True if this request may call the model. Every attempt is one row with a unique key, so
// when several requests go for the same attempt, one gets it.
async function claim(key, { store, now }) {
  const last = await store.latestClaim(key);
  if (last && now() - last.claimedAt < CLAIM_MS) return false;
  // No claim yet, or the last request must have died.
  const mine = { attempt: (last?.attempt ?? 0) + 1, claimedAt: now(), token: crypto.randomBytes(16).toString('hex') };
  try {
    await store.insertClaim(key, mine);
    return true;
  } catch (err) {
    // The SDK resends a write when the connection drops, so an error can be about our own row.
    const saved = await store.latestClaim(key);
    if (saved?.token === mine.token) return true;
    // Losing to another request is normal. Any other error should be seen, not hidden.
    if (err.code === 'DUPLICATE_VALUE') return false;
    throw err;
  }
}

async function triage(message, { store, model, allowedHosts = [], now }) {
  const key = crypto.createHash('sha256').update(message.message_id).digest('hex');

  // Save first, then call the model. If the function dies halfway the message is still there.
  const row = await save(key, message, store);
  if (row.status === 'done') return { id: row.id, duplicate: true, ...row.result };
  if (!(await claim(key, { store, now }))) return { inProgress: true };

  // Use the saved text, so a retry with other content can't change what gets triaged.
  const result = await classify(row.message, { model, allowedHosts });
  await store.finish(row.id, result, model.name);
  return { id: row.id, duplicate: false, ...result };
}

module.exports = { triage, parseMessage, hostsIn, InputError, CLAIM_MS };
