'use strict';
/**
 * 插件描述自动翻译（英文 → 中文）
 *
 * 通道：MyMemory 免费接口（无需 key）
 * 缓存：data/translate-cache.json，翻过的永不重复请求
 * 降级：网络不通 / 超配额时返回 null，前端继续显示英文原文，不报错
 */

const fs = require('fs');
const path = require('path');

const ENDPOINT = 'https://api.mymemory.translated.net/get';
const MAX_LEN = 480; // 接口单次上限约 500 字节
const MAX_BATCH = 40;
const GAP_MS = 120;

/* 泰拉瑞亚术语：MyMemory 常把 player 译成"播放器"、Boss 译成"老板" */
const POST_FIX = [
  [/播放器/g, '玩家'],
  [/播放程式/g, '玩家'],
  [/老板们/g, 'Boss'],
  [/老板/g, 'Boss'],
  [/暴民/g, '怪物'],
  [/暴徒/g, '怪物'],
  [/敌怪/g, '怪物'],
  [/图块/g, '物块'],
  [/瓷砖/g, '物块'],
  [/传送塔/g, '晶塔'],
  [/塔架/g, '晶塔'],
  [/项目符号/g, '物品'],
  [/物品栏/g, '背包'],
  [/库存/g, '背包'],
  [/胸部们/g, '箱子'],
  [/胸部/g, '箱子'],
  [/生物群系/g, '生物群落'],
  [/权限节点/g, '权限'],
  [/命令组/g, '命令'],
  [/钩子/g, 'Hook'],
  [/布夫/g, 'Buff'],
  [/减益效果/g, 'Debuff'],
  [/去皮/g, '剥离'],
  [/产卵/g, '生成'],
  [/生成点/g, '出生点'],
  [/传送点/g, '传送'],
  [/标题栏/g, '称号'],
  [/前缀/g, '词缀'],
  [/蠕虫/g, '世界'],
  [/服务器端/g, '服务端'],
  [/因特网/g, '互联网'],
  [/\bTerraria\b/g, '泰拉瑞亚']
];

function tidy(s) {
  let out = String(s || '').trim();
  for (const [re, to] of POST_FIX) out = out.replace(re, to);
  // 中文里不该出现的空格：中文与中文之间
  out = out.replace(/([\u4e00-\u9fa5]) +([\u4e00-\u9fa5])/g, '$1$2');
  out = out.replace(/([\u4e00-\u9fa5]) +([，。、；：！？])/g, '$1$2');
  out = out.replace(/\s{2,}/g, ' ');
  return out;
}

function looksChinese(s) {
  return /[\u4e00-\u9fa5]/.test(String(s || ''));
}

function hashKey(s) {
  // 原文直接当 key，短且可读，便于人工排查
  return String(s).replace(/\s+/g, ' ').trim();
}

class Translator {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'translate-cache.json');
    this.map = {};
    this.loaded = false;
    this.failUntil = 0; // 连续失败后的冷却时间戳
  }

  load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (j && typeof j.map === 'object') this.map = j.map;
    } catch {
      this.map = {};
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ ver: 1, at: Date.now(), map: this.map }, null, 0), 'utf8');
    } catch {
      /* 写不进去不影响使用，下次重翻 */
    }
  }

  get(text) {
    this.load();
    return this.map[hashKey(text)] || null;
  }

  stats() {
    this.load();
    return { cached: Object.keys(this.map).length, file: this.file };
  }

  async fetchOne(text) {
    const q = String(text).slice(0, MAX_LEN);
    const url = `${ENDPOINT}?q=${encodeURIComponent(q)}&langpair=en%7Czh-CN`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 9000);
    try {
      const r = await fetch(url, {
        signal: ac.signal,
        headers: { 'User-Agent': 'TShock-Panel/1.1 (+local)', Accept: 'application/json' }
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      const t = j && j.responseData && j.responseData.translatedText;
      if (!t || typeof t !== 'string') throw new Error('返回为空');
      if (/MYMEMORY WARNING/i.test(t)) throw new Error('配额用尽');
      return tidy(t);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 批量翻译。已缓存 / 已是中文 / 太短的直接跳过。
   * @returns {{ ok:boolean, map:Object, translated:number, cached:number, failed:number, error?:string }}
   */
  async translateList(texts) {
    this.load();
    const list = Array.from(new Set((texts || []).map((t) => hashKey(t)).filter(Boolean))).slice(0, MAX_BATCH);

    const result = {};
    let translated = 0;
    let cached = 0;
    let failed = 0;

    for (const src of list) {
      if (this.map[src]) {
        // 老缓存也过一遍术语修正，规则更新后不用整库重翻
        const fixed = tidy(this.map[src]);
        if (fixed !== this.map[src]) this.map[src] = fixed;
        result[src] = fixed;
        cached++;
        continue;
      }
      if (looksChinese(src)) {
        result[src] = src;
        cached++;
        continue;
      }
      if (src.length < 3) {
        result[src] = src;
        cached++;
        continue;
      }
      if (Date.now() < this.failUntil) {
        failed++;
        continue;
      }
      try {
        const zh = await this.fetchOne(src);
        this.map[src] = zh;
        result[src] = zh;
        translated++;
        if (translated % 10 === 0) this.save();
      } catch (err) {
        failed++;
        // 连续被拒就冷却 2 分钟，别把接口打死
        if (/配额|429|403/i.test(err.message || '')) this.failUntil = Date.now() + 120000;
      }
      await new Promise((r) => setTimeout(r, GAP_MS));
    }

    this.save();
    return { ok: true, map: result, translated, cached, failed, total: list.length };
  }
}

module.exports = { Translator, tidy };
