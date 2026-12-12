/** Merge completed browser runs without turning cross-engine gaps into false passes. */
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { args } from './lib/dependencies.mjs';
import { aggregateResults } from './lib/metrics.mjs';
import { reportSelection, selectionCoverageGaps, selectionMarkdown } from './lib/report.mjs';
import { wholeSectionResults } from './lib/section-reuse-rules.mjs';

const engines = ['chromium', 'firefox', 'webkit'];
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const same = (left, right) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
const normalize = value => value.replaceAll('\\', '/');
const requiredHashes = ['run.mjs', 'manifest.json', 'provenance.json', 'lib/capture.mjs', 'lib/metrics.mjs', 'lib/states.mjs', 'lib/performance.mjs', 'lib/safety.mjs', 'lib/report.mjs', 'lib/provenance.mjs', 'lib/dependencies.mjs'];

export function selectedHarnessHashes(hashes) {
  const selected = {};
  for (const [raw, hash] of Object.entries(hashes ?? {})) {
    const key = normalize(raw);
    if (!['run.mjs', 'manifest.json', 'provenance.json', 'architecture.mjs', 'package.json'].includes(key) && !/^lib\/[^/]+\.(?:mjs|json)$/.test(key)) continue;
    if (selected[key] !== undefined || !/^[a-f0-9]{64}$/i.test(hash)) throw new Error(`Invalid/duplicate harness hash: ${key}`);
    selected[key] = hash;
  }
  for (const key of requiredHashes) if (!selected[key]) throw new Error(`Missing required harness hash: ${key}`);
  return canonical(selected);
}

function runEngine(report) {
  const declared = report.environment?.engine ?? report.environment?.browserName;
  const inferred = new Set([...(report.captures ?? []), ...(report.results ?? [])].map(item => /^(chromium|firefox|webkit)-/.exec(item.id ?? '')?.[1]).filter(Boolean));
  if (declared) inferred.add(declared);
  if (inferred.size !== 1 || !engines.includes([...inferred][0])) throw new Error('Run must identify exactly one browser engine from actual capture/check IDs.');
  return [...inferred][0];
}

function pinsPassed(report) {
  return ['reference', 'target'].every(side => ['before', 'after'].every(moment => {
    const entries = report.results.filter(item => item.id === `${side}-provenance-${moment}`);
    const entry = entries[0];
    const revision = report.provenance[side].cloudRevision;
    return typeof revision === 'string' && revision.length > 0 && entries.length === 1 && entry?.status === 'passed' && entry.expected === revision && entry.traffic?.length === 1
      && entry.traffic[0].revisionName === revision && entry.traffic[0].percent === 100;
  }));
}

const completedRun = report => Number.isFinite(Date.parse(report.startedAt)) && Number.isFinite(Date.parse(report.finishedAt))
  && Date.parse(report.finishedAt) >= Date.parse(report.startedAt);
const performanceResult = item => /^(?:menu-(?:click|keyboard)|page-(?:lcpMs|cls|long-tasks))/.test(item.id ?? '');
const measurementScope = 'Shared Chromium-only production laboratory measurement. This is NOT Firefox/WebKit performance acceptance. Individual errors and unmeasured areas remain mandatory.';

function compatibleRun(first, hashes, report, { compareSelection = true } = {}) {
  if (!same(first.manifest, report.manifest)) throw new Error('Manifest mismatch: runs cannot be merged.');
  if (!same(first.provenance, report.provenance)) throw new Error('Provenance mismatch: commits/revisions/artifacts cannot be merged.');
  if (!same(hashes, selectedHarnessHashes(report.harnessHashes))) throw new Error('Executed harness hash/key-set mismatch: rerun the changed engine; do not merge different algorithms.');
  if (!same(first.calibrationProfile, report.calibrationProfile)) throw new Error('Calibration profile mismatch.');
  if (compareSelection && !same(reportSelection(first), reportSelection(report))) throw new Error('Selection scope mismatch: merge identical explicit scopes, or legacy reports only with other legacy reports.');
  if (!Array.isArray(report.results) || !Array.isArray(report.captures)) throw new Error('Run results/captures are missing.');
}

function assessPerformance(evidence, manifest) {
  const nonnegative = value => Number.isFinite(value) && value >= 0;
  const text = value => typeof value === 'string' && value.trim().length > 0;
  const index = value => Number.isInteger(value) && value >= 0;
  const known = (value, values) => text(value) && (!Array.isArray(values) || values.includes(value));
  const profileMode = value => value && known(value.profile, manifest?.performance?.profiles) && known(value.mode, manifest?.performance?.modes);
  const errorRecord = value => value && text(value.code) && text(value.reason)
    && (!value.profile || known(value.profile, manifest?.performance?.profiles))
    && (!value.mode || known(value.mode, manifest?.performance?.modes));
  const loadMeasured = load => nonnegative(load.lcpMs) || nonnegative(load.cls)
    || (load.supported?.longtask === true && Array.isArray(load.longTasks));
  const validLoad = load => profileMode(load) && index(load.batch) && index(load.run)
    && (loadMeasured(load) || text(load.reason) || (load.supported && Object.keys(load.supported).length > 0
      && Object.values(load.supported).every(value => typeof value === 'boolean') && nonnegative(load.elapsedMs)));
  const validInteraction = record => profileMode(record) && Array.isArray(record.batches)
    && record.batches.every(batch => Array.isArray(batch) && batch.every(nonnegative))
    && (record.error === undefined || (errorRecord(record.error) && (!record.error.profile || record.error.profile === record.profile) && (!record.error.mode || record.error.mode === record.mode)))
    && (record.batches.length > 0 && record.batches.every(batch => batch.length > 0) || (record.status === 'not_checked' && errorRecord(record.error)));
  const validMemory = point => point && index(point.cycle) && point.forcedGc === true
    && ['jsHeapUsedBytes', 'documents', 'nodes', 'jsEventListeners'].some(key => nonnegative(point[key]))
    && ['jsHeapUsedBytes', 'documents', 'nodes', 'jsEventListeners'].every(key => point[key] == null || nonnegative(point[key]));
  const validResource = resource => resource && ['script', 'stylesheet'].includes(resource.type)
    && ((text(resource.path) && nonnegative(resource.decodedBytes) && nonnegative(resource.gzipBytes)) || (resource.status === 'not_checked' && text(resource.reason)));
  const invalid = { valid: false, usable: false, status: 'invalid' };
  if (evidence?.profile?.production !== true || !Array.isArray(evidence.loads) || !Array.isArray(evidence.interactions)
    || !Array.isArray(evidence.memory) || !Array.isArray(evidence.resources)
    || !evidence.loads.every(validLoad) || !evidence.interactions.every(validInteraction)
    || !evidence.memory.every(validMemory) || !evidence.resources.every(validResource)
    || (evidence.errors !== undefined && (!Array.isArray(evidence.errors) || !evidence.errors.every(errorRecord)))) return invalid;
  if (evidence.memoryPhase && (!['collected', 'not_checked'].includes(evidence.memoryPhase.status)
    || !index(evidence.memoryPhase.completedCycles)
    || (evidence.memoryPhase.error !== undefined && !errorRecord(evidence.memoryPhase.error)))) return invalid;
  const diagnostics = [...(evidence.errors ?? []), ...evidence.interactions.flatMap(record => record.error ? [record.error] : []), ...(evidence.memoryPhase?.error ? [evidence.memoryPhase.error] : [])];
  const uniqueDiagnostics = [...new Map(diagnostics.map(error => [JSON.stringify(canonical(error)), error])).values()];
  const counts = { loadRecords: evidence.loads.length, measuredLoads: evidence.loads.filter(loadMeasured).length,
    interactionAttempts: evidence.interactions.length, timingSamples: evidence.interactions.reduce((sum, record) => sum + record.batches.flat().length, 0),
    memoryCheckpoints: evidence.memory.length, measuredResources: evidence.resources.filter(resource => nonnegative(resource.decodedBytes) && nonnegative(resource.gzipBytes)).length,
    errors: uniqueDiagnostics.length };
  const usable = counts.measuredLoads + counts.timingSamples + counts.memoryCheckpoints + counts.measuredResources > 0;
  if (!usable && !counts.errors && !counts.loadRecords) return invalid;
  return { valid: true, usable, status: usable ? counts.errors ? 'partial' : 'measured' : 'failed', counts, diagnostics: uniqueDiagnostics };
}

function equivalentTextTransform(original, run) {
  if (original.status !== 'violation' || !Array.isArray(original.differences) || !run.qualified) return [];
  if (run.report.results.filter(item => item.id === original.id).length !== 1) return [];
  const matches = run.report.captures.filter(capture => original.id?.startsWith(`${capture.id}/`) && original.artifact === capture.evidence && run.captured.includes(capture.id));
  if (matches.length !== 1) return [];
  const capture = matches[0], suffix = original.id.slice(capture.id.length);
  const mapping = /^\/([^/]+)\/styles$/.exec(suffix)?.[1];
  if (!mapping || !(run.verifiedArtifactPaths ?? []).includes(capture.evidence)) return [];
  const evidence = run.verifiedCaptureEvidence?.[capture.id];
  const expected = evidence?.reference?.elements?.[mapping], actual = evidence?.actual?.elements?.[mapping];
  const visible = element => element && element.id === mapping && Number.isFinite(element.rect?.width) && element.rect.width > 0
    && Number.isFinite(element.rect?.height) && element.rect.height > 0;
  if (!visible(expected) || !visible(actual) || typeof expected.text !== 'string' || !expected.text.trim()
    || expected.text !== actual.text || expected.text !== expected.text.toUpperCase()) return [];
  return original.differences.filter(detail => detail.property === 'textTransform' && (!detail.kind || detail.kind === 'style')
    && ['none', 'uppercase'].includes(detail.expected) && ['none', 'uppercase'].includes(detail.actual) && detail.expected !== detail.actual
    && expected.styles?.textTransform === detail.expected && actual.styles?.textTransform === detail.actual)
    .map(detail => ({ ...detail, sourceDifference: detail, mapping, renderedText: expected.text, evidence: run.relative(capture.evidence),
      scope: 'Equivalent text-transform effect for this exact visible mapped text/fixture only; not arbitrary future content, glyph identity, geometry, pixels or whole-surface acceptance.' }));
}

function confined(directory, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)) throw new Error('Evidence artifact must be a relative path.');
  const target = path.resolve(directory, relative);
  const fromRoot = path.relative(path.resolve(directory), target);
  if (fromRoot.startsWith(`..${path.sep}`) || fromRoot === '..' || path.isAbsolute(fromRoot)) throw new Error('Evidence path escapes its run directory.');
  return target;
}

/** Load actual artifact existence; no storageState, auth files or network reads. */
export async function loadRunReport(directory) {
  directory = path.resolve(directory);
  const report = JSON.parse(await readFile(path.join(directory, 'report.json'), 'utf8'));
  const engine = runEngine(report);
  const verifiedCaptureIds = [];
  const verifiedCaptureEvidence = {};
  const artifactProblems = [];
  const verifiedArtifacts = new Set(['report.json']);
  const checkArtifact = async file => {
    try { const info = await stat(confined(directory, file)); if (info.isFile() && info.size > 0) { verifiedArtifacts.add(file); return true; } }
    catch { /* Not a readable evidence file. Keep the declared path in raw JSON. */ }
    return false;
  };
  await checkArtifact('report.md');
  for (const capture of report.captures ?? []) {
    try {
      if (!capture.id.startsWith(`${engine}-`)) throw new Error('Capture engine mismatch.');
      for (const key of ['reference', 'actual', 'evidence']) {
        if (!await checkArtifact(capture[key])) throw new Error(`Empty/missing ${key} artifact.`);
      }
      const evidence = JSON.parse(await readFile(confined(directory, capture.evidence), 'utf8'));
      if (evidence.identity?.browser !== engine || evidence.identity?.baselineSha !== report.provenance.reference.commit || !evidence.reference?.root || !evidence.actual?.root) throw new Error('Capture measurements have no matching engine/baseline/actual root.');
      verifiedCaptureIds.push(capture.id);
      verifiedCaptureEvidence[capture.id] = evidence;
    } catch (error) { artifactProblems.push({ id: capture.id, reason: String(error.message) }); }
  }
  for (const item of report.results ?? []) if (item.artifact) await checkArtifact(item.artifact);
  let performanceEvidenceVerified = false;
  let performanceEvidence;
  let performanceAssessment;
  try {
    const evidence = JSON.parse(await readFile(path.join(directory, 'performance.json'), 'utf8'));
    if (await checkArtifact('performance.json')) performanceEvidence = evidence;
    performanceAssessment = assessPerformance(performanceEvidence, report.manifest);
    performanceEvidenceVerified = engine === 'chromium' && performanceAssessment.valid;
  } catch { /* Missing performance evidence must not resolve another run's gap. */ }
  return { directory, report, verifiedCaptureIds, verifiedCaptureEvidence, artifactProblems, performanceEvidenceVerified, performanceEvidence, performanceAssessment, verifiedArtifactPaths: [...verifiedArtifacts] };
}

/** Pure merge; inputs and optional performanceReport must come from loadRunReport in production. */
export function mergeRunReports(inputs, { outputDirectory = '.', performanceReport } = {}) {
  if (!Array.isArray(inputs) || !inputs.length) throw new Error('At least one completed run report is required.');
  const first = inputs[0].report;
  if (!first?.manifest || !first?.provenance?.reference?.commit || !first?.provenance?.target?.commit) throw new Error('Missing manifest or immutable revision pins.');
  const hashes = selectedHarnessHashes(first.harnessHashes);
  const selection = reportSelection(first);
  const focused = selection?.kind === 'focused';
  const prepared = [];
  const seen = new Set();
  let architecture;
  for (const input of inputs) {
    const report = input.report;
    compatibleRun(first, hashes, report);
    selectionCoverageGaps(selection, report.results);
    const engine = runEngine(report);
    if (seen.has(engine)) throw new Error(`Duplicate ${engine} run: explicit selection is required; no cherry-picking.`);
    seen.add(engine);
    const completed = completedRun(report);
    const captured = (input.verifiedCaptureIds ?? []).filter(id => report.captures.some(capture => capture.id === id && id.startsWith(`${engine}-`)));
    const qualified = report.mode !== 'performance' && completed && pinsPassed(report) && captured.length > 0 && !report.results.some(item => item.id === 'run-prerequisites');
    const relative = file => normalize(path.relative(path.resolve(outputDirectory), confined(input.directory, file)));
    if (report.architecture) {
      if (report.architecture.revision !== report.provenance.target.commit) throw new Error('Architecture report source revision mismatch.');
      if (architecture && !same(architecture, report.architecture)) throw new Error('Conflicting architecture reports for the same source revision.');
      architecture ??= report.architecture;
    }
    prepared.push({ ...input, engine, completed, qualified, captured, relative, namespace: engine });
  }
  let supplemental;
  if (performanceReport) {
    const report = performanceReport.report;
    compatibleRun(first, hashes, report, { compareSelection: false });
    if (reportSelection(report)?.kind === 'focused') throw new Error('Supplemental performance report must use full scope (or valid legacy full scope), never a focused selection.');
    if (report.mode !== 'performance' || runEngine(report) !== 'chromium') throw new Error('Supplemental report must explicitly be a Chromium performance-only run.');
    if (!report.calibrationProfile) throw new Error('Supplemental performance report requires an explicit calibration profile.');
    if (!completedRun(report) || !pinsPassed(report) || report.results.some(item => item.id === 'run-prerequisites')) throw new Error('Supplemental performance run is unfinished or lacks matching passed before/after pins.');
    const performanceAssessment = assessPerformance(performanceReport.performanceEvidence, report.manifest);
    if (!performanceReport.performanceEvidenceVerified || !performanceAssessment.valid
      || !(performanceReport.verifiedArtifactPaths ?? []).includes('performance.json') || !(performanceReport.verifiedArtifactPaths ?? []).includes('report.json')
      || !report.results.some(item => performanceResult(item) || ['memory', 'component-weight', 'performance-measurements'].includes(item.id))) throw new Error('Supplemental performance report lacks verified performance.json attempt records/diagnostics and measurement results.');
    if (prepared.some(run => path.resolve(run.directory) === path.resolve(performanceReport.directory))) throw new Error('Supplemental performance report duplicates a selected run; no cherry-picking.');
    const relative = file => normalize(path.relative(path.resolve(outputDirectory), confined(performanceReport.directory, file)));
    if (report.architecture && (!same(report.architecture.revision, first.provenance.target.commit) || (architecture && !same(architecture, report.architecture)))) throw new Error('Conflicting supplemental architecture report for the source revision.');
    architecture ??= report.architecture;
    supplemental = { ...performanceReport, performanceAssessment, engine: 'chromium', namespace: 'chromium-performance', completed: true, qualified: false, captured: [], relative, supplemental: true };
    prepared.push(supplemental);
  }
  const qualified = new Map(prepared.filter(run => run.qualified).map(run => [run.engine, run]));
  const chromium = qualified.get('chromium');
  const sharedPerformance = supplemental ? supplemental.performanceAssessment.usable ? supplemental : undefined : focused ? undefined
    : chromium?.performanceEvidenceVerified && chromium.performanceAssessment?.usable !== false && chromium.report.results.some(item => performanceResult(item) && ['passed', 'violation', 'warning'].includes(item.status)) ? chromium : undefined;
  const results = [];
  const runs = [];
  const captures = [];
  const architectureKeys = new Map();
  let supplementalPerformance;
  for (const run of prepared) {
    const available = file => (run.verifiedArtifactPaths ?? []).includes(file);
    const source = { engine: run.engine, mode: run.report.mode, sourceReport: run.relative('report.json'), sourceMarkdown: run.relative('report.md'),
      sourceReportAvailable: available('report.json'), sourceMarkdownAvailable: available('report.md'),
      startedAt: run.report.startedAt, finishedAt: run.report.finishedAt, qualifiedEngineEvidence: run.qualified,
      verifiedCaptures: run.captured.length, environment: run.report.environment,
      ...(run.report.selection !== undefined ? { selection: run.report.selection } : {}),
      originalResults: run.report.results, originalSummary: run.report.summary };
    if (run.supplemental) supplementalPerformance = { ...source, sourceEvidence: run.relative('performance.json'), sourceEvidenceAvailable: available('performance.json'), collection: run.performanceAssessment, scope: measurementScope };
    else runs.push(source);
    for (const original of run.report.results) {
      if (original.rule === 'whole_section_reuse' || original.id?.startsWith('architecture/whole_section_reuse/')) {
        // Browser rows are projections, not independent proofs of source reuse.
        // Reject unsupported claims but keep the raw rows in originalResults.
        const expected = wholeSectionResults(run.report.architecture?.findings).find(item => item.id === original.id);
        if (!expected || expected.status !== original.status) throw new Error('Whole-section verdict does not match pinned architecture evidence.');
        continue;
      }
      const item = { ...original, originalId: original.id, id: `${run.namespace}/${original.id ?? original.rule}`, engine: run.engine, sourceReport: run.relative('report.json'), ...(run.supplemental ? { evidenceRole: 'supplemental-performance', performanceScope: measurementScope } : {}) };
      if (original.artifact) {
        item.declaredArtifact = run.relative(original.artifact);
        item.artifactAvailable = available(original.artifact);
        item.artifact = item.declaredArtifact;
        if (!item.artifactAvailable) {
          const capture = run.report.captures.find(capture => original.id?.startsWith(capture.id));
          const fallback = [capture?.evidence, capture?.actual, 'report.json'].find(file => file && available(file));
          if (fallback) { item.artifact = run.relative(fallback); item.artifactAvailable = true; item.artifactNote = 'Declared artifact was not generated; link uses existing measurement/source evidence. Raw status is unchanged.'; }
        }
      }
      if (run.supplemental && !original.artifact) {
        const file = performanceResult(original) || ['memory', 'component-weight', 'performance-measurements'].includes(original.id) ? 'performance.json' : 'report.json';
        item.artifact = run.relative(file); item.artifactAvailable = available(file);
      }
      if (/^invariants-[A-Za-z]{2,3}(?:-[A-Za-z]{2})?-[1-9]\d*$/.test(original.id ?? '') && ['passed', 'warning'].includes(original.status)) {
        item.sourceStatus = original.status; item.sourceReason = original.reason;
        item.geometryScope = { checked: ['root-width', 'root-internal-horizontal-scroll-extent'],
          notChecked: ['absolute-viewport-position-and-bounds', 'absence-of-content-clipping'],
          basis: 'Narrowed interpretation of the source invariant result; not independently reverified numeric geometry.' };
        item.reason = original.status === 'passed'
          ? 'Narrowed source-result interpretation: the implemented root-width/internal horizontal scroll-extent invariant passed. Absolute viewport bounds and absence of clipping were not checked; numeric geometry is not independently reverified here.'
          : 'Narrowed source-result interpretation: root-width/internal horizontal scroll-extent overflow candidate; intended scrollers still require review. Absolute viewport bounds and absence of clipping were not checked; numeric geometry is not independently reverified here.';
        const evidence = item.artifactAvailable ? item.artifact : available('report.json') ? run.relative('report.json') : undefined;
        results.push({ id: `${item.id}/absolute-bounds-and-clipping`, engine: run.engine, status: 'not_checked', mandatory: true,
          derivedFrom: item.id, sourceReport: item.sourceReport, coverageArea: 'absolute-viewport-bounds-and-clipping',
          reason: 'Absolute viewport bounds and absence of clipping are not checked: saved root coordinates are component-relative; root width/internal scroll extent does not establish absolute x/edges or unclipped content.',
          ...(evidence ? { artifact: evidence, artifactAvailable: true } : {}) });
      }
      const equivalentDetails = equivalentTextTransform(original, run);
      if (equivalentDetails.length) {
        item.sourceStatus = original.status; item.sourceDifferences = original.differences; item.sourceReason = original.reason;
        item.equivalentImplementationDetails = equivalentDetails;
        item.differences = original.differences.filter(detail => !equivalentDetails.some(equivalent => same(detail, equivalent.sourceDifference)));
        item.status = item.differences.length ? original.status : 'passed';
        item.renderingVerdict = item.differences.length ? 'remaining-mapped-property-differences' : 'equivalent-mapped-property-only';
        item.reason = item.differences.length
          ? 'Derived rendering verdict: equivalent textTransform detail removed for the exact measured text; independent mapped-property differences remain. Source observation is preserved separately.'
          : 'Derived rendering verdict: textTransform is equivalent for this exact measured mapped text only. Not a whole-surface, glyph, geometry or pixel pass. Source observation is preserved separately.';
      }
      if (original.id?.startsWith('architecture/') && run.report.architecture) {
        const signature = JSON.stringify(canonical({ ...original, artifact: undefined }));
        const existing = architectureKeys.get(original.id);
        if (existing) {
          if (existing.signature !== signature) throw new Error('Architecture result mismatch for the same source revision.');
          if (!existing.item.reportedBy.includes(run.engine)) existing.item.reportedBy.push(run.engine);
        } else {
          item.id = `shared/${original.id}`; item.engine = 'source-independent'; item.reportedBy = [run.engine]; item.sourceRevision = run.report.architecture.revision;
          architectureKeys.set(original.id, { signature, item }); results.push(item);
        }
        continue;
      }
      const other = /^browser\/(chromium|firefox|webkit)$/.exec(original.id ?? '')?.[1];
      if (original.status === 'not_checked' && other && qualified.has(other)) {
        item.mandatory = false;
        item.resolvedBy = { run: qualified.get(other).relative('report.json'), engine: other, scope: 'Separate completed engine evidence only; its own scenario gaps and failures remain mandatory.' };
      }
      if (original.status === 'not_checked' && original.id === 'performance' && sharedPerformance && (run.engine !== 'chromium' || supplemental)) {
        item.mandatory = false;
        item.resolvedBy = { run: sharedPerformance.relative('performance.json'), engine: 'chromium', scope: measurementScope };
      }
      if (run.supplemental && original.status === 'not_checked' && original.id === 'visual-scenarios' && chromium) {
        item.mandatory = false;
        item.resolvedBy = { run: chromium.relative('report.json'), engine: 'chromium', scope: `Separate qualifying Chromium visual run covers this organizational placeholder only; its individual visual scenario gaps and failures remain mandatory.${focused ? ' Unselected visual coverage remains mandatory under coverage-outside-selection.' : ''} Not full visual acceptance.` };
      }
      results.push(item);
    }
    for (const issue of run.artifactProblems ?? []) results.push({ id: `${run.namespace}/artifact/${issue.id}`, status: 'not_checked', reason: issue.reason, engine: run.engine });
    for (const capture of run.supplemental ? [] : run.report.captures) captures.push({ ...capture, engine: run.engine, reference: run.relative(capture.reference), actual: run.relative(capture.actual), evidence: run.relative(capture.evidence),
      referenceAvailable: available(capture.reference), actualAvailable: available(capture.actual), evidenceAvailable: available(capture.evidence) });
    if (!run.qualified && !run.supplemental) results.push({ id: `suite/run-completion/${run.engine}`, status: 'not_checked', reason: 'Missing finished run, verified actual artifacts or matching passed before/after deployment pins.' });
  }
  // Recreate the mandatory check from the source report even when reaggregating
  // legacy browser outputs that did not emit the category. One source proof
  // suffices for the same immutable revision, independent of engine count.
  for (const check of wholeSectionResults(architecture?.findings)) results.push({
    ...check, id: `shared/${check.id}`, engine: 'source-independent', sourceRevision: first.provenance.target.commit,
    reportedBy: [...new Set(prepared.filter(run => run.report.architecture?.findings?.some(f => f.rule === check.rule && f.id === check.section)).map(run => run.engine))],
  });
  for (const engine of first.manifest.browsers ?? engines) results.push({ id: `suite/browser-evidence/${engine}`, status: qualified.has(engine) ? 'passed' : 'not_checked',
    reason: qualified.has(engine) ? `Actual artifacts and before/after pins verified${focused ? ' within the focused selection only' : ''}; not a claim that all engine checks passed.` : 'No qualifying completed run for this required engine.' });
  for (const gap of selectionCoverageGaps(selection)) {
    if (gap.id === 'performance' && sharedPerformance) continue;
    results.push({ ...gap, id: `suite/${gap.id}`, engine: 'suite' });
  }
  const report = { schemaVersion: 1, kind: 'layout-audit-multi-engine-aggregate',
    startedAt: prepared.map(run => run.report.startedAt).sort()[0], finishedAt: prepared.map(run => run.report.finishedAt).filter(Boolean).sort().at(-1),
    provenance: first.provenance, manifest: first.manifest, harnessHashes: hashes, calibrationProfile: first.calibrationProfile,
    ...(selection ? { selection } : {}),
    selectionPolicy: selection ? `${selection.kind} declared selection; selected-scenario coverage never replaces excluded checks.` : 'Legacy reports without selection merged only with legacy reports; full scope is assumed, not full acceptance.',
    hashPolicy: 'Exact normalized key set: run.mjs, manifest.json, provenance.json, architecture.mjs/package.json when present, all lib/*.mjs and lib/*.json. Aggregate/suite/login/discovery/selftest scripts are not browser-run code.',
    runs, results, captures, ...(architecture ? { architecture } : {}), ...(supplementalPerformance ? { supplementalPerformance } : {}),
    performanceScope: sharedPerformance ? `Chromium only; no performance inference for Firefox or WebKit.${focused ? ' Independent full-scope performance evidence accompanies focused visual coverage; individual metric gaps remain mandatory.' : ''}`
      : focused ? 'Not checked: focused visual audit has no usable independent full-scope performance measurement.' : 'No verified shared Chromium performance evidence.',
    limitations: [...new Set(prepared.flatMap(run => run.report.limitations ?? []))],
  };
  report.summary = aggregateResults(results);
  return report;
}

const cell = text => String(text ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');
const link = (label, target) => `[${cell(label)}](<${normalize(target)}>)`;

/** Compact presentation only; every raw result remains in report.json. */
export function groupResults(report) {
  const findings = new Map(), gaps = new Map(), equivalents = new Map();
  for (const item of report.results) {
    for (const detail of item.equivalentImplementationDetails ?? []) {
      const key = JSON.stringify([detail.mapping, detail.property, detail.expected, detail.actual, detail.renderedText, item.status]);
      const group = equivalents.get(key) ?? { mapping: detail.mapping, property: detail.property, expected: detail.expected, actual: detail.actual,
        renderedText: detail.renderedText, sourceStatus: item.sourceStatus, derivedStatus: item.status, scope: detail.scope, instances: [] };
      group.instances.push({ id: item.id, engine: item.engine, evidence: detail.evidence }); equivalents.set(key, group);
    }
    if (item.status === 'not_checked' && item.mandatory !== false) {
      const reason = item.reason || item.rule || 'Required check has no evidence.';
      const group = gaps.get(reason) ?? { reason, instances: [] };
      group.instances.push({ id: item.id, engine: item.engine ?? 'suite', artifact: item.artifact }); gaps.set(reason, group);
    }
    if (!['violation', 'warning', 'recommendation'].includes(item.status)) continue;
    const match = /-(header|footer)-(\d+)-([^/]+)/.exec(item.originalId ?? item.id);
    const surface = item.rule === 'whole_section_reuse' ? `section-reuse/${item.section}`
      : match?.[1] ?? (item.id.includes('architecture/') ? 'architecture' : 'page/resources');
    const detailList = item.differences?.length ? item.differences : [{ property: item.rule ?? item.originalId ?? item.id, expected: item.limit ?? null, actual: item.stats?.median ?? null }];
    for (const detail of detailList) {
      const property = detail.property ?? detail.kind ?? 'requirement';
      const key = JSON.stringify([item.status, surface, property]);
      const group = findings.get(key) ?? { status: item.status, surface, property, instances: [] };
      const capture = report.captures.find(capture => (item.originalId ?? '').startsWith(capture.id));
      const diff = capture && report.results.find(candidate => candidate.engine === item.engine && candidate.originalId?.startsWith(capture.id) && candidate.artifactAvailable && candidate.artifact?.endsWith('-diff.png'))?.artifact;
      group.instances.push({ id: item.id, engine: item.engine ?? 'suite', viewport: match ? Number(match[2]) : null, state: match?.[3] ?? null,
        expected: detail.expected, actual: detail.actual, unit: detail.unit, reason: item.reason, artifact: item.artifactAvailable ? item.artifact : null, artifactNote: item.artifactNote,
        ...(capture ? { reference: capture.referenceAvailable ? capture.reference : null, actualImage: capture.actualAvailable ? capture.actual : null, ...(diff ? { diff } : {}) } : {}) });
      findings.set(key, group);
    }
  }
  return { findings: [...findings.values()], gaps: [...gaps.values()], equivalents: [...equivalents.values()], resolvedGapCount: report.results.filter(item => item.status === 'not_checked' && item.mandatory === false && item.resolvedBy).length };
}

export async function writeAggregate(output, report) {
  await mkdir(output, { recursive: true });
  if ((await readdir(output)).length) throw new Error('Aggregate output must be empty; previous reports are not overwritten.');
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  const groups = groupResults(report);
  const lines = ['# Сводный аудит хедера/меню и футера', '', `Итог: **${report.summary.status}**. Неполное обязательное покрытие: **${report.summary.incomplete}**.`, '',
    `Storybook: ${report.provenance.reference.commit} / ${report.provenance.reference.cloudRevision}.`,
    `Сайт: ${report.provenance.target.environment} / ${report.provenance.target.commit} / ${report.provenance.target.cloudRevision}.`, '',
    'Сводка не скрывает исходные статусы: отдельный browser-gap считается выполненным только другим завершённым прогоном с подтверждёнными ревизиями и артефактами.', '',
    ...selectionMarkdown(report.selection, { performanceMeasured: report.supplementalPerformance?.collection?.usable === true }),
    `Производительность: ${report.performanceScope}`, '', '## Прогоны', '', '| Движок | Проверенных снимков | Завершённое доказательство | Отчёт |', '| --- | --- | --- | --- |'];
  for (const run of report.runs) lines.push(`| ${run.engine} | ${run.verifiedCaptures} | ${run.qualifiedEngineEvidence} | ${run.sourceReportAvailable ? link('JSON', run.sourceReport) : 'JSON не подтверждён'} · ${run.sourceMarkdownAvailable ? link('Читаемый отчёт', run.sourceMarkdown) : 'Markdown отсутствует'} |`);
  const sectionChecks = report.results.filter(item => item.rule === 'whole_section_reuse');
  if (sectionChecks.length) {
    lines.push('', '## Переиспользование секции целиком', '', 'Это проверка пути рендера в исходном коде. Совпавшая карточка или визуальный снимок её не заменяют.', '',
      '| Секция | Статус | Основание |', '| --- | --- | --- |');
    for (const check of sectionChecks) lines.push(`| ${cell(check.section)} | ${cell(check.status)} | ${cell(check.reason)} |`);
  }
  if (report.supplementalPerformance) {
    const run = report.supplementalPerformance;
    lines.push('', '### Отдельный performance-прогон Chromium', '',
      'Этот прогон не засчитывается как визуальная проверка браузера. Измерения относятся только к Chromium; это не performance-приёмка Firefox/WebKit. Все исходные статусы, ошибки и непроверенные области сохранены.', '',
      `${run.sourceReportAvailable ? link('Исходный JSON', run.sourceReport) : 'JSON не подтверждён'} · ${run.sourceMarkdownAvailable ? link('Читаемый отчёт', run.sourceMarkdown) : 'Markdown отсутствует'} · ${run.sourceEvidenceAvailable ? link('Серии измерений', run.sourceEvidence) : 'Измерения не подтверждены'}`);
    if (run.collection) {
      const counts = run.collection.counts;
      lines.push('', `Валидность попытки: подтверждена. Состояние сбора: **${run.collection.status}**. Пригодные измерения: **${run.collection.usable ? 'есть' : 'нет'}**.`, '',
        `Загрузки с метриками: ${counts.measuredLoads}; timing-сэмплы: ${counts.timingSamples}; точки памяти: ${counts.memoryCheckpoints}; измеренные ресурсы: ${counts.measuredResources}; диагностические ошибки: ${counts.errors}. Наличие счётчиков не означает принятие бюджета или отсутствие утечек.`);
      for (const diagnostic of run.collection.diagnostics) lines.push(`- ${cell(diagnostic.phase ?? 'measurement')}/${cell(diagnostic.profile ?? diagnostic.stage ?? '')}: ${cell(diagnostic.code)} — ${cell(diagnostic.reason)}. Полная диагностика — в исходных измерениях.`);
    }
  }
  lines.push('', `Проверенных наборов снимков: **${report.runs.reduce((sum, run) => sum + run.verifiedCaptures, 0)}**. Групп замечаний: **${groups.findings.length}**. Групп обязательных пробелов: **${groups.gaps.length}**.`, '',
    'Группировка ниже объединяет повторения, а не скрывает результаты отдельных браузеров/размеров. Все исходные строки и их статусы сохранены в [report.json](report.json).', '', '## Замечания без повторов', '');
  if (!groups.findings.length) lines.push('Подтверждённых замечаний в выполненных проверках нет. Это не заменяет непроверенные области.');
  for (const group of groups.findings) {
    const browsers = [...new Set(group.instances.map(item => item.engine))].join(', ');
    const widths = [...new Set(group.instances.map(item => item.viewport).filter(Boolean))].sort((a, b) => a - b).join(', ');
    const first = group.instances[0];
    lines.push(`### ${cell(group.surface)} · ${cell(group.property)} · ${group.status}`, '',
      `Повторений: ${group.instances.length}. Движки: ${browsers}.${widths ? ` Ширины: ${widths} CSS px.` : ''}`, '');
    for (const instance of group.instances.slice(0, 3)) {
      const values = instance.expected != null || instance.actual != null ? ` Ожидалось: ${cell(JSON.stringify(instance.expected))}; получено: ${cell(JSON.stringify(instance.actual))}${instance.unit ? ` ${instance.unit}` : ''}.` : '';
      lines.push(`- ${cell(instance.id)}.${values} ${instance.artifact ? link('Доказательство', instance.artifact) : ''}${instance.reference ? ` · ${link('эталон', instance.reference)}` : ''}${instance.actualImage ? ` · ${link('факт', instance.actualImage)}` : ''}${instance.diff ? ` · ${link('различия', instance.diff)}` : ''}${instance.artifactNote ? ' (Вместо отсутствующего diff — сохранённые измерения.)' : ''}`);
    }
    if (first.reason) lines.push('', cell(first.reason));
    if (group.instances.length > 3) lines.push('', `Ещё ${group.instances.length - 3} повторений — в полном JSON и ${link('указателе снимков', 'captures.md')}.`);
    lines.push('');
  }
  if (groups.equivalents.length) {
    lines.push('## Эквивалентная реализация: исходное наблюдение и производная оценка', '',
      'Исходный сборщик отметил различие CSS. Производная оценка применена только к точному видимому mapped-элементу с одинаковым непустым отображаемым текстом и подтверждёнными исходными стилями. Это не приёмка всей поверхности: inset, пиксели, шрифты и остальные различия не отменяются. Исходные статусы и differences сохранены в runs.originalResults и sourceStatus/sourceDifferences.', '',
      '| Элемент / отображаемый текст | Исходное наблюдение | Производная оценка | Повторений | Доказательство |', '| --- | --- | --- | --- | --- |');
    for (const group of groups.equivalents) lines.push(`| ${cell(group.mapping)} / ${cell(group.renderedText)} | ${cell(group.property)}: ${cell(group.expected)} → ${cell(group.actual)}; ${group.sourceStatus} | ${group.derivedStatus === 'passed' ? 'Эквивалентен только эффект регистра для этого текста; не полная визуальная приёмка' : 'Эффект регистра эквивалентен; независимые различия остаются нарушениями'} | ${group.instances.length} | ${link('Измерения', group.instances[0].evidence)} |`);
    lines.push('');
  }
  const scopedInvariants = report.results.filter(item => item.geometryScope);
  if (scopedInvariants.length) lines.push('## Охват геометрических инвариантов', '',
    `Для ${scopedInvariants.length} выполненных инвариантов уточнена интерпретация исходного результата: только ширина корня и его внутренний горизонтальный scroll extent. Численные измерения здесь не перепроверяются. Исходные строки сохранены в runs.originalResults и sourceReason; исходные warning остаются кандидатами переполнения.`, '',
    'Абсолютное положение и границы относительно viewport, а также отсутствие обрезания содержимого не проверены и отдельно отмечены обязательным not_checked. Узкая проверка ширины не означает, что компонент целиком помещается в viewport или что глобальная горизонтальная прокрутка отсутствует.', '');
  lines.push('## Что осталось непроверенным', '', '| Причина | Обязательных проверок | Движки | Пример |', '| --- | --- | --- | --- |');
  for (const group of groups.gaps) lines.push(`| ${cell(group.reason)} | ${group.instances.length} | ${cell([...new Set(group.instances.map(item => item.engine))].join(', '))} | ${cell(group.instances[0].id)} |`);
  lines.push('', `Отдельными завершёнными прогонами покрыто ${groups.resolvedGapCount} организационных browser/performance/visual-пробелов; их исходный статус не переписан. Это не закрывает реальные пробелы сценариев, preview, данных, шрифтов или памяти.`, '',
    `Все expected/actual/evidence и доступные diff: ${link('указатель снимков', 'captures.md')}.`, '');
  lines.push('', '## Ограничения', '', ...report.limitations.map(value => `- ${value}`));
  await writeFile(path.join(output, 'report.md'), lines.join('\n'), { flag: 'wx' });
  const images = ['# Указатель снимков и измерений', '', '[К сводному отчёту](report.md)', ''];
  for (const engine of engines) {
    const captures = report.captures.filter(capture => capture.engine === engine);
    if (!captures.length) continue;
    images.push(`## ${engine}`, '', '| Сценарий | Эталон | Факт | Измерения | Различия |', '| --- | --- | --- | --- | --- |');
    for (const capture of captures) {
      const diff = report.results.find(item => item.engine === engine && item.originalId?.startsWith(capture.id) && item.artifactAvailable && item.artifact?.endsWith('-diff.png'))?.artifact;
      images.push(`| ${cell(capture.id)} | ${capture.referenceAvailable ? link('PNG', capture.reference) : 'Файл не подтверждён'} | ${capture.actualAvailable ? link('PNG', capture.actual) : 'Файл не подтверждён'} | ${capture.evidenceAvailable ? link('JSON', capture.evidence) : 'Файл не подтверждён'} | ${diff ? link('PNG diff', diff) : 'Не построен / сравнение не применялось'} |`);
    }
    images.push('');
  }
  await writeFile(path.join(output, 'captures.md'), images.join('\n'), { flag: 'wx' });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = args();
    if (!options.reports || !options.output) throw new Error('Use --reports dir1,dir2,dir3 [--performance-report directory] --output empty-directory');
    const directories = options.reports.split(',').map(value => value.trim()).filter(Boolean);
    const inputs = await Promise.all(directories.map(loadRunReport));
    const performanceReport = options['performance-report'] ? await loadRunReport(options['performance-report']) : undefined;
    const output = path.resolve(options.output);
    const report = mergeRunReports(inputs, { outputDirectory: output, performanceReport });
    await writeAggregate(output, report);
    console.log(JSON.stringify({ output, engines: report.runs.map(run => run.engine), summary: report.summary }));
    process.exitCode = report.summary.status === 'violation' ? 1 : report.summary.incomplete ? 2 : 0;
  } catch (error) { console.error(`Aggregate refused: ${error.message}`); process.exitCode = 2; }
}
