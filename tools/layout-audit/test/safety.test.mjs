import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRequest, contentComparable } from '../lib/safety.mjs';
test('live mutations, maps, submissions and unknown origins are denied', () => {
  assert.equal(classifyRequest('https://site-front-release-865011807785.europe-central2.run.app/api/form', 'POST'), 'blocked-write');
  assert.equal(classifyRequest('https://maps.googleapis.com/maps/api/js', 'GET'), 'blocked-external-operation');
  assert.equal(classifyRequest('https://evil.example/test', 'GET'), 'blocked-unapproved-origin');
  assert.equal(classifyRequest('https://story-erp-865011807785.europe-central2.run.app/iframe.html', 'GET'), 'allowed');
});
test('different live content cannot be called a pixel defect', () => {
  assert.equal(contentComparable({ contentSignature: 'a' }, { contentSignature: 'b' }), false);
  assert.equal(contentComparable({}, {}), false);
  assert.equal(contentComparable({ contentSignature: 'a' }, { contentSignature: 'a' }), true);
});
