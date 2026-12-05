import { randomUUID } from 'node:crypto';
import { summarizeSamples, evaluateTiming, evaluateLongTasks, gzipBytes } from './metrics.mjs';
import { installPerformanceObservers, readPerformance, ready } from './capture.mjs';

const menuNames = /^(Послуги|Услуги|Services)$/i;
const mobileNames = /Відкрити (меню|навігацію)|Открыть навигацию|Open navigation/i;
const nativeNetwork = { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
const profiles = {
  native: { cpuRate: 1, network: nativeNetwork },
  'cpu4x-network1.6Mbps-rtt150ms': { cpuRate: 4, network: { offline: false, latency: 150, downloadThroughput: 200000, uploadThroughput: 93750 } },
};
const failure = (error, context = {}) => ({ ...context, code: error.code ?? 'measurement-error',
  reason: String(error.message).split('\n')[0], ...(error.diagnostics ? { diagnostics: error.diagnostics } : {}) });

/**
 * Arm before input. The event origin includes input queuing; handler start does
 * not replace it. Two rAF observations bracket an expected-state rendering
 * opportunity: a conservative upper bound, NOT a compositor timestamp/field INP.
 * No frame, queue or automation allowance is subtracted. Memory cycles verify
 * the same open/close state without depending on the validity of input clocks.
 */
export async function measureMenuInteraction(page, width, { timeoutMs = 5000, measureTiming = true } = {}) {
  const trigger = page.locator('#site-content > header').getByRole('button', { name: width < 744 ? mobileNames : menuNames }).first();
  await trigger.waitFor({ state: 'visible', timeout: timeoutMs });
  const handle = await trigger.elementHandle(), key = randomUUID();
  let observation;
  try {
    await handle.focus();
    await handle.evaluate((element, { key, timeoutMs, measureTiming }) => {
      const states = globalThis.__actumLayoutAuditInteractions ??= Object.create(null);
      const diagnostics = { armedAtMs: performance.now(), timeOriginMs: performance.timeOrigin,
        clock: 'DOM event.timeStamp relative to performance.timeOrigin; no normalization', measureTiming,
        documentVisibility: document.visibilityState, animationFrames: 0 };
      const state = states[key] = { diagnostics, result: null };
      let frameId, timeoutId;
      const panelState = () => {
        const controlled = element.getAttribute('aria-controls'), panel = controlled && document.getElementById(controlled);
        const bounds = panel?.getBoundingClientRect(), style = panel && getComputedStyle(panel);
        return { expanded: element.getAttribute('aria-expanded'), controlled: Boolean(controlled), panelFound: Boolean(panel),
          connected: element.isConnected, width: bounds?.width ?? null, height: bounds?.height ?? null,
          display: style?.display ?? null, visibility: style?.visibility ?? null, opacity: style?.opacity ?? null };
      };
      const visible = value => value.connected && value.expanded === 'true' && value.width > 0 && value.height > 0
        && value.display !== 'none' && value.visibility === 'visible' && Number(value.opacity) === 1;
      const cleanup = () => { window.removeEventListener('keydown', onKey, true); cancelAnimationFrame(frameId); clearTimeout(timeoutId); };
      const finish = (code, reason) => {
        cleanup();
        state.result = { status: code ? 'not_checked' : 'observed', ...(code ? { code, reason } : {}), ...diagnostics };
      };
      const frame = timestamp => {
        diagnostics.animationFrames++;
        diagnostics.lastFrameTimestampMs = timestamp;
        diagnostics.lastPanelState = panelState();
        if (visible(diagnostics.lastPanelState)) {
          diagnostics.expectedStateObservedAtMs ??= performance.now();
          frameId = requestAnimationFrame(nextTimestamp => {
            diagnostics.animationFrames++;
            diagnostics.lastPanelState = panelState();
            if (!visible(diagnostics.lastPanelState)) { frameId = requestAnimationFrame(frame); return; }
            diagnostics.renderingOpportunityEndMs = performance.now();
            diagnostics.nextFrameTimestampMs = nextTimestamp;
            diagnostics.elapsedMs = measureTiming ? diagnostics.renderingOpportunityEndMs - diagnostics.eventTimeStampMs : null;
            diagnostics.method = 'event origin to next rAF after expected visible state; conservative rendering-opportunity upper bound';
            finish();
          });
        } else frameId = requestAnimationFrame(frame);
      };
      const onKey = event => {
        if (event.key !== 'Enter' || event.target !== element) return;
        window.removeEventListener('keydown', onKey, true);
        Object.assign(diagnostics, { eventTimeStampMs: event.timeStamp, handlerStartMs: performance.now(), eventTrusted: event.isTrusted, eventType: event.type });
        diagnostics.inputDispatchDelayMs = diagnostics.handlerStartMs - diagnostics.eventTimeStampMs;
        if (measureTiming && (!event.isTrusted || !Number.isFinite(event.timeStamp) || event.timeStamp < diagnostics.armedAtMs || event.timeStamp > diagnostics.handlerStartMs)) {
          finish('input-clock-incomparable', 'Input timestamp is outside the armed document clock interval; raw clocks preserved, sample not adjusted.');
          return;
        }
        frameId = requestAnimationFrame(frame);
      };
      state.cleanup = cleanup;
      diagnostics.initialPanelState = panelState();
      if (diagnostics.initialPanelState.expanded === 'true') { finish('menu-already-open', 'Expected a closed menu before input.'); return; }
      if (document.visibilityState !== 'visible') { finish('document-hidden', 'A foreground rendering opportunity cannot be established in a hidden document.'); return; }
      window.addEventListener('keydown', onKey, true);
      timeoutId = setTimeout(() => {
        diagnostics.lastPanelState = panelState();
        finish(diagnostics.eventTimeStampMs === undefined ? 'input-not-observed' : 'expected-paint-not-observed',
          diagnostics.eventTimeStampMs === undefined ? 'Expected Enter input was not observed.' : 'Expected menu rendering opportunity was not observed before timeout.');
      }, timeoutMs);
    }, { key, timeoutMs, measureTiming });
    await page.keyboard.press('Enter');
    await page.waitForFunction(key => Boolean(globalThis.__actumLayoutAuditInteractions?.[key]?.result), key, { timeout: timeoutMs + 1000, polling: 'raf' });
    observation = await page.evaluate(key => globalThis.__actumLayoutAuditInteractions[key].result, key);
    if (observation.status !== 'observed') throw Object.assign(new Error(observation.reason), { code: observation.code, diagnostics: observation });
    await page.keyboard.press('Escape');
    // aria-expanded may change before a closing animation and its cleanup end.
    await page.waitForFunction(element => {
      if (!element.isConnected || element.getAttribute('aria-expanded') === 'true') return false;
      const panel = document.getElementById(element.getAttribute('aria-controls'));
      if (!panel) return true;
      const bounds = panel.getBoundingClientRect(), style = getComputedStyle(panel);
      return bounds.width === 0 || bounds.height === 0 || style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0;
    }, handle, { timeout: timeoutMs, polling: 'raf' });
    return { ...observation, closeObserved: true };
  } catch (error) {
    error.diagnostics ??= observation ?? await page.evaluate(key => globalThis.__actumLayoutAuditInteractions?.[key]?.diagnostics, key).catch(() => null);
    throw error;
  } finally {
    await page.evaluate(key => {
      const states = globalThis.__actumLayoutAuditInteractions;
      states?.[key]?.cleanup();
      if (states) { delete states[key]; if (!Object.keys(states).length) delete globalThis.__actumLayoutAuditInteractions; }
    }, key).catch(() => {});
    await handle.dispose();
  }
}

async function cdpSession(context, page) {
  try { const session = await context.newCDPSession(page); await session.send('Performance.enable'); return { session }; }
  catch (error) { return { session: null, reason: String(error.message).split('\n')[0] }; }
}
async function applyProfile(session, profile) {
  const settings = profiles[profile];
  if (!settings) throw new Error(`Unknown performance profile: ${profile}`);
  if (!session && profile !== 'native') throw new Error('CPU/network throttling unsupported in this browser adapter');
  if (session) {
    await session.send('Emulation.setCPUThrottlingRate', { rate: settings.cpuRate });
    await session.send('Network.enable');
    await session.send('Network.emulateNetworkConditions', settings.network);
  }
}

export async function measurePerformance(context, url, config, outputResource) {
  const results = [];
  const evidence = { profile: { hardware: 'recorded in parent report', viewport: { width: 1440, height: config.height }, production: true, settings: profiles },
    loads: [], resources: [], interactions: [], memory: [], errors: [],
    memoryPhase: { status: 'not_checked', profile: 'native', plannedCycles: config.performance.cycles,
      plannedWarmupCycles: config.performance.warmupCycles, completedCycles: 0, completedWarmupCycles: 0, checkpoints: config.performance.checkpoints,
      timingIndependent: true, scope: 'Forced-GC JS heap and DOM counters only; no retainer paths, accepted baseline, process-memory or absolute-budget verdict.' } };
  const resourceJobs = [], seen = new Set();
  const newPage = async () => {
    const page = await context.newPage();
    page.on('response', response => {
      const type = response.request().resourceType();
      if (!['script', 'stylesheet'].includes(type) || response.status() !== 200 || seen.has(response.url())) return;
      seen.add(response.url());
      resourceJobs.push((async () => {
        try {
          const body = await response.body();
          evidence.resources.push({ path: new URL(response.url()).pathname, type, decodedBytes: body.length, gzipBytes: gzipBytes(body), scope: 'whole-page; attribution to header/footer not proven' });
        } catch { evidence.resources.push({ type, status: 'not_checked', reason: 'Response body unavailable' }); }
      })());
    });
    await page.setViewportSize({ width: 1440, height: config.height });
    await installPerformanceObservers(page);
    return page;
  };
  // Close failed loads before waiting for response bodies; a stalled response
  // must not keep the whole audit alive. Successful loads already settled above.
  const closePage = async page => { await page?.close().catch(() => {}); await Promise.allSettled(resourceJobs); };
  const load = async page => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForLoadState('load', { timeout: 30000 });
    await ready(page, '#site-content', { timeoutMs: 30000 });
  };
  const interactionOptions = { timeoutMs: config.performance.interactionTimeoutMs ?? 5000 };
  // Preserve partial results; failure in one profile/mode cannot cancel memory.
  for (const profile of config.performance.profiles) {
    let page;
    try {
      page = await newPage();
      const { session } = await cdpSession(context, page);
      await applyProfile(session, profile);
      for (const mode of config.performance.modes) {
        const id = `menu-keyboard-${profile}-${mode}`;
        if (mode === 'warm') { results.push({ id, status: 'not_checked', reason: 'Safety request interception disables browser HTTP cache; warm-cache acceptance is unavailable, not simulated.' }); continue; }
        const series = { profile, mode, batches: [], observations: [], status: 'not_checked' };
        evidence.interactions.push(series);
        let stage = 'load', batch = 0, run = 0;
        try {
          if (mode !== 'cold') throw new Error(`Unknown cache mode: ${mode}`);
          for (batch = 0; batch < 2; batch++) {
            const samples = [];
            series.batches.push(samples);
            const count = batch === 0 ? config.performance.runs : (config.performance.confirmationRuns ?? config.performance.runs);
            for (run = 0; run < count; run++) {
              stage = 'load';
              if (session) { await session.send('Network.setCacheDisabled', { cacheDisabled: true }); await session.send('Network.clearBrowserCache'); }
              await load(page);
              stage = 'interaction';
              try {
                const observation = await measureMenuInteraction(page, 1440, interactionOptions);
                samples.push(observation.elapsedMs);
                series.observations.push({ batch, run, ...observation });
              } finally {
                const measured = await readPerformance(page).catch(error => ({ reason: failure(error).reason, supported: {} }));
                evidence.loads.push({ profile, mode, batch, run, ...measured });
              }
            }
            if (summarizeSamples(samples)?.median <= 200) break;
          }
          const stable = values => values.every(value => value > 200) || values.every(value => value <= 200);
          const evaluated = evaluateTiming({ samples: series.batches[0], confirmationSamples: series.batches[1], profileMatched: true,
            paintObserved: true, stable: stable(series.batches[0]), confirmationStable: series.batches[1] && stable(series.batches[1]) });
          // A small upper bound can establish a budget pass. An upper-bound
          // exceedance alone cannot prove the actual compositor paint was late.
          if (evaluated.status === 'violation') {
            evaluated.status = 'not_checked';
            evaluated.reason = 'Repeated rendering-opportunity upper bound exceeds 200 ms; exact paint or an independent latency lower bound is required to prove a violation.';
          }
          series.status = 'collected';
          results.push({ id, ...evaluated, method: 'event-origin to expected-state rendering-opportunity upper bound; not compositor presentation time' });
        } catch (error) {
          const details = failure(error, { phase: 'timing', profile, mode, batch, run, stage });
          series.error = details;
          evidence.errors.push(details);
          results.push({ id, status: 'not_checked', ...details, completedSamples: series.batches.flat().length });
        }
      }
    } catch (error) {
      const details = failure(error, { phase: 'timing', profile, stage: 'profile-setup' });
      evidence.errors.push(details);
      for (const mode of config.performance.modes) results.push({ id: `menu-keyboard-${profile}-${mode}`, status: 'not_checked', ...details });
    } finally { await closePage(page); }
  }

  let memoryPage, memoryStage = 'setup';
  try {
    memoryPage = await newPage();
    const { session, reason } = await cdpSession(context, memoryPage);
    if (!session) throw Object.assign(new Error(`Memory counters unavailable: ${reason}`), { code: 'memory-cdp-unavailable' });
    await applyProfile(session, 'native');
    memoryStage = 'load';
    await load(memoryPage);
    memoryStage = 'warmup';
    for (let cycle = 0; cycle < config.performance.warmupCycles; cycle++) {
      await measureMenuInteraction(memoryPage, 1440, { ...interactionOptions, measureTiming: false });
      evidence.memoryPhase.completedWarmupCycles++;
    }
    memoryStage = 'cycles';
    for (let cycle = 0; cycle <= config.performance.cycles; cycle++) {
      if (cycle > 0) {
        await measureMenuInteraction(memoryPage, 1440, { ...interactionOptions, measureTiming: false });
        evidence.memoryPhase.completedCycles = cycle;
      }
      if (config.performance.checkpoints.includes(cycle)) {
        await session.send('HeapProfiler.collectGarbage');
        const { metrics } = await session.send('Performance.getMetrics');
        const dom = await session.send('Memory.getDOMCounters');
        evidence.memory.push({ cycle, forcedGc: true, jsHeapUsedBytes: metrics.find(metric => metric.name === 'JSHeapUsedSize')?.value ?? null, ...dom });
      }
    }
    evidence.memoryPhase.status = 'collected';
  } catch (error) {
    const details = failure(error, { phase: 'memory', stage: memoryStage, completedCycles: evidence.memoryPhase.completedCycles });
    evidence.memoryPhase.error = details;
    evidence.errors.push(details);
  } finally { await closePage(memoryPage); }

  for (const profile of config.performance.profiles) for (const mode of config.performance.modes) {
    const runs = evidence.loads.filter(item => item.profile === profile && item.mode === mode && item.batch === 0);
    for (const [metric, limit] of [['lcpMs', 2500], ['cls', 0.1]]) {
      const values = runs.map(item => item[metric]);
      const stats = values.length >= 5 && values.every(Number.isFinite) ? summarizeSamples(values) : null;
      results.push({ id: `page-${metric}-${profile}-${mode}`, status: !stats ? 'not_checked' : stats.median <= limit ? 'passed' : 'not_checked', reason: !stats ? 'Insufficient supported samples' : stats.median > limit ? 'Page threshold exceeded; needs separate repeated load confirmation, not attributed to header/footer' : 'Whole-page laboratory measurement, not real-user CWV', limit, stats });
    }
  }
  const longTasks = evidence.loads.flatMap(item => (item.longTasks ?? []).map(task => task.duration));
  results.push({ id: 'page-long-tasks', ...evaluateLongTasks(evidence.loads.length && evidence.loads.every(item => item.supported?.longtask) ? longTasks : undefined) });
  results.push({ id: 'component-weight', status: 'not_checked', reason: 'Network gzip totals measured; production bundle dependency attribution is required before per-component budgets can pass.' });
  results.push({ id: 'memory', status: 'not_checked', collectionStatus: evidence.memoryPhase.status,
    completedCycles: evidence.memoryPhase.completedCycles, collectedCheckpoints: evidence.memory.map(point => point.cycle),
    reason: evidence.memoryPhase.status === 'collected'
      ? `${evidence.memoryPhase.completedCycles} closed-menu cycles and ${evidence.memory.length} checkpoints collected. No accepted heap baseline/absolute budget or retainer paths; counters do not prove leaks or their absence.`
      : `Memory collection incomplete (${evidence.memoryPhase.completedCycles} cycles, ${evidence.memory.length} checkpoints): ${evidence.memoryPhase.error?.reason ?? 'No data'}. No memory budget or leak verdict.` });
  await outputResource(evidence);
  return results;
}
