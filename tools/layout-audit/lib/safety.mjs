import { createHash } from 'node:crypto';

export const sha256 = data => createHash('sha256').update(data).digest('hex');
export const allowedOrigins = new Set([
  'https://story-erp-865011807785.europe-central2.run.app',
  'https://site-front-release-865011807785.europe-central2.run.app',
  'https://site-front-release-2ubpwinuqq-lm.a.run.app',
]);
export function classifyRequest(url, method) {
  const parsed = new URL(url);
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) return 'blocked-write';
  if (/(?:maps|places|analytics|doubleclick|googletagmanager|youtube|facebook)/i.test(parsed.hostname)) return 'blocked-external-operation';
  if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') return 'allowed';
  if (allowedOrigins.has(parsed.origin)) return 'allowed';
  if (['fonts.googleapis.com', 'fonts.gstatic.com', 'storage.googleapis.com'].includes(parsed.hostname)) return 'allowed-static';
  return 'blocked-unapproved-origin';
}
export async function enforceReadOnly(context, blocked) {
  await context.route('**/*', async route => {
    const request = route.request();
    const kind = classifyRequest(request.url(), request.method());
    if (kind.startsWith('blocked')) {
      // Query strings may contain preview credentials: never persist them.
      const url = new URL(request.url());
      blocked.push({ kind, method: request.method(), origin: url.origin, path: url.pathname });
      await route.abort('blockedbyclient');
    } else await route.continue();
  });
}

export function contentComparable(reference, actual) {
  return Boolean(reference?.contentSignature && actual?.contentSignature && reference.contentSignature === actual.contentSignature);
}
