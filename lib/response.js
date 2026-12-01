'use strict';

/**
 * 统一响应体：{ code, msg, data }
 * code 0 成功；非 0 失败，msg 为中文。
 */

const CODES = {
  OK: 0,
  UPSTREAM: 1001,     // 上游请求失败 / 超时
  UPSTREAM_PARSE: 1002, // 上游返回结构异常
  NO_KEY: 1003,       // 缺少 TMDB key
  NOT_FOUND: 1004,    // 资源不存在
  BAD_REQUEST: 1005,  // 参数不合法
  INTERNAL: 1099,     // 服务内部错误
};

function ok(data, msg = 'ok') {
  return { code: CODES.OK, msg, data: data ?? null };
}

function fail(code, msg, data = null) {
  return { code, msg, data };
}

module.exports = { CODES, ok, fail };