'use strict';

/**
 * 全局配置：密钥、上游地址、超时、开关。
 * 密钥与端口一律从环境变量读取（本地由 .env 提供，见 .env.example），不要写死在代码里。
 */

const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/* 上游统一直连 TMDB（域名经 hosts 绑定真实 IP，无需代理） */

const config = {
  root: ROOT,
  publicDir: path.join(ROOT, 'public'),
  logDir: path.join(ROOT, 'log'),
  dataDir: path.join(ROOT, 'data'),

  // 服务端口：优先取环境变量 PORT
  port: Number(process.env.PORT) || 9000,

  // 上游：TMDB
  tmdb: {
    baseUrl: 'https://api.themoviedb.org/3',
    imageBase: 'https://image.tmdb.org/t/p',
    // TMDB v3 API Key：由 .env 的 TMDB_API_KEY 提供
    apiKey: String(process.env.TMDB_API_KEY || '').trim(),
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

  home: {
    // 首页每块展示条数
    hotLimit: 12,
    weekLimit: 12,
  },
};

module.exports = config;
