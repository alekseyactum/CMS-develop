import { args, dependencies } from './lib/dependencies.mjs';
import { enforceReadOnly, sha256 } from './lib/safety.mjs';
import path from 'node:path';
import os from 'node:os';
import { mkdir, writeFile } from 'node:fs/promises';

const options = args();
const output = path.resolve(options.output ?? 'tools/layout-audit/artifacts/discovery');
await mkdir(output, { recursive: true });
const { playwright } = dependencies(options['modules-dir']);
const context = await playwright.chromium.launchPersistentContext(path.join(os.tmpdir(), 'actum-layout-audit-browser-profile'), { channel: 'chrome', headless: true, viewport: { width: 1440, height: 1080 }, deviceScaleFactor: 1, timezoneId: 'Europe/Kiev', locale: 'uk-UA', serviceWorkers: 'block' });
const blocked = [];
await enforceReadOnly(context, blocked);
try {
  const page = await context.newPage();
  const response = await page.goto('https://story-erp-865011807785.europe-central2.run.app/index.json');
  if (response?.status() !== 200) throw new Error(`Story index inaccessible (${response?.status()}); no bypass`);
  const body = await response.text();
  const index = JSON.parse(body);
  await writeFile(path.join(output, 'storybook-index.json'), body);
  console.log(JSON.stringify({ browser: context.browser()?.version(), indexSha256: sha256(body), entries: Object.values(index.entries).filter(e => /^site-vadym-(header|footer)--/.test(e.id)).map(e => ({ id: e.id, name: e.name, importPath: e.importPath })) }, null, 2));
  for (const [name, url, selector] of [
    ['reference-header', 'https://story-erp-865011807785.europe-central2.run.app/iframe.html?id=site-vadym-header--desktop-1440&viewMode=story', '.site-header'],
    ['reference-footer', 'https://story-erp-865011807785.europe-central2.run.app/iframe.html?id=site-vadym-footer--desktop-1440&viewMode=story', '.site-footer'],
    ['actual-home', 'https://site-front-release-2ubpwinuqq-lm.a.run.app/', '#site-content > header'],
  ]) {
    const r = await page.goto(url, { waitUntil: 'load', timeout: 45000 });
    console.log(JSON.stringify({navigation:name,status:r?.status(),origin:new URL(page.url()).origin,title:await page.title()}));
    try { await page.locator(selector).first().waitFor({state:'visible',timeout:15000}); } catch {
      await page.screenshot({path:path.join(output, `${name}-unavailable.png`)});
      console.log(JSON.stringify({name,body:(await page.locator('body').innerText()).slice(0,1200), roots:await page.locator('header, footer, #site-content').evaluateAll(els => els.map(el=>({tag:el.tagName,id:el.id,cls:el.className}))) }));
      continue;
    }
    await page.evaluate(() => document.fonts.ready);
    await page.locator(selector).first().screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled' });
    const dom = await page.locator(selector).first().evaluate(el => ({ text: el.innerText, html: el.outerHTML.slice(0,30000) }));
    await writeFile(path.join(output, `${name}.json`), JSON.stringify(dom, null, 2));
    console.log(JSON.stringify({ name, status: r.status(), text: dom.text.slice(0,1000) }));
    if (name === 'actual-home') {
      await page.locator('#site-content > footer').screenshot({ path: path.join(output, 'actual-footer.png'), animations: 'disabled' });
      await writeFile(path.join(output, 'actual-footer.json'), JSON.stringify(await page.locator('#site-content > footer').evaluate(el => ({ text: el.innerText, html: el.outerHTML.slice(0,40000) })), null, 2));
    }
  }
  await writeFile(path.join(output, 'blocked-requests.json'), JSON.stringify(blocked, null, 2));
} finally { await context.close(); }
