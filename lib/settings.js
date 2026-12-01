'use strict';

/**
 * 网盘搜索引擎地址设置：持久化到 data/settings.json。
 * 默认值来自 config.pan；保存后优先使用文件中的地址，留空即恢复默认。
 */

const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');

const FILE = path.join(config.dataDir, 'settings.json');

const DEFAULTS = {
  panBaseUrl: config.pan.baseUrl,
  mipanOrigin: config.pan.mipanOrigin,
};

let state = null;

/** 只接受 http(s) 地址，去掉 query/hash 与末尾斜杠，保留路径前缀 */
function normalizeUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    u.search = '';
    u.hash = '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function load() {
  if (state) return state;
  state = { ...DEFAULTS };
  try {
    const saved = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const panBaseUrl = normalizeUrl(saved.panBaseUrl);
    const mipanOrigin = normalizeUrl(saved.mipanOrigin);
    if (panBaseUrl) state.panBaseUrl = panBaseUrl;
    if (mipanOrigin) state.mipanOrigin = mipanOrigin;
  } catch {
    // 文件不存在或内容损坏时使用默认地址
  }
  return state;
}

function get() {
  return { ...load(), defaults: { ...DEFAULTS } };
}

/**
 * 保存设置：空值 = 恢复该引擎的默认地址。
 * @returns {{ok:true, data:object} | {ok:false, msg:string}}
 */
function save(payload) {
  const panRaw = String((payload && payload.panBaseUrl) || '').trim();
  const miRaw = String((payload && payload.mipanOrigin) || '').trim();
  const panBaseUrl = panRaw ? normalizeUrl(panRaw) : DEFAULTS.panBaseUrl;
  const mipanOrigin = miRaw ? normalizeUrl(miRaw) : DEFAULTS.mipanOrigin;

  if (panRaw && !panBaseUrl) return { ok: false, msg: '盘搜地址不是有效的 http(s) 链接' };
  if (miRaw && !mipanOrigin) return { ok: false, msg: '觅搜地址不是有效的 http(s) 链接' };

  const next = { panBaseUrl, mipanOrigin };
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.writeFileSync(FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  } catch (err) {
    return { ok: false, msg: `设置保存失败：${err.message}` };
  }
  state = next;
  return { ok: true, data: get() };
}

module.exports = { get, save, DEFAULTS };
