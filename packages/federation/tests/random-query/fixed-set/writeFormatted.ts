import { writeFileSync } from 'node:fs';

/** Writes a file the way `yarn prettier` would, so that the next format run does not change it. */
export async function writeFormatted(
  file: string,
  text: string,
  parser: 'json' | 'graphql',
): Promise<void> {
  // Jest cannot load Prettier, and the tests that import this module do not write anything.
  const { format } = await import('prettier');
  writeFileSync(file, await format(text, { parser, printWidth: 100 }));
}
