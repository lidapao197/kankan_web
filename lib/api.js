'use strict';

/**
 * 接口路由：/api/*
 * 统一返回 { code, msg, data }，异常不抛给前端。
 */

const express = require('express');
const config = require('./config');
const { ok, fail, CODES } = require('./response');
const cache = require('./cache');
const tmdb = require('./tmdb');
const pan = require('./pan');
const settings = require('./settings');
const { fetchText } = require('./http');
const log = require('./log');

const router = express.Router();

/**
 * 统一路由包装：日志、异常收敛、响应体。
 * handler 只写业务，返回 tmdb 层的 { ok, data } / { ok:false, code, msg }。
 * label 可传字符串或 (req) => string。
 */
function route(label, handler) {
  return async (req, res) => {
    const name = typeof label === 'function' ? label(req) : label;
    try {
      const result = await handler(req);
      // 接口数据不进浏览器缓存：改了代码/数据后，前端立刻拿到新结果
      res.set('Cache-Control', 'no-cache');
      // 上游失败已在 http 层记过日志，这里不重复
      if (!result.ok) return res.status(200).json(fail(result.code, result.msg));
      return res.status(200).json(ok(result.data));
    } catch (err) {
      log.error(`api ${name} failed ${err?.message || err}`);
      return res.status(200).json(fail(CODES.INTERNAL, '服务内部错误'));
    }
  };
}

/** 把 query 里的数字参数夹到 [min, max]，非法时用 fallback */
function clampLimit(raw, fallback, min = 1, max = 20) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

router.get('/home/hot', route('home/hot', (req) => {
  const limit = clampLimit(req.query.limit, config.home.hotLimit);
  return cache.wrap(`hot:${limit}`, config.cache.listTtlMs, () => tmdb.getTrendingToday(limit));
}));

router.get('/home/week', route('home/week', (req) => {
  const limit = clampLimit(req.query.limit, config.home.weekLimit);
  return cache.wrap(`week:${limit}`, config.cache.listTtlMs, () => tmdb.getTrendingWeek(limit));
}));

// 平台片库：按播出平台拉取最新首播剧集（腾讯视频 2007 / 爱奇艺 1330 / 优酷 1419 / 芒果TV 1631）
router.get('/platform/tv', route((req) => `platform/${req.query.network || '2007'}/p${req.query.page || 1}`, (req) => {
  const network = String(req.query.network || '2007').trim();
  const page = clampLimit(req.query.page, 1, 1, 500);
  return cache.wrap(`platform:${network}:p${page}`, config.cache.listTtlMs, () => tmdb.platformTv(network, page));
}));

// 全球影剧：最新上映 / 即将上映（影+剧混合，全部题材/全球）
router.get('/latest', route('latest', (req) => {
  const limit = clampLimit(req.query.limit, 20, 1, 40);
  const page = clampLimit(req.query.page, 1, 1, 500);
  return cache.wrap(`latest:p${page}:${limit}`, config.cache.listTtlMs, () => tmdb.releaseMixed('latest', limit, page));
}));

// 全球影剧·最新上映分行：电影 / 剧集 / 动画各一行（供分类样式页使用）
router.get('/latest/rows', route('latest/rows', (req) => {
  const limit = clampLimit(req.query.limit, 18, 1, 40);
  return cache.wrap(`latestRows:${limit}`, config.cache.listTtlMs, () => tmdb.latestRows(limit));
}));

// 全球影剧·即将上映分行：电影 / 剧集 / 动画各一行
router.get('/upcoming/rows', route('upcoming/rows', (req) => {
  const limit = clampLimit(req.query.limit, 18, 1, 40);
  return cache.wrap(`upcomingRows:${limit}`, config.cache.listTtlMs, () => tmdb.upcomingRows(limit));
}));

router.get('/upcoming', route('upcoming', (req) => {
  const limit = clampLimit(req.query.limit, 20, 1, 40);
  const page = clampLimit(req.query.page, 1, 1, 500);
  return cache.wrap(`upcoming:p${page}:${limit}`, config.cache.listTtlMs, () => tmdb.releaseMixed('upcoming', limit, page));
}));

// 动画新番：TMDB 动画题材（16），最近首播在前
router.get('/anime', route('anime', (req) => {
  const limit = clampLimit(req.query.limit, 20, 1, 40);
  const page = clampLimit(req.query.page, 1, 1, 500);
  return cache.wrap(`anime:p${page}:${limit}`, config.cache.listTtlMs, () => tmdb.releaseMixed('anime', limit, page));
}));

router.get('/movie/:id', route((req) => `movie/${req.params.id}`, (req) =>
  cache.wrap(`movie:${req.params.id}`, config.cache.listTtlMs, () => tmdb.getMovieDetail(req.params.id)),
));

// 详情：电影与剧集共用（type = movie | tv，TMDB 两套 id 空间独立）
router.get('/detail/:type/:id', route((req) => `detail/${req.params.type}/${req.params.id}`, (req) => {
  const type = req.params.type === 'tv' ? 'tv' : 'movie';
  const id = clampLimit(req.params.id, 0, 1, 99999999);
  if (!id) return { ok: false, code: CODES.BAD_REQUEST, msg: '影片 id 不合法' };
  return cache.wrap(`detail:${type}:${id}`, config.cache.listTtlMs, () => tmdb.getMovieDetail(id, type));
}));

router.get('/search', route('search', (req) => {
  const page = clampLimit(req.query.page, 1, 1, 20);
  return tmdb.searchTitles(req.query.q, page);
}));

// 网盘搜索：engine=mipan（快，默认）| pan（全，慢）。成功才进缓存，避免把一次上游故障缓存 5 分钟
router.get('/pan/search', route((req) => `pan/${req.query.engine === 'pan' ? 'pan' : 'mipan'}`, async (req) => {
  const q = String(req.query.q || '').trim();
  if (!q) return { ok: true, data: { list: [], total: 0, query: '' } };

  const engine = req.query.engine === 'pan' ? 'pan' : 'mipan';
  const conf = settings.get();
  const baseUrl = engine === 'pan' ? conf.panBaseUrl : conf.mipanOrigin;
  const key = `pan:${engine}:${baseUrl}:${q.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const result = engine === 'pan' ? await pan.searchPan(q) : await pan.searchMipan(q);
  if (result.ok) cache.set(key, result, config.pan.cacheTtlMs);
  return result;
}));

// 资源站分类页：原样返回 HTML，前端用 DOMParser 按 .module-item 解析。
// 只接受白名单站点/分类/页码，URL 在服务端拼装；多域名按顺序故障切换，成功才进缓存。
router.get('/wogg/list', route((req) => `wogg/${req.query.site || ''}/${req.query.cat || ''}/p${req.query.page || 1}`, async (req) => {
  const sites = config.wogg.sites;
  const site = sites.find((s) => s.id === String(req.query.site || '')) || sites[0];
  const catIds = site.cats.map(([id]) => id);
  const cat = catIds.includes(String(req.query.cat || '')) ? String(req.query.cat) : catIds[0];
  const page = clampLimit(req.query.page, 1, 1, 100);
  const key = `wogg:${site.id}:${cat}:p${page}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const path = site.categoryUrl.replace('{cat}', cat).replace('{page}', page);
  let lastMsg = '';
  for (const domain of site.domains) {
    const res = await fetchText(domain + path, {
      retries: 0,
      timeoutMs: config.wogg.timeoutMs,
      headers: { referer: `${domain}/` },
    });
    if (!res.ok) { lastMsg = res.msg; continue; }
    // Cloudflare 盾页等“假 200”也按失败处理，换下一个域名
    if (/just a moment|cf-browser|access denied/i.test(res.data.slice(0, 4000))) {
      lastMsg = '数据源被拦截';
      continue;
    }
    const result = { ok: true, data: { site: site.id, cat, page, base: domain, html: res.data } };
    cache.set(key, result, config.wogg.cacheTtlMs);
    return result;
  }
  return { ok: false, code: CODES.UPSTREAM, msg: lastMsg || '数据源请求失败' };
}));

// 资源站详情页 HTML（前端解析出网盘链接列表；path 只允许站内相对路径）
router.get('/wogg/detail', route((req) => `wogg/detail/${req.query.site || ''}/${req.query.path || ''}`, async (req) => {
  const sites = config.wogg.sites;
  const site = sites.find((s) => s.id === String(req.query.site || '')) || sites[0];
  const path = String(req.query.path || '');
  if (!path.startsWith('/') || path.includes('://')) {
    return { ok: false, code: CODES.BAD_REQUEST, msg: 'path 不合法' };
  }
  const key = `wogg:detail:${site.id}:${path}`;
  const hit = cache.get(key);
  if (hit) return hit;

  let lastMsg = '';
  for (const domain of site.domains) {
    const res = await fetchText(domain + path, {
      retries: 0,
      timeoutMs: config.wogg.timeoutMs,
      headers: { referer: `${domain}/` },
    });
    if (!res.ok) { lastMsg = res.msg; continue; }
    if (/just a moment|cf-browser|access denied/i.test(res.data.slice(0, 4000))) {
      lastMsg = '数据源被拦截';
      continue;
    }
    const result = { ok: true, data: { site: site.id, path, base: domain, html: res.data } };
    cache.set(key, result, config.wogg.cacheTtlMs);
    return result;
  }
  return { ok: false, code: CODES.UPSTREAM, msg: lastMsg || '数据源请求失败' };
}));

// 设置：网盘搜索引擎地址（持久化到 data/settings.json）
router.get('/settings', route('settings/get', () => ({ ok: true, data: settings.get() })));

router.post('/settings', route('settings/save', (req) => {
  const saved = settings.save(req.body || {});
  if (!saved.ok) return { ok: false, code: CODES.BAD_REQUEST, msg: saved.msg };
  pan.resetCaches(); // 地址变更后旧鉴权失效
  return { ok: true, data: saved.data };
}));

module.exports = router;
