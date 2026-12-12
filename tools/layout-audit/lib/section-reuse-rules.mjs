// Both existing candidates can host the shared implementation. This is not
// permission to use both: *all* consumers must resolve to the same full owner.
// Update reviewed identities if the site extracts/renames the canonical view.
export const sectionReuseRules = [{
  id: 'lawyers',
  consumers: [
    { id: 'home', file: 'shared/routes/public-page-sections/builders/homeLawyers.builders.tsx', exportName: 'buildHomeLawyersSection',
      registration: { file: 'shared/routes/page-sets/homePageSet.js', exportName: 'homePageSet', pageType: 'home_page' } },
    { id: 'practice', file: 'shared/routes/public-page-sections/builders/lawyers.builders.tsx', exportName: 'buildPrefixedLawyersSection',
      registration: { file: 'shared/routes/page-sets/servicesPageSet.js', exportName: 'servicesPageSet', pageType: 'practice_page' } },
  ],
  owners: [
    { file: 'components/lawyers-carousel/LawyersCarousel.jsx', exportName: 'LawyersCarousel' },
    { file: 'components/home-lawyers/HomeLawyersSection.tsx', exportName: 'HomeLawyersSection' },
  ],
  parts: ['SectionIntroLayout', ['CarouselShell', 'HomeLawyersCarousel'], 'LawyerDirectoryCard'],
}];

export function requiredSectionFindings(rules, findings = [], missingReason) {
  return rules.map(({ id }) => {
    const matches = findings.filter(item => item.rule === 'whole_section_reuse' && item.id === id);
    const finding = matches[0];
    if (matches.length !== 1 || !['passed', 'violation', 'not_checked'].includes(finding.status)) {
      return { id, rule: 'whole_section_reuse', status: 'not_checked',
        message: missingReason ?? 'No unambiguous whole-section reuse result for this section and source revision.' };
    }
    return finding;
  });
}

// Missing findings from a legacy source report must not produce visual acceptance.
export function wholeSectionResults(findings) {
  return requiredSectionFindings(sectionReuseRules, findings).map(finding => ({
    ...finding, id: `architecture/whole_section_reuse/${finding.id}`, section: finding.id, mandatory: true, reason: finding.message,
  }));
}
