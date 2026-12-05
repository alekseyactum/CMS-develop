// Firefox tzdata rejects the old alias accepted by other engines. Both names
// identify the same civil timezone; this does not shift the test to another zone.
export function browserTimezone(requested) {
  if (typeof requested !== 'string' || !requested.trim()) throw new Error('An explicit timezone is required');
  return requested === 'Europe/Kiev' ? 'Europe/Kyiv' : requested;
}
