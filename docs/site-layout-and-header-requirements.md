# Site Layout, Header, And Contact Settings Requirements

This document fixes the first release decision for site-wide layout data.

## Authoring Contract Update

Decision date: 2026-10-04.

The target authoring lifecycle for editable `site_header` and `site_footer` content follows
[Section Authoring and Publication Contract](section-authoring-versioning-contract-2026-10-04.md).
It supersedes conflicting draft/copy/rollback/publication wording here. The target is not yet a claim
about deployed behavior: legacy draft/published records and endpoint names remain compatibility facts
until the coordinated backend/frontend upgrade.

The working form is local until explicit Save. Viewing history or taking any saved editable authoring
version of the same section as its basis does not create a stored copy. Saved history is read-only.
Ordinary publication activates the selected saved content id and records a publication event instead
of copying identical content into another version. Section restoration uses working form → Save →
publish. No-op/unchanged-content policy is governed by the central contract, not this layout document.

This update does not widen editable fields, implement the header flags, version the non-versioned
contact settings, give runtime blocks a draft lifecycle, or move layout content into page snapshots.

## Core Decision

Header, footer, footer practices, and contact settings are layout-level data.
They must not be copied into every page snapshot.

[Ready public delivery, stage 1](public-ready-delivery-specification-2026-12-17.md) defines
the target serving model. Current runtime data means the effective published result for
the locale, not a requirement to rebuild navigation on each visitor request.

The public frontend reads two separate payloads:

- page payload: published content for the current page;
- layout payload: shared header/footer/contact data for the current locale.

Example:

```http
GET /api/public/layout?locale=uk
GET /api/public/pages/by-route?route=/contacts
```

CMS admin also has a layout preview endpoint:

```http
GET /api/admin/site-layout/preview?locale=uk
```

Admin preview returns the same layout shape, but uses the latest global section
editor state where a draft exists. It is intended for the CMS interface, not for
public rendering.

For the CMS header editor there is also a screen-level workbench endpoint:

```http
GET /api/admin/site-layout/header-workbench?locale=uk&historyLimit=20&historyOffset=0
```

It is a convenience startup payload for the header screen. It does not replace
the draft/publish/history endpoints; it groups the current `site_header` editor
state, layout preview, relevant diagnostics, contact settings, history, and
action endpoints in one response.

For the CMS footer editor there is a matching screen-level workbench endpoint:

```http
GET /api/admin/site-layout/footer-workbench?locale=uk&historyLimit=20&historyOffset=0
```

It is a convenience startup payload for the footer screen. It does not replace
the global section draft/publish/history endpoints; it groups the editable
`site_footer` editor state, the read-only `site_footer_practices` diagnostics
state, layout preview footer payload, contact settings, legal document media
policy, footer history, and action endpoints in one response.

Page snapshots remain the source of truth for page-specific content: SEO, title,
body sections, page price, FAQ, lawyers/reviews/runtime blocks, and other page
sections.

Layout payload is the source of truth for:

- `site_header`;
- `site_header_services_menu`;
- `site_footer_practices`;
- `site_footer`;
- `site_contact_settings`.

Changing layout-level data must not republish all pages. Later the backend will
trigger frontend/CDN revalidation for layout tags or layout HTML cache.

## Admin Menu Placement

The CMS sidebar should show layout/global items in the `global_sections` group
("Глобальные" in the UI), but the group is mixed by design:

- `site_header`: versioned global section;
- `site_footer_practices`: read-only runtime global diagnostics workbench, without editable version history;
- `site_footer`: versioned global section;
- `global_price`: versioned global section and page snapshot source;
- `site_contact_settings`: non-versioned site settings item.

`site_contact_settings` must use `kind = "site_settings"` and target
`site_settings_editor`, not `global_section_editor`. It is placed next to
header/footer because it affects the same public layout, but frontend must not
show draft/publish/history controls for it.

## `site_contact_settings`

`site_contact_settings` is not a section.

It is a simple site settings record for small operational data used by several
parts of the website.

It stores:

- primary phone;
- display phone;
- work time `{ from, to }`;
- `updatedAt`;
- `updatedBy`.

It does not have:

- draft;
- publish;
- section version history;
- rollback;
- inheritance;
- page snapshot refs;
- stale state.

It is used by:

- header;
- footer;
- contacts page;
- CTA/forms;
- other public places that need the same phone or work time.

Rule: site settings must not become a content dump. They are only for small
global operational values that are shared across multiple layout/page surfaces
and do not need authoring lifecycle.

## `site_header`

`site_header` is a layout-level global section with a normal global section
workflow:

- local working form, persisted only by explicit Save;
- publication of a selected saved content version;
- read-only saved content history and publication history;
- taking a saved version as the basis of a working form, without an immediate persisted copy;
- diagnostics.

This is the target workflow. The current draft/published persistence split and mutation endpoint names
remain legacy compatibility details until the central authoring contract is implemented.

Only minimal UI flags are versioned in the editable content:

```ts
{
  searchEnabled: boolean;
  contactButtonEnabled: boolean;
}
```

Everything else is read-only/system/runtime in the editor and public layout
payload:

- top-level navigation;
- about dropdown;
- services mega menu;
- phone and work time from `site_contact_settings`;
- language policy;
- mobile actions derived by frontend.

The global section editor response must expose three clear content layers:

- `readonlyContent`: navigation contract, services menu policy, labels, contact
  settings source, and editable field descriptions;
- `editableContent`: only the saved editable values that frontend may use as a basis and send back;
- `workingContent`: merged content for current editor display.

The response field `workingContent` is not the unsaved client working form. It contains read-only
decoration as well as editable data and must never be copied wholesale into a Save payload. Viewing
history uses the selected saved version's editable fields without replacing the unsaved working form;
taking it as a basis deliberately replaces that form only with the required unsaved-change protection.

`readonlyContent` also exposes explicit related endpoints so the CMS frontend
does not have to hardcode hidden relationships:

```ts
{
  layoutPreview: {
    endpoint: "/api/admin/site-layout/preview?locale=uk",
    usesLatestDrafts: true
  },
  publicLayout: {
    endpoint: "/api/public/layout?locale=uk",
    usesPublishedVersions: true
  },
  contactSettings: {
    source: "site_contact_settings",
    editableIn: "site_contact_settings",
    endpoint: "/api/admin/site-settings/contact",
    target: {
      kind: "site_settings_editor",
      settingsKey: "contact"
    },
    fields: ["phonePrimary", "phoneDisplay", "workTime"]
  }
}
```

The frontend must save only `editableContent` fields for `site_header`.
Editor/public display may apply backend defaults for missing legacy values
(`searchEnabled: true`, `contactButtonEnabled: true`) so an empty stored header
can still render as a valid default header. Draft saving remains strict: the
frontend must send both boolean fields explicitly, and invalid/missing saved
values are rejected with diagnostics.

### Header Workbench API

The CMS frontend should open the header screen with:

```http
GET /api/admin/site-layout/header-workbench?locale=uk
```

The response uses `schemaVersion = "cms.header-workbench.v1"` and contains:

- `section`: the normal `site_header` editor response;
- `publishedContent`: current published `site_header` public-content payload for comparing draft/admin
  preview with the version active on the public side;
- `layoutPreview.header`: rendered preview data for navigation, services menu,
  language policy, contact button, and enabled header flags;
- `contactSettings`: current phone/work-time settings and their diagnostics;
- `history`: `site_header` version history for the right-side version list;
- `workbench`: frontend hints that say which response parts are editable and
  which are read-only;
- `endpoints`: existing compatibility API endpoints for save draft, validate, publish, rollback,
  draft-from-version, public-content, layout preview, and contact settings;
- `diagnostics`: header, navigation, services menu, and contact settings
  diagnostics grouped for screen-level indicators.

The frontend must treat `workbench.editableSource = "section.editableContent"`
as the only payload that can be sent to the header draft endpoint. The services
menu, system navigation, language policy, phone, and work time are displayed
from read-only/runtime sources and are edited through their own flows if
applicable.

Use `publishedContent.workingContent` only for the "current site" comparison
state. Do not use it as form state; the editable form still comes from
`section.editableContent`.

Header actions do not need screen-specific wrapper endpoints. The workbench response exposes
`workbench.refreshAfterActions` with the same header workbench URL. After an actual server action,
refresh server-owned data without silently replacing the unsaved working form. Validation failures,
contact-setting updates, and read-only history selection must not discard local edits.

Legacy `rollback` and `draft-from-version` entries describe the existing compatibility API, not target
UI operations. The target “Take as basis” action reads a saved editable version and prepares a local
form; it does not invoke either mutation endpoint. Save and publish remain explicit separate actions.

The global section validate response for `site_header` returns both generic
`validation` and header-specific `diagnostics`. The visible CMS form should use
`diagnostics` for field indicators.

### Top-Level Navigation

Top-level header navigation is system-owned and not editable in the first
release:

- `home`;
- `about` dropdown;
- `services` mega menu;
- `lawyers`;
- `career`;
- `contacts`.

The `about` dropdown contains system links:

- about;
- blog;
- media;
- cases.

If a system link's destination page is not published, the public layout keeps
the link but marks it as disabled, returns `href: null`, and emits admin diagnostics.
The About dropdown container follows the availability rule below, not the
publication state of the About page alone.

#### About Dropdown Interaction Contract

Decision date: 2026-11-05. This clarification supersedes any interpretation of
the top-level About item as a page link or a link with a separate arrow action.
It does not remove or change the standalone About page.

The entire top-level About label and chevron are one disclosure control:

- it only opens/closes the submenu, on desktop, sticky header, and mobile;
- it is a `button` with `type="button"`, not an anchor or router link;
- it has no navigation URL: public/admin layout return `kind: "dropdown"` and
  `href: null` for this parent;
- it must not navigate to `/about`, change the route/hash, or redirect on click,
  touch, Enter, or Space. Hover may supplement, but not replace, explicit activation.

The submenu has exactly these four system-owned links, in this order:

| Key | Ukrainian label | National Ukrainian route |
| --- | --- | --- |
| `about` | Про нас | `/about` |
| `blog` | Блог | `/blog` |
| `media` | Ми в ЗМІ | `/media` |
| `cases` | Наші справи | `/cases` |

Russian and English use the existing localized labels and published routes from
layout data. Do not hardcode Ukrainian paths in frontend components. The About
page keeps `/about`, `/ru/about`, and `/en/about`; only the parent control stops
being a link. Footer links and page links to About are unchanged. Removing
`cases` from this submenu would be a separate product-scope change.

Children retain their individual publication checks. Unpublished children stay
in their fixed position with `disabled: true` and `href: null`; they must not
navigate or receive a fabricated fallback URL. The parent has
`disabled: false` when at least one child is enabled. If all four children are
disabled, the parent remains present with `disabled: true`. Do not require a
published `/about` page to open a menu whose Blog, Media, or Cases link is available.
Do not emit a missing-page warning for the container as if it were a second About
link; retain the appropriate diagnostics for its actual children.

The disclosure exposes `aria-expanded` and `aria-controls`. Enter/Space toggle
it, Tab reaches enabled child links, and Escape closes it and returns focus to
the trigger. Closing an outside-click menu must not steal focus from the clicked
control. Activating a child closes the menu and follows that child's URL. Keep
the existing page-owned active-navigation key `about` for About/Blog/Media/Cases.

#### Implementation Owners And Acceptance

- CMS-back (our task): correct the system navigation registry/read-only metadata
  and `SiteLayoutService.resolveNavigation`. Model the parent as a container,
  not an About page destination; return `href: null` consistently from public
  layout and admin preview/workbench. Derive parent availability from children.
  Keep the four child page bindings, routes, labels, diagnostics, and active-key
  policy. Cover every locale, About-unpublished/Blog-published, all-unpublished,
  stable child order, and public/admin parity with regression tests.
- Site-front (Yuriy): implement the disclosure in the shared header navigation
  and mobile variant, including the sticky header. Use backend `children` and
  their availability instead of drawing only an arrow next to an About link.
  Never navigate using the parent's `href`, including while an older backend
  still returns `/about`. Accept both legacy non-null and corrected null parent
  URLs. Cover pointer/touch, keyboard/focus, disabled links, all locales, route
  changes, mobile/desktop/sticky rendering, and no regression in Services.
- CMS-front (Yuriy, only if needed): ensure the read-only header preview describes
  a dropdown container without a parent destination. Do not introduce editable
  navigation, URL fields, or another authoring/publication flow. No CMS-front
  code change is needed if it already renders these backend fields correctly.

Roll out the compatible site-front behavior before switching the backend parent
URL to null, or coordinate the releases so existing link-only rendering is not
left with a null URL. This document records requirements, not completed code or
deployment. Navigation is system-owned: this change requires no SQL migration,
page republication, or saving/publishing a new `site_header` content version.
The Services mega-menu has its own availability contract below; its optional
catalog link is separate from opening the menu.

### Services Mega Menu

The `services` mega menu is always national for the first release. It does not
change by current regional page.

It contains:

- practices;
- services;
- problems.

Inclusion rules:

- practice: `show_on_site = true`, has label, has slug, has published page;
- service: `show_on_site = true`, `service_cond = true`, has label, has slug,
  has parent practice, has published page;
- problem: `show_on_site = true`, has label, has slug, has parent service and
  practice, has published page.

If an enabled object is missing label/slug/parent/published page, public layout
omits it from the mega menu and admin diagnostics warn about the issue.
Exception: a problem without its own slug is an expected text-only object, not
a standalone-page candidate. Omit it before checking menu-candidate inputs;
its absence produces no menu warning/error and does not require creating a page.
This includes null, empty and whitespace-only slugs. Existing reference-data
validation outside the menu is not weakened.

Frontend owns visual column layout. Backend returns a structured tree, not
columns.

#### Services Availability And Diagnostics: 2026-11-12

This clarification supersedes treating the Services container's availability as
the publication state of the catalog page alone.

- `header.navigation` keeps the `services` item with `kind: "mega_menu"`.
- Its `disabled` is false exactly when `header.servicesMenu.items` has at least
  one available root item. An available practice is enough even without children.
  An empty tree disables disclosure, even when the catalog itself is published.
- Its `href` is the published catalog URL in the requested locale, or null when
  that catalog is unavailable. Do not fabricate `/services` or another language's
  URL to make disclosure work. Catalog navigation and menu opening are independent.
- An unavailable catalog does not produce
  `SITE_HEADER_SYSTEM_PAGE_NOT_PUBLISHED` for `navigation.services`: it is not a
  prerequisite for opening a non-empty menu. Other navigation diagnostics remain.
- The tree still contains only visible, labeled, routable, published nodes in the
  requested locale, attached to available parents. Ordering and the three levels
  practice -> service -> problem are unchanged; drafts never become menu links.
- Slugless problems are not missing-content tasks. Do not generate or publish
  their pages, invent slugs, or list them as warnings in the menu preview.
  Genuine diagnostics for standalone-page candidates remain visible.

CMS-front displays the readonly current user-facing tree from
`GET /api/admin/site-layout/header-workbench?locale=uk|ru|en`, using
`layoutPreview.header.servicesMenu.items`. Show real candidate diagnostics from
`layoutPreview.diagnostics.servicesMenu`, including `issues`, `errorCount` and
`warningCount`. `readonlyContent.servicesMenu` is policy metadata, not the tree.
This is current runtime data, not historical content of a selected header version.
Refreshing it must not replace unsaved header settings.

Site-front must allow the Services disclosure when the item is not disabled and
the supplied tree is non-empty, including when `href` is null. Remove any
requirement for a catalog URL in the disclosure condition. Respect disabled state
on desktop, sticky and mobile; use only supplied URLs for actual navigation.
This clarification does not add an "All services" link or change catalog routes.

Acceptance: exercise every combination of catalog publication and publication of
the practice/service/problem chain in UK/RU/EN. Public layout, admin preview and
header workbench must agree. With a published practice and unpublished catalog,
the tree opens and the catalog URL remains null; with an empty tree it cannot open.
Null/empty/whitespace problem slugs generate no menu diagnostics, while genuine
missing parent/label/route and unpublished page diagnostics remain for eligible
candidates. Source changes apply on the next layout read, without header Save,
page republication, SQL migration, or changes to runtime flags.

### Search

Search is only a UI trigger in the first release:

```ts
searchEnabled: true
```

Search API/indexing is a separate future task.

### Contact Button

Agreed target (2026-11-18): layout owns the button, not the form content. Its
modal and the in-page client form use the same independently published form for
the page language; enabling one placement does not enable the other. See the
[three-form assembly and transition specification](independent-public-forms-2026-11-18.md).

The header contact button opens a frontend callback/contact modal:

```ts
{
  type: "callback_modal",
  label: "Зв'язатись"
}
```

The label is code-owned by locale in the first release.

### Languages

Layout payload exposes language policy only:

```ts
{
  locales: ["uk", "ru", "en"],
  defaultLocale: "uk"
}
```

Concrete alternate-language links are page context and must come from page
payload. If the current page is not published in another locale, the language is
shown disabled.

### Active Navigation

The active top-level navigation key comes from page payload, not layout payload.

Examples:

- generated practice/service/problem pages: `services`;
- lawyers list and lawyer profile: `lawyers`;
- contacts page: `contacts`;
- about/blog/media/cases: `about`.

## `site_footer_practices`

`site_footer_practices` is a layout-level read-only global workbench.

It is powered by practice reference data and public page availability.

It does not store or version the rendered practice list. Public layout contains
only valid/published links. Admin diagnostics explain omitted practice links.
It has no editable working form, Save, publish, or restore controls. The authoring lifecycle update
does not change that runtime boundary.

Its editor `readonlyContent` exposes:

```ts
{
  layoutPreview: {
    endpoint: "/api/admin/site-layout/preview?locale=uk",
    usesLatestDrafts: true
  },
  publicLayout: {
    endpoint: "/api/public/layout?locale=uk",
    usesPublishedVersions: true
  },
  practiceSource: {
    source: "reference_data",
    resource: "practices",
    endpoint: "/api/admin/reference/practices",
    filters: { showOnSite: true },
    labelField: "translations.{locale}.menuTitle",
    routeField: "sourceFields.sourceSlug",
    editable: false
  }
}
```

### Footer Workbench API

The CMS frontend should open the dedicated footer screen with:

```http
GET /api/admin/site-layout/footer-workbench?locale=uk&historyLimit=20&historyOffset=0
```

The response uses `schemaVersion = "cms.footer-workbench.v1"` and contains:

- `footerSection`: the normal editable `site_footer` editor response;
- `footerPracticesSection`: the read-only `site_footer_practices` editor response;
- `footerPublishedContent`: current published `site_footer` public-content payload;
- `footerPracticesPublishedContent`: current published/runtime `site_footer_practices` public-content
  payload;
- `layoutPreview.footer`: rendered footer preview data using latest available
  draft/editor state;
- `contactSettings`: current public phone/work-time settings;
- `mediaPolicy`: legal PDF constraints and media endpoints from the footer registry;
- `history`: `site_footer` version history for the right-side version list;
- `workbench`: frontend hints that identify editable and read-only response parts;
- `endpoints`: existing compatibility API endpoints for footer save draft, validate, publish,
  rollback, draft-from-version, footer public-content, footer practices view,
  footer practices public-content, layout preview, contact settings, media list,
  and media upload;
- `diagnostics`: footer, footer practices, and contact settings diagnostics
  grouped for screen-level indicators.

The frontend must treat `workbench.editableSource =
"footerSection.editableContent"` as the only object that can be sent to the
`site_footer` draft endpoint. Footer practices, footer navigation, phone,
work time, labels, copyright, sitemap route, and media policy are displayed
from read-only/runtime/settings sources and must not be posted as footer draft
content.

Use `footerPublishedContent.workingContent` and
`footerPracticesPublishedContent.workingContent` for the "current site"
comparison state. The editable footer form still comes only from
`footerSection.editableContent`.

Footer actions do not need screen-specific wrapper endpoints. The workbench response exposes
`workbench.refreshAfterActions` with the same footer workbench URL. Refresh server-owned data after
actual server actions, but preserve unsaved editable content through history viewing, validation
errors, contact-setting updates, and media uploads. Form replacement requires the central contract's
unsaved-change protection. Legacy `rollback` and `draft-from-version` endpoints must not be used merely
to create the target local working form from a saved version.

## `site_footer`

`site_footer` is a layout-level editable global section for footer-owned
settings.

It declares `localeScope = "shared"`. Social URLs, legal document refs, saved content versions,
publication state, and history are one site-wide lifecycle. The locale query on
editor/workbench/layout endpoints remains meaningful only for localized
read-only labels, practices, navigation, and preview routes. CMS must not show
separate editable footer versions for `uk`, `ru`, and `en`.

Editable content:

```ts
{
  socialUrls: {
    telegram?: string | null;
    youtube?: string | null;
    instagram?: string | null;
    facebook?: string | null;
    whatsapp?: string | null;
  };
  legalDocuments: {
    privacyPolicyMediaId: string | null;
    offerContractMediaId: string | null;
  };
}
```

`site_footer` no longer owns work time. Work time is read from
`site_contact_settings`.

Footer legal PDF files use media records with `usageType = "legal_document"`.
The same selected privacy and offer files are used in every locale. Missing
legal files are warnings. Invalid media records are errors. Visible legal link
labels remain localized and code-owned.

Its editor `readonlyContent` exposes:

```ts
{
  layoutPreview: {
    endpoint: "/api/admin/site-layout/preview?locale=uk",
    usesLatestDrafts: true
  },
  publicLayout: {
    endpoint: "/api/public/layout?locale=uk",
    usesPublishedVersions: true
  },
  contactSettings: {
    owner: "site_contact_settings",
    editable: false,
    endpoint: "/api/admin/site-settings/contact",
    target: {
      kind: "site_settings_editor",
      settingsKey: "contact"
    },
    fields: ["phonePrimary", "phoneDisplay", "workTime"]
  },
  legalDocumentsPolicy: {
    usageType: "legal_document",
    mediaMetaEndpoint: "/api/admin/media/meta",
    mediaListEndpoint: "/api/admin/media?usageType=legal_document&lifecycleState=active&uploadState=uploaded",
    mediaUploadEndpoint: "/api/admin/media/upload",
    allowedMimeTypes: ["application/pdf"],
    maxSizeBytes: 5242880,
    fields: ["privacyPolicyMediaId", "offerContractMediaId"]
  }
}
```
