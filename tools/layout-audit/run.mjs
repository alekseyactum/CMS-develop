import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { args, dependencies } from './lib/dependencies.mjs';
import { sha256, enforceReadOnly, contentComparable } from './lib/safety.mjs';
import { ready, capture } from './lib/capture.mjs';
import { calibrateRgba, compareRgba } from './lib/metrics.mjs';
import { applyState, applicable, storyForState } from './lib/states.mjs';
import { verifyCloudPin } from './lib/provenance.mjs';
import { measurePerformance } from './lib/performance.mjs';
import { writeReport } from './lib/report.mjs';
import { browserTimezone } from './lib/runtime.mjs';
import { resolveSelection } from './lib/selection.mjs';
import { createVisualNavigator } from './lib/navigation.mjs';
import { createInvariantEvidenceCache, invariantOverflow } from './lib/invariants.mjs';
import { wholeSectionResults } from './lib/section-reuse-rules.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const options = args();
const allowedOptions = new Set(['browser','mode','browsers-dir','modules-dir','output','architecture','performance','components','states','widths','fresh-pages']);
for(const key of Object.keys(options))if(!allowedOptions.has(key))throw new Error(`Unsupported runner option --${key}`);
const browserName=options.browser ?? 'chromium';
if(!['chromium','firefox','webkit'].includes(browserName))throw new Error('Unsupported browser');
process.env.PLAYWRIGHT_BROWSERS_PATH=path.resolve(options['browsers-dir'] ?? path.join(directory,'artifacts','browsers'));
const config = JSON.parse(await readFile(path.join(directory, 'manifest.json')));
const selection = resolveSelection(config, { components: options.components, states: options.states, widths: options.widths });
const mode=options.mode ?? (selection.kind === 'focused' ? 'visual' : 'full');
if(!['full','visual','performance'].includes(mode))throw new Error('Mode must be full, visual or performance');
if(selection.kind === 'focused' && mode !== 'visual')throw new Error('Focused selection requires visual mode; performance is a separate full run.');
if(mode === 'performance' && ['components','states','widths'].some(key => options[key] !== undefined))throw new Error('Visual filters cannot be used in performance mode.');
if(options['fresh-pages'] !== undefined && !['true','false'].includes(options['fresh-pages']))throw new Error('--fresh-pages must be true or false');
const selectedSurfaces = config.surfaces.filter(surface => selection.components.includes(surface.id));
const provenance = JSON.parse(await readFile(path.join(directory, 'provenance.json')));
const output = path.resolve(options.output ?? path.join(directory, 'artifacts', new Date().toISOString().replace(/[:.]/g, '-')));
await mkdir(output, { recursive: true });
if((await readdir(output)).length)throw new Error('Output must be empty; previous audit evidence will not be overwritten');
const { playwright, sharp } = dependencies(options['modules-dir']);
const report = { startedAt: new Date().toISOString(), mode, selection, provenance, manifest: config, environment: { engine: browserName, platform: os.platform(), release: os.release(), cpus: os.cpus()[0]?.model, cores: os.cpus().length, totalMemory: os.totalmem(), node: process.version }, results: [], captures: [], blockedRequests: [], limitations: [...config.explicitCoverageGaps] };
report.harnessHashes={};
for(const folder of ['','lib'])for(const name of await readdir(path.join(directory,folder)))if(/\.(?:mjs|json)$/.test(name))report.harnessHashes[path.join(folder,name)]=sha256(await readFile(path.join(directory,folder,name)));
report.calibrationProfile='Five distinct settled captures of one unchanged reference state; zero-noise default. Independent fresh-render reproducibility is covered by selftest. No threshold widening.';
const save = async (name, value) => writeFile(path.join(output, name), JSON.stringify(value, null, 2));
const failReason = error => String(error.message).split('\n')[0].replace(/https?:\/\/[^\s?]+\?[^\s]*/g, '[query redacted]');
const unchecked = (id, reason) => report.results.push({ id, status: 'not_checked', reason });
const identity = (browser, version, width, state, signature, locale = 'uk') => ({ baselineSha: provenance.reference.commit, browser, browserVersion: version, platform: `${os.platform()}-${os.release()}`, viewport: { width, height: config.height }, deviceScaleFactor: config.deviceScaleFactor, locale, fixtureSha256: signature, state });
const rawImage = async (buffer, id) => { const {data, info} = await sharp(buffer).ensureAlpha().raw().toBuffer({resolveWithObject:true}); return { width:info.width,height:info.height,data,identity:id }; };

// A matched element is not the whole surface. Only these content-independent
// styles are compared when live CMS fixture != story. No global pixel ratio.
const comparableStyleProperties = ['fontSize','fontWeight','fontStyle','lineHeight','letterSpacing','textTransform','color','borderTopLeftRadius','borderTopRightRadius','borderBottomLeftRadius','borderBottomRightRadius'];
function compareMapped(reference, actual, id) {
  for (const key of ['homeLink','services','heading','phone']) {
    const expected = reference.elements[key], observed = actual.elements[key];
    if (!expected || !observed || expected.text!==observed.text) { unchecked(`${id}/${key}`, 'Comparable visible element with identical text is missing; content configuration is not a layout defect.'); continue; }
    const differences = comparableStyleProperties.filter(property => expected.styles[property] !== observed.styles[property]).map(property => ({property,expected:expected.styles[property],actual:observed.styles[property]}));
    // For footer heading, identical text and top-of-component placement allow
    // measuring the horizontal inset independently of the number of practices.
    if (key === 'heading' && expected.styles.textAlign===observed.styles.textAlign && ['left','start'].includes(expected.styles.textAlign) && Math.abs(expected.rect.x-observed.rect.x)>1) differences.push({property:'horizontalInset',expected:expected.rect.x,actual:observed.rect.x,unit:'CSS px'});
    report.results.push({id:`${id}/${key}/styles`,status:differences.length?'violation':'passed',differences,artifact:`${id}.json`,reason:'Mapped element styles only; glyph font identity and whole-surface conformity assessed separately.'});
  }
}

let consecutiveNetworkFailures=0;
async function navigate(page, url, selector) {
  await page.mouse.move(0,config.height-1);
  let response;
  try { response = await page.goto(url, {waitUntil:'load',timeout:45000}); consecutiveNetworkFailures=0; }
  catch(error) {
    consecutiveNetworkFailures++;
    if(consecutiveNetworkFailures>=3){const stopped=new Error('Three consecutive navigation/network failures. Remaining scenarios were not checked; infrastructure failure is not a layout defect.');stopped.code='INFRASTRUCTURE_UNAVAILABLE';throw stopped;}
    throw error;
  }
  if (!response || response.status() !== 200) throw new Error(`HTTP ${response?.status() ?? 'unavailable'}, not a component render`);
  await ready(page,selector,{timeoutMs:20000});
}

const visualNavigator = createVisualNavigator({ load: navigate, ready, freshPages: options['fresh-pages'] === 'true' });
const invariantCache = createInvariantEvidenceCache();
report.navigation = visualNavigator.stats;
report.invariantReuse = invariantCache.stats;
// Declare the narrowed matrix before any cloud/browser access; a failed case
// cannot retroactively change the selection or become an excluded scenario.
await save('scenario-plan.json', {
  mode, selection,
  visual: mode === 'performance' ? [] : selection.widths.flatMap(width => selectedSurfaces.flatMap(surface =>
    selection.states[surface.id].filter(state => applicable(surface,state,width)).map(state => ({
      id: `${browserName}-uk-${surface.id}-${width}-${state}`, surface: surface.id, width, state,
      story: storyForState(surface,state,width),
    })))),
  invariants: mode === 'performance' ? [] : selection.locales.flatMap(locale => selection.invariantWidths.map(width => ({locale,width,components:selection.components}))),
});

async function take(page, surface, side, state, width) {
  const root = side==='reference'?surface.referenceSelector:surface.targetSelector;
  const stateResult = await applyState(page,surface,state,side,width);
  if (surface.id==='footer') await page.locator(root).scrollIntoViewIfNeeded();
  await ready(page,stateResult.selector,{timeoutMs:10000});
  const effectiveRoot=stateResult.selector;
  const evidence = await capture(page,effectiveRoot,effectiveRoot===root?(side==='reference'?surface.referenceElements:surface.targetElements):{});
  const png = stateResult.viewportScreenshot ? await page.screenshot({animations:'disabled',caret:'hide'}) : await page.locator(effectiveRoot).first().screenshot({animations:'disabled',caret:'hide'});
  return {evidence,png,selector:effectiveRoot,viewportScreenshot:Boolean(stateResult.viewportScreenshot)};
}

let context, launchedEngine;
try {
  report.results.push({id:'reference-provenance-before',...verifyCloudPin(provenance.reference)});
  report.results.push({id:'target-provenance-before',...verifyCloudPin(provenance.target)});
  if (report.results.some(r=>r.status!=='passed')) throw new Error('Pinned deployed revisions cannot be confirmed. Capture stopped, not silently rebaselined.');
  const timezoneId=browserTimezone(config.timezoneId);
  report.environment.engine=browserName;
  report.environment.requestedTimezone=config.timezoneId;
  report.environment.contextTimezone=timezoneId;
  const browserOptions={viewport:{width:1440,height:config.height},deviceScaleFactor:1,timezoneId,locale:'uk-UA',serviceWorkers:'block'};
  const authContext=await playwright.chromium.launchPersistentContext(path.join(os.tmpdir(),'actum-layout-audit-browser-profile'),{channel:'chrome',headless:true,...browserOptions});
  if(browserName==='chromium')context=authContext;
  else {
    const ephemeralAuth=await authContext.storageState(); // memory only, dedicated user-approved test login
    await authContext.close();
    launchedEngine=await playwright[browserName].launch({headless:true});
    context=await launchedEngine.newContext({...browserOptions,storageState:ephemeralAuth});
  }
  context.setDefaultTimeout(8000);
  await enforceReadOnly(context,report.blockedRequests);
  report.environment.browser = context.browser().version();
  const referencePage = await context.newPage();
  const actualPage = await context.newPage();
  const indexResponse = await referencePage.goto(`${provenance.reference.url}/index.json`);
  if (indexResponse?.status()!==200) throw new Error('Storybook authentication unavailable; run login helper, no bypass');
  const indexBody = await indexResponse.text();
  const index = JSON.parse(indexBody);
  const expectedIndexHash = 'a9c9dde891bdbbc5c5fd5a3045cd1b648e3f55d75db481f03b6ffca1b6f16ba9';
  if (sha256(indexBody)!==expectedIndexHash) throw new Error('Published Storybook index changed. Baseline pin requires review.');
  await writeFile(path.join(output,'storybook-index.json'),indexBody);
  const usedStories = new Set();
  if(mode!=='performance') {
  for (const width of selection.widths) {
    await referencePage.setViewportSize({width,height:config.height});
    await actualPage.setViewportSize({width,height:config.height});
    for (const surface of selectedSurfaces) {
      for (const state of selection.states[surface.id].filter(state=>applicable(surface,state,width))) {
        const story=storyForState(surface,state,width);
        const id = `${browserName}-uk-${surface.id}-${width}-${state}`;
        if (!story) {unchecked(id,'No approved story at this width; target invariants tested separately.');continue;}
        if (!index.entries[story]) {unchecked(id,'Pinned Storybook index does not contain mapped story.');continue;}
        usedStories.add(story);
        const url = `${provenance.reference.url}/iframe.html?id=${story}&viewMode=story`;
        try {
          const referenceReadySelector=state.startsWith('sticky')?'.site-header-compact':surface.referenceSelector;
          const referenceNavigation = await visualNavigator.prepare(referencePage,url,referenceReadySelector,{surface:surface.id,purpose:'visual',state});
          const reference = await take(referencePage,surface,'reference',state,width);
          visualNavigator.markState(referencePage,state);
          const captureIdentity = identity(browserName,report.environment.browser,width,state,reference.evidence.contentSignature);
          const baselinePath = path.join(directory,'baselines',provenance.reference.commit,`${browserName}-${report.environment.browser}`,id);
          let saved;
          try {saved=JSON.parse(await readFile(path.join(baselinePath,'calibration.json')));} catch(error) { if(error.code!=='ENOENT')throw error; }
          let calibration, expectedImage;
          if(saved) {
            calibration=saved;
            expectedImage=await rawImage(await readFile(path.join(baselinePath,'expected.png')),calibration.identity);
            const changed=compareRgba(calibration,expectedImage,await rawImage(reference.png,captureIdentity));
            if(changed.status!=='passed') {unchecked(id,'Reference drift or capture environment mismatch. Existing baseline was NOT updated.');continue;}
          } else {
            const samples=[await rawImage(reference.png,captureIdentity)];
            for(let repeat=1;repeat<config.calibrationRepeats;repeat++) {
              // Repeat the unchanged, settled reference state on distinct frames.
              // No replayed toggle and no reference update after target failure.
              await ready(referencePage,reference.selector);
              const repeatedEvidence=await capture(referencePage,reference.selector,{});
              const repeatedPng=reference.viewportScreenshot?await referencePage.screenshot({animations:'disabled',caret:'hide'}):await referencePage.locator(reference.selector).first().screenshot({animations:'disabled',caret:'hide'});
              samples.push(await rawImage(repeatedPng,identity(browserName,report.environment.browser,width,state,repeatedEvidence.contentSignature)));
            }
            calibration=calibrateRgba(samples,config.calibrationPolicy);
            expectedImage=samples[0];
            if(calibration.status==='passed') {
              await mkdir(baselinePath,{recursive:true});
              await writeFile(path.join(baselinePath,'expected.png'),reference.png,{flag:'wx'});
              await writeFile(path.join(baselinePath,'calibration.json'),JSON.stringify(calibration,null,2),{flag:'wx'});
            }
          }
          report.results.push({id:`${id}/calibration`,status:calibration.status,reason:calibration.reason ?? '5 unchanged baseline renders, locked zero-noise tolerance',artifact:`${id}-expected.png`});
          await writeFile(path.join(output,`${id}-expected.png`),reference.png);
          const actualNavigation = await visualNavigator.prepare(actualPage,provenance.target.url+'/',surface.targetSelector,{surface:surface.id,purpose:'visual',state});
          const actual=await take(actualPage,surface,'target',state,width);
          visualNavigator.markState(actualPage,state);
          await writeFile(path.join(output,`${id}-actual.png`),actual.png);
          await save(`${id}.json`,{reference:reference.evidence,actual:actual.evidence,identity:captureIdentity,viewportScreenshot:reference.viewportScreenshot,navigation:{reference:referenceNavigation,actual:actualNavigation}});
          invariantCache.remember({locale:'uk',width,surface:surface.id,state,id,evidence:actual.evidence,viewportScreenshot:actual.viewportScreenshot});
          report.captures.push({id,story,reference:`${id}-expected.png`,actual:`${id}-actual.png`,evidence:`${id}.json`});
          const assetsReady=reference.evidence.root.fontsLoaded&&actual.evidence.root.fontsLoaded&&!reference.evidence.brokenImages.length&&!actual.evidence.brokenImages.length&&!reference.evidence.pendingImages.length&&!actual.evidence.pendingImages.length;
          // Dynamic media cannot be equated just because text matches. Header has
          // fixed brand assets only; footer media is CMS-configured and needs host fixtures.
          const fixtureReady=surface.id==='header'&&assetsReady&&contentComparable(reference.evidence,actual.evidence);
          if(fixtureReady && calibration.status==='passed' && !reference.viewportScreenshot) {
            const compared=compareRgba(calibration,expectedImage,await rawImage(actual.png,captureIdentity));
            if(compared.diff)await sharp(Buffer.from(compared.diff),{raw:{width:expectedImage.width,height:expectedImage.height,channels:4}}).png().toFile(path.join(output,`${id}-diff.png`));
            const {diff,...summary}=compared;
            report.results.push({id:`${id}/pixels`,...summary,artifact:`${id}-diff.png`});
          } else unchecked(`${id}/pixels`,reference.viewportScreenshot?'Menu viewport includes different page background/content; compare a controlled matched host before pixel acceptance.':'Live text/media fixture differs or resource readiness/calibration is incomplete. No pixel failure inferred.');
          if(state==='default')compareMapped(reference.evidence,actual.evidence,id);
          if(actual.evidence.brokenImages.length) report.results.push({id:`${id}/images`,status:'warning',reason:'Broken visible images observed; check whether blocked resource or real asset failure.',images:actual.evidence.brokenImages});
          console.log(`Captured ${id} (${calibration.status})`);
        } catch(error) {visualNavigator.invalidate(referencePage);visualNavigator.invalidate(actualPage);unchecked(id,failReason(error));console.log(`Incomplete ${id}: ${failReason(error)}`);if(error.code==='INFRASTRUCTURE_UNAVAILABLE')throw error;}
        await save('progress.json',{captures:report.captures.length,results:report.results});
      }
    }
  }
  for(const entry of Object.values(index.entries).filter(e=>e.type==='story'&&selection.components.some(component=>e.id.startsWith(`site-vadym-${component}--`))))if(!usedStories.has(entry.id))unchecked(`story-coverage/${entry.id}`,'Published variant not captured in this selection; not a passed comparison.');
  // Other languages and breakpoint edges: observable invariants, never invented
  // translated or interpolated pixel expectations.
  const unavailableLocales=new Map();
  for(const locale of selection.locales)for(const width of selection.invariantWidths) {
    const id=`invariants-${locale}-${width}`;
    if(unavailableLocales.has(locale)){unchecked(id,unavailableLocales.get(locale));continue;}
    try {
      const {measures,sources} = invariantCache.read({locale,width,surfaces:selection.components});
      const missingSurfaces = selectedSurfaces.filter(surface=>!measures[surface.id]);
      if(missingSurfaces.length) {
        // Responsive first-load coverage remains fresh for every unmatched width.
        // Never replace it with resize-only testing or warm performance samples.
        visualNavigator.invalidate(actualPage);
        await actualPage.setViewportSize({width,height:config.height});
        await navigate(actualPage,provenance.target.url+(locale==='uk'?'/':`/${locale}`),missingSurfaces[0].targetSelector);
      }
      for(const surface of missingSurfaces) {
        if(surface.id==='footer')await actualPage.locator(surface.targetSelector).scrollIntoViewIfNeeded();
        await ready(actualPage,surface.targetSelector);
        measures[surface.id]=await capture(actualPage,surface.targetSelector,{});
      }
      await save(`${id}.json`,measures);
      const overflow=invariantOverflow(measures,width);
      report.results.push({id,status:overflow.length?'warning':'passed',reason:overflow.length?'Overflow candidate; intended scrollers need specific rule.':'Selected component root widths/internal overflow only; absolute bounds, clipping and full visual conformity not established.',artifact:`${id}.json`,overflow,reusedCaptureIds:sources});
    }catch(error){
      const reason=failReason(error);unchecked(id,reason);
      if(reason.startsWith('HTTP 404'))unavailableLocales.set(locale,'Locale route returned HTTP 404 in this run; remaining widths not attempted because no component page was available.');
      if(error.code==='INFRASTRUCTURE_UNAVAILABLE')throw error;
    }
    await save('progress.json',{captures:report.captures.length,results:report.results});
  }
  } else unchecked('visual-scenarios','Performance-only run; no visual acceptance inferred.');
  if(mode!=='visual'&&options.performance!=='skip')report.results.push(...await measurePerformance(context,provenance.target.url+'/',config,value=>save('performance.json',value)));
  else unchecked('performance','Explicitly deferred in this run; not a performance pass.');
  for(const browser of config.browsers.filter(name=>name!==browserName))unchecked(`browser/${browser}`,'Separate browser run required; aggregate only matching manifest/revisions.');
  unchecked('preview','No authorized read-only preview fixture supplied. Public-page pass cannot replace preview.');
  unchecked('rendered-glyph-font-identity','Font availability measured; per-glyph platform font identity is not yet independently verified.');
  unchecked('isolated-production-component','Same-data component host not yet connected. Live content is not rewritten to match Storybook.');
  report.results.push({id:'reference-provenance-after',...verifyCloudPin(provenance.reference)});
  report.results.push({id:'target-provenance-after',...verifyCloudPin(provenance.target)});
} catch(error) {unchecked('run-prerequisites',failReason(error));}
finally {
  if(context)await context.close();
  if(launchedEngine)await launchedEngine.close();
  try {
    const architecture=JSON.parse(await readFile(options.architecture ?? 'outputs/layout-audit-2026-12-05/architecture.json'));
    if(architecture.revision!==provenance.target.commit || architecture.scopeMode==='section-reuse-only')throw new Error('Expected a full report at the target revision');
    report.architecture=architecture;
    report.results.push(...(architecture.findings ?? []).filter(r=>r.rule!=='whole_section_reuse').map((r,i)=>({...r,id:`architecture/${r.rule}/${i}`,reason:r.consequence ?? r.message ?? r.reason})));
    report.results.push({id:'architecture/summary',status:architecture.status,artifact:'architecture.json'});
    await save('architecture.json',architecture);
  }catch{unchecked('architecture','No matching full source-audit report loaded');}
  report.results.push(...wholeSectionResults(report.architecture?.findings));
  report.finishedAt=new Date().toISOString();
  await writeReport(output,report);
  console.log(JSON.stringify({output,summary:report.summary,captures:report.captures.length}));
}
