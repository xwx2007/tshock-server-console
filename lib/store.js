'use strict';
const crypto = require('crypto');
/**
 * 插件广场数据源
 * 三个来源，全部只读抓取 + 本地缓存：
 *   cn        中文插件库 UnrealMultiple/TShockPlugin 的 README 表格（名称 / 中文说明 / 依赖）
 *   official  TShock 官方插件清单 Pryaxis/Plugins 的 README（作者 / 兼容版本 / 下载直链）
 *   community GitHub 实时检索 topic:tshock-plugin（星标 / 更新时间）
 */

const fs = require('fs');
const path = require('path');
const { readZip } = require('./zipread');
const { assertNotPrivateUrl, fetchPublic } = require('./ssrf');

const UA = 'tshock-plaza/1.0 (+local admin panel)';
const SOURCES = {
  cn: {
    title: '中文插件库',
    repo: 'https://github.com/UnrealMultiple/TShockPlugin',
    api: 'https://api.github.com/repos/UnrealMultiple/TShockPlugin/readme',
    raw: 'https://raw.githubusercontent.com/UnrealMultiple/TShockPlugin/master/README.md',
    ttl: 6 * 3600 * 1000,
    note: '社区维护的中文插件合集，插件说明为中文，推荐用 AutoPluginManager 安装（会自动补依赖）。'
  },
  official: {
    title: '官方精选',
    repo: 'https://github.com/Pryaxis/Plugins',
    api: 'https://api.github.com/repos/Pryaxis/Plugins/readme',
    raw: 'https://raw.githubusercontent.com/Pryaxis/Plugins/master/README.md',
    ttl: 12 * 3600 * 1000,
    note: 'TShock 团队维护的老牌插件清单，带 dll 直链；清单已停止更新，但下载链接仍可用。'
  },
  community: {
    title: '社区新插件',
    repo: 'https://github.com/topics/tshock-plugin',
    ttl: 30 * 60 * 1000,
    note: '按 GitHub 热搜实时抓取，能看到星标和最后更新时间，质量需要自己判断。'
  }
};

/* --------------------------------- 抓取 --------------------------------- */

async function fetchText(url, { accept = 'text/plain', timeout = 15000, headers = {} } = {}) {
  // 插件源抓取统一过 SSRF 校验（含重定向逐跳），别被 302 带去内网
  const res = await fetchPublic(url, {
    headers: { 'User-Agent': UA, Accept: accept, ...headers },
    signal: AbortSignal.timeout(timeout)
  }, { label: '插件源地址', maxRedirects: 10 });
  if (!res.ok) throw new Error(`HTTP ${res.status}（${url}）`);
  return await res.text();
}

async function fetchJSON(url, opts = {}) {
  const text = await fetchText(url, { accept: 'application/vnd.github+json', ...opts });
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('返回的不是 JSON，可能被网关拦截了');
  }
}

/** 先走 api.github.com（国内通常可达），失败再退回 raw 域名 */
async function readReadme(meta) {
  try {
    return await fetchText(meta.api, { accept: 'application/vnd.github.raw' });
  } catch (e1) {
    try {
      return await fetchText(meta.raw);
    } catch (e2) {
      throw new Error(explain(e1) + ' / raw: ' + explain(e2));
    }
  }
}

function explain(err) {
  const msg = err && err.message ? err.message : String(err);
  if (/TimeoutError|ETIMEDOUT|timeout/i.test(msg)) return '抓取超时，检查一下本机网络或代理';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)) return '解析不到域名，可能没联网';
  if (/HTTP 403/.test(msg)) return '被 GitHub 限流了（未登录每小时 60 次），过一会儿再试';
  return msg;
}

/* -------------------------------- 解析器 -------------------------------- */

const clean = (s) =>
  String(s || '')
    .replace(/<->/g, '↔')
    .replace(/<[^>]+>/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** 中文插件库：README 里的 | 名称 | 说明 | 依赖 | 表格 */
function parseCnTable(md) {
  const lines = md.split(/\r?\n/);
  const out = [];
  let inTable = false;
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith('|')) {
      if (inTable && out.length) inTable = false;
      continue;
    }
    const cells = t.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 2) continue;
    if (/^:?-+:?$/.test(cells[0].replace(/\s/g, ''))) continue;
    if (cells[0] === '名称') {
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    const nameCell = cells[0];
    const m = nameCell.match(/\[([^\]]+)\]\(([^)]+)\)/);
    const name = clean(m ? m[1] : nameCell);
    if (!name || !/[\p{L}\p{N}]/u.test(name)) continue;
    let doc = m && m[2] ? m[2] : '';
    if (doc.startsWith('./')) doc = 'https://github.com/UnrealMultiple/TShockPlugin/blob/master/' + doc.slice(2);
    else if (doc.startsWith('src/')) doc = 'https://github.com/UnrealMultiple/TShockPlugin/blob/master/' + doc;
    const deps = [];
    const depCell = cells[2] || '';
    for (const dm of depCell.matchAll(/\[([^\]]+)\]/g)) deps.push(clean(dm[1]));
    out.push({
      id: 'cn:' + name,
      source: 'cn',
      name,
      desc: clean(cells[1] || ''),
      deps,
      doc,
      repo: 'https://github.com/UnrealMultiple/TShockPlugin',
      install: { type: 'apm', cmd: `/apm i ${name}` },
      download: 'https://github.com/UnrealMultiple/TShockPlugin/releases/download/V1.0.0.0/Plugins.zip'
    });
  }
  return out;
}

/** 官方清单：* [Name](url) by Author，随后缩进的说明 / 兼容版本 / 下载 */
function parseOfficialList(md) {
  const lines = md.split(/\r?\n/);
  const out = [];
  let cur = null;
  for (const raw of lines) {
    const line = raw.replace(/\r$/, '');
    const head = line.match(/^\*\s+\[([^\]]+)\]\(([^)]+)\)\s+by\s+(.+)$/i);
    if (head) {
      if (cur) out.push(cur);
      const tail = head[3];
      const authorLink = tail.match(/\[([^\]]+)\]\(([^)]+)\)/);
      cur = {
        id: 'official:' + clean(head[1]),
        source: 'official',
        name: clean(head[1]),
        repo: head[2],
        author: authorLink ? clean(authorLink[1]) : clean(tail),
        authorUrl: authorLink ? authorLink[2] : '',
        desc: '',
        tested: '',
        download: '',
        mirror: '',
        extra: []
      };
      continue;
    }
    if (!cur) continue;
    const sub = line.match(/^\s{2,}\*\s+(.*)$/);
    if (!sub) {
      if (line.trim() && !/^\s{2,}/.test(line)) {
        out.push(cur);
        cur = null;
      }
      continue;
    }
    const body = sub[1].trim();
    const tested = body.match(/Tested on TShock\s+([\d.]+)/i);
    if (tested) {
      cur.tested = tested[1].replace(/\.$/, '');
      continue;
    }
    const dl = body.match(/\[Download[^\]]*\]\(([^)]+)\)/);
    if (dl) {
      if (!cur.download) cur.download = dl[1];
      else if (!cur.mirror) cur.mirror = dl[1];
      continue;
    }
    if (/\[(Source code|Source|源码)\]/i.test(body)) {
      const s = body.match(/\]\(([^)]+)\)/);
      if (s && !cur.repo) cur.repo = s[1];
      continue;
    }
    if (/\[(Documentation|Docs|文档)\]/i.test(body)) {
      const s = body.match(/\]\(([^)]+)\)/);
      if (s) cur.doc = s[1];
      continue;
    }
    if (!cur.desc) cur.desc = clean(body);
    else if (cur.extra.length < 3) cur.extra.push(clean(body));
  }
  if (cur) out.push(cur);
  return out.filter((p) => p.name);
}

/** GitHub 搜索：topic:tshock-plugin */
function mapRepo(r) {
  const topics = (r.topics || []).filter((t) => !/^(tshock|terraria)$/i.test(t)).slice(0, 4);
  return {
    id: 'community:' + r.full_name,
    source: 'community',
    name: r.name,
    fullName: r.full_name,
    desc: r.description || '（作者没写简介）',
    author: (r.owner && r.owner.login) || '',
    stars: r.stargazers_count || 0,
    forks: r.forks_count || 0,
    lang: r.language || '',
    updatedAt: r.pushed_at || r.updated_at,
    topics,
    repo: r.html_url,
    archived: !!r.archived,
    install: { type: 'source', cmd: `git clone ${r.clone_url}` }
  };
}

async function fetchCommunity(q) {
  const keyword = q ? `${q} ` : '';
  const url =
    'https://api.github.com/search/repositories?q=' +
    encodeURIComponent(`${keyword}topic:tshock-plugin`) +
    '&sort=stars&order=desc&per_page=60';
  const data = await fetchJSON(url);
  return { items: (data.items || []).map(mapRepo), total: data.total_count || 0 };
}

/* --------------------------------- 缓存 --------------------------------- */

class Store {
  constructor({ dataDir, pluginsDir }) {
    this.dataDir = dataDir;
    this.pluginsDir = pluginsDir || '';
    this.cacheFile = path.join(dataDir, 'store-cache.json');
    this.cache = this.loadCache();
  }

  loadCache() {
    try {
      return JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')) || {};
    } catch {
      return {};
    }
  }

  saveCache() {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.cacheFile, JSON.stringify(this.cache));
    } catch {
      /* 缓存写失败不影响主流程 */
    }
  }

  /**
   * @param {'cn'|'official'|'community'} source
   * @param {{q?:string, force?:boolean}} opts
   */
  async list(source = 'cn', { q = '', force = false } = {}) {
    const meta = SOURCES[source];
    if (!meta) return { ok: false, error: `未知来源 ${source}` };
    const key = source + '|' + q.trim().toLowerCase();
    const hit = this.cache[key];
    const fresh = hit && Date.now() - hit.at < meta.ttl;

    let items;
    let total = 0;
    let fetchedAt = hit ? hit.at : 0;
    let cached = false;
    let warning = '';

    if (fresh && !force) {
      items = hit.items;
      total = hit.total;
      cached = true;
    } else {
      try {
        if (source === 'community') {
          const r = await fetchCommunity(q);
          items = r.items;
          total = r.total;
        } else {
          const md = await readReadme(meta);
          items = source === 'cn' ? parseCnTable(md) : parseOfficialList(md);
          total = items.length;
        }
        fetchedAt = Date.now();
        this.cache[key] = { at: fetchedAt, items, total };
        const cacheKeys = Object.keys(this.cache);
        if (cacheKeys.length > 50) {
          cacheKeys.sort((a, b) => (this.cache[a].at || 0) - (this.cache[b].at || 0))
            .slice(0, cacheKeys.length - 50).forEach((k) => { delete this.cache[k]; });
        }
        this.saveCache();
      } catch (err) {
        if (hit) {
          items = hit.items;
          total = hit.total;
          cached = true;
          warning = `抓取失败，用的是 ${new Date(hit.at).toLocaleString('zh-CN')} 的旧缓存：${explain(err)}`;
        } else {
          return { ok: false, source, error: explain(err), meta: publicMeta(meta) };
        }
      }
    }

    if (q && source !== 'community') items = filterItems(items, q);
    return {
      ok: true,
      source,
      items,
      total: q && source !== 'community' ? items.length : total,
      cached,
      warning,
      fetchedAt,
      meta: publicMeta(meta)
    };
  }

  /* ---------------------------- 本地已装插件 ---------------------------- */

  installed() {
    if (!this.pluginsDir) return { ok: true, dir: '', exists: false, plugins: [] };
    const dir = this.pluginsDir;
    if (!fs.existsSync(dir)) return { ok: true, dir, exists: false, plugins: [] };
    const plugins = [];
    for (const name of fs.readdirSync(dir)) {
      const low = name.toLowerCase();
      if (!low.endsWith('.dll') && !low.endsWith('.dll.disabled')) continue;
      const full = path.join(dir, name);
      let st = null;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      const disabled = low.endsWith('.disabled');
      plugins.push({
        file: name,
        base: disabled ? name.slice(0, -'.disabled'.length) : name,
        size: st.size,
        mtime: st.mtimeMs,
        enabled: !disabled
      });
    }
    plugins.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.base.localeCompare(b.base));
    // APM（AutoPluginManager）在不在：不在这台上，/apm 命令根本不认识，得先装本体
    const hasApm = plugins.some((p) => p.enabled && /^autopluginmanager\.dll$/i.test(p.base));
    return { ok: true, dir, exists: true, plugins, hasApm };
  }

  toggle(file) {
    const info = this.installed();
    if (!info.exists) return { ok: false, error: '还没配置插件目录，去「设置」里填 ServerPlugins 路径' };
    const one = info.plugins.find((p) => p.file === file);
    if (!one) return { ok: false, error: `插件目录里没有 ${file}` };
    const from = path.join(info.dir, one.file);
    const toName = one.enabled ? one.file + '.disabled' : one.base;
    const to = path.join(info.dir, toName);
    try {
      fs.renameSync(from, to);
      return { ok: true, enabled: !one.enabled, file: toName, note: one.enabled ? '已停用，重启服务器后不加载' : '已启用，重启服务器后加载' };
    } catch (err) {
      return { ok: false, error: `改名失败：${err.message}` };
    }
  }

  /** 把插件下载到 ServerPlugins（只允许 dll/zip，20MB 以内） */
  async download(url, nameHint = '') {
    if (!this.pluginsDir) return { ok: false, error: '还没配置插件目录，去「设置」里填 ServerPlugins 路径' };
    let u;
    try {
      u = new URL(url);
    } catch {
      return { ok: false, error: '下载地址不合法' };
    }
    if (!/^https?:$/.test(u.protocol)) return { ok: false, error: '只支持 http / https 下载' };
    const base = path.basename(u.pathname) || '';
    if (!/\.(dll|zip)$/i.test(base) && !/\.(dll|zip)$/i.test(nameHint)) {
      return { ok: false, error: '只接受 .dll 或 .zip 的下载地址' };
    }
    const fileName = safeName(nameHint && /\.(dll|zip)$/i.test(nameHint) ? nameHint : base);
    const target = path.join(this.pluginsDir, fileName);
    // 下载 URL 是用户/插件清单给的：私网/回环（含域名解析到内网）直接拒绝
    try {
      await assertNotPrivateUrl(url, '插件下载地址');
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
    fs.mkdirSync(this.pluginsDir, { recursive: true });
    let res;
    try {
      res = await fetchPublic(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) }, { label: '插件下载地址', maxRedirects: 10 });
    } catch (e) {
      if (e && e.code === 'SSRF_BLOCKED') return { ok: false, error: e.message };
      throw e;
    }
    if (!res.ok) return { ok: false, error: `下载失败：HTTP ${res.status}` };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 20 * 1024 * 1024) return { ok: false, error: '文件超过 20 MB，拒绝落盘' };
    fs.writeFileSync(target, buf);
    return { ok: true, file: fileName, path: target, bytes: buf.length, note: '已下载，重启服务器后加载' };
  }

  /* ------------------ 插件包：下载 → 解压 → 勾选安装 ------------------ */

  /** 解压暂存区：data\plugin-stage\<token>\ */
  stageRoot() {
    return path.join(this.dataDir, 'plugin-stage');
  }

  /**
   * 下载 zip。GitHub Releases 在国内经常卡住或直接断，
   * 主站失败就依次换公共镜像重试（只对 github 域名启用）。
   *
   * opts.onProgress({via, mirror, bytes, total}) —— 边下边报，前端据此画进度条
   * opts.signal —— 外部 AbortSignal，用来「取消下载」
   */
  async fetchZipBuf(url, opts = {}) {
    const clean = String(url || '').trim();
    if (!/^https?:\/\//i.test(clean)) return { ok: false, error: '下载地址要以 http:// 或 https:// 开头' };
    // 原始地址先过完整校验：确认指向私网/回环就直接拒绝，不进镜像重试
    // （镜像 URL 是把原地址拼在后面，不能靠它绕过）。
    // 但只是本机 DNS 解析失败时别堵死镜像：国内 github.com 常解析不动、
    // 镜像却能下，这正是镜像存在的意义；每一跳仍由 fetchPublic 逐跳校验。
    let directDnsFailed = false;
    try {
      await assertNotPrivateUrl(clean, '插件下载地址');
    } catch (e) {
      if (!e || e.ssrfReason !== 'dns') return { ok: false, error: (e && e.message) || String(e) };
      directDnsFailed = true;
    }
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    const tries = [clean];
    if (/^https?:\/\/(github\.com|objects\.githubusercontent\.com|codeload\.github\.com)\//i.test(clean)) {
      for (const m of ['https://ghfast.top/', 'https://gh-proxy.com/', 'https://ghproxy.net/']) tries.push(m + clean);
    }
    // 直连域名刚确认解析不动、又有镜像可走：跳过直连，省一次重复解析等待
    if (directDnsFailed && tries.length > 1) tries.shift();
    const errs = [];
    let first = true;
    for (const u of tries) {
      const isMirror = !first;
      first = false;
      try {
        const timeout = AbortSignal.timeout(isMirror ? 90000 : 15000);
        const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
        const res = await fetchPublic(u, {
          headers: { 'User-Agent': UA, Accept: 'application/octet-stream,*/*' },
          // 直连只给 15 秒——国内拉 GitHub Releases 经常是「不报错、一直不出数据」，
          // 干等 60 秒不如赶紧换镜像；镜像给足 90 秒，慢但能下来的多在这里。
          signal
        }, { label: '插件下载地址', maxRedirects: 10 });
        if (!res.ok) {
          errs.push(`${hostOf(u)} HTTP ${res.status}`);
          continue;
        }
        const total = Number(res.headers.get('content-length') || 0) || 0;
        if (onProgress) onProgress({ via: hostOf(u), mirror: isMirror, bytes: 0, total });
        let buf;
        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader();
          const chunks = [];
          let bytes = 0;
          for (;;) {
            const step = await reader.read();
            if (step.done) break;
            const chunk = Buffer.from(step.value);
            chunks.push(chunk);
            bytes += chunk.length;
            if (bytes > 80 * 1024 * 1024) {
              try { await reader.cancel(); } catch { /* 已断 */ }
              return { ok: false, error: '下载失败：文件超过 80 MB，已中止（不继续占内存）' };
            }
            if (onProgress) onProgress({ via: hostOf(u), mirror: isMirror, bytes, total });
          }
          buf = Buffer.concat(chunks);
        } else {
          buf = Buffer.from(await res.arrayBuffer());
          if (onProgress) onProgress({ via: hostOf(u), mirror: isMirror, bytes: buf.length, total: total || buf.length });
        }
        if (buf.length > 80 * 1024 * 1024) {
          errs.push(`${hostOf(u)} 超过 80 MB`);
          continue;
        }
        if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) {
          errs.push(`${hostOf(u)} 回来不是 zip`);
          continue;
        }
        return { ok: true, buf, via: hostOf(u) };
      } catch (err) {
        // 用户点的取消，别再换镜像重试
        if (opts.signal && opts.signal.aborted) return { ok: false, cancelled: true, error: '已取消下载' };
        errs.push(`${hostOf(u)} ${err && err.name === 'TimeoutError' ? '超时' : (err && err.message) || err}`);
      }
    }
    return { ok: false, error: '下载失败：' + errs.join(' · ') };
  }

  /** 把 zip 里的插件 dll 落到暂存目录，返回清单（不直接动 ServerPlugins） */
  stageZip(buf, label) {
    let entries;
    try {
      entries = readZip(buf);
    } catch (err) {
      return { ok: false, error: '解压失败：' + err.message };
    }
    const token = crypto.randomBytes(16).toString('hex');
    const dir = path.join(this.stageRoot(), token);
    fs.mkdirSync(dir, { recursive: true });

    const picked = [];
    for (const e of entries) {
      if (!/\.dll$/i.test(e.name)) continue;
      if (/\/runtimes\//i.test(e.name)) continue;
      const base = path.basename(e.name);
      if (CORE_DLL.test(base)) continue;
      const target = path.join(dir, saferName(base));
      try {
        fs.writeFileSync(target, e.data);
      } catch {
        continue;
      }
      picked.push({ name: base, size: e.data.length });
    }
    if (!picked.length) {
      fs.rmSync(dir, { recursive: true, force: true });
      return { ok: false, error: '这个包里没有可安装的插件 dll（可能只放了 TShock 本体或源码）' };
    }
    picked.sort((a, b) => a.name.localeCompare(b.name));
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ label: label || '', at: Date.now(), files: picked }), 'utf8');
    this.cleanStage();
    return { ok: true, token, dir, files: picked };
  }

  /** 暂存目录别越攒越多：超过 2 天的整包删掉 */
  cleanStage() {
    const root = this.stageRoot();
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch {
      return;
    }
    const cutoff = Date.now() - 2 * 24 * 3600 * 1000;
    for (const n of names) {
      const p = path.join(root, n);
      try {
        if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { recursive: true, force: true });
      } catch {
        /* 删不掉就留着 */
      }
    }
  }

  /** 读暂存清单 */
  readStage(token) {
    const t = String(token || '');
    if (!/^[a-z0-9-]+$/i.test(t)) return null;
    const dir = path.join(this.stageRoot(), t);
    try {
      const idx = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
      return { dir, files: idx.files || [], label: idx.label || '' };
    } catch {
      return null;
    }
  }

  /** 把勾选的 dll 从暂存区复制进 ServerPlugins */
  installStaged(token, names) {
    if (!this.pluginsDir) return { ok: false, error: '还没配置插件目录，去「设置」里填 ServerPlugins 路径' };
    const stage = this.readStage(token);
    if (!stage) return { ok: false, error: '这次解压的临时文件过期了，重新解压一次' };
    const want = (Array.isArray(names) ? names : []).map(String);
    if (!want.length) return { ok: false, error: '一个都没勾' };
    fs.mkdirSync(this.pluginsDir, { recursive: true });
    const added = [];
    const skipped = [];
    for (const n of want) {
      const hit = stage.files.find((f) => f.name === n);
      if (!hit) {
        skipped.push(n);
        continue;
      }
      const src = path.join(stage.dir, saferName(hit.name));
      const dst = path.join(this.pluginsDir, saferName(hit.name));
      try {
        fs.copyFileSync(src, dst);
        added.push({ file: path.basename(dst), size: hit.size });
      } catch (err) {
        skipped.push(`${n}（${err.message}）`);
      }
    }
    if (!added.length) return { ok: false, error: '一个都没装进去：' + skipped.join('、') };
    return {
      ok: true,
      dir: this.pluginsDir,
      added,
      skipped,
      note: `已装 ${added.length} 个，重启服务器后才加载`
    };
  }

  /** 本机 zip 文件直接解压（下载不动时的兜底：先手动下好，再从面板装） */
  stageLocalZip(filePath) {
    const p = String(filePath || '').trim();
    if (!/\.zip$/i.test(p)) return { ok: false, error: '请选择 .zip 文件' };
    let buf;
    try {
      buf = fs.readFileSync(p);
    } catch (err) {
      return { ok: false, error: '读不了这个文件：' + err.message };
    }
    return this.stageZip(buf, path.basename(p));
  }

  /** 本机 dll 直接扔进 ServerPlugins（单个插件、或解压好的 dll） */
  installLocalDll(filePath) {
    if (!this.pluginsDir) return { ok: false, error: '还没配置插件目录，去「设置」里填 ServerPlugins 路径' };
    const p = String(filePath || '').trim();
    if (!/\.dll$/i.test(p)) return { ok: false, error: '请选择 .dll 文件' };
    const base = path.basename(p);
    const dst = path.join(this.pluginsDir, saferName(base));
    try {
      fs.mkdirSync(this.pluginsDir, { recursive: true });
      fs.copyFileSync(p, dst);
      return { ok: true, file: path.basename(dst), dir: this.pluginsDir, note: '已复制，重启服务器后加载' };
    } catch (err) {
      return { ok: false, error: '复制失败：' + err.message };
    }
  }
}

/** zip 里跟着打包的 TShock / 运行时 dll，不能当插件装，装了会冲突 */
const CORE_DLL =
  /^(tshockapi|terrariaserver|otapi|monomod|newtonsoft\.json|0harmony|mono\.cecil|netstandard|mscorlib|system\.[\w.]*|microsoft\.[\w.]*|xunit[\w.]*)\.dll$/i;

function saferName(n) {
  return String(n).replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'plugin.dll';
}

function hostOf(u) {
  try {
    return new URL(u).host;
  } catch {
    return String(u).slice(0, 30);
  }
}

function safeName(n) {
  return String(n)
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120) || 'plugin.dll';
}

function filterItems(items, q) {
  const k = q.trim().toLowerCase();
  if (!k) return items;
  return items.filter((p) =>
    [p.name, p.desc, (p.deps || []).join(' '), p.author || '', (p.topics || []).join(' ')].join(' ').toLowerCase().includes(k)
  );
}

function publicMeta(meta) {
  return { title: meta.title, repo: meta.repo, note: meta.note };
}

module.exports = { Store, SOURCES, parseCnTable, parseOfficialList, mapRepo, assertNotPrivateUrl };
