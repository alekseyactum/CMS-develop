import test from 'node:test';
import assert from 'node:assert/strict';
import { renderGallery } from '../gallery.mjs';

test('gallery links only captured local images and escapes evidence text', () => {
  const result = renderGallery({ captures: [{ id: '<script>alert(1)</script>', reference: 'reference.png', actual: 'https://example.test/secret' }] });
  assert.match(result, /reference.png/);
  assert.doesNotMatch(result, /https:\/\/example|<script>/);
  assert.match(result, /&lt;script&gt;/);
  assert.match(result, /не автоматическое утверждение/);
});
