'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
function sourceFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(file) : /\.(?:js|mjs|cjs)$/.test(entry.name) ? [file] : [];
  });
}
const files = ['server.js', 'public/sw.js'].map(file => path.join(root, file))
  .concat(['backend', 'public/js', 'scripts', 'tests'].flatMap(directory => sourceFiles(path.join(root, directory))));
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) {
    failed += 1;
    console.error(path.relative(root, file), result.error?.message || result.stderr);
  }
}
console.log(`${files.length} arquivos verificados; ${failed} falhas de sintaxe.`);
process.exitCode = failed ? 1 : 0;
