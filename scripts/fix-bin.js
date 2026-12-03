const {
  readdirSync,
  lstatSync,
  readlinkSync,
  ensureSymlinkSync,
  chmodSync,
  writeFileSync,
  unlinkSync,
} = require('fs-extra');
const { dirname, resolve, join } = require('path');

const absoluteExamplesDirPath = resolve(__dirname, '../examples');
const absoluteGraphqlMeshBinPath = resolve(__dirname, '../packages/legacy/cli/dist/esm/bin.js');
const dir = readdirSync(absoluteExamplesDirPath);
dir.push('../website');
for (const path of dir) {
  const absolutePath = join(absoluteExamplesDirPath, path);
  if (lstatSync(absolutePath).isDirectory()) {
    const execNames = ['mesh', 'gql-mesh', 'graphql-mesh'];
    for (const execName of execNames) {
      const targetPath = join(absolutePath, 'node_modules', '.bin', execName);
      try {
        let needsSymlink = true;
        try {
          const stat = lstatSync(targetPath);
          if (
            stat.isSymbolicLink() &&
            resolve(dirname(targetPath), readlinkSync(targetPath)) === absoluteGraphqlMeshBinPath
          ) {
            needsSymlink = false;
          } else {
            unlinkSync(targetPath);
          }
        } catch (err) {
          if (err?.code !== 'ENOENT') {
            throw err;
          }
        }
        if (needsSymlink) {
          ensureSymlinkSync(absoluteGraphqlMeshBinPath, targetPath, 'file');
        }
        chmodSync(targetPath, '755');
        const targetCmdPath = targetPath + '.cmd';
        writeFileSync(
          targetCmdPath,
          `
@IF EXIST "%~dp0\\node.exe" (
  "%~dp0\\node.exe"  "${absoluteGraphqlMeshBinPath}" %*
) ELSE (
  @SETLOCAL
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "${absoluteGraphqlMeshBinPath}" %*
)
            `,
        );
        chmodSync(targetCmdPath, '755');
      } catch (e) {
        console.warn(
          `Failed to create symlink for ${execName} from ${absoluteGraphqlMeshBinPath} to ${targetPath}`,
          e,
        );
      }
    }
  }
}
