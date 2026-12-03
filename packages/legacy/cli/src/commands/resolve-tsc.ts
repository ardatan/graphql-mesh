// eslint-disable-next-line import/no-nodejs-modules
import { createRequire } from 'node:module';

export function resolveTypeScriptPackageJson(): string {
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore bob builds this for both ESM and CJS; replace-import-meta-url-in-cjs.ts rewrites import.meta.url in CJS output
  const req = createRequire(import.meta.url);
  return req.resolve('typescript/package.json');
}
