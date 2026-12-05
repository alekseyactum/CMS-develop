import test from 'node:test';
import assert from 'node:assert/strict';
import { browserTimezone } from '../lib/runtime.mjs';

test('Kyiv alias uses the supported spelling without civil-time drift', () => {
  assert.equal(browserTimezone('Europe/Kiev'), 'Europe/Kyiv');
  for (let month = 0; month < 12; month++) {
    const date = new Date(Date.UTC(2026, month, 15, 12));
    const format = zone => new Intl.DateTimeFormat('uk-UA', { timeZone: zone, dateStyle: 'full', timeStyle: 'long' }).format(date);
    assert.equal(format('Europe/Kiev'), format(browserTimezone('Europe/Kiev')));
  }
  assert.equal(browserTimezone('UTC'), 'UTC');
  assert.throws(() => browserTimezone(''), /explicit timezone/);
});
