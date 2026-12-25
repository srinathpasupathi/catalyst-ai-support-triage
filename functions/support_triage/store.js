'use strict';

// The only file that talks to Catalyst.
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');

const TABLE = 'SupportMessages';
const CLAIMS = 'TriageClaims';
const COLUMNS = [
  'ROWID', 'sender', 'message_subject', 'message_body', 'triage_status', 'triage_category', 'triage_priority',
  'triage_summary', 'suggested_reply', 'needs_review', 'review_reason',
].join(', ');

// ZCQL has no bound parameters. Only our own hash goes into a query.
function safeKey(key) {
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('Unsafe key for ZCQL');
  return key;
}

const toRow = (r) => ({
  id: String(r.ROWID),
  status: r.triage_status,
  message: { from: r.sender || '', subject: r.message_subject || '', body: r.message_body },
  result: {
    category: r.triage_category,
    priority: r.triage_priority,
    summary: r.triage_summary,
    suggested_reply: r.suggested_reply || '',
    // Catalyst returns booleans as true in some calls and 'true' in others, and 'false' is truthy.
    needs_review: r.needs_review === true || r.needs_review === 'true',
    review_reason: r.review_reason || '',
  },
});

async function createStore(req) {
  // Admin scope, because the sender is another system and there is no signed-in Catalyst
  // user. handler.js has already checked the secret by now.
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);
  const table = datastore.table(TABLE);

  return {
    async find(key) {
      const rows = await datastore.executeZCQLQuery(
        `SELECT ${COLUMNS} FROM ${TABLE} WHERE dedupe_key = '${safeKey(key)}'`);
      return rows?.length ? toRow(rows[0][TABLE]) : null;
    },

    async insertPending(key, message) {
      await table.insertRow({
        dedupe_key: key,
        message_id: message.message_id,
        sender: message.from,
        message_subject: message.subject,
        message_body: message.body,
        triage_status: 'pending',
      });
    },

    async latestClaim(key) {
      const rows = await datastore.executeZCQLQuery(
        `SELECT attempt_no, claimed_at, claim_token FROM ${CLAIMS} WHERE message_key = '${safeKey(key)}' ` +
        'ORDER BY attempt_no DESC LIMIT 1');
      if (!rows?.length) return null;
      const claim = rows[0][CLAIMS];
      return { attempt: Number(claim.attempt_no), claimedAt: Number(claim.claimed_at), token: claim.claim_token };
    },

    // claim_key is unique, so only one request can insert a given attempt. Don't replace this
    // with "UPDATE ... WHERE claimed_at = old": overlapping updates can all succeed.
    async insertClaim(key, { attempt, claimedAt, token }) {
      await datastore.table(CLAIMS).insertRow({
        claim_key: `${safeKey(key)}-${attempt}`,
        message_key: key,
        attempt_no: attempt,
        claimed_at: claimedAt,
        claim_token: token,
      });
    },

    async finish(id, result, modelName) {
      await table.updateRow({
        ROWID: id,
        triage_status: 'done',
        triage_category: result.category,
        triage_priority: result.priority,
        triage_summary: result.summary,
        suggested_reply: result.suggested_reply,
        needs_review: result.needs_review,
        review_reason: result.review_reason,
        model_name: modelName,
      });
    },
  };
}

module.exports = { createStore };
