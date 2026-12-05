// Reuse measurements, not verdicts, within this invocation only. The default
// visual capture already ran resource/geometry readiness at this exact width.
// No disk cache and no measurements from another run, language or state.
export function createInvariantEvidenceCache() {
  const entries = new Map();
  const stats = { recorded: 0, reusedMeasurements: 0, avoidedNavigations: 0 };
  const key = (locale, width, surface) => JSON.stringify([locale, width, surface]);
  return {
    stats,
    remember({ locale, width, surface, state, id, evidence, viewportScreenshot = false }) {
      if (state !== 'default' || viewportScreenshot || !locale || !surface || !id
        || !Number.isInteger(width) || width <= 0
        || !Number.isFinite(evidence?.root?.rect?.width)
        || !Number.isFinite(evidence?.overflow?.root?.delta)) return false;
      entries.set(key(locale, width, surface), { evidence: structuredClone(evidence), id });
      stats.recorded++;
      return true;
    },
    read({ locale, width, surfaces }) {
      const measures = {}, sources = {};
      for (const surface of surfaces) {
        const entry = entries.get(key(locale, width, surface));
        if (!entry) continue;
        measures[surface] = structuredClone(entry.evidence);
        sources[surface] = entry.id;
        stats.reusedMeasurements++;
      }
      if (surfaces.length > 0 && Object.keys(measures).length === surfaces.length) stats.avoidedNavigations++;
      return { measures, sources };
    },
  };
}

export function invariantOverflow(measures, width) {
  return Object.entries(measures)
    .filter(([, measurement]) => measurement.root.rect.width > width + 1 || measurement.overflow.root.delta > 1)
    .map(([surface]) => surface);
}
