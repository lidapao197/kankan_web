'use strict';

/**
 * TMDB 数据层：拼地址、取数据、规范化字段。
 * 入口函数返回统一 { ok, data } / { ok:false, code, msg }。
 */

const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { fetchJson } = require('./http');
const { CODES } = require('./response');
const log = require('./log');
const posters = require('./posters');

/* 详情 JSON 磁盘缓存：点过的影片 24 小时内重复访问直接读本地 */
const DETAILS_DIR = path.join(config.dataDir, 'details');
const DETAILS_TTL = 24 * 60 * 60 * 1000;

function detailCacheFile(mediaType, movieId) {
  const prefix = mediaType === 'tv' ? 'tv-' : '';
  return path.join(DETAILS_DIR, `${prefix}${movieId}.json`);
}

function readDetailCache(mediaType, movieId) {
  try {
    const file = detailCacheFile(mediaType, movieId);
    if (!fs.existsSync(file)) return null;
    const stat = fs.statSync(file);
    if (Date.now() - stat.mtimeMs >= DETAILS_TTL) return null;
    const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
    // 旧缓存没有地区字段：视为失效，重新拉取一次
    if (!Array.isArray(cached.regions)) return null;
    // 旧剧集缓存没有集数字段：补拉一次，收藏页才能显示更新进度
    if (mediaType === 'tv' && typeof cached.episodes !== 'number') return null;
    cached.posterHd = posters.localUrl(mediaType, movieId) || '';
    // 旧缓存文件里可能存的是图床直链：读取时统一补上图片代理（imgProxy 幂等）
    ['poster', 'backdrop'].forEach((k) => { if (cached[k]) cached[k] = imgProxy(cached[k]); });
    if (Array.isArray(cached.stills)) cached.stills = cached.stills.map(imgProxy);
    if (Array.isArray(cached.cast)) {
      cached.cast = cached.cast.map((p) => ({ ...p, photo: p.photo ? imgProxy(p.photo) : '' }));
    }
    return cached;
  } catch {
    return null; // 缓存损坏按未命中处理
  }
}

function writeDetailCache(mediaType, movieId, data) {
  try {
    fs.mkdirSync(DETAILS_DIR, { recursive: true });
    fs.writeFileSync(detailCacheFile(mediaType, movieId), JSON.stringify(data));
  } catch (err) {
    log.warn(`详情缓存写入失败 ${mediaType}/${movieId}：${err?.message || err}`);
  }
}

const IMAGE_SIZES = {
  poster: 'w500',
  backdrop: 'w1280',
  still: 'w300',
  profile: 'w185',
};

/** 图床直连不稳：统一改走服务端图片代理（/api/img），前端零改动 */
function imgProxy(url) {
  const u = String(url || '');
  if (!u || u.startsWith('/api/img')) return u; // 幂等：已代理过不再包一层
  return `/api/img?url=${encodeURIComponent(u)}`;
}

function imageUrl(filePath, size = IMAGE_SIZES.poster) {
  if (!filePath) return '';
  return imgProxy(`${config.tmdb.imageBase}/${size}${filePath}`);
}

/** ISO 地区码 → 中文地区名（如 US → 美国） */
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
  const url = new URL(`${config.tmdb.baseUrl}${pathname}`);
  url.searchParams.set('api_key', config.tmdb.apiKey);
  // language 传 null 表示不限制语言（images 接口用，否则大部分条目拿不到图）
  if (params.language !== null) {
    url.searchParams.set('language', params.language || config.tmdb.language);
  }
  for (const [key, value] of Object.entries(params)) {
    if (key === 'language') continue;
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

/** 把 TMDB 的 movie 对象收成前端要的字段，缺字段一律兜底 */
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

/** 是否已配置密钥 */
function hasKey() {
  return Boolean(config.tmdb.apiKey);
}

async function call(pathname, params) {
  // 前置检查：无密钥直接返回 1003，不发注定失败的请求
  if (!hasKey()) {
    return { ok: false, code: CODES.NO_KEY, msg: '缺少 TMDB 密钥，请在 .env 中设置 TMDB_API_KEY' };
  }
  const url = buildUrl(pathname, params);
  const res = await fetchJson(url);
  if (!res.ok) return res;
  return { ok: true, data: res.data };
}

/** 今日热门：TMDB trending/day */
async function getTrendingToday(limit) {
  const res = await call('/trending/movie/day');
  if (!res.ok) return res;
  return { ok: true, data: normalizeList(res.data, limit, 'movie') };
}

/** 本周趋势：TMDB trending/week */
async function getTrendingWeek(limit) {
  const res = await call('/trending/movie/week');
  if (!res.ok) return res;
  return { ok: true, data: normalizeList(res.data, limit) };
}

/** 剧照：不限语言，否则大部分影片拿不到图（电影与剧集的 images 端点不同） */
async function getImages(movieId, mediaType = 'movie') {
  const id = Number(movieId);
  if (!Number.isInteger(id) || id <= 0) return { ok: false, code: CODES.BAD_REQUEST, msg: '影片 id 不合法' };
  const endpoint = mediaType === 'tv' ? 'tv' : 'movie';
  const url = buildUrl(`/${endpoint}/${id}/images`, { language: null });
  const res = await fetchJson(url);
  if (!res.ok) return res;
  const list = Array.isArray(res.data?.backdrops) ? res.data.backdrops : [];
  return { ok: true, data: list };
}

/** 单个影片详情（详情页用；type = movie | tv，TMDB 两套 id 空间独立） */
async function getMovieDetail(movieId, mediaType = 'movie') {
  const type = mediaType === 'tv' ? 'tv' : 'movie';
  const id = Number(movieId);
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, code: CODES.BAD_REQUEST, msg: '影片 id 不合法' };
  }

  // 磁盘缓存命中：24 小时内点过的影片直接返回，不再请求上游
  const cached = readDetailCache(type, id);
  if (cached) {
    log.info(`详情命中磁盘缓存 ${type}/${id}`);
    return { ok: true, data: cached };
  }

  const res = await call(`/${type}/${id}`, { append_to_response: 'credits,images' });
  if (!res.ok) return res;

  const raw = res.data || {};
  const backdropPath = String(raw?.backdrop_path || '');

  // 高清原图：已有本地缓存直接用；否则后台下载，下次访问生效，不阻塞详情返回
  const posterHd = posters.localUrl(type, id);
  if (!posterHd) posters.cacheOriginal(type, id, backdropPath).catch(() => {});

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
    // 剧集更新信息（电影为 0/false）
    episodes: type === 'tv' ? Number(raw?.number_of_episodes || 0) : 0,
    seasons: type === 'tv' ? Number(raw?.number_of_seasons || 0) : 0,
    inProduction: type === 'tv' ? Boolean(raw?.in_production) : false,
    homepage: raw?.homepage || '',
    mediaType: type,
    posterHd,
    cast: cast.map((p) => ({
      id: p?.id || 0,
      name: p?.name || '',
      character: p?.character || '',
      photo: imageUrl(p?.profile_path, IMAGE_SIZES.profile),
    })),
    stills: backdropList.slice(0, 6).map((img) => imageUrl(img?.file_path, IMAGE_SIZES.backdrop)),
  };

  // 落盘缓存：下次点开同一部影片秒开
  writeDetailCache(type, id, data);

  return { ok: true, data };
}

/** 搜索（片库页用）：只按片名搜，覆盖电影与剧集；过滤掉人物结果 */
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

/** 平台片库：按播出平台（TMDB network id）拉取最新首播剧集；未来定档的剧不截断 */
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

/** 全球影剧：最新上映 / 即将上映 / 动画新番（影+剧混合，全部题材/全球）。
 *  最新上映 = 今天（含 30 天缓冲）之前已上线的，日期越大越新（评分人数 ≥10 过滤占位条目）；
 *  即将上映 = 今天之后待上映的，按热度倒序（未上映内容没有评分人数，无法用评分门槛过滤冷门）；
 *  动画     = 动画题材（16）+ 评分人数 ≥10，最近首播在前。
 */
async function releaseMixed(mode, limit = 20, page = 1) {
  const today = new Date().toISOString().slice(0, 10);
  const maxDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const upcoming = mode === 'upcoming';
  const [movies, tvs] = await Promise.all([
    mode === 'anime'
      ? Promise.resolve({ ok: false }) // 动画只取剧集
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
  // 即将上映：按上映日期升序（越临近越靠前，日期越大越往后），无日期的排最后；
  // 最新上映/动画：按首播日期降序（最近在前）。
  if (upcoming) {
    list.sort((a, b) => {
      const da = String(a.releaseDate || '');
      const db = String(b.releaseDate || '');
      if (!da && !db) return 0;
      if (!da) return 1;  // 无日期沉底
      if (!db) return -1;
      return da.localeCompare(db);
    });
  } else {
    list.sort((a, b) => String(b.releaseDate || '').localeCompare(String(a.releaseDate || '')));
  }
  const trimmed = typeof limit === 'number' ? list.slice(0, limit) : list;
  return { ok: true, data: { list: trimmed, total: list.length } };
}

module.exports = {
  getTrendingToday,
  getTrendingWeek,
  getMovieDetail,
  searchTitles,
  platformTv,
  releaseMixed,
};