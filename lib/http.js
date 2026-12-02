'use strict';

/**
 * 上游请求封装（undici）：统一 UA、超时、重试、代理、错误码。
 * 业务层只拿 data，异常在这里收敛成 { ok:false, code, msg }。
 */

const { request } = require('undici');
const config = require('./config');
const { CODES } = require('./response');
const log = require('./log');

/**
 * @param {string} url 完整地址
 * @param {{method?:string, headers?:object, body?:string, timeoutMs?:number}} [init] 可选请求配置
 * @returns {Promise<{ok:true,data:any}|{ok:false,code:number,msg:string}>}
 */
async function fetchJson(url, init = {}) {
  const retries = Number.isFinite(Number(init.retries)) ? Number(init.retries) : config.http.retries;
  const attempts = Math.max(0, retries) + 1;
  const timeoutMs = Number(init.timeoutMs) > 0 ? Number(init.timeoutMs) : config.http.timeoutMs;
  let lastMsg = '上游请求失败';

  for (let i = 0; i < attempts; i += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const options = {
        method: init.method || 'GET',
        signal: controller.signal,
        headers: {
          'user-agent': config.tmdb.userAgent,
          accept: 'application/json',
          ...(init.headers || {}),
        },
      };
      if (init.body !== undefined) options.body = init.body;
      // undici 默认 connectTimeout 为 10 秒，网络差的上游容易被误判为失败
      if (Number(init.connectTimeoutMs) > 0) options.connectTimeout = Number(init.connectTimeoutMs);

      const res = await request(url, options);
      const text = await res.body.text();
      if (res.statusCode < 200 || res.statusCode >= 300) {
        lastMsg = `上游返回 ${res.statusCode}`;
        if (res.statusCode === 404) {
          log.warn(`上游 404 ${safeUrl(url)}`);
          return { ok: false, code: CODES.NOT_FOUND, msg: '上游没有这个资源' };
        }
        if (res.statusCode === 401 || res.statusCode === 403) {
          log.warn(`上游鉴权失败 ${res.statusCode} ${safeUrl(url)}`);
          return { ok: false, code: CODES.UPSTREAM, msg: '数据源鉴权失败，请检查密钥' };
        }
        continue;
      }
      try {
        return { ok: true, data: JSON.parse(text) };
      } catch {
        log.error(`上游返回非 JSON ${safeUrl(url)}`);
        return { ok: false, code: CODES.UPSTREAM_PARSE, msg: '上游返回的不是有效数据' };
      }
    } catch (err) {
      const aborted = err?.name === 'AbortError' || /abort/i.test(String(err?.message || ''));
      lastMsg = aborted ? '数据源请求超时' : '数据源连接失败';
    } finally {
      clearTimeout(timer);
    }
  }

  // 重试结束仍失败：只记最后结果，不刷中间尝试
  log.warn(`上游失败 ${lastMsg} ${safeUrl(url)}`);
  return { ok: false, code: CODES.UPSTREAM, msg: lastMsg };
}

/**
 * 文本（HTML）获取：玩偶资源站列表页用，统一以浏览器身份请求。
 * 成功返回 { ok:true, data:string }；失败 { ok:false, code, msg }。
 */
async function fetchText(url, init = {}) {
  const retries = Number.isFinite(Number(init.retries)) ? Number(init.retries) : config.http.retries;
  const attempts = Math.max(0, retries) + 1;
  const timeoutMs = Number(init.timeoutMs) > 0 ? Number(init.timeoutMs) : config.http.timeoutMs;
  let lastMsg = '上游请求失败';

  for (let i = 0; i < attempts; i += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // 资源站会 302 跳到轮换域名：手动跟随最多 3 跳（undici v7 的 request 不支持 maxRedirections）
      let target = url;
      let res = null;
      for (let hop = 0; hop <= 3; hop += 1) {
        res = await request(target, {
          method: 'GET',
          signal: controller.signal,
          headers: {
            'user-agent': config.pan.userAgent,
            accept: 'text/html,application/xhtml+xml',
            'accept-language': 'zh-CN,zh;q=0.9',
            ...(init.headers || {}),
          },
        });
        const loc = res.headers.location;
        const redirecting = [301, 302, 303, 307, 308].includes(res.statusCode);
        if (!redirecting || !loc || hop === 3) break;
        await res.body.dump();
        target = new URL(loc, target).toString();
      }
      const text = await res.body.text();
      if (res.statusCode < 200 || res.statusCode >= 300) {
        lastMsg = `上游返回 ${res.statusCode}`;
        continue;
      }
      return { ok: true, data: text };
    } catch (err) {
      const aborted = err?.name === 'AbortError' || /abort/i.test(String(err?.message || ''));
      lastMsg = aborted ? '数据源请求超时' : '数据源连接失败';
    } finally {
      clearTimeout(timer);
    }
  }

  log.warn(`上游失败 ${lastMsg} ${safeUrl(url)}`);
  return { ok: false, code: CODES.UPSTREAM, msg: lastMsg };
}

/**
 * 二进制下载（海报缓存用）：与 fetchJson 同一套超时/重试。
 * 图片失败有前端直链兜底，不写日志。
 * 成功返回 { ok:true, data:Buffer }；失败 { ok:false, msg }。
 */
async function fetchBuffer(url) {
  const attempts = config.http.retries + 1;
  let lastMsg = '上游下载失败';
  for (let i = 0; i < attempts; i += 1) {
    const controller = new AbortController();
    // 图片体积大，超时放宽到 30 秒
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const options = {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'user-agent': config.tmdb.userAgent,
          accept: 'image/*',
        },
      };
      const res = await request(url, options);
      if (res.statusCode < 200 || res.statusCode >= 300) {
        lastMsg = `上游返回 ${res.statusCode}`;
        await res.body.dump();
        continue;
      }
      const chunks = [];
      for await (const chunk of res.body) chunks.push(chunk);
      return { ok: true, data: Buffer.concat(chunks) };
    } catch (err) {
      const aborted = err?.name === 'AbortError' || /abort/i.test(String(err?.message || ''));
      lastMsg = aborted ? '图片下载超时' : '图片下载失败';
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, msg: lastMsg };
}

/** 日志里不打印 api_key */
function safeUrl(url) {
  return String(url).replace(/([?&]api_key=)[^&]*/gi, '$1***');
}

module.exports = { fetchJson, fetchText, fetchBuffer, safeUrl };