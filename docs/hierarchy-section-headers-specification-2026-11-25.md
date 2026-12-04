# Unified section headers for Practice, Service, Problem and Intent pages

Status: original nine-slot specification agreed 2026-11-25; Price extension agreed 2026-11-28.
This document does not record implementation or rollout of the Price extension. It supersedes the
header field and validation rules for the nine original editable slots and the four page-owned Price
placements listed below.

## 1. Scope

| Block | Practice | Service | Problem | Intent |
| --- | --- | --- | --- | --- |
| Services | `practice_services_block` | — | — | — |
| Actions | `practice_actions` | `service_lawyer_actions` | `problem_lawyer_actions` | — |
| Problems | — | `service_problems_block` | — | — |
| What to do | — | `service_must_do` | `problem_must_do` | — |
| What not to do | — | `service_must_not_do` | `problem_must_not_do` | — |
| Price | `price` | `price` | `price` | new `price` slot |

For the existing slots, only the header changes. Keep their section order, visibility,
required/optional status, `variant` where present, item schemas and validation, item selection and
ordering. The intent `price` slot must be added; its proposed section position is immediately before
FAQ, without reordering existing sections. It is visible from the first intent publication and uses
the same non-disableable Price visibility, item schema and controls as the other page-owned Price
slots. The runtime `practice_services` and `service_problems` slots remain read-only
and stay paired with their respective
editable headers. The Price extension is scoped by **page type plus slot key**, not by the shared
`global_price` section type: the global Price editor and Home Price are unchanged. The distinct
`*_price_text` and `intent_intro_text` sections are unchanged. Other sections are out of scope. The
[first-screen Intro contract](service-hierarchy-intro-specification-2026-11-24.md) is unchanged.
The later [unified FAQ specification](faq-section-unification-specification-2026-12-03.md) reuses this
header on existing non-Blog FAQs without changing their item list to the Price contract.
The [Benefits specification](benefits-section-specification-2026-12-04.md) also reuses this header, with
its own card list and visibility rules.

## 2. Fields and display

All four fields are plain text, with the same rules for UA, RU and EN. They do not have rich-text
controls, markup or link fields.

| Field | Role | Requirement |
| --- | --- | --- |
| `title` | Ordinary part of the H2 | May be empty if `accentTitle` has text. |
| `accentTitle` | Pink part of the same H2, placed after the ordinary part | May be empty if `title` has text. |
| `smallPinkText` | Separate smaller pink line above the H2 | Optional, at most 60 characters. |
| `greyText` | Smaller grey description below the H2 | Optional, at most 160 characters. |

The H2 is required **as a whole**, not as two separately required fields. Render exactly one H2.
Two nonblank parts are joined by one space, included in the limit of **40 characters for the whole H2**.
Render the nonblank part alone if the other is empty: an accent-only heading is allowed and is fully
pink. Do not search for a fragment inside `title` with the new format. Do not render empty auxiliary lines.
Keep existing section anchors; where a display label needs the visible heading, use the complete H2,
including when only the accent is present.

Example: `title = "Що робити"`, `accentTitle = "після відмови"` → one heading
«Що робити після відмови», with only «після відмови» in pink.

## 3. Validation and inheritance

- Treat whitespace-only values as empty. Trim heading parts at their edges when composing the H2;
  count Unicode code points in the visible text, including internal spaces and the separator. 40, 60
  and 160 are inclusive. Both heading parts empty or any exceeded limit is an **error**, not a warning.
  Attribute the heading error to the pair in the editor and an auxiliary error to its own field.
  Use the existing CMS validation and operation-blocking behavior; do not truncate inputs or change
  validation of other fields or slots.
- Check the effective header after applying inheritance. A regional heading inherits both parts together
  from the national variant of the same page and locale. Neither part can be overridden locally.
  `smallPinkText` and `greyText` inherit by default and may be overridden independently. Keep the
  existing distinction between inheritance and an explicit local override; do not materialize inherited
  values when changing a different field. There is no cross-locale or cross-node fallback.
- Treat all four fields as translatable text in existing CMS translation workflows. Validate the
  localized result with the same limits, without clipping or inventing a missing heading part.
- For Price on Practice, Service and Problem pages, keep the current price-source chain: a national
  page inherits `global_price` in the same locale; a regional page inherits the assembled Price of
  its national page in that locale. The new intent Price follows the same rule: a national intent
  inherits `global_price` in its locale, and a regional intent inherits the assembled Price of its
  own national intent in that locale. It does **not** inherit Price from the intent's linked source
  practice, service or problem. Inherited price items retain their existing inherit/override/append
  behavior; neither the item data nor its validation is changed. Thus a new national intent with no
  item override initially resolves the full published global price list for its locale, not an
  intent-specific subset. Editors may explicitly override its items under the existing Price rules.

## 4. Transition and compatibility

- Existing published snapshots and version history remain unchanged. Do not bulk republish or rewrite
  live content. Public rendering and the editor/preview must read old content during the transition.
- Old `lead` was the explanation below the H2, not the line above it. Where the new `greyText` has not
  been authored, project the old `lead` to visible plain text in reading order, preserving word
  boundaries. Preserve the original rich text in history. Do not restore old `lead` over an
  intentionally empty new value. Start `smallPinkText` empty. Keep text longer than 160 intact and show
  a field error for editorial correction.
- Interpret legacy heading pairs using their existing public rendering, which may highlight a
  fragment inside `title` or append a separate accent. If the legacy accent is already separate, do not
  move it. If the highlighted fragment is at the end of `title`, separate it into `accentTitle` only
  when this preserves the visible text and highlight. Do not append the same fragment twice.
- If the existing highlight is inside the heading and cannot be moved to the end without changing
  the wording, keep its legacy appearance. A change to either heading part requires the editor to
  arrange the two parts in the new format. Opening the editor or saving another field must not
  silently reorder or duplicate the heading. Apply the length rule to the text actually shown, not
  to a sum that counts a legacy embedded accent twice. Preserve over-limit text for manual correction.
- Before enforcing the new rules, run a read-only inventory by slot and locale for effective headings
  over 40, projected descriptions over 160, and legacy accents that need manual review. The inventory
  is for planning corrections, not updating records.
- For page-owned Price, legacy `title` remains the ordinary H2 part, legacy `accentText` projects to
  `accentTitle`, and legacy `description` projects to `greyText`; `smallPinkText` starts empty. This is
  a read projection, not a rewrite of global Price, stored versions or published snapshots. Preserve
  an accent already highlighted inside a legacy `title` rather than duplicating or moving it. New
  field-level composition projects `accentText` → `accentTitle` and `description` → `greyText` with
  each existing inherit/override choice preserved. Do not materialize sparse inherited values. New
  explicit saves use the four common text fields and the server-owned `parts_v1` format marker while
  keeping the existing price-item and composition rules; inherited items are not copied locally. A
  deliberate empty `accentTitle` must not fall back to legacy `accentText`. Existing regional Price
  heading overrides must remain visible for review in history and old snapshots; conversion must not
  silently discard them or change a published heading. Require an explicit editorial review before
  replacing such an override with the inherited heading. The new regional editor follows the common
  inherited, read-only heading rule after that transition.

## 5. Implementation handoff and acceptance

- **Implementation sequence (agreed 2026-11-28):** prepare the new Intent Price in the CMS-back
  schema and editor now. Intent-page publication is not currently supported by CMS-back and will
  be implemented as a separate task; this phase must not enable it implicitly.
- **CMS-back:** expose the common schema and combined heading rule, including field metadata in the
  editor; apply inheritance, translation, validation and legacy projection consistently to the nine
  original slots and the three existing page-owned Price placements. Add `price` to Intent with the
  global/national source chain above. Do not apply the Price header rule to the global or Home Price
  merely because those share the `global_price` section type.
- **CMS-front:** expose the four plain-text inputs, a shared H2 count and individual auxiliary counts;
  show errors without losing input. Use the existing regional controls and make it clear that
  either heading part may be used alone. Keep the Price items editor and its inheritance modes intact.
- **Site-front and preview:** render the shared header consistently for all thirteen placements,
  preserving existing lists and legacy rendering. Distinguish the explicit new Price heading format
  from old `accentText`/`description` snapshots; do not infer the new format from truthy fallback.
  Do not change the first-screen Intro or unrelated headings.

Verify with fixtures or test drafts:

1. Ordinary-only, accent-only, both parts, and whitespace-only in both parts. Cover 40/41 for a single
   part and for two parts including the separator; 60/61 and 160/161 for the two optional texts.
2. On each of Practice, Service and Problem, compare a national and regional variant in UA, RU and EN:
   the H2 inherits as one unit, each auxiliary field can be overridden or returned to inheritance
   without changing the other, and each translation follows the same limits.
3. Read an old standalone accent, a highlighted suffix and a highlighted middle. None are duplicated
   or reordered when opening or saving another field. Check old rich `lead`, an over-limit description
   and an explicitly cleared new description. Confirm the old public data and the original versions
   have not changed.
4. Compare before/after for all thirteen placements: the same item data, ordering and visibility for
   existing slots; when only `accentTitle` is set, the H2 is present, pink and linked from the existing
   section anchor.
5. For Price on Practice, Service and Problem pages, check all four header fields and the unchanged
   price-item validation in UA/RU/EN. Verify global → national → regional inheritance without
   materializing inherited values. Check an old embedded accent, old regional heading overrides,
   explicit empty new `accentTitle`, preview and old published snapshots. On Intent, verify the new
   Price before FAQ, national inheritance from localized global Price and regional inheritance from
   its national intent, including an intent linked to a practice collection with no Price of its own.
   No source-page Price fallback, migration or mass republication is part of this extension.
