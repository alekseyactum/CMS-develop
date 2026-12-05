import { createHash } from 'node:crypto';

// Deliberately exclude every menu, sticky, reveal and mobile-depth state. A closed
// menu's pixels cannot prove that its private navigation state has been reset.
const reversibleStates = new Set(['default', 'navigation-hover', 'navigation-focus',
  'phone-hover', 'phone-focus', 'social-hover', 'social-focus', 'link-focus']);
const sha256 = value => createHash('sha256').update(value).digest('hex');

async function neutralize(page, selector, ready) {
  // Native presentation APIs only: no click/navigation links, markup, attributes,
  // style overrides, application state, storage or animation rewrites.
  await page.keyboard.press('Escape');
  // Match the caller's established fresh-navigation neutral pointer position.
  await page.mouse.move(0, page.viewportSize().height - 1);
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
  });
  // Footer's ordinary capture also scrolls the root into view. Use precisely the
  // same canonical root position on fresh and reused paths, not a full-page shot.
  await page.locator(selector).first().scrollIntoViewIfNeeded();
  await ready(page, selector);
}

async function neutralSignature(page, selector) {
  const presentation = await page.evaluate(selector => {
    const root = document.querySelector(selector);
    if (!root) throw new Error('Neutral root is absent.');
    const rect = element => {
      const value = element.getBoundingClientRect();
      return [value.x, value.y, value.width, value.height];
    };
    // Hidden nodes and portals outside the component participate, too. Ignoring
    // them would let invisible menu-depth or phone-reveal contamination through.
    // Script bodies and input values are not presentation evidence. The returned
    // structure stays in memory and is immediately hashed; never log/export it.
    const dom = [...document.querySelectorAll('*')].filter(element => !['SCRIPT', 'STYLE', 'LINK', 'META'].includes(element.tagName)).map(element => ({
      tag: element.tagName,
      attrs: [...element.attributes].filter(attribute => !['value', 'nonce'].includes(attribute.name)).map(attribute => [attribute.name, attribute.value]).sort(([a], [b]) => a.localeCompare(b)),
      text: [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent),
      scroll: [element.scrollLeft, element.scrollTop],
      checked: typeof element.checked === 'boolean' ? element.checked : null,
      selectedIndex: typeof element.selectedIndex === 'number' ? element.selectedIndex : null,
    }));
    const styles = ['display', 'visibility', 'opacity', 'position', 'transform', 'color', 'backgroundColor',
      'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'overflow', 'pointerEvents'];
    const rendered = [root, ...root.querySelectorAll('*')].map(element => {
      const computed = getComputedStyle(element);
      return { rect: rect(element), styles: styles.map(name => computed[name]) };
    });
    return { url: location.href, timeOrigin: performance.timeOrigin, viewport: [innerWidth, innerHeight, devicePixelRatio],
      scroll: [scrollX, scrollY], active: document.activeElement === document.body ? 'body' : document.activeElement === document.documentElement ? 'html' : 'other',
      fonts: document.fonts?.status ?? null, dom, rendered };
  }, selector);
  return sha256(JSON.stringify(presentation));
}

async function neutralEvidence(page, selector, ready, { reset = true } = {}) {
  if (reset) await neutralize(page, selector, ready);
  else {
    // Establish the baseline from the genuine fresh document, without sending
    // Escape or changing its focus/input modality before the first state.
    await page.locator(selector).first().scrollIntoViewIfNeeded();
    await ready(page, selector);
  }
  const before = await neutralSignature(page, selector);
  const png = await page.locator(selector).first().screenshot({ animations: 'disabled', caret: 'hide' });
  await ready(page, selector);
  const after = await neutralSignature(page, selector);
  if (before !== after) throw new Error('Neutral presentation changed during its screenshot.');
  return { signature: after, screenshotSha256: sha256(png) };
}

/**
 * Visual-only, page-local navigation cache. `load(page, url, selector)` remains
 * the caller's full fresh navigation and safety/readiness implementation.
 *
 * await navigator.prepare(page, url, selector, { surface: 'header', state });
 * const capture = await existingTake(...); // existing readiness/calibration stays
 * navigator.markState(page, state);        // only after successful state capture
 * // Any caller-side failure: navigator.invalidate(page).
 *
 * A prepare without a subsequent markState is deliberately not reusable. These
 * in-memory neutral fingerprints are NOT approved product/Storybook baselines.
 * Reuse never applies to performance or across URL, viewport, surface or selector.
 */
export function createVisualNavigator({ load, ready, freshPages = false } = {}) {
  if (typeof load !== 'function' || typeof ready !== 'function') throw new TypeError('Visual navigation requires load and ready functions.');
  if (typeof freshPages !== 'boolean') throw new TypeError('freshPages must be a boolean.');
  const entries = new WeakMap();
  const stats = { freshLoads: 0, reused: 0, baselinesEstablished: 0, invalidations: 0, errors: 0, fallbackReasons: {} };
  const countReason = reason => { stats.fallbackReasons[reason] = (stats.fallbackReasons[reason] ?? 0) + 1; };
  const invalidate = page => { entries.delete(page); stats.invalidations++; };

  const prepare = async (page, url, selector, { surface, purpose = 'visual', state } = {}) => {
    if (typeof url !== 'string' || !url || typeof selector !== 'string' || !selector || typeof surface !== 'string' || !surface) {
      invalidate(page);
      throw new TypeError('Visual navigation requires URL, selector and an explicit surface identity.');
    }
    const viewport = page.viewportSize();
    const supportedViewport = Number.isInteger(viewport?.width) && viewport.width > 0 && Number.isInteger(viewport?.height) && viewport.height > 0;
    const identity = JSON.stringify({ url, selector, surface, viewport });
    const previous = entries.get(page);
    // Remove permission before any await: incomplete/failed calls cannot leave a
    // stale "safe to reuse" state, and markState must authorize the next attempt.
    entries.delete(page);
    let reason = freshPages ? 'fresh-pages-requested' : purpose !== 'visual' ? 'non-visual-purpose'
      : !supportedViewport ? 'unknown-viewport' : !previous ? 'no-neutral-baseline'
        : previous.identity !== identity ? 'identity-changed'
          : !reversibleStates.has(previous.state) ? 'previous-state-not-reversible'
            : page.url() !== previous.actualUrl ? 'document-url-changed' : null;
    if (!reason) {
      try {
        const observed = await neutralEvidence(page, selector, ready);
        if (observed.signature !== previous.neutral.signature) reason = 'neutral-signature-mismatch';
        else if (observed.screenshotSha256 !== previous.neutral.screenshotSha256) reason = 'neutral-screenshot-mismatch';
        else {
          entries.set(page, { ...previous, state: null });
          stats.reused++;
          return { kind: 'reused', reason: 'neutral-signature-and-screenshot-match' };
        }
      } catch {
        // Unknown reset/readiness/screenshot errors never become reuse success.
        stats.errors++;
        reason = 'neutral-proof-error';
      }
    }
    countReason(reason);
    stats.freshLoads++;
    try {
      await load(page, url, selector);
      // A known upcoming irreversible state cannot authorize later reuse. Do not
      // spend a neutral screenshot/reload on a baseline that will be discarded.
      // Reusing FROM a prior safe state above is still permitted and fully proved.
      if (freshPages || purpose !== 'visual' || !supportedViewport || (state !== undefined && !reversibleStates.has(state))) {
        return { kind: 'fresh', reason, reusable: false };
      }
      try {
        const neutral = await neutralEvidence(page, selector, ready, { reset: false });
        entries.set(page, { identity, actualUrl: page.url(), neutral, state: null });
        stats.baselinesEstablished++;
        return { kind: 'fresh', reason, reusable: true };
      } catch {
        // A failed baseline attempt may have moved focus/scroll. Fresh-load again
        // to leave the caller a genuine fresh document, with reuse disabled.
        stats.errors++;
        countReason('fresh-neutral-proof-error');
        stats.freshLoads++;
        await load(page, url, selector);
        return { kind: 'fresh', reason: 'fresh-neutral-proof-error', reusable: false };
      }
    } catch (error) {
      stats.errors++;
      entries.delete(page);
      throw error;
    }
  };
  const markState = (page, state) => {
    const entry = entries.get(page);
    if (!entry) return false;
    entry.state = typeof state === 'string' ? state : null;
    return reversibleStates.has(entry.state);
  };
  return { prepare, markState, invalidate, stats };
}
