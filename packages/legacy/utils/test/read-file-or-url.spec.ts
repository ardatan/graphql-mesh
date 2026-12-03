import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative } from 'path';
import { fetch } from '@whatwg-node/fetch';
import { dummyLogger as log } from '../../../testing/dummyLogger';
import { loadYaml, readFile } from '../src/read-file-or-url.js';

describe('readFile', () => {
  it('should convert relative paths to absolute paths correctly', async () => {
    const tmpFileAbsolutePath = join(tmpdir(), './tmpfile.json');
    const tmpFileContent = {
      test: 'TEST',
    };
    writeFileSync(tmpFileAbsolutePath, JSON.stringify(tmpFileContent));
    const tmpFileRelativePath = relative(globalThis.process?.cwd?.(), tmpFileAbsolutePath);
    const receivedFileContent = await readFile(tmpFileRelativePath, {
      cwd: globalThis.process?.cwd?.(),
      fetch,

      log,
      importFn: m => import(m),
    });
    expect(receivedFileContent).toStrictEqual(tmpFileContent);
  });
  it('should respect absolute paths correctly', async () => {
    const tmpFileAbsolutePath = join(tmpdir(), './tmpfile.json');
    const tmpFileContent = {
      test: 'TEST',
    };
    writeFileSync(tmpFileAbsolutePath, JSON.stringify(tmpFileContent));
    const receivedFileContent = await readFile(tmpFileAbsolutePath, {
      cwd: globalThis.process?.cwd?.(),
      fetch,

      log,
      importFn: m => import(m),
    });
    expect(receivedFileContent).toStrictEqual(tmpFileContent);
  });
  it('should load YAML with !include, !includes, merge keys and timestamps', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mesh-yaml-'));
    mkdirSync(join(dir, 'many'));
    writeFileSync(join(dir, 'child.yaml'), 'hello: world\n');
    writeFileSync(join(dir, 'many', 'a.yaml'), 'id: 1\n');
    writeFileSync(join(dir, 'many', 'b.yaml'), 'id: 2\n');
    const parentPath = join(dir, 'parent.yaml');
    const content = [
      'child: !include child.yaml',
      'all: !includes many',
      'when: 2020-01-02T03:04:05Z',
      'flag: yes',
      'merged:',
      '  <<: {a: 1}',
      '  b: 2',
    ].join('\n');
    writeFileSync(parentPath, content);
    expect(loadYaml(parentPath, content, log)).toStrictEqual({
      child: { hello: 'world' },
      all: [{ id: 1 }, { id: 2 }],
      when: new Date('2020-01-02T03:04:05Z'),
      flag: 'yes',
      merged: { a: 1, b: 2 },
    });
  });
});
