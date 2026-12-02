'use strict';

/**
 * 全局配置：密钥、上游地址、超时、开关。
 * 端口在 server.js 顶部定义；TMDB 密钥读 data/tmdbkey.txt（data/ 不入库）。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/** TMDB v3 API Key：data/tmdbkey.txt 一行纯文本，缺失时返回空串（接口报 1003） */
function readTmdbKey() {
  try {
    const raw = fs.readFileSync(path.join(ROOT, 'data', 'tmdbkey.txt'), 'utf8');
    return raw.replace(/^\uFEFF/, '').trim();
  } catch {
    return '';
  }
}

/* 上游统一直连 TMDB（域名经 hosts 绑定真实 IP，无需代理） */

const config = {
  root: ROOT,
  publicDir: path.join(ROOT, 'public'),
  logDir: path.join(ROOT, 'log'),
  dataDir: path.join(ROOT, 'data'),

  // 上游：TMDB
  tmdb: {
    baseUrl: 'https://api.themoviedb.org/3',
    imageBase: 'https://image.tmdb.org/t/p',
    apiKey: readTmdbKey(),
    language: 'zh-CN',
    userAgent: 'kankan-web/1.0 (+local)',
  },

  http: {
    timeoutMs: 10_000,
    retries: 1,
  },

  cache: {
    // 首页各块的缓存时长（毫秒），避免每次刷新都打上游
    listTtlMs: 10 * 60 * 1000,
  },

  // 网盘搜索：两个上游引擎（觅搜快、盘搜全），前端分两段渐进加载
  pan: {
    baseUrl: 'https://so.252035.xyz',        // 盘搜：结果多，10~40 秒
    mipanOrigin: 'https://www.mipan.so',     // 觅搜：结果少，1 秒内
    // 上游会拦截非浏览器 UA（自定义 UA 直接返回 400），这里单独指定
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    cacheTtlMs: 5 * 60 * 1000, // 同一关键词 5 分钟内复用结果
    limit: 60,                 // 单次最多返回条数
    timeoutMs: 30_000,         // 盘搜很慢，给足预算且不重试
    connectTimeoutMs: 15_000,  // undici 默认 10 秒建连，网络差时容易误判
    mipanTimeoutMs: 12_000,    // 觅搜较快，超时即放弃
  },

  // 资源站（网盘页海报浏览墙）：MacCMS 模板，抓分类页 HTML 交给前端解析。
  // 每站配置多域名，请求按顺序故障切换；cats 为 [分类id, 展示名]，第一个为默认分类。
  wogg: {
    cacheTtlMs: 10 * 60 * 1000, // 分类页 10 分钟内复用
    timeoutMs: 8_000,           // 单个域名最多 8 秒，失败换下一个
    sites: [
      {
        id: 'wanou', name: '玩偶',
        domains: ['https://www.wogg.net', 'https://woggpan.888484.xyz', 'https://www.wogg.live', 'http://woggpan.333232.xyz'],
        categoryUrl: '/vodshow/{cat}--------{page}---.html',
        cats: [['44', '臻彩'], ['1', '电影'], ['2', '电视剧'], ['3', '动漫'], ['4', '综艺'], ['5', '音乐'], ['6', '短剧'], ['46', '纪录片']],
      },
      {
        id: 'muou', name: '木偶',
        domains: ['https://666.666291.xyz', 'https://123.666291.xyz'],
        categoryUrl: '/index.php/vod/show/id/{cat}/page/{page}.html',
        cats: [['25', '臻选'], ['1', '电影'], ['2', '电视剧'], ['3', '动漫'], ['4', '纪录片'], ['29', '综艺'], ['30', '原盘']],
      },
      {
        id: 'duoduo', name: '多多',
        domains: ['https://tv.214521.xyz', 'https://tv.yydsys.cc', 'https://pan.yydsys.de', 'https://yydsys.de5.net'],
        categoryUrl: '/index.php/vod/show/id/{cat}/page/{page}.html',
        cats: [['1', '电影'], ['2', '剧集'], ['3', '综艺'], ['4', '动漫'], ['5', '短剧'], ['20', '纪录']],
      },
      {
        id: 'huban', name: '虎斑',
        domains: ['http://xhban.xyz', 'http://38.76.197.172:16969'],
        categoryUrl: '/index.php/vod/show/id/{cat}/page/{page}.html',
        cats: [['6', '臻彩'], ['1', '电影'], ['2', '电视剧'], ['3', '综艺'], ['4', '动漫'], ['5', '短剧']],
      },
      {
        id: 'shandian', name: '闪电',
        domains: ['http://sd.sduc.site', 'http://shandian.blog'],
        categoryUrl: '/index.php/vod/show/id/{cat}/page/{page}.html',
        cats: [['1', '电影'], ['2', '电视剧'], ['3', '综艺'], ['4', '动漫'], ['30', '短剧']],
      },
    ],
  },

  home: {
    // 首页每块展示条数
    hotLimit: 12,
    weekLimit: 12,
  },
};

module.exports = config;
