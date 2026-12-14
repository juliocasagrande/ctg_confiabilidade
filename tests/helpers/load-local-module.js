'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadLocalModule(filename, context) {
  const loaded = new Map();
  const root = path.dirname(filename);
  function run(file, module) {
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
      ...context, module, exports: module.exports, __dirname: path.dirname(file), __filename: file,
      require(name) {
        if (/^\.\/\w+$/.test(name)) {
          const sibling = path.join(root, name + '.js');
          if (fs.existsSync(sibling)) {
            if (!loaded.has(sibling)) {
              const child = { exports: {} };
              loaded.set(sibling, child);
              run(sibling, child);
            }
            return loaded.get(sibling).exports;
          }
        }
        return context.require(name);
      }
    }, { filename: file });
  }
  run(filename, context.module);
}

module.exports = { loadLocalModule };
