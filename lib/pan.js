'use strict';

/**
 * 网盘搜索：聚合两个公开搜索引擎。
 *
 *   盘搜  POST https://so.252035.xyz/api/search   结果多（百条级），但慢，10~40 秒
 *   觅搜  POST https://www.mipan.so/api/search    结果少（十条级），1 秒内返回，需先取 token
 *
 * 两个上游的响应结构一致：
 *   { code:0, data:{ total, merged_by_type: { quark:[...], aliyun:[...] } } }
 *   条目 { url, note(片名), password, datetime, source }
 *
 * 本模块负责归一化、去重、剔除零值日期、按画质排序。前端按「先觅搜、后盘搜补充」分两段渲染。
 */

const config = require('./config');
const settings = require('./settings');
const { fetchJson } = require('./http');
const { CODES } = require('./response');

/** 网盘类型 → 展示名 */
const TYPE_LABEL = {
  quark: '夸克', aliyun: '阿里', baidu: '百度', uc: 'UC', tianyi: '天翼',
  xunlei: '迅雷', 123: '123', 115: '115', mobile: '移动', guangya: '光鸭',
  magnet: '磁力', ed2k: '电驴', pikpak: 'PikPak', other: '其它',
};

/** 盘搜请求时覆盖的网盘类型（与上游一致） */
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

/** 从标题里提取最多 3 个画质标签，用于结果行的视觉锚点 */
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

/** 上游大量条目的 datetime 是 Go 零值 0001-01-01，视为无日期 */
function cleanDate(value) {
  const s = String(value || '').trim();
  if (!s || /^0001-/.test(s)) return '';
  const day = s.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '';
}

/** 把上游的 merged_by_type 归一化成扁平列表 */
function normalize(body, q) {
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

  // 画质优先；同分保持上游顺序（V8 sort 稳定）
  list.sort((a, b) => qualityScore(b.title) - qualityScore(a.title));

  return {
    ok: true,
    data: { list: list.slice(0, config.pan.limit), total: list.length, query: q },
  };
}

/** 盘搜：结果最全，但上游很慢，只试一次不重试 */
async function searchPan(keyword) {
  const q = cleanText(keyword).slice(0, 60);
  if (!q) return { ok: true, data: { list: [], total: 0, query: '' } };

  const baseUrl = settings.get().panBaseUrl;
  const call = () => fetchJson(`${baseUrl}/api/search`, {
    method: 'POST',
    retries: 0,
    timeoutMs: config.pan.timeoutMs,
    connectTimeoutMs: config.pan.connectTimeoutMs,
    headers: {
      'content-type': 'application/json',
      'user-agent': config.pan.userAgent,
      origin: baseUrl,
      referer: `${baseUrl}/`,
    },
    body: JSON.stringify({ kw: q, res: 'merge', cloud_types: ALL_TYPES, src: 'all' }),
  });

  let res = await call();
  // 上游边缘节点偶发 400/502（返回很快），这类失败快速重试一次；
  // 超时类失败不重试，否则等待时间翻倍。
  if (!res.ok && /^上游返回/.test(String(res.msg || ''))) res = await call();
  if (!res.ok) return res;
  return normalize(res.data, q);
}

/** 觅搜 token 缓存：ttl 24 小时，这里按 6 小时主动刷新；换地址后需重新鉴权 */
let mipanToken = { origin: '', value: '', expireAt: 0 };

async function mipanTokenGet(origin) {
  if (mipanToken.origin === origin && mipanToken.value && Date.now() < mipanToken.expireAt) {
    return mipanToken.value;
  }

  const res = await fetchJson(`${origin}/api/token`, {
    retries: 0,
    timeoutMs: config.pan.mipanTimeoutMs,
    headers: {
      'user-agent': config.pan.userAgent,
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

/** 觅搜：快但结果少，token 失效时刷新重试一次 */
async function searchMipan(keyword) {
  const q = cleanText(keyword).slice(0, 60);
  if (!q) return { ok: true, data: { list: [], total: 0, query: '' } };

  const origin = settings.get().mipanOrigin;
  const call = async (token) => fetchJson(`${origin}/api/search`, {
    method: 'POST',
    retries: 0,
    timeoutMs: config.pan.mipanTimeoutMs,
    headers: {
      'content-type': 'application/json',
      'user-agent': config.pan.userAgent,
      'x-mipan-token': token,
      referer: `${origin}/`,
    },
    body: JSON.stringify({ kw: q }),
  });

  const token = await mipanTokenGet(origin);
  if (!token) return { ok: false, code: CODES.UPSTREAM, msg: '觅搜鉴权失败' };

  let res = await call(token);
  if (!res.ok) {
    // token 可能过期：强制刷新后重试一次
    mipanToken = { origin: '', value: '', expireAt: 0 };
    const fresh = await mipanTokenGet(origin);
    if (fresh) res = await call(fresh);
  }
  if (!res.ok) return res;
  return normalize(res.data, q);
}

/** 地址设置变更后清掉与旧地址绑定的缓存（觅搜 token） */
function resetCaches() {
  mipanToken = { origin: '', value: '', expireAt: 0 };
}

module.exports = { searchPan, searchMipan, resetCaches, TYPE_LABEL };
