'use strict';

/**
 * 单页应用路由（History 模式）：
 * - 接管所有站内页面链接，不再整页刷新
 * - 按路径渲染 views/ 与 detail.js 里的视图
 * - 前进/后退时恢复各条历史记录自己的滚动位置
 * - 服务端把所有页面请求回退到 index.html
 */

(function () {
  const app = document.getElementById('app');
  const nav = document.getElementById('mainnav');
  const navToggle = document.getElementById('navToggle');
  const navMenu = document.getElementById('navMenu');
  const searchForm = document.querySelector('.nav-search');
  const searchInput = searchForm ? searchForm.querySelector('input[name="q"]') : null;
  const backLink = document.getElementById('backLink');

  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  if (!app) return;

  /* 旧地址 → 新地址（兼容收藏夹里的 .html 链接） */
  const LEGACY_PATHS = {
    '/index.html': '/',
    '/wall.html': '/wall',
    '/hua.html': '/hua',
    '/favorites.html': '/favorites',
    '/pan.html': '/pan',
    '/search.html': '/search',
    '/movie.html': '/',
  };

  const PAGE_CLASS = {
    home: 'page-home',
    wall: 'page-topic',
    hua: 'page-topic',
    favorites: 'page-topic',
    pan: 'page-topic',
    search: 'page-topic',
    detail: 'page-detail',
    notfound: 'page-topic',
  };

  const TITLES = {
    home: 'kankan · 影视导航',
    wall: '全球影剧 · kankan',
    hua: '华语片库 · kankan',
    favorites: '收藏 · kankan',
    pan: '网盘搜索 · kankan',
    notfound: '页面不存在 · kankan',
  };

  let renderToken = 0;
  let activeMount = null;

  /* ---------- 路由解析 ---------- */

  function normalizePath(pathname) {
    const trimmed = pathname.replace(/\/+$/, '') || '/';
    return LEGACY_PATHS[trimmed] || trimmed;
  }

  function parseRoute() {
    const path = normalizePath(location.pathname);
    if (path !== location.pathname) {
      try { history.replaceState(history.state, '', path + location.search + location.hash); } catch { /* 忽略 */ }
    }
    if (path === '/') return { name: 'home', params: {} };
    if (path === '/wall') return { name: 'wall', params: {} };
    if (path === '/hua') return { name: 'hua', params: {} };
    if (path === '/favorites') return { name: 'favorites', params: {} };
    if (path === '/pan') return { name: 'pan', params: {} };
    if (path === '/search') return { name: 'search', params: {} };
    const detail = path.match(/^\/(movie|tv)\/(\d+)$/);
    if (detail) {
      return { name: 'detail', params: { type: detail[1], id: Number(detail[2]) } };
    }
    return { name: 'notfound', params: {} };
  }

  /* ---------- 导航状态 ---------- */

  function syncAffix() {
    if (!nav) return;
    // 详情页保留透明导航叠加在大海报上；其余页面顶部融入背景，下滑后才显示毛玻璃
    if (document.body.classList.contains('page-detail')) {
      nav.classList.remove('affix');
      return;
    }
    nav.classList.toggle('affix', window.scrollY > 40);
  }

  function applyNav(route) {
    const links = document.querySelectorAll('ul.mainmenu li');
    links.forEach((li) => {
      const link = li.querySelector('a[data-nav]');
      li.classList.toggle('active', !!link && link.getAttribute('data-nav') === route.name);
    });
    syncAffix();
  }

  function applyTitle(route) {
    let title = TITLES[route.name] || 'kankan';
    if (route.name === 'search') {
      const q = new URLSearchParams(location.search).get('q') || '';
      title = q ? `「${q}」搜索结果 · kankan` : '片库 · kankan';
    }
    document.title = title;
  }

  function syncSearchInput(route) {
    if (!searchInput) return;
    const q = route.name === 'search' ? new URLSearchParams(location.search).get('q') || '' : '';
    searchInput.value = q;
  }

  /* ---------- 滚动位置记忆 ---------- */

  function saveScroll() {
    try {
      const state = history.state || {};
      history.replaceState({ ...state, scroll: window.scrollY }, '', location.href);
    } catch { /* 忽略 */ }
  }

  function savedScroll() {
    return Number(history.state && history.state.scroll) || 0;
  }

  /* ---------- 渲染 ---------- */

  function render(options = {}) {
    const restore = !!options.restore;
    const route = parseRoute();
    const token = ++renderToken;

    if (activeMount && typeof activeMount.cleanup === 'function') {
      try { activeMount.cleanup(); } catch { /* 忽略 */ }
    }
    activeMount = null;

    document.body.className = PAGE_CLASS[route.name] || '';
    applyTitle(route);
    applyNav(route);
    syncSearchInput(route);
    app.innerHTML = '';

    const view = window.KKViews && window.KKViews[route.name];
    if (!view) {
      app.textContent = '页面脚本未加载，请刷新重试。';
      return;
    }

    const ctx = {
      navigate,
      params: new URLSearchParams(location.search),
      route,
    };

    let mount = null;
    try {
      mount = view.mount(app, ctx) || {};
    } catch (err) {
      console.error('[kankan] mount failed', err);
      app.textContent = '页面初始化失败，请刷新重试。';
      return;
    }
    activeMount = mount;

    const targetY = restore ? savedScroll() : 0;
    if (!restore || !targetY) window.scrollTo(0, 0);

    if (targetY > 0) {
      const applyScroll = () => {
        if (token !== renderToken) return;
        window.scrollTo(0, targetY);
      };
      // 缓存数据会同步渲染，先恢复一次；异步数据就位后再校正
      requestAnimationFrame(applyScroll);
      Promise.resolve(mount.ready).catch(() => {}).then(() => requestAnimationFrame(applyScroll));
    }

    syncAffix();
  }

  /* ---------- 跳转 ---------- */

  function navigate(href, options = {}) {
    let url;
    try { url = new URL(href, location.href); } catch { return; }
    if (url.origin !== location.origin) {
      window.location.href = href;
      return;
    }

    const target = url.pathname + url.search + url.hash;
    const current = location.pathname + location.search + location.hash;
    if (target === current) {
      // 点击当前页导航：回到顶部，而不是重新渲染
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    saveScroll();
    if (options.replace) history.replaceState({ scroll: 0 }, '', target);
    else history.pushState({ scroll: 0 }, '', target);
    render();
  }

  window.addEventListener('popstate', () => render({ restore: true }));

  /* ---------- 站内链接接管 ---------- */

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const link = event.target.closest('a[href]');
    if (!link) return;
    if (link.target && link.target !== '_self') return;
    if (link.hasAttribute('download')) return;

    const href = link.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return;

    let url;
    try { url = new URL(href, location.href); } catch { return; }
    if (url.origin !== location.origin) return;

    // 静态资源（图片 / 脚本 / 样式 / 接口）交给浏览器
    if (/\.[a-z0-9]+$/i.test(url.pathname) && !url.pathname.endsWith('.html')) return;

    event.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  });

  /* ---------- 顶部搜索 ---------- */

  if (searchForm) {
    searchForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const q = searchInput ? searchInput.value.trim() : '';
      if (!q) {
        if (searchInput) searchInput.focus();
        return;
      }
      const target = `/search?q=${encodeURIComponent(q)}`;
      if (location.pathname + location.search === target) {
        render(); // 同一关键词再次搜索：重新执行一次
      } else {
        navigate(target);
      }
      if (searchInput) searchInput.blur();
    });
  }

  /* ---------- 移动端菜单 ---------- */

  if (navToggle && navMenu) {
    navToggle.addEventListener('click', () => navMenu.classList.toggle('open'));
    navMenu.addEventListener('click', (event) => {
      if (event.target.closest('a')) navMenu.classList.remove('open');
    });
  }

  /* ---------- 详情页返回 ---------- */

  if (backLink) {
    backLink.addEventListener('click', (event) => {
      event.preventDefault();
      if (history.length > 1) history.back();
      else navigate('/');
    });
  }

  /* ---------- 滚动联动：导航固定 + 返回顶部 ---------- */

  window.addEventListener('scroll', () => {
    syncAffix();
    const scrollUp = document.getElementById('scrollUp');
    if (scrollUp) scrollUp.classList.toggle('show', window.scrollY > 400);
  }, { passive: true });

  const scrollUp = document.getElementById('scrollUp');
  if (scrollUp) {
    scrollUp.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  window.addEventListener('pagehide', saveScroll);

  render();
})();
