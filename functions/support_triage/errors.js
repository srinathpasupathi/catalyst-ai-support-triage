'use strict';

// Log only these fields. The Catalyst SDK rejects with a plain object for API errors, and
// when project headers are missing its error carries all request headers, secrets included.
function describeError(err) {
  const { statusCode, status, code, message } = err || {};
  return JSON.stringify({ status: statusCode ?? status, code, message: String(message ?? err).slice(0, 300) });
}

module.exports = { describeError };
