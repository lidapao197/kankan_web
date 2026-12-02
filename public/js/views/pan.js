'use strict';

/**
 * 网盘搜索视图：默认展示资源站海报浏览墙，搜索后切换为盘搜/觅搜结果。
 * 浏览数据走 /api/wogg/list（服务端代抓分类页 HTML，前端按 .module-item 解析）。
 * 站点、分类、每域名路径与 lib/config.js 保持一致；改站点列表两处都要动。
 */

(function () {
  const { fetchJSON, el, clear, icon } = window.KK;
  const { stateBox } = window.KKRender;
  const { initReveal, register } = window.KKViewsCommon;

  // 资源站：origin/path 仅用于接口失败时的 CORS 代理兜底；cats 第一个为默认分类
  const WALL_SITES = [
    {
      id: 'wanou', name: '玩偶', origin: 'https://www.wogg.net',
      path: '/vodshow/{cat}--------{page}---.html',
      cats: [['44', '臻彩'], ['1', '电影'], ['2', '电视剧'], ['3', '动漫'], ['4', '综艺'], ['5', '音乐'], ['6', '短剧'], ['46', '纪录片']],
    },
    {
      id: 'muou', name: '木偶', origin: 'https://666.666291.xyz',
      path: '/index.php/vod/show/id/{cat}/page/{page}.html',
      cats: [['25', '臻选'], ['1', '电影'], ['2', '电视剧'], ['3', '动漫'], ['4', '纪录片'], ['29', '综艺'], ['30', '原盘']],
    },
    {
      id: 'duoduo', name: '多多', origin: 'https://tv.214521.xyz',
      path: '/index.php/vod/show/id/{cat}/page/{page}.html',
      cats: [['1', '电影'], ['2', '剧集'], ['3', '综艺'], ['4', '动漫'], ['5', '短剧'], ['20', '纪录']],
    },
    {
      id: 'huban', name: '虎斑', origin: 'http://xhban.xyz',
      path: '/index.php/vod/show/id/{cat}/page/{page}.html',
      cats: [['6', '臻彩'], ['1', '电影'], ['2', '电视剧'], ['3', '综艺'], ['4', '动漫'], ['5', '短剧']],
    },
    {
      id: 'shandian', name: '闪电', origin: 'http://sd.sduc.site',
      path: '/index.php/vod/show/id/{cat}/page/{page}.html',
      cats: [['1', '电影'], ['2', '电视剧'], ['3', '综艺'], ['4', '动漫'], ['30', '短剧']],
    },
  ];
  const WALL_PAGE_SIZE = 24; // 浏览墙每页卡片数

  function mountPan(root) {
    root.innerHTML = `
      <main>
        <section class="container">
          <div class="pan-search-row reveal" id="panSearchRow">
            <form class="library-bar pan-bar" id="panForm" role="search">
              <input id="panInput" type="search" name="q" placeholder="输入片名或剧名，回车或点右侧按钮搜索" aria-label="搜索网盘资源" autocomplete="off">
            </form>
            <div class="pan-engines" id="panEngines" role="group" aria-label="选择搜索引擎并开始搜索">
              <button class="pan-engine active" type="button" data-engine="pan" aria-pressed="true">盘搜</button>
              <button class="pan-engine" type="button" data-engine="mipan" aria-pressed="false">觅搜</button>
            </div>
            <button class="theme-toggle settings-toggle" type="button" data-settings-open aria-label="设置网盘搜索引擎地址" title="设置">${icon('i-gear')}</button>
          </div>

          <section class="wogg-wall" id="woggWall" aria-label="资源站浏览">
            <div class="wogg-bar">
              <div class="wogg-site" id="woggSite">
                <button class="wogg-site__btn" id="woggSiteBtn" type="button" aria-haspopup="listbox" aria-expanded="false" aria-label="切换资源站点">
                  <span id="woggSiteName"></span>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
                <ul class="wogg-site__menu" id="woggSiteMenu" role="listbox" aria-label="资源站点" hidden></ul>
              </div>
              <div class="pan-tabs wogg-cats" id="woggCats" role="group" aria-label="按分类浏览"></div>
              <div class="wogg-pager" role="group" aria-label="翻页">
                <button class="wogg-pager__btn" id="woggPrev" type="button" aria-label="上一页">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
                <span class="wogg-pager__info" id="woggPageInfo">第 1 页</span>
                <button class="wogg-pager__btn" id="woggNext" type="button" aria-label="下一页">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
              </div>
            </div>
            <p class="pan-hint" id="woggStatus">资源库加载中…</p>
            <div class="poster-grid wogg-grid" id="woggGrid"></div>
          </section>

          <div class="pan-results" id="panResults" hidden>
            <p class="pan-hint" id="panHint" hidden></p>
            <div class="pan-tabs" id="panTabs" aria-label="按网盘筛选"></div>
            <div class="pan-list" id="panList"></div>
            <p class="pan-note" id="panNote" hidden></p>
          </div>
        </section>
      </main>

      <div class="kk-modal kk-modal--sheet" id="wallSheet" hidden>
        <div class="kk-modal__mask" data-sheet-close></div>
        <div class="kk-modal__dialog wall-sheet" role="dialog" aria-modal="true" aria-labelledby="wallSheetTitle">
          <div class="kk-modal__head">
            <h3 id="wallSheetTitle"></h3>
            <button class="kk-modal__close" type="button" aria-label="关闭" data-sheet-close>×</button>
          </div>
          <div class="wall-sheet__head">
            <div class="wall-sheet__cover" id="wallSheetCover"></div>
            <div class="wall-sheet__meta">
              <p id="wallSheetSub"></p>
              <p id="wallSheetSrc"></p>
            </div>
          </div>
          <p class="pan-hint" id="wallSheetStatus" hidden></p>
          <div class="wall-sheet__list" id="wallSheetList"></div>
        </div>
      </div>`;

    const revealCleanup = initReveal(root);
    const form = root.querySelector('#panForm');
    const input = root.querySelector('#panInput');
    const engines = root.querySelector('#panEngines');

    const wall = root.querySelector('#woggWall');
    const sitePicker = root.querySelector('#woggSite');
    const siteBtn = root.querySelector('#woggSiteBtn');
    const siteNameNode = root.querySelector('#woggSiteName');
    const siteMenu = root.querySelector('#woggSiteMenu');
    const catsBox = root.querySelector('#woggCats');
    const grid = root.querySelector('#woggGrid');
    const prevBtn = root.querySelector('#woggPrev');
    const nextBtn = root.querySelector('#woggNext');
    const pageInfo = root.querySelector('#woggPageInfo');
    const wallStatus = root.querySelector('#woggStatus');

    const sheet = root.querySelector('#wallSheet');
    const sheetTitle = root.querySelector('#wallSheetTitle');
    const sheetCover = root.querySelector('#wallSheetCover');
    const sheetSub = root.querySelector('#wallSheetSub');
    const sheetSrc = root.querySelector('#wallSheetSrc');
    const sheetStatus = root.querySelector('#wallSheetStatus');
    const sheetList = root.querySelector('#wallSheetList');

    const results = root.querySelector('#panResults');
    const list = root.querySelector('#panList');
    const tabs = root.querySelector('#panTabs');
    const hint = root.querySelector('#panHint');
    const note = root.querySelector('#panNote');
    if (!form || !input || !list) return { ready: Promise.resolve(), cleanup: revealCleanup };

    let mode = 'browse'; // browse：资源墙；search：网盘搜索结果

    /* ---------- 浏览墙 ---------- */

    let wallSite = WALL_SITES[0];
    let wallCat = defaultCatOf(wallSite);
    let wallPage = 1;       // 当前展示页（每页 WALL_PAGE_SIZE 张）
    let wallItems = [];     // 已抓到的全部条目（跨源站分页累积）
    let wallBase = wallSite.origin; // 实际命中的域名（服务端会做故障切换）
    let wallSrcNext = 0;    // 下一个要抓的源站页码
    let wallEnd = false;    // 源站已无更多
    let wallBusy = false;
    let wallSeq = 0;        // 切换站点/分类后让在飞抓取作废

    function defaultCatOf(site) {
      const movie = site.cats.find(([, label]) => label === '电影');
      return (movie || site.cats[0] || ['', ''])[0];
    }

    function siteName() { return wallSite.name || ''; }

    function catName() {
      const c = wallSite.cats.find(([id]) => id === wallCat);
      return c ? c[1] : '';
    }

    function showBrowse() {
      mode = 'browse';
      wall.hidden = false;
      results.hidden = true;
    }

    function showResults() {
      mode = 'search';
      wall.hidden = true;
      results.hidden = false;
    }

    function paintSiteOptions() {
      if (!siteMenu) return;
      if (siteNameNode) siteNameNode.textContent = wallSite.name;
      clear(siteMenu);
      WALL_SITES.forEach((s) => {
        const active = s.id === wallSite.id;
        const b = el('button', 'wogg-site__opt');
        b.type = 'button';
        b.setAttribute('role', 'option');
        b.setAttribute('data-site-id', s.id);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
        if (active) b.classList.add('is-active');
        b.appendChild(el('span', '', s.name));
        b.insertAdjacentHTML('beforeend', '<svg class="wogg-site__check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l5 5 9-10" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>');
        siteMenu.appendChild(b);
      });
    }

    function paintCats() {
      if (!catsBox) return;
      clear(catsBox);
      wallSite.cats.forEach(([id, label]) => {
        const b = el('button', 'pan-tab', label);
        b.type = 'button';
        b.setAttribute('data-wogg-cat', id);
        b.classList.toggle('active', id === wallCat);
        catsBox.appendChild(b);
      });
    }

    function setWallStatus(text) {
      if (wallStatus) wallStatus.textContent = text;
    }

    function updatePager() {
      if (!prevBtn || !nextBtn) return;
      const pagesLoaded = Math.max(1, Math.ceil(wallItems.length / WALL_PAGE_SIZE));
      prevBtn.disabled = wallBusy || wallPage <= 1;
      nextBtn.disabled = wallBusy || (wallEnd && wallPage >= pagesLoaded);
      if (pageInfo) {
        if (wallBusy) pageInfo.textContent = '加载中…';
        else if (wallEnd) pageInfo.textContent = `第 ${wallPage} / ${pagesLoaded} 页`;
        else pageInfo.textContent = `第 ${wallPage} 页`;
      }
    }

    /** 图片地址归一：协议相对补 https，站内相对路径拼回源站域名 */
    function photoUrl(raw, base) {
      const s = String(raw || '').trim();
      if (!s) return '';
      if (s.startsWith('//')) return `https:${s}`;
      if (/^https?:\/\//i.test(s)) return s;
      if (s.startsWith('/')) return `${base}${s}`;
      return s;
    }

    /** 解析分类页：卡片字段与 MacCMS 模板一致，换模板时先改这里 */
    function parseWall(html, base, siteOrigin) {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const seen = new Set();
      return Array.from(doc.querySelectorAll('.module-item')).map((node) => {
        const a = node.querySelector('.module-item-pic a[href]') || node.querySelector('a[href]');
        const href = a ? a.getAttribute('href') || '' : '';
        // 玩偶用 /voddetail/，其余站点用 /vod/detail/
        if (!/\/vod(detail|\/detail)\//i.test(href) || seen.has(href)) return null;
        seen.add(href);

        const img = node.querySelector('.module-item-pic img') || node.querySelector('img');
        const titleNode = node.querySelector('.module-item-title');
        const title = ((a && a.getAttribute('title'))
          || (titleNode && titleNode.getAttribute('title'))
          || (img && img.getAttribute('alt')) || '').trim();
        if (!title) return null;

        const spans = Array.from(node.querySelectorAll('.module-item-caption span'))
          .filter((s) => !s.classList.contains('video-class'))
          .map((s) => (s.textContent || '').trim())
          .filter(Boolean);
        const year = spans.find((t) => /^(19|20)\d{2}$/.test(t)) || '';
        const country = spans.find((t) => t !== year) || '';

        return {
          href: href.startsWith('http') ? href : `${base}${href}`,
          siteId: wallSite.id,
          title,
          pic: photoUrl(img && (img.getAttribute('data-src') || img.getAttribute('data-original') || img.getAttribute('src')), siteOrigin || base),
          note: ((node.querySelector('.module-item-text') || {}).textContent || '').trim(),
          year,
          country,
        };
      }).filter(Boolean);
    }

    function wallCard(item, index) {
      const link = el('a', 'pcard');
      link.style.animationDelay = `${Math.min(index, 10) * 35}ms`;
      link.href = item.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', `查看《${item.title}》的网盘资源`);
      link.addEventListener('click', (event) => {
        // 中键 / 修饰键点击保留新标签打开源站
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openSheet(item);
      });

      const poster = el('div', 'pcard__poster');
      if (item.pic) {
        const img = el('img');
        img.alt = `${item.title} 海报`;
        img.loading = 'lazy';
        img.decoding = 'async';
        // 豆瓣等图床校验 referer，不发送来源页地址
        img.referrerPolicy = 'no-referrer';
        const failPoster = () => {
          poster.classList.add('pcard__poster--empty');
          img.remove();
          poster.insertBefore(el('span', '', item.title), poster.firstChild);
        };
        img.addEventListener('load', () => {
          // 1×1 之类的占位小图视为加载失败
          if (img.naturalWidth < 50 && img.naturalHeight < 50) { failPoster(); return; }
          img.classList.add('is-loaded');
        }, { once: true });
        img.addEventListener('error', failPoster, { once: true });
        img.src = item.pic;
        poster.appendChild(img);
      } else {
        poster.classList.add('pcard__poster--empty');
        poster.textContent = item.title;
      }
      if (item.note) poster.appendChild(el('span', 'pcard__tag', item.note));
      link.appendChild(poster);

      const meta = el('div', 'pcard__meta');
      meta.appendChild(el('h3', 'pcard__title', item.title));
      const bits = [item.year, item.country].filter(Boolean).join(' · ');
      if (bits) meta.appendChild(el('p', 'pcard__date', bits));
      link.appendChild(meta);
      return link;
    }

    function renderPage() {
      clear(grid);
      const slice = wallItems.slice((wallPage - 1) * WALL_PAGE_SIZE, wallPage * WALL_PAGE_SIZE);
      const frag = document.createDocumentFragment();
      slice.forEach((item, i) => frag.appendChild(wallCard(item, i)));
      grid.appendChild(frag);
      const total = wallEnd ? ` · 共 ${wallItems.length} 部` : '';
      setWallStatus(`${siteName()} · ${catName()} · 第 ${wallPage} 页${total}`);
      updatePager();
    }

    /** 带超时的文本请求（CORS 兜底代理用） */
    async function fetchText(url, timeoutMs = 15000) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, { signal: controller.signal, credentials: 'omit' });
        if (!res.ok) return { ok: false, msg: `HTTP ${res.status}` };
        return { ok: true, text: await res.text() };
      } catch {
        return { ok: false, msg: '请求失败' };
      } finally {
        clearTimeout(timer);
      }
    }

    /** 抓一页分类：优先本站接口；接口失败再走公共 CORS 代理直连源站 */
    async function fetchWallPage(site, cat, page) {
      const res = await fetchJSON(`/api/wogg/list?site=${encodeURIComponent(site.id)}&cat=${encodeURIComponent(cat)}&page=${page}`);
      if (res.ok && res.data && res.data.html) {
        return { ok: true, html: res.data.html, base: res.data.base || site.origin };
      }
      const apiMsg = res.msg || '资源站暂时不可用';

      const target = site.origin + site.path.replace('{cat}', cat).replace('{page}', page);
      const proxies = [
        (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
        (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
      ];
      for (const proxy of proxies) {
        const r = await fetchText(proxy(target));
        if (r.ok && r.text && r.text.includes('module-item')) return { ok: true, html: r.text, base: site.origin };
      }
      return { ok: false, msg: apiMsg };
    }

    /** 确保第 page 页可展示：不够就先抓源站分页，然后渲染 */
    async function ensurePage(page) {
      if (wallBusy) return;
      wallBusy = true;
      updatePager();
      const token = wallSeq;
      try {
        while (wallItems.length < page * WALL_PAGE_SIZE && !wallEnd) {
          const res = await fetchWallPage(wallSite, wallCat, wallSrcNext + 1);
          if (token !== wallSeq) return;
          if (!res.ok) throw new Error(res.msg);
          wallSrcNext += 1;
          wallBase = res.base || wallBase;
          const items = parseWall(res.html, wallBase, wallSite.origin);
          if (!items.length) { wallEnd = true; break; }
          wallItems.push(...items);
        }
        if (token !== wallSeq) return;

        const pagesAvailable = Math.max(1, Math.ceil(wallItems.length / WALL_PAGE_SIZE));
        wallPage = Math.min(page, pagesAvailable);
        renderPage();
      } catch (err) {
        if (token !== wallSeq) return;
        setWallStatus('资源站暂时不可用');
        clear(grid);
        grid.appendChild(stateBox(
          '资源库加载失败',
          (err && err.message) || '抓取资源站失败，请稍后重试。',
          '重试',
          () => resetWall(),
        ));
      } finally {
        if (token === wallSeq) {
          wallBusy = false;
          updatePager();
        }
      }
    }

    /** 切换站点/分类、失败重试：清空状态从第 1 页开始 */
    function resetWall() {
      wallSeq += 1;
      wallCat = wallSite.cats.some(([id]) => id === wallCat) ? wallCat : defaultCatOf(wallSite);
      wallPage = 1;
      wallItems = [];
      wallBase = wallSite.origin;
      wallSrcNext = 0;
      wallEnd = false;
      wallBusy = false;
      clear(grid);
      paintSiteOptions();
      paintCats();
      setWallStatus(`${siteName()} · ${catName()} · 加载中…`);
      ensurePage(1);
    }

    paintSiteOptions();
    paintCats();
    ensurePage(1);

    function setSiteMenu(open) {
      if (!siteMenu || !siteBtn) return;
      siteMenu.hidden = !open;
      siteBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      sitePicker.classList.toggle('open', open);
    }

    function closeSiteMenu(refocus) {
      if (!siteMenu || siteMenu.hidden) return;
      setSiteMenu(false);
      if (refocus && siteBtn) siteBtn.focus();
    }

    function onSiteDocClick(event) {
      if (sitePicker && sitePicker.contains(event.target)) return;
      closeSiteMenu(false);
    }

    function onSiteDocKey(event) {
      if (event.key === 'Escape' && siteMenu && !siteMenu.hidden) closeSiteMenu(true);
    }

    document.addEventListener('click', onSiteDocClick);
    document.addEventListener('keydown', onSiteDocKey);

    if (siteBtn) {
      siteBtn.addEventListener('click', () => setSiteMenu(siteMenu.hidden));
    }

    if (siteMenu) {
      siteMenu.addEventListener('click', (event) => {
        const opt = event.target.closest('[data-site-id]');
        if (!opt) return;
        const next = WALL_SITES.find((s) => s.id === opt.getAttribute('data-site-id')) || WALL_SITES[0];
        closeSiteMenu(false);
        if (next.id === wallSite.id) return;
        wallSite = next;
        wallCat = defaultCatOf(next);
        resetWall();
      });
    }

    if (catsBox) {
      catsBox.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-wogg-cat]');
        if (!btn) return;
        const cat = btn.getAttribute('data-wogg-cat') || '';
        if (cat === wallCat && grid && grid.querySelector('.pcard')) return;
        wallCat = cat;
        resetWall();
      });
    }

    function scrollToWall() {
      if (wall && wall.scrollIntoView) wall.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }

    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        if (wallBusy || wallPage <= 1) return;
        wallPage -= 1;
        renderPage();
        scrollToWall();
      });
    }

    if (nextBtn) {
      nextBtn.addEventListener('click', async () => {
        if (wallBusy) return;
        await ensurePage(wallPage + 1);
        scrollToWall();
      });
    }

    /* ---------- 资源详情弹层 ---------- */

    let sheetSeq = 0;
    let sheetLastFocus = null;

    function siteNameOf(item) {
      const site = WALL_SITES.find((s) => s.id === item.siteId);
      return (site && site.name) || siteName();
    }

    function panType(url) {
      if (/pan\.quark\.cn/.test(url)) return '夸克';
      if (/pan\.baidu\.com/.test(url)) return '百度';
      if (/drive\.uc\.cn/.test(url)) return 'UC';
      if (/alipan\.com|aliyundrive\.com/.test(url)) return '阿里';
      if (/cloud\.189\.cn/.test(url)) return '天翼';
      if (/115\.com/.test(url)) return '115';
      if (/pan\.xunlei\.com/.test(url)) return '迅雷';
      if (/123(pan|684|865)\.(com|cn)/.test(url)) return '123';
      return '网盘';
    }

    /** 从详情页 HTML 抽网盘链接（MacCMS 下载列表：#download-list 行内 data-clipboard-text） */
    function parseResources(html) {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const rows = [];
      const seen = new Set();
      const push = (url, name) => {
        const u = String(url || '').trim();
        if (!/^https?:\/\//i.test(u) || seen.has(u)) return;
        seen.add(u);
        let label = String(name || '').trim();
        const cut = label.lastIndexOf(' - ');
        if (cut > 0) label = label.slice(cut + 3);
        rows.push({ url: u, label: label || '资源链接' });
      };
      doc.querySelectorAll('#download-list .module-row-one').forEach((node) => {
        const a = node.querySelector('a[data-clipboard-text]') || node.querySelector('a[href^="http"]');
        const name = ((node.querySelector('.module-row-title h4') || {}).textContent || '').trim();
        if (a) push(a.getAttribute('data-clipboard-text') || a.getAttribute('href'), name);
      });
      if (!rows.length) {
        doc.querySelectorAll('#download-list a[data-clipboard-text], #download-list a[href^="http"]').forEach((a) => {
          const name = (a.getAttribute('title') || '').replace(/^(复制|打开|下载)《?/, '');
          push(a.getAttribute('data-clipboard-text') || a.getAttribute('href'), name);
        });
      }
      return rows;
    }

    function copyResource(url, btn) {
      const done = () => {
        if (!btn) return;
        const old = btn.textContent;
        btn.textContent = '已复制';
        setTimeout(() => { btn.textContent = old; }, 1600);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done).catch(done);
      } else {
        done();
      }
    }

    function resourceRow(res) {
      const type = panType(res.url);
      const row = el('div', 'pan-item wall-res');

      const main = el('div', 'pan-item__main');
      const title = el('a', 'pan-item__title', `${type} · ${res.label}`);
      title.href = res.url;
      title.target = '_blank';
      title.rel = 'noopener noreferrer';
      main.appendChild(title);
      const meta = el('span', 'pan-item__meta');
      meta.appendChild(el('span', 'pan-item__tag', type));
      meta.appendChild(el('span', 'wall-res__url', res.url));
      main.appendChild(meta);
      row.appendChild(main);

      const side = el('div', 'pan-item__side');
      const copy = el('button', 'pan-item__code', '复制链接');
      copy.type = 'button';
      copy.addEventListener('click', () => copyResource(res.url, copy));
      side.appendChild(copy);
      const open = el('a', 'pan-item__open', '打开');
      open.href = res.url;
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      side.appendChild(open);
      row.appendChild(side);
      return row;
    }

    /** 详情页 HTML：优先本站接口，失败走公共 CORS 代理 */
    async function fetchDetailHtml(item) {
      let relPath = '';
      try { relPath = new URL(item.href).pathname; } catch { relPath = ''; }
      if (!relPath) return { ok: false, msg: '链接不合法' };

      const api = await fetchJSON(`/api/wogg/detail?site=${encodeURIComponent(item.siteId || '')}&path=${encodeURIComponent(relPath)}`);
      if (api.ok && api.data && api.data.html) return { ok: true, html: api.data.html };
      const apiMsg = api.msg || '资源站暂时不可用';

      const site = WALL_SITES.find((s) => s.id === item.siteId) || wallSite;
      const target = site.origin + relPath;
      const proxies = [
        (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
        (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
      ];
      for (const proxy of proxies) {
        const r = await fetchText(proxy(target));
        if (r.ok && r.text) return { ok: true, html: r.text };
      }
      return { ok: false, msg: apiMsg };
    }

    async function loadSheetResources(item) {
      const seq = ++sheetSeq;
      if (sheetStatus) {
        sheetStatus.hidden = false;
        sheetStatus.textContent = '正在读取网盘资源…';
      }
      clear(sheetList);
      const res = await fetchDetailHtml(item);
      if (seq !== sheetSeq || !sheet || sheet.hidden) return;

      if (!res.ok) {
        if (sheetStatus) sheetStatus.hidden = true;
        sheetList.appendChild(stateBox(
          '资源读取失败',
          res.msg || '读取资源站详情失败，请稍后重试。',
          '重试',
          () => loadSheetResources(item),
        ));
        return;
      }
      const rows = parseResources(res.html);
      if (sheetStatus) {
        sheetStatus.textContent = rows.length
          ? `共 ${rows.length} 个网盘资源，复制链接后到对应网盘打开。`
          : '该条目暂未收录网盘资源，可点上方「到源站查看」。';
      }
      const frag = document.createDocumentFragment();
      rows.forEach((r) => frag.appendChild(resourceRow(r)));
      sheetList.appendChild(frag);
    }

    function openSheet(item) {
      if (!sheet) return;
      sheetSeq += 1;
      sheetLastFocus = document.activeElement;
      sheet.hidden = false;
      document.body.classList.add('kk-modal-open');

      if (sheetTitle) sheetTitle.textContent = item.title;
      if (sheetSub) {
        const bits = [item.year, item.country, item.note].filter(Boolean).join(' · ');
        sheetSub.textContent = bits;
        sheetSub.hidden = !bits;
      }
      if (sheetSrc) {
        clear(sheetSrc);
        sheetSrc.appendChild(document.createTextNode(`来源：${siteNameOf(item)} · `));
        const link = el('a', '', '到源站查看');
        link.href = item.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        sheetSrc.appendChild(link);
      }
      if (sheetCover) {
        clear(sheetCover);
        sheetCover.classList.remove('wall-sheet__cover--empty');
        if (item.pic) {
          const img = el('img');
          img.alt = `${item.title} 海报`;
          img.referrerPolicy = 'no-referrer';
          img.addEventListener('error', () => {
            clear(sheetCover);
            sheetCover.classList.add('wall-sheet__cover--empty');
          }, { once: true });
          img.src = item.pic;
          sheetCover.appendChild(img);
        } else {
          sheetCover.classList.add('wall-sheet__cover--empty');
        }
      }
      const closeBtn = sheet.querySelector('.kk-modal__close');
      if (closeBtn) closeBtn.focus();
      loadSheetResources(item);
    }

    function closeSheet() {
      if (!sheet || sheet.hidden) return;
      sheetSeq += 1;
      sheet.hidden = true;
      document.body.classList.remove('kk-modal-open');
      if (sheetLastFocus && typeof sheetLastFocus.focus === 'function') sheetLastFocus.focus();
      sheetLastFocus = null;
    }

    if (sheet) {
      sheet.addEventListener('click', (event) => {
        if (event.target.closest('[data-sheet-close]')) closeSheet();
      });
    }
    function onSheetKey(event) {
      if (event.key === 'Escape' && sheet && !sheet.hidden) closeSheet();
    }
    document.addEventListener('keydown', onSheetKey);

    /* ---------- 网盘搜索 ---------- */

    let seq = 0;
    let engine = 'pan';
    let all = [];
    let groups = [];
    let activeType = '';

    function engineHint() {
      return engine === 'pan'
        ? '盘搜结果最全，但较慢（约 10~30 秒）；输入片名或「片名 + 年份 + 画质」命中率更高。'
        : '觅搜响应快（约 1 秒），结果偏少；输入片名或「片名 + 年份 + 画质」命中率更高。';
    }

    function setHint(text) {
      if (!hint) return;
      hint.textContent = text;
      hint.hidden = !text;
    }

    function setNote(text) {
      if (!note) return;
      if (!text) { note.hidden = true; return; }
      note.textContent = text;
      note.hidden = false;
    }

    function groupBy(items) {
      const map = new Map();
      items.forEach((x) => {
        const type = String(x.type || 'other');
        if (!map.has(type)) map.set(type, { type, label: String(x.label || type), items: [] });
        map.get(type).items.push(x);
      });
      return Array.from(map.values());
    }

    function copyPassword(text) {
      const done = () => setHint(`提取码 ${text} 已复制，去源站粘贴即可。`);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done)
          .catch(() => setHint(`提取码：${text}（请手动复制）`));
      } else {
        setHint(`提取码：${text}（请手动复制）`);
      }
    }

    function rowOf(item) {
      const row = el('div', 'pan-item');

      const main = el('div', 'pan-item__main');
      const title = el('a', 'pan-item__title', item.title || '未命名资源');
      title.href = item.url;
      title.target = '_blank';
      title.rel = 'noopener noreferrer';
      main.appendChild(title);

      const meta = el('span', 'pan-item__meta');
      meta.appendChild(el('span', 'pan-item__tag', item.label));
      (item.tags || []).forEach((t) => meta.appendChild(el('span', 'pan-item__q', t)));
      if (item.date) meta.appendChild(el('span', 'pan-item__date', item.date));
      main.appendChild(meta);
      row.appendChild(main);

      const side = el('div', 'pan-item__side');
      if (item.password) {
        const code = el('button', 'pan-item__code', `提取码 ${item.password}`);
        code.type = 'button';
        code.title = '点击复制提取码';
        code.addEventListener('click', () => copyPassword(item.password));
        side.appendChild(code);
      }
      const open = el('a', 'pan-item__open', '打开');
      open.href = item.url;
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      side.appendChild(open);
      row.appendChild(side);

      return row;
    }

    function paintTabs() {
      if (!tabs) return;
      clear(tabs);
      const mk = (label, type) => {
        const b = el('button', 'pan-tab', label);
        b.type = 'button';
        b.setAttribute('data-pan-type', type);
        b.classList.toggle('active', activeType === type);
        return b;
      };
      tabs.appendChild(mk(`全部 ${all.length}`, ''));
      groups.forEach((g) => tabs.appendChild(mk(`${g.label} ${g.items.length}`, g.type)));
    }

    function paintItems() {
      clear(list);
      const items = activeType
        ? (groups.find((g) => g.type === activeType) || { items: [] }).items
        : all;
      items.forEach((item) => list.appendChild(rowOf(item)));
    }

    function paint(items) {
      all = items;
      groups = groupBy(all);
      activeType = '';
      paintTabs();
      paintItems();
    }

    async function run(keyword) {
      showResults();
      const current = ++seq;
      const slow = engine === 'pan';
      clear(list);
      if (tabs) clear(tabs);
      setNote('');
      setHint(slow
        ? `正在用盘搜搜索「${keyword}」…盘搜较慢，约 10~30 秒，请稍候。`
        : `正在用觅搜搜索「${keyword}」…`);
      for (let i = 0; i < 3; i += 1) list.appendChild(el('div', 'pan-item pan-item--skeleton'));

      const res = await fetchJSON(`/api/pan/search?q=${encodeURIComponent(keyword)}&engine=${engine}`).catch(() => null);
      if (current !== seq) return;

      clear(list);

      if (!res || !res.ok) {
        setHint('');
        list.appendChild(stateBox(
          '搜索失败',
          (res && res.msg) || '网盘搜索接口暂时不可用，请稍后重试。',
          '重试',
          () => run(keyword),
        ));
        return;
      }

      const items = (res.data && res.data.list) || [];
      if (!items.length) {
        setHint('');
        list.appendChild(stateBox(
          '没有搜到资源',
          `「${keyword}」没有命中网盘资源。换个更短的关键词，或切到另一个引擎再试。`,
          '换个关键词',
          () => { input.value = ''; input.focus(); setHint(engineHint()); },
        ));
        return;
      }

      paint(items);
      setHint(`「${keyword}」共 ${items.length} 条结果，来自 ${groups.length} 个网盘。点提取码可复制，「打开」跳转源站。`);
      setNote('结果由第三方公开接口返回，链接有效性与提取码以来源站点为准；本站不存储、不播放任何文件。');
    }

    if (engines) {
      engines.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-engine]');
        if (!btn) return;

        engine = btn.getAttribute('data-engine') === 'mipan' ? 'mipan' : 'pan';
        engines.querySelectorAll('.pan-engine').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', String(on));
        });

        const keyword = input.value.trim();
        if (!keyword) {
          input.focus();
          if (mode === 'search') setHint('请先输入片名或剧名，再点「盘搜」或「觅搜」。');
          else window.KK.toast('请先输入片名或剧名，再点「盘搜」或「觅搜」');
          return;
        }
        run(keyword);
      });
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const keyword = input.value.trim();
      if (!keyword) {
        // 清空关键词提交 = 回到资源浏览
        showBrowse();
        input.focus();
        return;
      }
      run(keyword);
    });

    // 点搜索框自带的 ✕ 清空时也会触发 search 事件：恢复浏览墙
    input.addEventListener('search', () => {
      if (!input.value.trim() && mode === 'search') showBrowse();
    });

    if (tabs) {
      tabs.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-pan-type]');
        if (!btn) return;
        activeType = btn.getAttribute('data-pan-type') || '';
        paintTabs();
        paintItems();
      });
    }

    return {
      ready: Promise.resolve(),
      cleanup() {
        seq += 1; // 让在飞搜索的结果失效
        wallSeq += 1; // 让在飞抓取的结果失效
        sheetSeq += 1;
        document.removeEventListener('keydown', onSheetKey);
        document.removeEventListener('click', onSiteDocClick);
        document.removeEventListener('keydown', onSiteDocKey);
        document.body.classList.remove('kk-modal-open');
        revealCleanup();
      },
    };
  }

  register('pan', { mount: mountPan });
})();
