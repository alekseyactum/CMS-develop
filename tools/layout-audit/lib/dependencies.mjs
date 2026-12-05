import { createRequire } from 'node:module';
import path from 'node:path';

export function dependencies(modulesDir) {
  if (!modulesDir) throw new Error('--modules-dir is required; no implicit installation');
  const require = createRequire(path.join(path.resolve(modulesDir), '__audit_resolver.cjs'));
  return { playwright: require('playwright'), sharp: require('sharp') };
}

export function args(argv = process.argv.slice(2)) {
  const result = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error('Use --name value pairs');
    result[argv[i].slice(2)] = argv[i + 1];
  }
  return result;
}
