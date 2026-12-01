'use strict';

/**
 * 高清大海报缓存：只缓存点过详情页的影片。
 * 电影存 data/posters/<id>.jpg，剧集存 data/posters/tv-<id>.jpg（两套 id 空间独立，避免撞名）；
 * 前端经 /posters/<文件名> 访问，已缓存直接复用，下载失败不致命（前端回退 TMDB w1280 直链）。
 */

const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { fetchBuffer } = require('./http');
const log = require('./log');

const DIR = path.join(config.dataDir, 'posters');

/** 缓存文件名：剧集加 tv- 前缀，与详情页预加载路径保持一致 */
function posterName(mediaType, movieId) {
  return `${mediaType === 'tv' ? 'tv-' : ''}${movieId}.jpg`;
}

function posterPath(mediaType, movieId) {
  return path.join(DIR, posterName(mediaType, movieId));
}

/** 本地缓存地址；未缓存返回空串 */
function localUrl(mediaType, movieId) {
  return fs.existsSync(posterPath(mediaType, movieId))
    ? `/posters/${posterName(mediaType, movieId)}`
    : '';
}

/** 下载 TMDB 原图并落盘；返回本地地址，失败返回 null */
async function cacheOriginal(mediaType, movieId, backdropPath) {
  const rawPath = String(backdropPath || '');
  if (!rawPath) return null;
  const name = posterName(mediaType, movieId);
  const file = posterPath(mediaType, movieId);
  if (fs.existsSync(file)) return `/posters/${name}`;

  // 原图接口不需要 api_key
  const url = `${config.tmdb.imageBase}/original${rawPath}`;
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const res = await fetchBuffer(url);
    if (!res.ok || !res.data || res.data.length < 1024) {
      throw new Error(res.msg || '图片内容为空');
    }
    fs.writeFileSync(file, res.data);
    log.info(`海报已缓存 ${name} ${Math.round(res.data.length / 1024)}KB`);
    return `/posters/${name}`;
  } catch (err) {
    log.warn(`海报缓存失败 ${name}：${err?.message || err}`);
    return null;
  }
}

module.exports = { cacheOriginal, localUrl };
