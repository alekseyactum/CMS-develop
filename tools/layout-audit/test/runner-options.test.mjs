import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('../run.mjs', import.meta.url));
// No dependencies or output supplied: these invalid requests must fail at the
// scope gate, before dependency resolution, output creation or cloud access.
for (const [name, args, reason] of [
  ['typo cannot accidentally run the entire matrix', ['--component', 'footer'], /Unsupported runner option --component/],
  ['unknown component', ['--components', 'unknown'], /Unknown components/],
  ['empty states', ['--components', 'footer', '--states', ''], /empty selection/],
  ['impossible state and width', ['--components', 'header', '--states', 'mobile-root', '--widths', '1440'], /no applicable visual scenarios/],
  ['focused scope cannot claim full mode', ['--components', 'footer', '--mode', 'full'], /Focused selection requires visual mode/],
  ['performance cannot accept narrowed visual filters', ['--components', 'footer', '--mode', 'performance'], /Focused selection requires visual mode/],
  ['performance cannot accept even explicit full visual filters', ['--components', 'header,footer', '--mode', 'performance'], /Visual filters cannot be used in performance mode/],
  ['fresh-pages is an explicit boolean', ['--fresh-pages', 'yes'], /fresh-pages must be true or false/],
]) {
  test(`runner rejects ${name} before side effects`, () => {
    const result = spawnSync(process.execPath, [runner, ...args], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    assert.doesNotMatch(result.stderr, /modules-dir is required|gcloud|Pinned deployed revisions/);
  });
}
