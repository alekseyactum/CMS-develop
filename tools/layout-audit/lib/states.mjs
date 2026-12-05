// Only controls that change local presentation. Never click links, form submitters,
// map activation, contact/lead-form buttons, or external destinations.
const SERVICES = /^(Послуги|Услуги|Services)$/i;
const ABOUT = /^(Про нас|О нас|About us|About)$/i;
const MOBILE_TOGGLE = /^(Відкрити (меню|навігацію)|Закрити (меню|навігацію)|Открыть навигацию|Закрыть навигацию|Open navigation|Close navigation)$/i;

function unavailable(message) {
  const error = new Error(message);
  error.code = 'STATE_DATA_UNAVAILABLE';
  error.status = 'not_checked';
  return error;
}

async function buttonHandle(control) {
  if (await control.count() === 0) throw unavailable('Required presentation control is absent in these data. No navigation link was clicked.');
  const handle = await control.elementHandle();
  if (!handle || !await handle.evaluate(element => element.tagName === 'BUTTON' && element.type === 'button' && !element.hasAttribute('href'))) {
    await handle?.dispose();
    throw unavailable('Adapter refused a non-button, submitter or navigation control.');
  }
  return handle;
}

async function openExpanded(page, control) {
  // Capture before opening: mobile aria-label changes from Open to Close.
  const handle = await buttonHandle(control);
  try {
    // Keyboard activation avoids hover-open racing the click toggle (About/locale).
    await handle.focus();
    if (await handle.getAttribute('aria-expanded') !== 'true') await handle.press('Enter');
    await page.waitForFunction(element => element?.getAttribute('aria-expanded') === 'true', handle);
  } finally { await handle.dispose(); }
}

async function clickPresentationButton(control) {
  const handle = await buttonHandle(control);
  try { await handle.click(); } finally { await handle.dispose(); }
}

async function waitMobileDepth(page, panel, side, depth) {
  const handle = await panel.elementHandle();
  try {
    await page.waitForFunction(({ element, reference, expected }) => reference
      ? Number(element?.getAttribute('data-depth')) === expected
      // Release's list rows with children have aria-haspopup; only trail buttons don't.
      : element?.querySelectorAll(':scope > ul > li > button:not([aria-haspopup])').length === expected,
    { element: handle, reference: side === 'reference', expected: depth });
  } finally { await handle?.dispose(); }
}

async function openMobile(page, root, side) {
  const control = side === 'reference'
    ? root.locator('.site-header__menu-button').first()
    : root.getByRole('button', { name: MOBILE_TOGGLE }).first();
  if (await control.count() === 0) throw unavailable('Expected mobile menu toggle is absent; this viewport/state is not reproducible.');
  // Read this before the state/accessible name changes; release has no role=dialog.
  const id = side === 'target' ? await control.getAttribute('aria-controls') : null;
  await openExpanded(page, control);
  if (side === 'target' && !id) throw unavailable('Mobile toggle has no aria-controls; cannot identify its actual panel.');
  const selector = side === 'reference' ? '.site-mobile-menu' : `[id=${JSON.stringify(id)}]`;
  const panel = page.locator(selector).first();
  await panel.waitFor({ state: 'visible' });
  return { panel, selector };
}

async function mobileState(page, root, state, side) {
  const { panel, selector } = await openMobile(page, root, side);
  if (state === 'mobile-root') return { selector, viewportScreenshot: true, menuDepth: 0 };
  const services = side === 'reference'
    ? panel.locator('.site-mobile-menu__rows').getByRole('button', { name: SERVICES }).first()
    : panel.locator('button[aria-haspopup="true"]').filter({ hasText: SERVICES }).first();
  await clickPresentationButton(services);
  await waitMobileDepth(page, panel, side, 1);
  // These names describe entering an entity, not merely displaying its parent list:
  // practice = Services → practice (depth 2); service = → service (depth 3).
  const practice = side === 'reference'
    ? panel.locator('.site-mobile-menu__rows').getByRole('button', { name: /^Сімейні спори$/i }).first()
    : panel.locator('button[aria-haspopup="true"]').first();
  if (await practice.count() === 0) throw unavailable('Published menu has no practice with child services. Practice drill-down needs controlled populated data; existing practice links were not followed.');
  const practiceLabel = (await practice.innerText()).trim();
  await clickPresentationButton(practice);
  await waitMobileDepth(page, panel, side, 2);
  if (state === 'mobile-practice') return { selector, viewportScreenshot: true, menuDepth: 2, practiceLabel };
  const service = side === 'reference'
    ? panel.locator('.site-mobile-menu__rows').getByRole('button', { name: /^Аліменти$/i }).first()
    : panel.locator('button[aria-haspopup="true"]').first();
  if (await service.count() === 0) throw unavailable('Published practice has no service with child problems. Service/back-from-service state is not reproducible from these data; no terminal links were followed.');
  const serviceLabel = (await service.innerText()).trim();
  await clickPresentationButton(service);
  await waitMobileDepth(page, panel, side, 3);
  if (state === 'mobile-back') {
    const back = side === 'reference'
      ? panel.locator('.site-mobile-menu__breadcrumbs button').last()
      : panel.locator(':scope > ul > li > button:not([aria-haspopup])').last();
    await clickPresentationButton(back);
    await waitMobileDepth(page, panel, side, 2);
    return { selector, viewportScreenshot: true, menuDepth: 2, practiceLabel, serviceLabel, returnedFromService: true };
  }
  return { selector, viewportScreenshot: true, menuDepth: 3, practiceLabel, serviceLabel };
}

// Pinned Header.stories.tsx: compact stories exist only for 1440 and 1920.
// null means no approved story, not permission to interpolate or substitute 1440 at 1024.
export function storyForState(surface, state, width) {
  if (surface.id === 'header' && (state === 'sticky' || state === 'sticky-services')) {
    return width === 1920 ? 'site-vadym-header--compact-glass'
      : width === 1440 ? 'site-vadym-header--compact-1440' : null;
  }
  return surface.stories?.[width] ?? null;
}

async function stickyRoot(page, side, width) {
  if (side === 'reference') {
    if (![1440, 1920].includes(width)) throw unavailable('The pinned Storybook has no compact-header standard for this width.');
    const selector = '.site-header-compact';
    const root = page.locator(selector).first();
    if (await root.count() === 0) throw unavailable('Sticky reference requires compact-glass or compact-1440 story; a non-scrollable full-header story cannot verify it.');
    await root.waitFor({ state: 'visible' });
    return { root, selector };
  }
  const selector = '#sticky-header';
  const root = page.locator(selector).first();
  if (await root.count() === 0) throw unavailable('Release does not expose its expected sticky header.');
  const viewport = page.viewportSize();
  await page.mouse.move(Math.floor(width / 2), Math.max(200, (viewport?.height ?? 1080) - 20));
  await page.mouse.wheel(0, 500);
  const handle = await root.elementHandle();
  try {
    await page.waitForFunction(element => element?.hasAttribute('data-visible') && !element.inert, handle);
  } finally { await handle?.dispose(); }
  return { root, selector };
}

export async function applyState(page, surface, state, side, width) {
  const root = page.locator(side === 'reference' ? surface.referenceSelector : surface.targetSelector).first();
  if (state === 'default') return { selector: side === 'reference' ? surface.referenceSelector : surface.targetSelector };
  if (surface.id === 'footer') {
    await root.scrollIntoViewIfNeeded();
    const phone = root.getByRole('button', { name: /Показати номер|Показать номер|Show number/i }).first();
    const social = root.locator('a[aria-label="Telegram"]').first();
    if (state === 'phone-hover') await phone.hover();
    else if (state === 'phone-focus') await phone.focus();
    else if (state === 'phone-revealed' || state === 'phone-revealed-hover') {
      await phone.click();
      if (state.endsWith('hover')) await root.locator('a[href^="tel:"]').first().hover();
    } else if (state === 'social-hover') await social.hover();
    else if (state === 'social-focus') await social.focus();
    else if (state === 'link-focus') await root.locator('a').first().focus();
    else throw new Error('State has no safe adapter');
    return { selector: side === 'reference' ? surface.referenceSelector : surface.targetSelector };
  }
  if (state === 'services-open' || state === 'about-open') {
    if (width < 744) throw new Error('Desktop state is not applicable to mobile');
    const name = state === 'services-open' ? SERVICES : ABOUT;
    const control = root.getByRole('button', { name }).first();
    await openExpanded(page, control);
    return { selector: side === 'reference' ? surface.referenceSelector : surface.targetSelector, viewportScreenshot: true };
  }
  if (state === 'locale-open') {
    if (width < 744) throw unavailable('Mobile languages are inline; there is no locale-open dropdown state.');
    const name = side === 'reference' ? /^Змінити мову · (UA|RU|EN)$/i : /^(Мова|Язык|Language):\s*(UA|RU|EN)$/i;
    const control = root.getByRole('button', { name }).first();
    await openExpanded(page, control);
    return { selector: side === 'reference' ? surface.referenceSelector : surface.targetSelector, viewportScreenshot: true };
  }
  if (state === 'navigation-focus' || state === 'navigation-hover') {
    if (width < 744) throw new Error('Desktop state is not applicable to mobile');
    const control = root.getByRole('link', { name: /^(Головна|Главная|Home)$/i }).first();
    if (state.endsWith('focus')) await control.focus(); else await control.hover();
    return { selector: side === 'reference' ? surface.referenceSelector : surface.targetSelector };
  }
  if (['mobile-root', 'mobile-practice', 'mobile-service', 'mobile-back'].includes(state)) {
    if (width >= 744) throw new Error('Mobile state is not applicable to desktop');
    return mobileState(page, root, state, side);
  }
  if (state === 'sticky' || state === 'sticky-services') {
    if (width < 1024) throw unavailable('Release uses its main mobile/tablet header at this width, not a compact sticky bar.');
    const sticky = await stickyRoot(page, side, width);
    if (state === 'sticky-services') {
      await openExpanded(page, sticky.root.getByRole('button', { name: SERVICES }).first());
      return { selector: sticky.selector, viewportScreenshot: true };
    }
    return { selector: sticky.selector };
  }
  // Unknown states remain declared in coverage and NOT CHECKED, never disappear.
  throw new Error('No verified safe adapter for this state in this release');
}

export function applicable(surface, state, width) {
  if (surface.id !== 'header' || state === 'default') return true;
  if (state.startsWith('mobile')) return width < 744;
  if (['services-open', 'about-open', 'navigation-focus', 'navigation-hover', 'locale-open'].includes(state)) return width >= 744;
  return width >= 1024;
}
