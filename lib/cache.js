'use strict';

/**
 * 内存缓存：TMDB 数据（首页两块 + 影片详情）共用。
 * 只做 TTL + 单飞（同 key 并发只打一次上游），不落盘。
 */

const store = new Map();

function get(key) {
  const hit = store.get(key);
  if (!hit) return null;
  if (hit.expireAt <= Date.now()) {
    store.delete(key);
    return null;
  }
  return hit.value;
}

function set(key, value, ttlMs) {
  store.set(key, { value, expireAt: Date.now() + Math.max(1000, ttlMs) });
}

/**
 * @param {string} key
 * @param {number} ttlMs
 * @param {() => Promise<any>} loader
 */
async function wrap(key, ttlMs, loader) {
  const cached = get(key);
  if (cached) return cached;

  const inflight = store.get(`${key}::inflight`);
  if (inflight) return inflight.value;

  const promise = Promise.resolve()
    .then(loader)
    .finally(() => store.delete(`${key}::inflight`));
  store.set(`${key}::inflight`, { value: promise });

  const value = await promise;
  set(key, value, ttlMs);
  return value;
}

module.exports = { get, set, wrap };