#!/usr/bin/env node
/* i18n 键对齐检查：每个语言包里 9 种语言的键集合必须一致，
 * 合并全部语言包后每种语言的键数也应一致（繁中允许差 1 条历史键）。
 *
 *   node scripts/check-i18n.js
 *
 * 字典以中文原文为键、window.PlazaI18N_DICT[语言] = {键: 译文} 的形式写在
 * public/i18n-*.js 里；这里用假 window 把它们依次执行一遍再比对。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUBLIC = path.join(__dirname, '..', 'public');
const LANGS = ['zh-TW', 'en', 'ru', 'es', 'fr', 'de', 'pt', 'ko', 'vi'];
let failures = 0;

function loadDict(file) {
  const window = {};
  const code = fs.readFileSync(file, 'utf8');
  vm.runInNewContext(code, { window, console });
  return window.PlazaI18N_DICT || {};
}

const files = fs.readdirSync(PUBLIC)
  .filter((f) => /^i18n-[a-z]\.js$/.test(f))
  .sort();
if (!files.length) {
  console.error('public/ 下没找到 i18n-*.js 语言包');
  process.exit(1);
}

const merged = {};
for (const lang of LANGS) merged[lang] = new Set();

for (const f of files) {
  const dict = loadDict(path.join(PUBLIC, f));
  const present = LANGS.filter((lang) => dict[lang] && Object.keys(dict[lang]).length);
  const perLang = LANGS.map((lang) => new Set(Object.keys(dict[lang] || {})));
  const all = new Set();
  present.forEach((lang) => perLang[LANGS.indexOf(lang)].forEach((k) => all.add(k)));
  let bad = 0;
  present.forEach((lang) => {
    const i = LANGS.indexOf(lang);
    const missing = [...all].filter((k) => !perLang[i].has(k));
    if (missing.length) {
      // 老包按语言分组拆分、m 包是杂项汇总，文件内不齐是历史形态，只警告；
      // 真正的判定看合并后是否齐（新文案缺译会在合并层暴露）。
      bad++;
      console.log(` warn  ${f} ${lang} 文件内缺 ${missing.length} 条（历史拆分，合并后齐即可）`);
    }
  });
  LANGS.forEach((lang, i) => perLang[i].forEach((k) => merged[lang].add(k)));
  if (!bad) console.log(`  ok   ${f}（含 ${present.length} 种语言，每语言 ${all.size} 条，文件内齐）`);
}

const counts = LANGS.map((l) => merged[l].size);
const base = Math.max(...LANGS.filter((l) => l !== 'zh-TW').map((l) => merged[l].size));
const allKeys = new Set();
LANGS.forEach((l) => merged[l].forEach((k) => allKeys.add(k)));
LANGS.forEach((lang, i) => {
  const missing = [...allKeys].filter((k) => !merged[lang].has(k));
  // 繁中历史上多 1 条专属键，其余语言缺它不算失败
  const real = lang === 'zh-TW' ? missing : missing.filter((k) => counts[i] < base);
  if (counts[i] < base || (lang === 'zh-TW' && missing.length)) {
    failures++;
    console.log(` FAIL  合并后 ${lang} 共 ${counts[i]} 条（基准 ${base}），缺如：${real.slice(0, 3).join(' / ')}`);
  }
});
console.log('合并键数：' + LANGS.map((l, i) => `${l}=${counts[i]}`).join(' '));
console.log(failures ? `\ni18n 对齐失败 ${failures} 项` : '\ni18n 键对齐全部通过');
process.exit(failures ? 1 : 0);
