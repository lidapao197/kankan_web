'use strict';

const path = require('node:path');
const express = require('express');
const config = require('./lib/config');
const api = require('./lib/api');
const { fetchBuffer } = require('./lib/http');
const log = require('./lib/log');

// 服务端口：写死在这里，需要换端口改这一行
const PORT = 9004;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));

// 图片代理：浏览器直连 TMDB 图床不稳，改由服务端（走代理）取图；只允许图床域名
const IMAGE_HOST = /(^|\.)image\.tmdb\.org$/i;
app.get('/api/img', async (req, res) => {
  let target;
  try { target = new URL(String(req.query.url || '')); } catch { return res.status(400).end('bad url'); }
  if (target.protocol !== 'https:' || !IMAGE_HOST.test(target.hostname)) {
    return res.status(400).end('bad host');
  }
  try {
    const r = await fetchBuffer(target.toString());
    if (!r.ok) return res.status(502).end('upstream error');
    res.set('Content-Type', 'image/jpeg');
    res.set('Cache-Control', 'public, max-age=604800');
    return res.send(r.data);
  } catch {
    return res.status(502).end('upstream error');
  }
});

// 带数据的接口不缓存
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, api);

// 静态资源：开发期不缓存，避免改了前端却看到旧文件
app.use(express.static(config.publicDir, {
  extensions: ['html'],
  etag: true,
  lastModified: true,
  setHeaders(res, filePath) {
    const isHtml = filePath.endsWith('.html');
    // HTML 每次都校验；脚本/样式短缓存但仍会重新验证
    res.setHeader('Cache-Control', isHtml ? 'no-cache' : 'public, max-age=0, must-revalidate');
  },
}));

// 高清大海报本地缓存（data/posters，只缓存点过详情页的影片）
app.use('/posters', express.static(path.join(config.dataDir, 'posters'), {
  maxAge: '7d',
}));

// API 一律 HTTP 200，成败只看响应体里的 code
// 兜底：未匹配的接口保持统一格式
app.use('/api', (req, res) => {
  res.status(200).json({ code: 1004, msg: '接口不存在', data: null });
});

// SPA 兜底：页面请求（含旧的 .html 地址与 /movie/:id 深链）统一交给 index.html，
// 之后由前端 History 路由决定渲染哪个视图。
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  // 带扩展名的静态资源（图片/脚本/样式）缺失时直接 404，不返回 HTML
  if (path.extname(req.path) && !req.path.endsWith('.html')) return next();
  return res.sendFile(path.join(config.publicDir, 'index.html'));
});

// 静态资源缺失 404
app.use((req, res) => {
  res.status(404).type('text/plain').send('Not found');
});

// 统一错误处理：不把堆栈抛给前端；接口失败也是 HTTP 200 + code
app.use((err, req, res, next) => {
  log.error(`unhandled error ${req.method} ${req.path} ${err?.message || err}`);
  if (res.headersSent) return next(err);
  const isApi = req.path.startsWith('/api/');
  // 页面走正常 500；接口按约定一律 200，成败看 code
  res.status(isApi ? 200 : 500).json({ code: 1099, msg: '服务内部错误', data: null });
});

start(0);

function start(retry) {
  // 监听所有网卡：局域网/公网可通过服务器 IP 访问（防火墙需放行该端口）
  const server = app.listen(PORT, '0.0.0.0');

  server.on('listening', () => {
    log.info(`服务已启动 http://127.0.0.1:${PORT}`);
    log.info('按 Ctrl+C 可停止服务');
    if (!config.tmdb.apiKey) {
      log.warn('未找到 TMDB 密钥（data/tmdbkey.txt），接口将返回 1003');
    }
    log.silenceConsole(); // 启动信息打印完后不再刷控制台，日志仍写入 log/ 文件
  });

  server.on('error', (err) => {
    if (err?.code === 'EADDRINUSE') {
      if (retry < 1) {
        log.warn(`端口 ${PORT} 被占用，800ms 后自动重试`);
        return setTimeout(() => start(retry + 1), 800);
      }
      const message = [
        '',
        `  [错误] 端口 ${PORT} 已被占用，服务无法启动`,
        '         先关掉占用该端口的程序，或改 server.js 里的 PORT',
        '         Windows 查看占用：netstat -ano | findstr :' + PORT,
        '',
      ].join('\n');
      process.stderr.write(`${message}\n`);
      log.error(`端口 ${PORT} 被占用，服务退出`);
      process.exit(1);
    }
    log.error(`监听失败：${err?.message || err}`);
    process.stderr.write(`\n  [错误] 启动失败：${err?.message || err}\n\n`);
    process.exit(1);
  });
}

process.on('unhandledRejection', (reason) => {
  log.error(`未捕获的 Promise 异常：${reason?.message || reason}`);
});
process.on('uncaughtException', (err) => {
  log.error(`未捕获的异常：${err?.message || err}`);
});

module.exports = app;