/**
 * Read-only measurement helpers for a caller-owned Playwright Page.
 * No browser launch, navigation, interaction, content modification or authentication.
 * ready() polls actual resources and stable geometry on animation frames.
 * capture() returns raw evidence; overflow candidates are not automatically defects.
 */
import { createHash, randomUUID } from 'node:crypto';

export async function ready(page, selector, { timeoutMs = 15000, stableFrames = 4 } = {}) {
  if (typeof selector !== 'string' || !selector || !Number.isInteger(stableFrames) || stableFrames < 2) throw new TypeError('A selector and at least two stable frames are required.');
  const root = page.locator(selector).first();
  await root.waitFor({ state: 'visible', timeout: timeoutMs });
  const key = randomUUID();
  try {
    await page.waitForFunction(({ selector, stableFrames, key }) => {
      const element = document.querySelector(selector);
      if (!element) return false;
      const visible = node => {
        const style = getComputedStyle(node), rect = node.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse'
          && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
      };
      if (!visible(element)) return false;
      if (document.fonts && document.fonts.status !== 'loaded') return false;
      const visibleImages = [...element.querySelectorAll('img')].filter(image => {
        if (!visible(image)) return false;
        const rect = image.getBoundingClientRect();
        // Lazy images outside the viewport are not started by this read-only helper.
        return rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
      });
      if (visibleImages.some(image => !image.complete)) return false;
      const parts = [element, ...element.querySelectorAll('*')].filter(visible);
      const geometry = parts.map(node => {
        const rect = node.getBoundingClientRect();
        return [rect.x, rect.y, rect.width, rect.height];
      });
      const signature = JSON.stringify([geometry, element.innerText]);
      const states = globalThis.__actumLayoutAuditReadiness ??= Object.create(null);
      const previous = states[key];
      const count = previous?.signature === signature ? previous.count + 1 : 1;
      states[key] = { signature, count };
      return count >= stableFrames;
    }, { selector, stableFrames, key }, { timeout: timeoutMs, polling: 'raf' });
    return { selector, stableFrames, readiness: 'visible; fonts settled; in-viewport images complete; exact geometry/text stable', brokenImagesMayRemain: true };
  } finally {
    // Only our observer bookkeeping is removed, never page content.
    await page.evaluate(key => { if (globalThis.__actumLayoutAuditReadiness) delete globalThis.__actumLayoutAuditReadiness[key]; }, key).catch(() => {});
  }
}

/**
 * elementMap: { logicalId: {selector, index?:0, text?:'exact trimmed rendered text'} }.
 * Selectors are relative to root; ':scope' selects root itself. Missing/ambiguous
 * elements become notes with not_checked, not assertions that the site is broken.
 */
export async function capture(page, rootSelector, elementMap = {}) {
  const evidence = await page.evaluate(({ rootSelector, elementMap }) => {
    const root = document.querySelector(rootSelector);
    const notes = [];
    if (!root) return { root: null, elements: {}, contentText: null, fontEvidence: null, overflow: null, brokenImages: null, notes: [{ status: 'not_checked', rule: 'root-presence', reason: 'Mapped root was not found.', selector: rootSelector }] };
    const rootRect = root.getBoundingClientRect();
    const visible = element => {
      const style = getComputedStyle(element), rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse'
        && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
    };
    const properties = [
      'display', 'position', 'boxSizing', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight',
      'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing',
      'textTransform', 'textAlign', 'textDecorationLine', 'whiteSpace', 'wordBreak', 'overflowWrap',
      'color', 'backgroundColor', 'opacity', 'boxShadow', 'borderTopWidth', 'borderRightWidth',
      'borderBottomWidth', 'borderLeftWidth', 'borderTopStyle', 'borderRightStyle', 'borderBottomStyle',
      'borderLeftStyle', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor',
      'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius',
      'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
      'gap', 'rowGap', 'columnGap', 'flexDirection', 'flexWrap', 'alignItems', 'justifyContent',
      'gridTemplateColumns', 'gridTemplateRows', 'overflowX', 'overflowY', 'objectFit', 'objectPosition',
    ];
    const fontSetSupported = Boolean(document.fonts && typeof document.fonts.check === 'function');
    const fontChecks = new Map();
    const fontCheck = (element, text) => {
      const style = getComputedStyle(element);
      const descriptor = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const sample = String(text || 'BESbswy').slice(0, 256);
      const key = `${descriptor}\u0000${sample}`;
      if (fontChecks.has(key)) return fontChecks.get(key);
      let loaded = null, error = null;
      if (fontSetSupported) {
        try { loaded = document.fonts.check(descriptor, sample); }
        catch { error = 'FontFaceSet.check rejected the computed font descriptor.'; }
      }
      const check = { descriptor, family: style.fontFamily, sample, loaded, error };
      fontChecks.set(key, check);
      return check;
    };
    const directText = element => [...element.childNodes].filter(node => node.nodeType === 3 && node.textContent.trim()).map(node => node.textContent).join('');
    const textNodes = [root, ...root.querySelectorAll('*')].filter(element => visible(element) && directText(element));
    for (const element of textNodes) fontCheck(element, directText(element));
    const lineCount = element => {
      const lines = new Set();
      let measured = false;
      for (const node of element.childNodes) {
        if (node.nodeType !== 3 || !node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) if (rect.width > 0 && rect.height > 0) { lines.add(`${rect.top}:${rect.bottom}`); measured = true; }
        range.detach?.();
      }
      return measured ? lines.size : null;
    };
    const measure = (id, element) => {
      const rect = element.getBoundingClientRect(), computed = getComputedStyle(element);
      const styles = Object.fromEntries(properties.map(property => [property, computed[property] ?? null]));
      const text = element.innerText ?? element.textContent ?? '';
      const localFont = fontCheck(element, text);
      return {
        id,
        text,
        rect: { x: rect.x - rootRect.x, y: rect.y - rootRect.y, width: rect.width, height: rect.height },
        styles,
        layout: { tag: element.tagName.toLowerCase(), lineCount: lineCount(element),
          childOrder: [...element.children].filter(visible).map(child => ({ tag: child.tagName.toLowerCase(), text: child.innerText ?? child.textContent ?? '' })) },
        fontsLoaded: fontSetSupported && document.fonts.status === 'loaded' && localFont.loaded === true,
        violations: [],
      };
    };
    const elements = {};
    for (const [id, entry] of Object.entries(elementMap)) {
      if (!entry || typeof entry.selector !== 'string') { notes.push({ status: 'not_checked', rule: 'element-mapping', element: id, reason: 'No CSS selector supplied.' }); continue; }
      let candidates;
      try { candidates = entry.selector === ':scope' ? [root] : [...root.querySelectorAll(entry.selector)]; }
      catch { notes.push({ status: 'not_checked', rule: 'element-mapping', element: id, reason: 'Invalid mapped selector.', selector: entry.selector }); continue; }
      if (typeof entry.text === 'string') candidates = candidates.filter(element => (element.innerText ?? element.textContent ?? '').trim() === entry.text);
      if (entry.index === undefined && candidates.length !== 1) { notes.push({ status: 'not_checked', rule: 'element-mapping', element: id, reason: candidates.length ? 'Mapped selector is ambiguous.' : 'Mapped element was not found.', selector: entry.selector, count: candidates.length }); continue; }
      const target = candidates[entry.index ?? 0];
      if (!target || !visible(target)) { notes.push({ status: 'not_checked', rule: 'element-mapping', element: id, reason: 'Mapped element is missing or not visible in this state.', selector: entry.selector }); continue; }
      elements[id] = measure(id, target);
    }
    const images = [...root.querySelectorAll('img')].filter(visible);
    const safeSource = image => {
      try {
        const url = new URL(image.currentSrc || image.src, location.href);
        if (url.protocol === 'data:') return 'data:[inline-image]';
        if (url.protocol === 'blob:') return 'blob:[opaque-image]';
        return `${url.origin}${url.pathname}`;
      }
      catch { return null; }
    };
    const brokenImages = images.filter(image => image.complete && Boolean(image.currentSrc || image.getAttribute('src') || image.getAttribute('srcset')) && image.naturalWidth === 0)
      .map(image => ({ source: safeSource(image), alt: image.alt, width: image.getBoundingClientRect().width, height: image.getBoundingClientRect().height }));
    const pendingImages = images.filter(image => !image.complete).map(image => ({ source: safeSource(image), loading: image.loading || 'eager' }));
    const overflow = { document: { scrollWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth, delta: document.documentElement.scrollWidth - innerWidth },
      root: { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, delta: root.scrollWidth - root.clientWidth, overflowX: getComputedStyle(root).overflowX },
      interpretation: 'Candidates only; intended horizontal scrollers/clipping require the component rule.' };
    const measuredRoot = measure('root', root);
    const checks = [...fontChecks.values()];
    measuredRoot.fontsLoaded = fontSetSupported && document.fonts.status === 'loaded' && checks.every(check => check.loaded === true);
    return { root: measuredRoot, elements, contentText: root.innerText ?? root.textContent ?? '',
      fontEvidence: { supported: fontSetSupported, status: document.fonts?.status ?? null, checks,
        limitation: 'FontFaceSet.check confirms load availability for the computed family/sample; it does not identify the font used for every glyph or prove absence of system fallback.' },
      overflow, brokenImages, pendingImages, notes };
  }, { rootSelector, elementMap });
  return { ...evidence, contentSignature: evidence.contentText === null ? null : createHash('sha256').update(evidence.contentText, 'utf8').digest('hex') };
}

/** Install before navigation. Observers retain numeric evidence, never DOM nodes. */
export async function installPerformanceObservers(page) {
  await page.addInitScript(() => {
    if (globalThis.__actumLayoutAuditPerf) return;
    const types = typeof PerformanceObserver === 'function' ? PerformanceObserver.supportedEntryTypes ?? [] : [];
    const state = globalThis.__actumLayoutAuditPerf = {
      supported: { lcp: types.includes('largest-contentful-paint'), cls: types.includes('layout-shift'), longtask: types.includes('longtask') },
      lcpMs: null, cls: null, longTasks: null, longTaskCount: null,
      clsWindow: { first: null, last: null, value: 0 }, errors: [],
    };
    const observe = (type, key, callback) => {
      if (!state.supported[key]) return;
      try { const observer = new PerformanceObserver(list => callback(list.getEntries())); observer.observe({ type, buffered: true }); }
      catch { state.supported[key] = false; state.errors.push(`${type} observation unavailable`); }
    };
    observe('largest-contentful-paint', 'lcp', entries => {
      for (const entry of entries) if (Number.isFinite(entry.startTime)) state.lcpMs = entry.startTime;
    });
    observe('layout-shift', 'cls', entries => {
      for (const entry of [...entries].sort((a, b) => a.startTime - b.startTime)) {
        if (entry.hadRecentInput || !Number.isFinite(entry.value) || !Number.isFinite(entry.startTime)) continue;
        const session = state.clsWindow;
        if (session.first === null || entry.startTime - session.last >= 1000 || entry.startTime - session.first >= 5000) {
          session.first = entry.startTime; session.value = entry.value;
        } else session.value += entry.value;
        session.last = entry.startTime;
        state.cls = Math.max(state.cls ?? 0, session.value);
      }
    });
    if (state.supported.cls) state.cls ??= 0;
    observe('longtask', 'longtask', entries => {
      for (const entry of entries) {
        if (!Number.isFinite(entry.duration)) continue;
        state.longTaskCount = (state.longTaskCount ?? 0) + 1;
        (state.longTasks ??= []).push({ startTime: entry.startTime, duration: entry.duration });
        if (state.longTasks.length > 200) state.longTasks.shift();
      }
    });
    if (state.supported.longtask) { state.longTasks ??= []; state.longTaskCount ??= 0; }
  });
}

export async function readPerformance(page) {
  return page.evaluate(() => {
    const state = globalThis.__actumLayoutAuditPerf;
    if (!state) return { supported: { lcp: false, cls: false, longtask: false }, lcpMs: null, cls: null, longTasks: null, longTaskCount: null, reason: 'Performance observers were not installed before navigation.' };
    return { supported: { ...state.supported },
      lcpMs: state.supported.lcp ? state.lcpMs : null,
      cls: state.supported.cls ? state.cls : null,
      longTasks: state.supported.longtask ? state.longTasks.map(item => ({ ...item })) : null,
      longTaskCount: state.supported.longtask ? state.longTaskCount : null,
      longTasksTruncated: state.supported.longtask ? state.longTaskCount > 200 : null,
      errors: [...state.errors], elapsedMs: performance.now(),
      scope: 'Current document, laboratory observations up to read time; no field Core Web Vitals claim.' };
  });
}
