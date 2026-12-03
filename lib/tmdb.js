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
const { toTraditional, toSimplified } = require('./s2t');

/* 详情 JSON 磁盘缓存：点过的影片 24 小时内重复访问直接读本地 */
const DETAILS_DIR = path.join(config.dataDir, 'details');
const DETAILS_TTL = 24 * 60 * 60 * 1000;

/* 最新/即将榜单的地区过滤：日韩美 + 华语 + 英国，压掉印度/土耳其等高产地区小片霸屏 */
const ORIGIN_FILTER = 'US|JP|KR|TW|HK|GB';
/* 分类互斥：电影行排除动画/纪录片；剧集行排除动画/纪录片/新闻/真人秀/脱口秀；
   动画行（剧集+电影合并）排除纪录片/新闻/真人秀/脱口秀 */
const MOVIE_EXCLUDE = '16|99';
const TV_EXCLUDE = '16|99|10763|10764|10767';
const ANIME_EXCLUDE = '99|10763|10764|10767';

/** 合并多行（如动画的剧集+电影），按 媒体类型:id 去重，按上映日期排序后截断 */
function mergeRows(lists, limit, dir = 'desc') {
  const seen = new Set();
  const merged = [];
  lists.forEach((list) => (Array.isArray(list) ? list : []).forEach((m) => {
    const key = `${m.mediaType}:${m.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(m);
  }));
  merged.sort((a, b) => {
    const da = String(a.releaseDate || '');
    const db = String(b.releaseDate || '');
    if (!da && !db) return 0;
    if (!da) return 1;  // 无日期沉底
    if (!db) return -1;
    return dir === 'asc' ? da.localeCompare(db) : db.localeCompare(da);
  });
  return merged.slice(0, limit);
}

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
    // 旧缓存没有轮换图列表、或列表还是 w1280：轮换图已改用 TMDB 原图，直接失效重拉
    if (!Array.isArray(cached.heroImages) || cached.heroImages.some((u) => String(u).includes('w1280'))) return null;
    // 旧缓存没有导演头像列表：右下角头像行要用，失效重拉一次
    if (!Array.isArray(cached.directorList)) return null;
    if (Array.isArray(cached.cast)) {
      cached.cast = cached.cast.map((p) => ({ ...p, photo: p.photo ? imgProxy(p.photo) : '' }));
    }
    if (Array.isArray(cached.directorList)) {
      cached.directorList = cached.directorList.map((p) => ({ ...p, photo: p.photo ? imgProxy(p.photo) : '' }));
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
  hero: 'original',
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
    return { ok: false, code: CODES.NO_KEY, msg: '缺少 TMDB 密钥，请把密钥写入 data/tmdbkey.txt' };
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
  if (cached) return { ok: true, data: cached };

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
  const directorList = crew
    .filter((p) => jobs.includes(String(p?.job || '')))
    .slice(0, 3)
    .map((p) => ({ name: p?.name || '', photo: imageUrl(p?.profile_path, IMAGE_SIZES.profile) }))
    .filter((p) => p.name);
  const directors = directorList.map((p) => p.name);

  const genres = Array.isArray(raw?.genres) ? raw.genres.map((g) => g?.name).filter(Boolean) : [];
  const runtime = Number(raw?.runtime || 0);
  const countryList = Array.isArray(raw?.production_countries) ? raw.production_countries : [];
  const originList = Array.isArray(raw?.origin_country) ? raw.origin_country : [];
  const regions = Array.from(new Set([
    ...countryList.map((c) => regionLabel(c?.iso_3166_1, c?.name)),
    ...originList.map((code) => regionLabel(code)),
  ].filter(Boolean))).slice(0, 3);

  // 轮换大海报：本地原图优先，其余只收宽 ≥1920 的高清原图，非高清不参与轮换
  const HD_MIN_WIDTH = 1920;
  const heroImages = [];
  if (posterHd) {
    heroImages.push(posterHd);
  }
  const seenFiles = new Set(posterHd ? [backdropPath] : []);
  const widthOf = new Map(backdropList.map((img) => [String(img?.file_path || ''), Number(img?.width || 0)]));
  if (backdropPath && !seenFiles.has(backdropPath)) {
    seenFiles.add(backdropPath);
    const mainWidth = widthOf.get(backdropPath) || 0;
    if (!mainWidth || mainWidth >= HD_MIN_WIDTH) heroImages.push(imageUrl(backdropPath, IMAGE_SIZES.hero));
  }
  backdropList.forEach((img) => {
    const fp = String(img?.file_path || '');
    if (!fp || seenFiles.has(fp)) return;
    if (Number(img?.width || 0) < HD_MIN_WIDTH) return;
    seenFiles.add(fp);
    heroImages.push(imageUrl(fp, IMAGE_SIZES.hero));
  });
  heroImages.length = Math.min(heroImages.length, 12);

  const data = {
    ...movie,
    runtime,
    genres,
    regions,
    directors,
    directorList,
    tagline: raw?.tagline || '',
    status: raw?.status || '',
    // 剧集更新信息（电影为 0/false）
    episodes: type === 'tv' ? Number(raw?.number_of_episodes || 0) : 0,
    seasons: type === 'tv' ? Number(raw?.number_of_seasons || 0) : 0,
    inProduction: type === 'tv' ? Boolean(raw?.in_production) : false,
    homepage: raw?.homepage || '',
    mediaType: type,
    posterHd,
    heroImages,
    cast: cast.map((p) => ({
      id: p?.id || 0,
      name: p?.name || '',
      character: p?.character || '',
      photo: imageUrl(p?.profile_path, IMAGE_SIZES.profile),
    })),
    // 剧照只收宽 ≥1920 的大尺寸图，避免点开原图时发虚；最多 12 张
    stills: backdropList
      .filter((img) => Number(img?.width || 0) >= HD_MIN_WIDTH)
      .slice(0, 12)
      .map((img) => imageUrl(img?.file_path, IMAGE_SIZES.backdrop)),
  };

  // 落盘缓存：下次点开同一部影片秒开
  writeDetailCache(type, id, data);

  return { ok: true, data };
}

/** 搜索（片库页用）：只按片名搜，覆盖电影与剧集；过滤掉人物结果 */
async function searchTitles(query, page = 1) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, code: CODES.BAD_REQUEST, msg: '请输入搜索关键词' };

  const pick = (payload) => (Array.isArray(payload?.results) ? payload.results : [])
    .filter((x) => x && (x.media_type === 'movie' || x.media_type === 'tv'))
    .map((x) => normalizeMovie(x, x.media_type))
    .filter(Boolean)
    .slice(0, 20);

  const res = await call('/search/multi', { query: q, page, include_adult: 'false' });
  if (!res.ok) return res;

  let payload = res.data || {};
  let list = pick(payload);
  // TMDB 按字面匹配标题：简体搜不到繁体标题的条目（反之亦然），无结果时转换再搜
  if (!list.length && /[\u4e00-\u9fff]/.test(q)) {
    const variants = [];
    const trad = toTraditional(q);
    if (trad !== q) variants.push(trad);
    const simp = toSimplified(q);
    if (simp !== q && !variants.includes(simp)) variants.push(simp);
    for (const variant of variants) {
      const alt = await call('/search/multi', { query: variant, page, include_adult: 'false' });
      if (!alt.ok) continue;
      payload = alt.data || {};
      list = pick(payload);
      if (list.length) break;
    }
  }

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

/** 中国时区日期串（YYYY-MM-DD）；toISOString 是 UTC，凌晨 0–8 点会差一天 */
function cstDate(offsetDays = 0) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' })
    .format(new Date(Date.now() + offsetDays * 86400000));
}

/** 全球影剧：最新上映 / 即将上映 / 动画新番（影+剧混合，全部题材/全球）。
 *  最新上映 = 今天及之前已上映的，日期越大越新；
 *  即将上映 = 今天之后（不含今天）待上映的，按热度倒序；
 *  动画     = 动画题材（16）+ 评分人数 ≥10，最近首播在前。
 */
async function releaseMixed(mode, limit = 20, page = 1) {
  const today = cstDate();
  const tomorrow = cstDate(1);
  const maxDate = cstDate(30);

  // 即将上映：严格晚于今天，按热度倒序（未上映内容没有评分人数，无法用评分门槛过滤冷门）
  if (mode === 'upcoming') {
    const [movies, tvs] = await Promise.all([
      call('/discover/movie', { include_adult: 'false', page, sort_by: 'popularity.desc', 'primary_release_date.gte': tomorrow, with_origin_country: ORIGIN_FILTER, without_genres: MOVIE_EXCLUDE }),
      call('/discover/tv', { include_adult: 'false', page, sort_by: 'popularity.desc', 'first_air_date.gte': tomorrow, with_origin_country: ORIGIN_FILTER, without_genres: TV_EXCLUDE }),
    ]);
    const list = [
      ...((movies.ok && movies.data.results) || []).map((x) => normalizeMovie(x, 'movie')),
      ...((tvs.ok && tvs.data.results) || []).map((x) => normalizeMovie(x, 'tv')),
    ];
    list.sort((a, b) => {
      const da = String(a.releaseDate || '');
      const db = String(b.releaseDate || '');
      if (!da && !db) return 0;
      if (!da) return 1;  // 无日期沉底
      if (!db) return -1;
      return da.localeCompare(db);
    });
    const trimmed = typeof limit === 'number' ? list.slice(0, limit) : list;
    return { ok: true, data: { list: trimmed, total: list.length } };
  }

  // 动画：动画题材 + 评分人数 ≥10，最近首播在前
  if (mode === 'anime') {
    const tvs = await call('/discover/tv', { include_adult: 'false', 'vote_count.gte': 10, page, with_genres: '16', sort_by: 'first_air_date.desc', 'first_air_date.lte': maxDate });
    const list = ((tvs.ok && tvs.data.results) || []).map((x) => normalizeMovie(x, 'tv'));
    list.sort((a, b) => String(b.releaseDate || '').localeCompare(String(a.releaseDate || '')));
    const trimmed = typeof limit === 'number' ? list.slice(0, limit) : list;
    return { ok: true, data: { list: trimmed, total: list.length } };
  }

  // 最新上映：今天及之前。历史条目评分人数 ≥10 过滤占位；
  // 今天刚上映的还没攒够评分，另外补一池（热度 ≥1 滤垃圾）。
  const todayPool = (endpoint, dateField) => call(`/discover/${endpoint}`, {
    include_adult: 'false',
    page: 1,
    sort_by: 'popularity.desc',
    [`${dateField}.gte`]: today,
    [`${dateField}.lte`]: today,
  }).then((r) => ((r.ok && r.data && r.data.results) || []).filter((x) => Number((x && x.popularity) || 0) >= 1));

  const [movies, tvs, movieToday, tvToday] = await Promise.all([
    call('/discover/movie', { include_adult: 'false', 'vote_count.gte': 10, page, sort_by: 'primary_release_date.desc', 'primary_release_date.lte': today }),
    call('/discover/tv', { include_adult: 'false', 'vote_count.gte': 10, page, sort_by: 'first_air_date.desc', 'first_air_date.lte': today }),
    page === 1 ? todayPool('movie', 'primary_release_date') : [],
    page === 1 ? todayPool('tv', 'first_air_date') : [],
  ]);

  const seen = new Set();
  const list = [];
  const push = (items, mediaType) => {
    (Array.isArray(items) ? items : []).forEach((x) => {
      const m = normalizeMovie(x, mediaType);
      const key = `${m.mediaType}:${m.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      list.push(m);
    });
  };
  push(movieToday, 'movie');
  push(tvToday, 'tv');
  push(movies.ok && movies.data && movies.data.results, 'movie');
  push(tvs.ok && tvs.data && tvs.data.results, 'tv');

  list.sort((a, b) => String(b.releaseDate || '').localeCompare(String(a.releaseDate || '')));
  const trimmed = typeof limit === 'number' ? list.slice(0, limit) : list;
  return { ok: true, data: { list: trimmed, total: list.length } };
}

/**
 * 全球影剧·最新上映分行：电影 / 剧集 / 动画各一行。
 * 每行规则同 latest 混合流：历史条目评分人数 ≥10 过滤占位；
 * 今天刚上映的还没攒够评分，另外补一池（热度 ≥1 滤垃圾）。
 */
async function latestRows(limit = 18) {
  const today = cstDate();

  async function rowOf(endpoint, dateField, extra = {}) {
    const [history, fresh] = await Promise.all([
      call(`/discover/${endpoint}`, {
        include_adult: 'false',
        'vote_count.gte': 10,
        sort_by: `${dateField}.desc`,
        [`${dateField}.lte`]: today,
        page: 1,
        with_origin_country: ORIGIN_FILTER,
        ...extra,
      }),
      call(`/discover/${endpoint}`, {
        include_adult: 'false',
        sort_by: 'popularity.desc',
        [`${dateField}.gte`]: today,
        [`${dateField}.lte`]: today,
        page: 1,
        with_origin_country: ORIGIN_FILTER,
        ...extra,
      }),
    ]);

    const seen = new Set();
    const list = [];
    const push = (items) => (Array.isArray(items) ? items : []).forEach((x) => {
      const m = normalizeMovie(x, endpoint);
      if (!m || seen.has(m.id)) return;
      seen.add(m.id);
      list.push(m);
    });
    push(((fresh.ok && fresh.data && fresh.data.results) || []).filter((x) => Number((x && x.popularity) || 0) >= 1));
    push(history.ok && history.data && history.data.results);
    list.sort((a, b) => String(b.releaseDate || '').localeCompare(String(a.releaseDate || '')));
    return list.slice(0, limit);
  }

  const [movie, tv, animeTv, animeMovie] = await Promise.all([
    rowOf('movie', 'primary_release_date', { without_genres: MOVIE_EXCLUDE }),
    rowOf('tv', 'first_air_date', { without_genres: TV_EXCLUDE }),
    rowOf('tv', 'first_air_date', { with_genres: '16', without_genres: ANIME_EXCLUDE }),
    rowOf('movie', 'primary_release_date', { with_genres: '16', without_genres: ANIME_EXCLUDE }),
  ]);
  return { ok: true, data: { movie, tv, anime: mergeRows([animeTv, animeMovie], limit) } };
}

/**
 * 全球影剧·即将上映分行：电影 / 剧集 / 动画各一行。
 * 严格晚于今天，热度倒序取候选，行内按上映日期从近到远排。
 */
async function upcomingRows(limit = 18) {
  const tomorrow = cstDate(1);

  async function rowOf(endpoint, dateField, extra = {}) {
    const res = await call(`/discover/${endpoint}`, {
      include_adult: 'false',
      page: 1,
      sort_by: 'popularity.desc',
      [`${dateField}.gte`]: tomorrow,
      with_origin_country: ORIGIN_FILTER,
      ...extra,
    });
    const list = ((res.ok && res.data && res.data.results) || [])
      .map((x) => normalizeMovie(x, endpoint));
    list.sort((a, b) => {
      const da = String(a.releaseDate || '');
      const db = String(b.releaseDate || '');
      if (!da && !db) return 0;
      if (!da) return 1;  // 无日期沉底
      if (!db) return -1;
      return da.localeCompare(db);
    });
    return list.slice(0, limit);
  }

  const [movie, tv, animeTv, animeMovie] = await Promise.all([
    rowOf('movie', 'primary_release_date', { without_genres: MOVIE_EXCLUDE }),
    rowOf('tv', 'first_air_date', { without_genres: TV_EXCLUDE }),
    rowOf('tv', 'first_air_date', { with_genres: '16', without_genres: ANIME_EXCLUDE }),
    rowOf('movie', 'primary_release_date', { with_genres: '16', without_genres: ANIME_EXCLUDE }),
  ]);
  return { ok: true, data: { movie, tv, anime: mergeRows([animeTv, animeMovie], limit, 'asc') } };
}

module.exports = {
  getTrendingToday,
  getTrendingWeek,
  getMovieDetail,
  searchTitles,
  platformTv,
  releaseMixed,
  latestRows,
  upcomingRows,
};