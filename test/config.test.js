'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const lock = require('../functions/support_triage/package-lock.json');
const pkg = require('../functions/support_triage/package.json');

// Node 20 can install 0.0.x of these packages without an error.
test('the lockfile has 1.x of every @zcatalyst package', () => {
  const found = Object.entries(lock.packages).filter(([name]) => name.includes('node_modules/@zcatalyst/'));
  assert.ok(found.length >= 2);
  for (const [name, { version }] of found) assert.match(version, /^1\./, name);
});

test('dependencies are pinned to exact versions', () => {
  for (const version of Object.values(pkg.dependencies)) assert.match(version, /^\d+\.\d+\.\d+$/);
});
