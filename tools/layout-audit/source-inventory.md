# Header, menus and footer: source inventory

Read-only source inspection date: 2026-12-05. No application files, runtime settings, CMS content or publications were changed by this inventory.

## Revision provenance

The local repository is `G:/работа/Actum/develop/site-front`, remote `https://github.com/re-actum/site-front.git`.

| Reference | Locally observed commit | Meaning |
| --- | --- | --- |
| Working checkout `develop` | `8e76d3515ac8a244b5777af251a9fcde77cff92e` | Old skeleton; **not** a suitable implementation under test |
| Initial cached `origin/develop` | `505fd9483c187e07eef8934a4225733dad8bbd1f` | Historical inventory input only; superseded below |
| Initial cached `origin/release` | `024be65fa922e1a2ce3f8ee5c77bc0070c4d7a06` | Historical inventory input only; superseded below |
| Exact release source for this audit | `4401bd4ae5ee29b3792105c64ab25036be6d8d74` | Root-agent deployment verification maps release image to Cloud Build `f3d821e3-94e1-4bd3-b826-f001c099615b` and this source SHA; source independently read from local git objects |
| Refreshed `origin/develop` | `147445c93dc15bf46936d4ba77d8abd8cac7fba1` | Locally observed after root-agent fetch; not itself evidence of the deployed develop build |
| Pinned Storybook source | `8285ddb5803c07341d96161dc38a50fb89aece44` | Root-agent identified story-erp reference; deployment/artifact evidence belongs to the audit lock, not this source scanner |

All current source references below refer to exact release `4401bd4ae5ee29b3792105c64ab25036be6d8d74` unless stated otherwise. Inspect them with `git show <commit>:<path>`. This inventory did not make cloud API calls; the root agent owns deployment verification evidence. The script only attests to the requested immutable source commit and must not independently claim it is deployed.

## Applicable repository constraints

Read `AGENTS.md`, `components/AGENTS.md` and `tests/AGENTS.md` from the inspected revision before touching site-front. In particular:

- Site-front prohibits a local `npm run build`; production builds are assigned to CI. It also requires approval before dependency additions/updates.
- Existing Playwright snapshots are macOS baselines. Do not overwrite them with Windows images or automatically accept changed pixels.
- Existing e2e configuration runs Chromium against a **development server** at `http://localhost:3001`. It must not be represented as a production performance audit.
- Imports from another component directory must use its public barrel. Server components are the default; interactive leaves own state.
- `app/globals.css` is the token source. Breakpoints are 360, 744, 1024, 1440, 1600, 1920 CSS px.

This audit's independent harness can reside in CMS without changing these application files or their existing snapshots.

## Actual rendering chain and reuse

Public home routes `app/(uk)/page.js`, `app/(ru)/ru/page.js`, `app/(en)/en/page.js` import `renderPublicPageRoute` (line 4) and call it (line 16).

- Public page: `shared/routes/publicPageRoute.js:300` renders `AppShell`.
- Preview: `shared/routes/signedPreviewRoute.jsx:130` calls `renderPublicPagePreview`; `shared/routes/publicPageRoute.js:180` and `:205` render the **same** `AppShell`.
- `components/layout/AppShell.jsx:33` renders `Header`; `:40` renders `StickyHeader`; `:48` renders `Footer`.
- Header export: `components/header/index.js:1` → `Header.jsx`.
- Footer export: `components/footer/index.js:1` → `Footer.tsx`.

There is no separate homepage-specific or preview-specific header/footer implementation in this inspected route chain. `Header` and `StickyHeader` are intended layout variants, not proof of accidental cloning. Both reuse `HeaderNavItem`, `HeaderServicesMenu`, `HeaderRevealPhone`, locale controls and `resolveHeaderData`.

The TypeScript-AST audit establishes five cross-directory imports that bypass the public component barrel required by the pinned AGENTS rules:

- `components/layout/AppShell.jsx:3` → `@/components/header/StickyHeader`.
- `components/header/HeaderContactButton.jsx:3-4` → `lead-form/LazyLeadFormDialog` and `lead-form/useLeadFormDialog`.
- `components/header/HeaderMessengerButton.jsx:4-5` → the same two internal lead-form modules.

These are source-level import-boundary findings, not evidence of visual failure or duplicated header/footer markup. Lazy loading must be preserved if a developer later reconciles the public exports with the rule; this audit does not refactor these imports. `components/header/index.js` currently exports only `Header`.

## Components, styling and local dependencies

| Surface | Real implementation | Styling / shared dependencies |
| --- | --- | --- |
| Main header | `components/header/Header.jsx` | `Header.module.css`, `HeaderNav.module.css`, Tailwind utilities, `next/image`, `AppLink` |
| Sticky header | `components/header/StickyHeader.jsx` | Shared nav classes and `StickyHeader.module.css` |
| Sticky lifecycle | `components/header/StickyHeaderController.jsx` | IntersectionObserver, `#sticky-header`, `[data-sticky-header-marker]`, document visibility attribute; cleanup disconnects observer |
| Desktop about dropdown | `HeaderDropdownMenu.tsx`, `useHeaderDropdown.ts` | `HeaderDropdownMenu.module.css`, shared nav styles |
| Desktop services menu | `HeaderServicesMenu.jsx`, `HeaderServicesPanel.tsx`, `HeaderServicesList.tsx`, `useHeaderServicesMenu.ts` | `HeaderServicesMenu.module.css`, `useHeaderScrollLock.ts` |
| Mobile drill-down menu | `HeaderMobileMenu.tsx`, `useHeaderMobileMenu.ts`, `headerMobileMenu.normalize.ts` | `HeaderMobileMenu.module.css`, shared scroll lock |
| Locale dropdown | `HeaderLocaleDropdown.jsx`, `HeaderLocaleLinks.tsx` | `HeaderLocaleDropdown.module.css` |
| Footer | `components/footer/Footer.tsx`, `footer.normalize.ts`, `footerNavigation.utils.ts` | `Footer.module.css`, `Container`, `AppLink`, `next/image` |
| Footer phone reveal | `components/footer/FooterPhone.tsx` | Same footer CSS; local state and focus on revealed link |

Global CSS and root font classes are essential for a representative component host. `shared/layout/RootLayoutShell.jsx` applies `montserrat.className` and both CSS font variables. `shared/layout/rootLayout.config.js:8` declares Montserrat weights 300/400/500/600/700/800 with Cyrillic and Latin; `:15` declares local Helvetica Neue Bold. Mounting components without these assets/classes is not equivalent to the site's rendering.

Static image assets live under `public/images/header/` and `public/images/footer/`. Existing image URLs and matching actual font binaries must be retained in a fixture host. Do not use a fallback font while claiming pixel conformity.

## Selector and scenario plan

Prefer semantic locators and `aria-controls`; generated CSS module hashes and React-generated IDs are not stable selectors.

```json
{
  "siteRoot": "#site-content",
  "mainHeader": "#site-content > header",
  "footer": "#site-content > footer",
  "stickyHeader": "#sticky-header",
  "stickyMarker": "[data-sticky-header-marker]",
  "desktopNavigation": "header nav[data-section-nav-anchor]",
  "servicesTrigger": {
    "within": "header nav[data-section-nav-anchor]",
    "accessibleName": "Послуги / Услуги / Services, from matched fixture",
    "release": "button; [data-services] > button within desktop nav",
    "develop": "button",
    "panel": "element whose id equals trigger aria-controls"
  },
  "mobileMenuTrigger": {
    "within": "header",
    "role": "button",
    "names": ["Відкрити навігацію", "Открыть навигацию", "Open navigation"],
    "panel": "element whose id equals trigger aria-controls"
  },
  "mobileMenuClose": {
    "role": "button",
    "names": ["Закрити навігацію", "Закрыть навигацию", "Close navigation"]
  },
  "footerPhone": {
    "within": "footer",
    "role": "button",
    "names": ["Показати номер", "Показать номер", "Show number"]
  }
}
```

On a component-only host use the component's top-level `header` / `footer`, not `#site-content` unless the actual `AppShell` is mounted.

Services panel is absolutely positioned beyond the header's normal height. Capture it separately or take a union crop including trigger and panel. A screenshot clipped to the header root's bounding box can silently omit the open menu.

States to cover independently: header closed; desktop about dropdown; desktop services open with first and a later practice selected; sticky visible after scroll; sticky services open; mobile menu root, services/practice/service drill-down and back; locale open; keyboard focus; footer phone hidden/revealed; footer link and social hover/focus. No route navigation, calls, social clicks or real form submission are necessary to capture these states.

At 744 px the primary nav becomes visible and the mobile burger is hidden. At 1024 px desktop phone/hours and sticky-header behavior change. Test immediately around declared breakpoints; don't treat viewport emulation as a real-device test.

## Matched data and safe mock boundary

The real Header accepts `data`, `hasContactButton`, `legalLinks`, `locale`, `localeLinks`; Footer accepts `data`, `locale`. `AppShell` accepts `siteLayoutData`, `localeLinks`, `siteForms`, `children`.

```js
const headerData = {
  navigation: [
    { key: 'home', kind: 'link', label: 'Головна', href: '/' },
    { key: 'about', kind: 'dropdown', label: 'Про нас', href: null,
      children: [{ key: 'about-page', label: 'Про нас', href: '/about' }] },
    { key: 'services', kind: 'mega_menu', label: 'Послуги', href: '/services' },
    { key: 'lawyers', kind: 'link', label: 'Адвокати', href: '/team' },
    { key: 'career', kind: 'link', label: 'Кар’єра', href: '/career' },
    { key: 'contacts', kind: 'link', label: 'Контакти', href: '/contacts' }
  ],
  servicesMenu: { items: [
    { id: 'p1', type: 'practice', label: 'Практика', href: '/services/p1', children: [
      { id: 's1', type: 'service', label: 'Послуга', href: '/services/p1/s1', children: [
        { id: 'r1', type: 'problem', label: 'Проблема', href: '/services/p1/s1/r1', children: [] }
      ] }
    ] }
  ] },
  phonePrimary: '+380000000000', phoneDisplay: '+38 000 000 00 00',
  workTime: { from: '08:00', to: '22:00' }
};
const localeLinks = [
  { locale: 'uk', label: 'UA', href: '/', isCurrent: true },
  { locale: 'ru', label: 'RU', href: '/ru', isCurrent: false },
  { locale: 'en', label: 'EN', href: '/en', isCurrent: false }
];
const footerData = {
  practices: { title: 'Практики', items: [{ label: 'Практика', href: '/services/p1' }] },
  navigation: headerData.navigation,
  phonePrimary: headerData.phonePrimary, phoneDisplay: headerData.phoneDisplay,
  workTime: headerData.workTime,
  legalLinks: [{ type: 'sitemap', label: 'Карта сайту', url: '/sitemap' }],
  settings: { copyright: { prefix: 'ACTUM', year: 2026 }, socialUrls: {} }
};
```

This is an illustrative safe shape, **not an approved Storybook fixture**. For pixel comparison replace its exact labels, quantities, URLs/assets, ordering and optional fields with the pinned story data. A minimal fixture tests mechanics, not visual equivalence to a different story.

Important: public layout and page CMS calls execute server-side. Browser `page.route()` cannot replace those SSR requests on the deployed site:

- `shared/cms/cmsPublicLayout.api.js:12`: `GET /api/public/layout?locale=uk`.
- `shared/cms/cmsPublicPages.api.js:15`: `GET /api/public/pages/by-route?route=/` (may additionally include `formsContract=2`).
- `shared/routes/publicPageRoute.js:53` calls the layout reader; page output consumes those results before delivery to the browser.

Safe matched-data options: import real components into an isolated controlled host and pass story-equivalent props; or use a local production fixture host whose CMS HTTP boundary points to a local mock server. Do **not** edit CMS data, intercept/replace authenticated server credentials, mutate deployed DOM to disguise content differences, or label an unmatched live homepage screenshot as pixel-equivalent.

Preview layout comes from `GET /api/admin/site-layout/preview` through the server-side reader (`shared/cms/cmsPreview.api.js:59`). Signed preview uses the bundle's `siteLayout` (`shared/routes/signedPreviewRoute.jsx:138`). Do not call privileged write endpoints or invent preview tickets. Live preview accessibility remains a separate coverage condition.

## Existing tests and helpers

- `tests/unit/footer.test.jsx`: optional practice/legal/social groups, order, localized phone reveal and focus.
- `tests/unit/footer-navigation.test.js`, `footer-shell-navigation.test.jsx`: navigation normalizing and shell behavior.
- `tests/unit/header-services-levels.test.jsx:16-65`: pure practice → service → problem fixture builders; tests all three menu variants.
- `tests/unit/header-about-dropdown.test.jsx`: desktop and sticky dropdown variants.
- `tests/unit/header-locale-switch.test.jsx`, `header-reveal-phone.test.jsx`, `sticky-header-controller.test.jsx`.
- `tests/e2e/about-geometry.spec.js:114-124`: header height against the global header-height CSS variable.
- `tests/e2e/visual-baseline.spec.js`: existing page drift screenshots, not independent Storybook conformity.

The cached release uses Next 16.4.6, React/ReactDOM 19.2.0, Tailwind 4.3 and Playwright test ^1.59.1; consult the actual pinned lockfile for exact installed dependency versions. Jest is available for component logic. Existing JS DOM tests cannot attest layout or browser memory.

## Develop differs from release

The initial cached references differed in 20 header/footer files. That was stale-source inventory and is not the comparison used by the current audit. Exact release `4401bd4` versus refreshed develop `147445c` differs in two inspected files: `components/header/HeaderServicesPanel.tsx` and `components/header/HeaderServicesMenu.module.css`. Therefore a develop pass still cannot establish a release pass.

Exact release `useHeaderServicesMenu.ts:13` sets a 1000 ms hover-open delay while click remains an immediate toggle. Measure hover and click scenarios separately and record intentional delay rather than silently subtracting it from a measured end-to-end response. Any budget exception would need a documented decision; source intention alone does not amend the approved audit budget.

## Two Storybook references must not be conflated

The approved-reference context mentions `story-erp-865011807785.europe-central2.run.app` with `site-vadym-header` stories; the root agent has now identified source `8285ddb5803c07341d96161dc38a50fb89aece44` for this baseline. Release `docs/design-system.md` additionally points to `https://storybook-site.023462346.xyz`, a separate private catalog that imports site-front source and displays its source commit.

An auto-generated catalog of the implementation is not automatically the independently approved visual oracle. Do not substitute it for the pinned story-erp artifact. This inventory did not access either deployment and does not establish their equivalence.

## Automated source check

`architecture.mjs` reads immutable git blobs in one read-only `git cat-file --batch` call, parses JavaScript/TypeScript/JSX with an existing TypeScript installation, and records source lines. It does not inspect a dirty checkout as if it were the commit. It supports alias/relative imports, re-exports, literal lazy imports, and public barrels. Unresolved imports or required files are `not_checked`, not proof of unused code. Exact non-trivia JSX token clones are recommendations only.

Example (paths may be changed to an available existing TypeScript installation):

```powershell
node tools/layout-audit/architecture.mjs --repo 'G:/работа/Actum/develop/site-front' --revision 4401bd4ae5ee29b3792105c64ab25036be6d8d74 --modules-dir 'G:/работа/Actum/develop/CMS/.worktrees/about-header-disclosure-backend/node_modules' --output 'outputs/layout-audit-2026-12-05/architecture.json'
$env:LAYOUT_AUDIT_MODULES_DIR='G:/работа/Actum/develop/CMS/.worktrees/about-header-disclosure-backend/node_modules'
node --test tools/layout-audit/architecture.test.mjs
```

Exit codes: 0 = declared checks passed; 1 = proven scoped rule violation; 2 = missing inputs/tool failure/not checked. The first exact-release source run analyzed 637 source modules, found the five boundary discrepancies above, and confirmed shared-shell reuse. Thirteen controlled self-tests passed. Full runtime reachability, bundle attribution, design-token compliance and approximate semantic clones remain outside this source check; it cannot establish the whole architecture/performance axis alone.
