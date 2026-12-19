#!/usr/bin/env node
/* 全文件语法检查：server.js、lib/、public/、scripts/ 下所有 .js 逐个 node --check。
 *   node scripts/check-syntax.js   （或 npm run check，连 i18n 对齐一起跑）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const files = [];
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js')) files.push(p);
  }
}
files.push(path.join(ROOT, 'server.js'));
for (const d of ['lib', 'public', 'scripts']) walk(path.join(ROOT, d));

let bad = 0;
for (const f of files) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (e) {
    bad++;
    console.log(' FAIL  ' + path.relative(ROOT, f));
    console.log(String(e.stderr || e.message).split('\n').slice(0, 5).join('\n'));
  }
}
console.log(bad ? `语法检查失败 ${bad}/${files.length} 个文件` : `语法检查通过（${files.length} 个 JS 文件）`);
process.exit(bad ? 1 : 0);
