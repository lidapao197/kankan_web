'use strict';

/**
 * 前端公共工具：请求封装、转义、DOM 小工具、图标、类型映射。
 * 所有页面脚本都从这里出发，不重复造。
 */

/* preloader：页面加载完淡出，超时兜底（所有页面通用） */
window.addEventListener('load', () => {
  const p = document.getElementById('preloader');
  if (p) p.classList.add('done');
});
setTimeout(() => {
  const p = document.getElementById('preloader');
  if (p) p.classList.add('done');
}, 1500);

/* 日间/夜间主题：localStorage 记忆，切换立即生效 */
const THEME_KEY = 'kk-theme';

function applyTheme(theme) {
  if (theme === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  else document.documentElement.removeAttribute('data-theme');
  const btn = document.getElementById('themeToggle');
  if (btn) btn.textContent = theme === 'dark' ? '☀' : '☾';
}

(function initTheme() {
  let theme = 'light';
  try { theme = localStorage.getItem(THEME_KEY) || 'light'; } catch { /* 忽略 */ }
  applyTheme(theme);
  const btn = document.getElementById('themeToggle');
  if (btn) {
    const current = () => (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
    btn.addEventListener('click', () => {
      const next = current() === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      try { localStorage.setItem(THEME_KEY, next); } catch { /* 忽略 */ }
    });
  }
})();

/**
 * 统一请求：只认 { code, msg, data }
 * @param {string} url
 * @param {RequestInit} [options] 额外 fetch 参数（POST JSON 等）
 * @returns {Promise<{ok:boolean, data:any, msg:string, code:number}>}
 */
async function fetchJSON(url, options = {}) {
  try {
    const res = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: { accept: 'application/json', ...(options.headers || {}) },
    });
    if (!res.ok) {
      return { ok: false, code: res.status, msg: `请求失败（HTTP ${res.status}）`, data: null };
    }
    const body = await res.json().catch(() => null);
    if (!body || typeof body.code !== 'number') {
      return { ok: false, code: -1, msg: '返回数据格式异常', data: null };
    }
    if (body.code !== 0) {
      return { ok: false, code: body.code, msg: body.msg || '数据加载失败', data: body.data };
    }
    return { ok: true, code: 0, msg: body.msg || 'ok', data: body.data };
  } catch (err) {
    return { ok: false, code: -1, msg: '网络异常，请稍后重试', data: null };
  }
}

/* 设置弹窗：配置网盘搜索引擎地址（服务端持久化，所有页面可用） */
(function initSettings() {
  let modal = null;
  let lastFocus = null;
  let busy = false;
  let defaults = { panBaseUrl: '', mipanOrigin: '' };

  function field(name) {
    return modal ? modal.querySelector(`input[name="${name}"]`) : null;
  }

  function setError(text) {
    const node = modal && modal.querySelector('.kk-modal__error');
    if (!node) return;
    node.textContent = text || '';
    node.hidden = !text;
  }

  function setBusy(next) {
    busy = next;
    if (!modal) return;
    modal.querySelectorAll('input, button').forEach((node) => { node.disabled = next; });
  }

  function close() {
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    document.body.classList.remove('kk-modal-open');
    if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
  }

  function build() {
    if (modal) return modal;
    const node = document.createElement('div');
    node.className = 'kk-modal';
    node.hidden = true;
    node.innerHTML = `
      <div class="kk-modal__mask" data-settings-close></div>
      <div class="kk-modal__dialog" role="dialog" aria-modal="true" aria-labelledby="settingsTitle">
        <div class="kk-modal__head">
          <h3 id="settingsTitle">设置网盘搜索引擎地址</h3>
          <button class="kk-modal__close" type="button" aria-label="关闭" data-settings-close>×</button>
        </div>
        <form class="kk-settings-form" novalidate>
          <label class="kk-field">
            <span class="kk-field__label">盘搜地址</span>
            <input type="url" name="panBaseUrl" placeholder="https://so.252035.xyz" spellcheck="false" autocomplete="off">
            <span class="kk-field__tip">结果最全、速度较慢的搜索引擎根地址（留空使用默认地址）</span>
          </label>
          <label class="kk-field">
            <span class="kk-field__label">觅搜地址</span>
            <input type="url" name="mipanOrigin" placeholder="https://www.mipan.so" spellcheck="false" autocomplete="off">
            <span class="kk-field__tip">响应较快的搜索引擎根地址（留空使用默认地址）</span>
          </label>
          <p class="kk-modal__error" hidden></p>
          <div class="kk-modal__foot">
            <button class="kk-btn kk-btn--ghost" type="button" data-settings-reset>恢复默认</button>
            <button class="kk-btn kk-btn--primary" type="submit">保存</button>
          </div>
        </form>
      </div>`;
    document.body.appendChild(node);

    node.addEventListener('click', (event) => {
      if (event.target.closest('[data-settings-close]')) close();
    });
    node.querySelector('[data-settings-reset]').addEventListener('click', () => {
      setError('');
      if (field('panBaseUrl')) field('panBaseUrl').value = defaults.panBaseUrl || '';
      if (field('mipanOrigin')) field('mipanOrigin').value = defaults.mipanOrigin || '';
    });
    node.querySelector('.kk-settings-form').addEventListener('submit', save);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !node.hidden) close();
    });

    modal = node;
    return node;
  }

  async function open() {
    build();
    lastFocus = document.activeElement;
    modal.hidden = false;
    document.body.classList.add('kk-modal-open');
    setError('');
    setBusy(true);

    const res = await fetchJSON('/api/settings');
    setBusy(false);
    if (res.ok && res.data) {
      defaults = res.data.defaults || defaults;
      field('panBaseUrl').value = res.data.panBaseUrl || '';
      field('mipanOrigin').value = res.data.mipanOrigin || '';
    } else {
      setError(res.msg || '读取设置失败，请确认服务已启动');
    }
    const input = field('panBaseUrl');
    if (input) input.focus();
  }

  async function save(event) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    const res = await fetchJSON('/api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        panBaseUrl: (field('panBaseUrl').value || '').trim(),
        mipanOrigin: (field('mipanOrigin').value || '').trim(),
      }),
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.msg || '保存失败，请稍后重试');
      return;
    }
    close();
  }

  // 事件委托：设置入口由各视图自行放置（如网盘搜索页），按钮只需带 data-settings-open
  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-settings-open]')) {
      event.preventDefault();
      open();
    }
  });
})();

/* ---------- 全局轻提示：顶部居中，2.2 秒自动消失 ---------- */
function toast(message) {
  let box = document.getElementById('kkToast');
  if (!box) {
    box = document.createElement('div');
    box.id = 'kkToast';
    box.className = 'kk-toast';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    document.body.appendChild(box);
  }
  box.textContent = String(message || '');
  box.classList.remove('show');
  void box.offsetWidth; // 重新触发入场动画
  box.classList.add('show');
  clearTimeout(box._hideTimer);
  box._hideTimer = setTimeout(() => box.classList.remove('show'), 2200);
}

/** 转义：动态文本进 innerHTML 前必须过一遍（优先用 textContent） */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 年份兜底 */
function yearOf(movie) {
  if (movie?.year) return movie.year;
  const date = String(movie?.releaseDate || '');
  return date ? date.slice(0, 4) : '';
}

/**
 * 上映时间：有完整日期就用「2026-12-16」，只有年份就用「2026」，都没有返回空串
 */
function dateText(movie) {
  const raw = String(movie?.releaseDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  if (/^\d{4}-\d{2}$/.test(raw)) return raw;
  const year = yearOf(movie);
  return year || '';
}

/** 本地「今天」（YYYY-MM-DD）。用本地时区，避免 toISOString 的 UTC 偏移导致差一天 */
function todayStr() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 上映日期晚于今天即视为未上映；只有年份或没有日期的无法判断，返回 false */
function isUnreleased(movie) {
  const raw = String((movie && movie.releaseDate) || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  return raw > todayStr();
}

/** 评分兜底显示 */
function scoreText(score) {
  const n = Number(score) || 0;
  return n > 0 ? n.toFixed(1) : '—';
}

/** 图标：<svg><use href=...> */
function icon(name, cls = '') {
  const klass = cls ? ` class="${escapeHtml(cls)}"` : '';
  return `<svg${klass} aria-hidden="true"><use href="/assets/icons.svg#${escapeHtml(name)}"></use></svg>`;
}

/** 建立元素 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

/** 清空节点 */
function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/* ---------- 收藏：localStorage 持久化（详情页写入，收藏页读取） ---------- */
const FAV_KEY = 'kk-favorites';
const FAV_MAX = 200;

function favoriteKey(mediaType, id) {
  return `${mediaType === 'tv' ? 'tv' : 'movie'}:${id}`;
}

function readFavorites() {
  try {
    const list = JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
    if (!Array.isArray(list)) return [];
    return list.filter((item) => item && Number(item.id) > 0
      && (item.mediaType === 'movie' || item.mediaType === 'tv'));
  } catch {
    return [];
  }
}

function isFavorite(mediaType, id) {
  const key = favoriteKey(mediaType, id);
  return readFavorites().some((item) => favoriteKey(item.mediaType, item.id) === key);
}

/** 切换收藏状态，返回切换后是否已收藏 */
function toggleFavorite(movie) {
  const type = movie && movie.mediaType === 'tv' ? 'tv' : 'movie';
  const id = Number(movie && movie.id) || 0;
  if (!id) return false;

  const key = favoriteKey(type, id);
  const list = readFavorites();
  const index = list.findIndex((item) => favoriteKey(item.mediaType, item.id) === key);
  let active;

  if (index >= 0) {
    list.splice(index, 1);
    active = false;
  } else {
    const releaseDate = String((movie && movie.releaseDate) || '');
    const genreIds = Array.isArray(movie && movie.genreIds)
      ? movie.genreIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0)
      : [];
    // 详情接口返回的是中文类型名，动画在这里补上 TMDB 的 16，保证收藏页能正确归类
    if (!genreIds.includes(16) && Array.isArray(movie && movie.genres) && movie.genres.includes('动画')) {
      genreIds.push(16);
    }
    list.unshift({
      id,
      mediaType: type,
      title: String((movie && movie.title) || '未命名'),
      originalTitle: String((movie && movie.originalTitle) || ''),
      overview: String((movie && movie.overview) || ''),
      poster: String((movie && movie.poster) || ''),
      backdrop: String((movie && movie.backdrop) || ''),
      releaseDate,
      year: (movie && movie.year) || releaseDate.slice(0, 4),
      score: Number((movie && movie.score) || 0),
      genreIds,
      // 剧集更新信息：收藏页右上角展示「更新至 X 集 / 已完结 X 集」
      episodes: Number((movie && movie.episodes) || 0),
      seasons: Number((movie && movie.seasons) || 0),
      status: String((movie && movie.status) || ''),
      inProduction: Boolean(movie && movie.inProduction),
      savedAt: Date.now(),
    });
    active = true;
  }

  try {
    localStorage.setItem(FAV_KEY, JSON.stringify(list.slice(0, FAV_MAX)));
  } catch {
    /* 存储不可用时仅本次状态生效 */
  }
  return active;
}

/** 补齐已收藏影片的附加信息（旧收藏没有剧集集数时使用） */
function updateFavoriteMeta(mediaType, id, patch) {
  const type = mediaType === 'tv' ? 'tv' : 'movie';
  const key = favoriteKey(type, id);
  const list = readFavorites();
  const index = list.findIndex((item) => favoriteKey(item.mediaType, item.id) === key);
  if (index < 0) return false;
  list[index] = { ...list[index], ...patch };
  try {
    localStorage.setItem(FAV_KEY, JSON.stringify(list.slice(0, FAV_MAX)));
  } catch {
    return false;
  }
  return true;
}

/** TMDB 电影类型映射（常用项） */
const GENRES = {
  28: '动作', 12: '冒险', 16: '动画', 35: '喜剧', 80: '犯罪', 99: '纪录',
  18: '剧情', 10751: '家庭', 14: '奇幻', 36: '历史', 27: '恐怖', 10402: '音乐',
  9648: '悬疑', 10749: '爱情', 878: '科幻', 10770: '电视电影', 53: '惊悚',
  10752: '战争', 37: '西部',
};

/** 类型名：genreIds → 中文名，最多两个 */
function genreText(movie) {
  const ids = Array.isArray(movie?.genreIds) ? movie.genreIds : [];
  const names = ids.map((id) => GENRES[id]).filter(Boolean).slice(0, 2);
  return names.join(' / ');
}

window.KK = {
  fetchJSON,
  toast,
  escapeHtml,
  yearOf,
  dateText,
  todayStr,
  isUnreleased,
  scoreText,
  icon,
  el,
  clear,
  readFavorites,
  isFavorite,
  toggleFavorite,
  updateFavoriteMeta,
  FAV_KEY,
  genreText,
};
