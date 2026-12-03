// eslint-disable-next-line import/no-nodejs-modules
import { promises as fsPromises } from 'node:fs';
// eslint-disable-next-line import/no-nodejs-modules
import { join } from 'node:path';

/**
 * Writes one `<subgraph name>.graphql` file per subgraph into `outputDir`
 * and returns the written file paths.
 */
export async function writeSubgraphSdls(
  outputDir: string,
  sdls: Map<string, string>,
): Promise<string[]> {
  for (const name of sdls.keys()) {
    if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) {
      throw new Error(
        `Cannot write subgraph "${name}" as a file: the name must not be empty or contain path separators`,
      );
    }
  }
  await fsPromises.mkdir(outputDir, { recursive: true });
  const written: string[] = [];
  for (const [name, sdl] of sdls) {
    const file = join(outputDir, `${name}.graphql`);
    await fsPromises.writeFile(file, sdl + '\n', 'utf8');
    written.push(file);
  }
  return written;
}
