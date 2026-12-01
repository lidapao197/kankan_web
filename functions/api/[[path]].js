'use strict';

/**
 * Cloudflare Pages Function：接管 /api/*，与本地 Express 版（lib/）行为对齐。
 * 约定不变：一律 HTTP 200 + { code, msg, data }；/api/img 返回图片二进制。
 * 与本地版的差异：无磁盘（详情/海报缓存改为内存 TTL，设置仅存当前 isolate），
 * 日志走 console（CF 面板可见），无需代理探测。
 */

/* ---------------- 常量 ---------------- */

const CODES = {
  OK: 0,
  UPSTREAM: 1001,
  UPSTREAM_PARSE: 1002,
  NO_KEY: 1003,
  NOT_FOUND: 1004,
  BAD_REQUEST: 1005,
  INTERNAL: 1099,
};

const TMDB = {
  baseUrl: 'https://api.themoviedb.org/3',
  imageBase: 'https://image.tmdb.org/t/p',
  language: 'zh-CN',
  userAgent: 'kankan-web/1.0 (+cloudflare)',
};

const IMAGE_SIZES = { poster: 'w500', backdrop: 'w1280', still: 'w300', profile: 'w185' };
const IMAGE_HOST = /(^|\.)image\.tmdb\.org$/i;

const HTTP_TIMEOUT_MS = 10_000;
const HTTP_RETRIES = 1;
const LIST_TTL_MS = 10 * 60 * 1000;

const PAN = {
  baseUrl: 'https://so.252035.xyz',
  mipanOrigin: 'https://www.mipan.so',
  // 上游拦截非浏览器 UA，必须独立指定
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  cacheTtlMs: 5 * 60 * 1000,
  limit: 60,
  // CF 单请求时长有限，比本地的 30s 略收紧
  timeoutMs: 25_000,
  mipanTimeoutMs: 12_000,
};

/* ---------------- 响应与日志 ---------------- */

let TMDB_KEY = '';

function ok(data, msg = 'ok') {
  return { code: CODES.OK, msg, data: data ?? null };
}

function fail(code, msg, data = null) {
  return { code, msg, data };
}

function json(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' },
  });
}

function safeUrl(url) {
  return String(url).replace(/([?&]api_key=)[^&]*/gi, '$1***');
}

/* ---------------- 上游请求 ---------------- */

async function fetchWithTimeout(url, init = {}, timeoutMs = HTTP_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** 统一 { ok, data } / { ok:false, code, msg }，超时与失败重试收敛在这里 */
async function fetchJson(url, init = {}) {
  const retries = Number.isFinite(Number(init.retries)) ? Number(init.retries) : HTTP_RETRIES;
  const attempts = Math.max(0, retries) + 1;
  const timeoutMs = Number(init.timeoutMs) > 0 ? Number(init.timeoutMs) : HTTP_TIMEOUT_MS;
  let lastMsg = '上游请求失败';

  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetchWithTimeout(url, {
        method: init.method || 'GET',
        headers: {
          'user-agent': TMDB.userAgent,
          accept: 'application/json',
          ...(init.headers || {}),
        },
        body: init.body,
      }, timeoutMs);
      const text = await res.text();
      if (res.status < 200 || res.status >= 300) {
        lastMsg = `上游返回 ${res.status}`;
        console.warn(`upstream status ${res.status} url=${safeUrl(url)}`);
        if (res.status === 404) return { ok: false, code: CODES.NOT_FOUND, msg: '上游没有这个资源' };
        if (res.status === 401 || res.status === 403) {
          return { ok: false, code: CODES.UPSTREAM, msg: '数据源鉴权失败，请检查密钥' };
        }
        continue;
      }
      try {
        return { ok: true, data: JSON.parse(text) };
      } catch {
        console.error(`upstream json parse failed url=${safeUrl(url)}`);
        return { ok: false, code: CODES.UPSTREAM_PARSE, msg: '上游返回的不是有效数据' };
      }
    } catch (err) {
      const aborted = err?.name === 'AbortError' || /abort/i.test(String(err?.message || ''));
      lastMsg = aborted ? '数据源请求超时' : '数据源连接失败';
      console.warn(`upstream ${aborted ? 'timeout' : 'error'} url=${safeUrl(url)} msg=${err?.message || err}`);
    }
  }

  return { ok: false, code: CODES.UPSTREAM, msg: lastMsg };
}

/* ---------------- 内存缓存（TTL + 单飞，isolate 级） ---------------- */

const store = new Map();

function cacheGet(key) {
  const hit = store.get(key);
  if (!hit) return null;
  if (hit.expireAt <= Date.now()) {
    store.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value, ttlMs) {
  store.set(key, { value, expireAt: Date.now() + Math.max(1000, ttlMs) });
}

async function cacheWrap(key, ttlMs, loader) {
  const cached = cacheGet(key);
  if (cached) return cached;

  const inflight = store.get(`${key}::inflight`);
  if (inflight) return inflight.value;

  const promise = Promise.resolve()
    .then(loader)
    .finally(() => store.delete(`${key}::inflight`));
  store.set(`${key}::inflight`, { value: promise });

  const value = await promise;
  cacheSet(key, value, ttlMs);
  return value;
}

/* ---------------- TMDB 数据层 ---------------- */

function clampLimit(raw, fallback, min = 1, max = 20) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function imgProxy(url) {
  const u = String(url || '');
  if (!u || u.startsWith('/api/img')) return u;
  return `/api/img?url=${encodeURIComponent(u)}`;
}

function imageUrl(filePath, size = IMAGE_SIZES.poster) {
  if (!filePath) return '';
  return imgProxy(`${TMDB.imageBase}/${size}${filePath}`);
}

const regionNames = (() => {
  try { return new Intl.DisplayNames(['zh-CN'], { type: 'region' }); } catch { return null; }
})();

function regionLabel(code, fallback) {
  const iso = String(code || '').trim();
  if (iso && regionNames) {
    try {
      const label = regionNames.of(iso);
      if (label && label !== iso) return label;
    } catch { /* 非法地区码忽略 */ }
  }
  return String(fallback || iso || '').trim();
}

function buildUrl(pathname, params = {}) {
  const url = new URL(`${TMDB.baseUrl}${pathname}`);
  url.searchParams.set('api_key', TMDB_KEY);
  // language 传 null 表示不限制语言（images 接口用，否则中文条目基本拿不到图）
  if (params.language !== null) {
    url.searchParams.set('language', params.language || TMDB.language);
  }
  for (const [key, value] of Object.entries(params)) {
    if (key === 'language') continue;
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function normalizeMovie(item, mediaType) {
  if (!item || typeof item !== 'object') return null;
  const id = Number(item.id) || 0;
  if (!id) return null;
  const date = String(item.release_date || item.first_air_date || '');
  return {
    id,
    title: item.title || item.name || item.original_title || item.original_name || '未命名',
    originalTitle: item.original_title || item.original_name || '',
    overview: item.overview || '',
    year: date ? date.slice(0, 4) : '',
    releaseDate: date,
    score: Number(item.vote_average || 0),
    votes: Number(item.vote_count || 0),
    popularity: Number(item.popularity || 0),
    language: item.original_language || '',
    adult: Boolean(item.adult),
    poster: imageUrl(item.poster_path, IMAGE_SIZES.poster),
    backdrop: imageUrl(item.backdrop_path, IMAGE_SIZES.backdrop),
    genreIds: Array.isArray(item.genre_ids) ? item.genre_ids : [],
    mediaType: mediaType || item.media_type || (item.name !== undefined ? 'tv' : 'movie'),
  };
}

function normalizeList(payload, limit, mediaType) {
  const results = Array.isArray(payload?.results) ? payload.results : [];
  const list = results.map((x) => normalizeMovie(x, mediaType)).filter(Boolean);
  return typeof limit === 'number' ? list.slice(0, limit) : list;
}

async function call(pathname, params) {
  if (!TMDB_KEY) {
    return { ok: false, code: CODES.NO_KEY, msg: '缺少 TMDB 密钥，请在 Pages 环境变量中设置 TMDB_API_KEY' };
  }
  const res = await fetchJson(buildUrl(pathname, params));
  if (!res.ok) return res;
  return { ok: true, data: res.data };
}

async function getTrendingToday(limit) {
  const res = await call('/trending/movie/day');
  if (!res.ok) return res;
  return { ok: true, data: normalizeList(res.data, limit, 'movie') };
}

async function getTrendingWeek(limit) {
  const res = await call('/trending/movie/week');
  if (!res.ok) return res;
  return { ok: true, data: normalizeList(res.data, limit) };
}

async function getImages(movieId, mediaType = 'movie') {
  const id = Number(movieId);
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, code: CODES.BAD_REQUEST, msg: '影片 id 不合法' };
  }
  const endpoint = mediaType === 'tv' ? 'tv' : 'movie';
  const res = await fetchJson(buildUrl(`/${endpoint}/${id}/images`, { language: null }));
  if (!res.ok) return res;
  const list = Array.isArray(res.data?.backdrops) ? res.data.backdrops : [];
  return { ok: true, data: list };
}

async function getMovieDetail(movieId, mediaType = 'movie') {
  const type = mediaType === 'tv' ? 'tv' : 'movie';
  const id = Number(movieId);
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, code: CODES.BAD_REQUEST, msg: '影片 id 不合法' };
  }

  const res = await call(`/${type}/${id}`, { append_to_response: 'credits,images' });
  if (!res.ok) return res;

  const raw = res.data || {};

  // append 出来的 images 会按 language 过滤，中文条目常常是空的，单独再取一次全语言
  let backdropList = Array.isArray(raw?.images?.backdrops) ? raw.images.backdrops : [];
  if (backdropList.length === 0) {
    const fullImages = await getImages(id, type);
    if (fullImages.ok) backdropList = fullImages.data;
  }

  const movie = normalizeMovie(raw, type);
  if (!movie) return { ok: false, code: CODES.UPSTREAM_PARSE, msg: '上游返回的影片数据为空' };

  const cast = Array.isArray(raw?.credits?.cast) ? raw.credits.cast.slice(0, 8) : [];
  const crew = Array.isArray(raw?.credits?.crew) ? raw.credits.crew : [];
  const jobs = ['Director', 'Screenplay', 'Writer'];
  const directors = crew
    .filter((p) => jobs.includes(String(p?.job || '')))
    .slice(0, 3)
    .map((p) => p?.name)
    .filter(Boolean);

  const genres = Array.isArray(raw?.genres) ? raw.genres.map((g) => g?.name).filter(Boolean) : [];
  const runtime = Number(raw?.runtime || 0);
  const countryList = Array.isArray(raw?.production_countries) ? raw.production_countries : [];
  const originList = Array.isArray(raw?.origin_country) ? raw.origin_country : [];
  const regions = Array.from(new Set([
    ...countryList.map((c) => regionLabel(c?.iso_3166_1, c?.name)),
    ...originList.map((code) => regionLabel(code)),
  ].filter(Boolean))).slice(0, 3);

  const data = {
    ...movie,
    runtime,
    genres,
    regions,
    directors,
    tagline: raw?.tagline || '',
    status: raw?.status || '',
    episodes: type === 'tv' ? Number(raw?.number_of_episodes || 0) : 0,
    seasons: type === 'tv' ? Number(raw?.number_of_seasons || 0) : 0,
    inProduction: type === 'tv' ? Boolean(raw?.in_production) : false,
    homepage: raw?.homepage || '',
    mediaType: type,
    // CF 版无本地海报缓存，前端会回退 backdrop（w1280）
    posterHd: '',
    cast: cast.map((p) => ({
      id: p?.id || 0,
      name: p?.name || '',
      character: p?.character || '',
      photo: imageUrl(p?.profile_path, IMAGE_SIZES.profile),
    })),
    stills: backdropList.slice(0, 6).map((img) => imageUrl(img?.file_path, IMAGE_SIZES.backdrop)),
  };

  return { ok: true, data };
}

async function searchTitles(query, page = 1) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, code: CODES.BAD_REQUEST, msg: '请输入搜索关键词' };
  const res = await call('/search/multi', { query: q, page, include_adult: 'false' });
  if (!res.ok) return res;

  const payload = res.data || {};
  const list = (Array.isArray(payload.results) ? payload.results : [])
    .filter((x) => x && (x.media_type === 'movie' || x.media_type === 'tv'))
    .map((x) => normalizeMovie(x, x.media_type))
    .filter(Boolean)
    .slice(0, 20);

  return {
    ok: true,
    data: {
      query: q,
      page: Number(payload.page || page),
      totalPages: Number(payload.total_pages || 1),
      totalResults: Number(payload.total_results || 0),
      list,
    },
  };
}

async function platformTv(network, page) {
  const nid = String(network || '2007').trim();
  if (!/^\d+$/.test(nid)) {
    return { ok: false, code: CODES.BAD_REQUEST, msg: '平台参数不合法' };
  }
  const pageNo = Math.min(500, Math.max(1, Number(page) || 1));
  const res = await call('/discover/tv', {
    with_networks: nid,
    sort_by: 'first_air_date.desc', // 最新首播在前
    include_adult: 'false',
    without_genres: '10764,10767', // 只排除综艺/脱口秀；动画暂不排除
    page: pageNo,
  });
  if (!res.ok) return res;
  const payload = res.data || {};
  return {
    ok: true,
    data: {
      list: (payload.results || []).filter((x) => x && (x.name || x.title)).map((x) => normalizeMovie(x, 'tv')),
      page: pageNo,
      totalPages: Number(payload.total_pages) || 1,
      totalResults: Number(payload.total_results) || 0,
    },
  };
}

async function releaseMixed(mode, limit = 20, page = 1) {
  const today = new Date().toISOString().slice(0, 10);
  const maxDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const upcoming = mode === 'upcoming';
  const [movies, tvs] = await Promise.all([
    mode === 'anime'
      ? Promise.resolve({ ok: false })
      : call('/discover/movie', upcoming
        ? { include_adult: 'false', page, sort_by: 'popularity.desc', 'primary_release_date.gte': today }
        : { include_adult: 'false', 'vote_count.gte': 10, page, sort_by: 'primary_release_date.desc', 'primary_release_date.lte': maxDate }),
    call('/discover/tv', mode === 'anime'
      ? { include_adult: 'false', 'vote_count.gte': 10, page, with_genres: '16', sort_by: 'first_air_date.desc', 'first_air_date.lte': maxDate }
      : upcoming
        ? { include_adult: 'false', page, sort_by: 'popularity.desc', 'first_air_date.gte': today }
        : { include_adult: 'false', 'vote_count.gte': 10, page, sort_by: 'first_air_date.desc', 'first_air_date.lte': maxDate }),
  ]);
  let list = [
    ...((movies.ok && movies.data.results) || []).map((x) => normalizeMovie(x, 'movie')),
    ...((tvs.ok && tvs.data.results) || []).map((x) => normalizeMovie(x, 'tv')),
  ];
  if (upcoming) {
    list.sort((a, b) => {
      const da = String(a.releaseDate || '');
      const db = String(b.releaseDate || '');
      if (!da && !db) return 0;
      if (!da) return 1; // 无日期沉底
      if (!db) return -1;
      return da.localeCompare(db);
    });
  } else {
    list.sort((a, b) => String(b.releaseDate || '').localeCompare(String(a.releaseDate || '')));
  }
  const trimmed = typeof limit === 'number' ? list.slice(0, limit) : list;
  return { ok: true, data: { list: trimmed, total: list.length } };
}

/* ---------------- 设置（仅当前 isolate 内存；持久化需另行接 KV） ---------------- */

const SETTINGS_DEFAULTS = { panBaseUrl: PAN.baseUrl, mipanOrigin: PAN.mipanOrigin };
let settingsState = { ...SETTINGS_DEFAULTS };

function normalizeUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    u.search = '';
    u.hash = '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function settingsGet() {
  return { ...settingsState, defaults: { ...SETTINGS_DEFAULTS } };
}

function settingsSave(payload) {
  const panRaw = String((payload && payload.panBaseUrl) || '').trim();
  const miRaw = String((payload && payload.mipanOrigin) || '').trim();
  const panBaseUrl = panRaw ? normalizeUrl(panRaw) : SETTINGS_DEFAULTS.panBaseUrl;
  const mipanOrigin = miRaw ? normalizeUrl(miRaw) : SETTINGS_DEFAULTS.mipanOrigin;

  if (panRaw && !panBaseUrl) return { ok: false, msg: '盘搜地址不是有效的 http(s) 链接' };
  if (miRaw && !mipanOrigin) return { ok: false, msg: '觅搜地址不是有效的 http(s) 链接' };

  settingsState = { panBaseUrl, mipanOrigin };
  mipanToken = { origin: '', value: '', expireAt: 0 };
  return { ok: true, data: settingsGet() };
}

/* ---------------- 网盘搜索 ---------------- */

const TYPE_LABEL = {
  quark: '夸克', aliyun: '阿里', baidu: '百度', uc: 'UC', tianyi: '天翼',
  xunlei: '迅雷', 123: '123', 115: '115', mobile: '移动', guangya: '光鸭',
  magnet: '磁力', ed2k: '电驴', pikpak: 'PikPak', other: '其它',
};

const ALL_TYPES = [
  'quark', 'aliyun', 'baidu', 'uc', 'tianyi', 'xunlei',
  '123', '115', 'mobile', 'guangya', 'magnet', 'ed2k',
];

const QUALITY_KEYWORDS = [
  { k: ['dolby vision', 'dovi', '杜比视界'], s: 100 },
  { k: ['hdr10+'], s: 90 },
  { k: ['hdr10', 'hdr', 'hlg'], s: 80 },
  { k: ['4k', '2160p', 'uhd', '8k'], s: 70 },
  { k: ['remux', '蓝光原盘', '原盘', 'bluray', 'blu-ray'], s: 65 },
  { k: ['高码率', '高码', 'x265', 'h265', 'hevc'], s: 55 },
  { k: ['杜比全景声', 'atmos'], s: 50 },
  { k: ['1080p', '1080i', 'fhd'], s: 40 },
  { k: ['60fps', '60帧'], s: 30 },
  { k: ['720p'], s: 20 },
  { k: ['web-dl', 'bdrip'], s: 15 },
  { k: ['国语', '粤语', '中字', '双语'], s: 5 },
];

function qualityScore(title) {
  const t = String(title || '').toLowerCase();
  return QUALITY_KEYWORDS.reduce((sum, row) => (row.k.some((k) => t.includes(k)) ? sum + row.s : sum), 0);
}

function qualityTagsOf(title) {
  const t = String(title || '').toLowerCase();
  const tags = [];
  if (/dolby.?vision|dovi|杜比视界/.test(t)) tags.push('杜比视界');
  else if (/hdr/.test(t)) tags.push('HDR');
  if (/4k|2160p|uhd|8k/.test(t)) tags.push('4K');
  if (/remux|蓝光原盘|bluray|blu-ray|原盘/.test(t)) tags.push('蓝光');
  if (/高码率|高码|x265|h265|hevc/.test(t)) tags.push('高码');
  if (/1080p|1080i/.test(t)) tags.push('1080P');
  if (/60fps|60帧/.test(t)) tags.push('60帧');
  return tags.slice(0, 3);
}

const cleanText = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const normUrl = (u) => String(u || '').trim().replace(/[?&]+$/, '');

function cleanDate(value) {
  const s = String(value || '').trim();
  if (!s || /^0001-/.test(s)) return '';
  const day = s.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '';
}

function normalizePan(body, q) {
  const root = body && body.data && typeof body.data === 'object' ? body.data : (body || {});
  const byType = (root && root.merged_by_type) || {};

  const seen = new Set();
  const list = [];
  Object.keys(byType).forEach((type) => {
    (byType[type] || []).forEach((item) => {
      if (!item) return;
      const url = String(item.url || item.share_url || '').trim();
      if (!url) return;
      const key = `${type}|${normUrl(url)}`;
      if (seen.has(key)) return;
      seen.add(key);

      const title = cleanText(item.note || item.title || item.name || q);
      list.push({
        type,
        label: TYPE_LABEL[type] || type,
        title,
        url,
        password: cleanText(item.password || item.pwd),
        date: cleanDate(item.datetime || item.time),
        tags: qualityTagsOf(title),
      });
    });
  });

  list.sort((a, b) => qualityScore(b.title) - qualityScore(a.title));

  return {
    ok: true,
    data: { list: list.slice(0, PAN.limit), total: list.length, query: q },
  };
}

async function searchPan(keyword) {
  const q = cleanText(keyword).slice(0, 60);
  if (!q) return { ok: true, data: { list: [], total: 0, query: '' } };

  const baseUrl = settingsState.panBaseUrl;
  const callPan = () => fetchJson(`${baseUrl}/api/search`, {
    method: 'POST',
    retries: 0,
    timeoutMs: PAN.timeoutMs,
    headers: {
      'content-type': 'application/json',
      'user-agent': PAN.userAgent,
      origin: baseUrl,
      referer: `${baseUrl}/`,
    },
    body: JSON.stringify({ kw: q, res: 'merge', cloud_types: ALL_TYPES, src: 'all' }),
  });

  let res = await callPan();
  // 上游边缘节点偶发 400/502（返回很快），这类失败快速重试一次；超时类失败不重试
  if (!res.ok && /^上游返回/.test(String(res.msg || ''))) res = await callPan();
  if (!res.ok) return res;
  return normalizePan(res.data, q);
}

let mipanToken = { origin: '', value: '', expireAt: 0 };

async function mipanTokenGet(origin) {
  if (mipanToken.origin === origin && mipanToken.value && Date.now() < mipanToken.expireAt) {
    return mipanToken.value;
  }

  const res = await fetchJson(`${origin}/api/token`, {
    retries: 0,
    timeoutMs: PAN.mipanTimeoutMs,
    headers: {
      'user-agent': PAN.userAgent,
      accept: 'application/json',
      referer: `${origin}/`,
    },
  });
  if (!res.ok) return '';
  const token = String((res.data && res.data.token) || '');
  if (!token) return '';
  mipanToken = { origin, value: token, expireAt: Date.now() + 6 * 60 * 60 * 1000 };
  return token;
}

async function searchMipan(keyword) {
  const q = cleanText(keyword).slice(0, 60);
  if (!q) return { ok: true, data: { list: [], total: 0, query: '' } };

  const origin = settingsState.mipanOrigin;
  const callMipan = (token) => fetchJson(`${origin}/api/search`, {
    method: 'POST',
    retries: 0,
    timeoutMs: PAN.mipanTimeoutMs,
    headers: {
      'content-type': 'application/json',
      'user-agent': PAN.userAgent,
      'x-mipan-token': token,
      referer: `${origin}/`,
    },
    body: JSON.stringify({ kw: q }),
  });

  const token = await mipanTokenGet(origin);
  if (!token) return { ok: false, code: CODES.UPSTREAM, msg: '觅搜鉴权失败' };

  let res = await callMipan(token);
  if (!res.ok) {
    // token 可能过期：强制刷新后重试一次
    mipanToken = { origin: '', value: '', expireAt: 0 };
    const fresh = await mipanTokenGet(origin);
    if (fresh) res = await callMipan(fresh);
  }
  if (!res.ok) return res;
  return normalizePan(res.data, q);
}

/* ---------------- 图片代理 ---------------- */

async function imageProxy(url) {
  let target;
  try {
    target = new URL(String(url.searchParams.get('url') || ''));
  } catch {
    return new Response('bad url', { status: 400 });
  }
  if (target.protocol !== 'https:' || !IMAGE_HOST.test(target.hostname)) {
    return new Response('bad host', { status: 400 });
  }
  // 图床偶发连接重置：重试一次（与本地 fetchBuffer 行为一致）
  for (let i = 0; i < 2; i += 1) {
    try {
      const res = await fetchWithTimeout(target.toString(), { headers: { accept: 'image/*' } }, 30_000);
      if (!res.ok || !res.body) continue;
      return new Response(res.body, {
        headers: {
          'content-type': res.headers.get('content-type') || 'image/jpeg',
          'cache-control': 'public, max-age=604800',
        },
      });
    } catch { /* 重试 */ }
  }
  return new Response('upstream error', { status: 502 });
}

/* ---------------- 路由 ---------------- */

const ROUTES = [
  {
    method: 'GET', name: 'home/hot', pattern: /^\/api\/home\/hot$/,
    run: (u) => {
      const limit = clampLimit(u.searchParams.get('limit'), 12);
      return cacheWrap(`hot:${limit}`, LIST_TTL_MS, () => getTrendingToday(limit));
    },
  },
  {
    method: 'GET', name: 'home/week', pattern: /^\/api\/home\/week$/,
    run: (u) => {
      const limit = clampLimit(u.searchParams.get('limit'), 12);
      return cacheWrap(`week:${limit}`, LIST_TTL_MS, () => getTrendingWeek(limit));
    },
  },
  {
    method: 'GET',
    name: (u) => `platform/${u.searchParams.get('network') || '2007'}/p${u.searchParams.get('page') || 1}`,
    pattern: /^\/api\/platform\/tv$/,
    run: (u) => {
      const network = String(u.searchParams.get('network') || '2007').trim();
      const page = clampLimit(u.searchParams.get('page'), 1, 1, 500);
      return cacheWrap(`platform:${network}:p${page}`, LIST_TTL_MS, () => platformTv(network, page));
    },
  },
  {
    method: 'GET', name: 'latest', pattern: /^\/api\/latest$/,
    run: (u) => {
      const limit = clampLimit(u.searchParams.get('limit'), 20, 1, 40);
      const page = clampLimit(u.searchParams.get('page'), 1, 1, 500);
      return cacheWrap(`latest:p${page}:${limit}`, LIST_TTL_MS, () => releaseMixed('latest', limit, page));
    },
  },
  {
    method: 'GET', name: 'upcoming', pattern: /^\/api\/upcoming$/,
    run: (u) => {
      const limit = clampLimit(u.searchParams.get('limit'), 20, 1, 40);
      const page = clampLimit(u.searchParams.get('page'), 1, 1, 500);
      return cacheWrap(`upcoming:p${page}:${limit}`, LIST_TTL_MS, () => releaseMixed('upcoming', limit, page));
    },
  },
  {
    method: 'GET', name: 'anime', pattern: /^\/api\/anime$/,
    run: (u) => {
      const limit = clampLimit(u.searchParams.get('limit'), 20, 1, 40);
      const page = clampLimit(u.searchParams.get('page'), 1, 1, 500);
      return cacheWrap(`anime:p${page}:${limit}`, LIST_TTL_MS, () => releaseMixed('anime', limit, page));
    },
  },
  {
    method: 'GET', name: (u) => `movie/${u.pathname.split('/')[3] || ''}`, pattern: /^\/api\/movie\/([^/]+)$/,
    run: (u, m) => cacheWrap(`movie:${m[1]}`, LIST_TTL_MS, () => getMovieDetail(m[1], 'movie')),
  },
  {
    method: 'GET', name: (u) => `detail/${u.pathname.split('/')[3]}/${u.pathname.split('/')[4]}`, pattern: /^\/api\/detail\/([^/]+)\/([^/]+)$/,
    run: (u, m) => {
      const type = m[1] === 'tv' ? 'tv' : 'movie';
      const id = clampLimit(m[2], 0, 1, 99999999);
      if (!id) return { ok: false, code: CODES.BAD_REQUEST, msg: '影片 id 不合法' };
      return cacheWrap(`detail:${type}:${id}`, LIST_TTL_MS, () => getMovieDetail(id, type));
    },
  },
  {
    method: 'GET', name: 'search', pattern: /^\/api\/search$/,
    run: (u) => {
      const page = clampLimit(u.searchParams.get('page'), 1, 1, 20);
      return searchTitles(u.searchParams.get('q'), page);
    },
  },
  {
    method: 'GET',
    name: (u) => `pan/${u.searchParams.get('engine') === 'pan' ? 'pan' : 'mipan'}`,
    pattern: /^\/api\/pan\/search$/,
    run: async (u) => {
      const q = String(u.searchParams.get('q') || '').trim();
      if (!q) return { ok: true, data: { list: [], total: 0, query: '' } };

      const engine = u.searchParams.get('engine') === 'pan' ? 'pan' : 'mipan';
      const baseUrl = engine === 'pan' ? settingsState.panBaseUrl : settingsState.mipanOrigin;
      const key = `pan:${engine}:${baseUrl}:${q.toLowerCase()}`;
      const hit = cacheGet(key);
      if (hit) return hit;

      // 成功才进缓存，避免把一次上游故障缓存 5 分钟
      const result = engine === 'pan' ? await searchPan(q) : await searchMipan(q);
      if (result.ok) cacheSet(key, result, PAN.cacheTtlMs);
      return result;
    },
  },
  {
    method: 'GET', name: 'settings/get', pattern: /^\/api\/settings$/,
    run: async () => ({ ok: true, data: settingsGet() }),
  },
  {
    method: 'POST', name: 'settings/save', pattern: /^\/api\/settings$/,
    run: async (u, m, request) => {
      let payload = {};
      try { payload = await request.json(); } catch { /* 非法 JSON 按空处理 */ }
      const saved = settingsSave(payload || {});
      if (!saved.ok) return { ok: false, code: CODES.BAD_REQUEST, msg: saved.msg };
      return { ok: true, data: saved.data };
    },
  },
];

/** 统一包装：日志 + 异常收敛成 code，任何失败都不抛给前端 */
async function handleRoute(route, url, match, request) {
  const name = typeof route.name === 'function' ? route.name(url) : route.name;
  try {
    const result = await route.run(url, match, request);
    if (!result.ok) {
      console.warn(`api ${name} upstream code=${result.code} msg=${result.msg}`);
      return json(fail(result.code, result.msg));
    }
    return json(ok(result.data));
  } catch (err) {
    console.error(`api ${name} failed ${err?.message || err}`);
    return json(fail(CODES.INTERNAL, '服务内部错误'));
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;

  TMDB_KEY = String(env.TMDB_API_KEY || '').trim();

  if (pathname === '/api/img') {
    if (request.method !== 'GET') return json(fail(CODES.NOT_FOUND, '接口不存在'));
    return imageProxy(url);
  }

  const route = ROUTES.find((r) => r.method === request.method && r.pattern.test(pathname));
  if (!route) return json(fail(CODES.NOT_FOUND, '接口不存在'));

  return handleRoute(route, url, pathname.match(route.pattern), request);
}
