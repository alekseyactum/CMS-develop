import test from 'node:test';
import assert from 'node:assert/strict';
import { createInvariantEvidenceCache, invariantOverflow } from '../lib/invariants.mjs';

const evidence = { root: { rect: { width: 375 } }, overflow: { root: { delta: 0 } } };
const record = { locale: 'uk', width: 375, surface: 'footer', state: 'default', id: 'chromium-uk-footer-375-default', evidence };

test('same-run default evidence retains the exact invariant result without another page load', () => {
  const cache = createInvariantEvidenceCache();
  assert.equal(cache.remember(record), true);
  const cached = cache.read({ locale: 'uk', width: 375, surfaces: ['footer'] });
  assert.deepEqual(cached.measures.footer, evidence);
  assert.equal(cached.sources.footer, record.id);
  assert.deepEqual(invariantOverflow(cached.measures, 375), invariantOverflow({ footer: evidence }, 375));
  assert.deepEqual(cache.stats, { recorded: 1, reusedMeasurements: 1, avoidedNavigations: 1 });
});

test('no evidence is borrowed across width, locale, component or invocation', () => {
  const cache = createInvariantEvidenceCache();
  cache.remember(record);
  for (const query of [
    { locale: 'ru', width: 375, surfaces: ['footer'] },
    { locale: 'uk', width: 320, surfaces: ['footer'] },
    { locale: 'uk', width: 375, surfaces: ['header'] },
  ]) assert.deepEqual(cache.read(query).measures, {});
  assert.deepEqual(createInvariantEvidenceCache().read({ locale: 'uk', width: 375, surfaces: ['footer'] }).measures, {});
  assert.equal(cache.stats.avoidedNavigations, 0);
});

test('non-default, incomplete and viewport captures do not become neutral invariant evidence', () => {
  const cache = createInvariantEvidenceCache();
  for (const change of [
    { state: 'phone-revealed' }, { viewportScreenshot: true }, { evidence: {} },
    { evidence: { root: { rect: { width: NaN } }, overflow: { root: { delta: 0 } } } },
  ]) assert.equal(cache.remember({ ...record, ...change }), false);
  assert.equal(cache.stats.recorded, 0);
});

test('partial cache still requires missing surfaces and preserves overflow warnings', () => {
  const cache = createInvariantEvidenceCache();
  const overflow = structuredClone(evidence);
  overflow.overflow.root.delta = 2;
  cache.remember({ ...record, evidence: overflow });
  const result = cache.read({ locale: 'uk', width: 375, surfaces: ['header', 'footer'] });
  assert.deepEqual(Object.keys(result.measures), ['footer']);
  assert.deepEqual(invariantOverflow(result.measures, 375), ['footer']);
  assert.equal(cache.stats.avoidedNavigations, 0);
  // A consumer cannot mutate the cached evidence or a subsequent read.
  result.measures.footer.overflow.root.delta = 0;
  overflow.overflow.root.delta = 0;
  assert.equal(cache.read({ locale: 'uk', width: 375, surfaces: ['footer'] }).measures.footer.overflow.root.delta, 2);
});
