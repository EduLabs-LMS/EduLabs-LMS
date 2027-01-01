// After a new version of the partner's teacher UI is merged (docs/ui/UPDATING.md): writes the SHA-256 of the two word files into the `teacherUi` pin of
// scripts/teacher-foundation.test.cjs. Only these two files. A failing pin on any other file means a server, database or contract file changed: look at it, do not re-pin it here.
const fs = require('fs'), crypto = require('crypto'), path = require('path');
const root = path.resolve(__dirname, '..'), test = path.join(root, 'scripts/teacher-foundation.test.cjs');
const pins = Object.fromEntries(['frontend/locales/ar.ts', 'frontend/locales/en.ts'].map(f =>
  [f, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n')).digest('hex')]));
const block = /\/\*teacherUi-begin\*\/.*?\/\*teacherUi-end\*\//, source = fs.readFileSync(test, 'utf8');
if (!block.test(source)) throw Error('The teacherUi pin is missing from scripts/teacher-foundation.test.cjs');
fs.writeFileSync(test, source.replace(block, `/*teacherUi-begin*/const teacherUi=${JSON.stringify(pins)};/*teacherUi-end*/`));
console.log('Pinned:', pins);
