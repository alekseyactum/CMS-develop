// One-time user login. No passwords, tokens, cookies or storage state are exported.
import { args, dependencies } from './lib/dependencies.mjs';
import path from 'node:path';
import os from 'node:os';
import { mkdir } from 'node:fs/promises';

const options = args();
const profile = path.join(os.tmpdir(), 'actum-layout-audit-browser-profile');
await mkdir(profile, { recursive: true });
const { playwright } = dependencies(options['modules-dir']);
const context = await playwright.chromium.launchPersistentContext(profile, {
  channel: 'chrome', headless: false, viewport: null,
});
const first = context.pages()[0] ?? await context.newPage();
await first.goto('https://story-erp-865011807785.europe-central2.run.app/');
const site = await context.newPage();
await site.goto('https://site-front-release-2ubpwinuqq-lm.a.run.app/');
console.log(JSON.stringify({siteOrigin:new URL(site.url()).origin, siteTitle:await site.title()}));
console.log('Interactive browser ready. Sign in normally on both tabs, then close this test browser. Profile stays outside git.');
process.stdin.once('data', () => context.close());
await new Promise(resolve => context.on('close', resolve));
