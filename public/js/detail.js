'use strict';

/**
 * 详情视图：/movie/:id 与 /tv/:id
 * 大海报通栏展示（可轮换），片名/简介压在海报左下角；
 * 信息卡片、导演与主演、剧照依次排在海报下方的居中内容列里。
 */

(function () {
  const { fetchJSON, el, clear, isUnreleased } = window.KK;
  const { stateBox } = window.KKRender;

  /** 剧照原图：把图片代理里的 TMDB 尺寸段换成 original，仍走代理 */
  function stillOriginal(src) {
    const raw = String(src || '');
    if (!raw) return '';
    try {
      const u = new URL(raw, location.origin);
      if (u.pathname === '/api/img') {
        const inner = String(u.searchParams.get('url') || '');
        const orig = inner.replace(/\/t\/p\/w\d+\//, '/t/p/original/');
        if (orig && orig !== inner) return `/api/img?url=${encodeURIComponent(orig)}`;
      }
    } catch { /* 地址异常时退回原链接 */ }
    return raw;
  }

  function mount(root, ctx) {
    const type = ctx.route.params.type === 'tv' ? 'tv' : 'movie';
    const id = Number(ctx.route.params.id) || 0;

    root.innerHTML = `
      <div class="dhero-loading" id="detailLoading" role="status" aria-live="polite">
        <span class="dhero-loading__spinner"></span>
        <span class="dhero-loading__text">加载中</span>
      </div>
      <main>
        <div id="detailState" class="container" hidden></div>

        <!-- 大海报：跟随页面内容宽度居中，两侧留白，底边渐隐过渡 -->
        <section class="dhero" id="detailHero">
          <div class="dhero__frame" id="detailFrame">
            <img class="dhero__img" id="detailImg" alt="" hidden>
            <div class="dhero__shade"></div>
            <a class="dhero__back" id="detailBack" href="/" aria-label="返回" title="返回">
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>
            </a>
          </div>
          <div class="dhero__bottom">
            <div class="dhero__left">
              <h1 class="dhero__title" id="detailTitle">加载中…</h1>
              <div class="dhero__introWrap">
                <p class="dhero__intro" id="detailIntro"></p>
                <div class="intro-pop" id="introPop" hidden></div>
              </div>
            </div>
          </div>
        </section>

        <!-- 信息小卡片：大海报下方一行 -->
        <section class="container detail-facts">
          <div class="fact-cards">
            <div class="fcard"><span class="fcard__label">评分</span><strong id="factScore">—</strong></div>
            <div class="fcard"><span class="fcard__label">年份</span><strong id="factYear">—</strong></div>
            <div class="fcard"><span class="fcard__label">类型</span><strong id="factGenre">—</strong></div>
            <div class="fcard"><span class="fcard__label">地区</span><strong id="factRegion">—</strong></div>
            <div class="fcard"><span class="fcard__label">状态</span><strong id="factStatus">—</strong></div>
            <a class="fcard fcard--link" id="factTmdb" href="https://www.themoviedb.org/" target="_blank" rel="noopener noreferrer" hidden>
              <span class="fcard__label">TMDB</span>
              <strong>查看详情</strong>
            </a>
            <button class="fcard fcard--fav" id="favBtn" type="button" aria-pressed="false" hidden>
              <span class="fcard__label">片单</span>
              <strong class="fcard__value">
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg>
                <span>收藏</span>
              </strong>
            </button>
          </div>
        </section>

        <!-- 导演与主演 -->
        <section class="container crew-section" id="crewSection">
          <div class="section-head crew-head">
            <h3 class="section-title">导演与主演</h3>
            <div class="row-nav">
              <button class="row-btn" type="button" data-crew-dir="-1" aria-label="往回看">←</button>
              <button class="row-btn" type="button" data-crew-dir="1" aria-label="往后看">→</button>
            </div>
          </div>
          <div class="crew-row" id="crewRow"></div>
        </section>

        <!-- 剧照：单行横向排列，标题右侧按钮翻看，点击查看原图 -->
        <section class="container stills-section" id="stillsSection">
          <div class="section-head stills-head">
            <h3 class="section-title">剧照预览<span class="stills-count" id="stillsCount"></span></h3>
            <div class="row-nav">
              <button class="row-btn" type="button" data-stills-dir="-1" aria-label="往回看">←</button>
              <button class="row-btn" type="button" data-stills-dir="1" aria-label="往后看">→</button>
            </div>
          </div>
          <div class="stills-row" id="stillsRow"></div>
        </section>

        <!-- 剧照查看器：点剧照看原图，点击遮罩或按 Esc 关闭 -->
        <div class="photoviewer" id="photoViewer" hidden role="dialog" aria-modal="true" aria-label="剧照查看器">
          <button class="photoviewer__close" type="button" aria-label="关闭">×</button>
          <span class="photoviewer__meta" id="photoViewerMeta" aria-live="polite"></span>
          <button class="photoviewer__nav photoviewer__nav--prev" type="button" data-photo-dir="-1" aria-label="上一张">←</button>
          <img class="photoviewer__img" id="photoViewerImg" alt="">
          <button class="photoviewer__nav photoviewer__nav--next" type="button" data-photo-dir="1" aria-label="下一张">→</button>
          <span class="photoviewer__count" id="photoViewerCount" aria-live="polite"></span>
        </div>
      </main>`;

    const stateWrap = root.querySelector('#detailState');
    const hero = root.querySelector('#detailHero');
    const imgEl = root.querySelector('#detailImg');
    const titleEl = root.querySelector('#detailTitle');
    const introEl = root.querySelector('#detailIntro');
    const introPop = root.querySelector('#introPop');
    const crewRow = root.querySelector('#crewRow');

    /* 返回按钮：能后退就回到上一页（保留来源页状态），否则回首页 */
    const backBtn = root.querySelector('#detailBack');
    if (backBtn) {
      backBtn.addEventListener('click', (event) => {
        event.preventDefault();
        if (history.length > 1) history.back();
        else window.location.assign('/');
      });
    }

    let cancelled = false;
    let heroBusy = false;
    let heroList = [];
    let heroIndex = 0;
    let heroTimer = 0;
    const AUTO_ROTATE_MS = 8000;
    const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    /* ---------- 载入遮罩：数据与首图就绪前盖住导航和占位内容 ---------- */

    const loadingEl = root.querySelector('#detailLoading');
    let loadingDone = false;
    let loadingTimer = setTimeout(finishLoading, 8000);

    function finishLoading() {
      if (loadingDone || cancelled || !loadingEl) return;
      loadingDone = true;
      clearTimeout(loadingTimer);
      loadingEl.classList.add('is-done');
      setTimeout(() => { if (!cancelled) loadingEl.remove(); }, 320);
    }

    /** 等当前海报图片解码完成（最多 2.5 秒），避免淡出后图片还在空窗 */
    function waitHeroImage() {
      return new Promise((resolve) => {
        if (!imgEl || imgEl.hidden || imgEl.style.display === 'none' || !imgEl.getAttribute('src')) {
          resolve();
          return;
        }
        if (imgEl.complete) {
          resolve();
          return;
        }
        const done = () => {
          clearTimeout(timer);
          imgEl.removeEventListener('load', done);
          imgEl.removeEventListener('error', done);
          resolve();
        };
        const timer = setTimeout(done, 2500);
        imgEl.addEventListener('load', done);
        imgEl.addEventListener('error', done);
      });
    }

    /* ---------- 大海报：自动轮换；接口只返回高清图，不足两张不轮换 ---------- */

    /* 主图换源统一走这里：轮换/切换都同步更新，避免各处重复判断 */
    function setHeroImage(src) {
      if (!imgEl || !src) return;
      if (imgEl.getAttribute('src') !== src) imgEl.src = src;
    }

    function initHeroRotation(m) {
      heroList = Array.isArray(m.heroImages) ? m.heroImages.filter(Boolean) : [];
      if (heroList.length < 2) return;
      const current = imgEl ? imgEl.getAttribute('src') : '';
      const idx = current ? heroList.indexOf(current) : -1;
      heroIndex = idx >= 0 ? idx : 0;
      startHeroAuto();
    }

    /** 每 8 秒自动换下一张 */
    function startHeroAuto() {
      stopHeroAuto();
      if (reduceMotion || heroList.length < 2) return;
      heroTimer = setInterval(() => {
        if (document.hidden) return;
        rotateHero();
      }, AUTO_ROTATE_MS);
    }

    function stopHeroAuto() {
      if (heroTimer) {
        clearInterval(heroTimer);
        heroTimer = 0;
      }
    }

    async function rotateHero() {
      if (heroBusy || heroList.length < 2) return;
      heroBusy = true;
      const next = (heroIndex + 1) % heroList.length;
      const src = heroList[next];
      // 先预载，载完再淡入，避免换图时闪空白
      try {
        const probe = new Image();
        probe.src = src;
        await probe.decode();
      } catch { /* 预载失败也继续切换，交给 onerror 兜底 */ }
      if (cancelled) { heroBusy = false; return; }
      heroIndex = next;
      if (imgEl) {
        imgEl.classList.add('is-swapping');
        setTimeout(() => {
          if (cancelled) return;
          setHeroImage(src);
          imgEl.hidden = false;
          imgEl.style.display = '';
          imgEl.classList.remove('is-swapping');
        }, 180);
      }
      heroBusy = false;
    }

    function setText(selector, value) {
      const node = root.querySelector(selector);
      if (node) node.textContent = value;
    }

    /* 先显示本地已缓存的大海报（命中即秒开；未缓存 404 时静默隐藏） */
    if (Number.isInteger(id) && id > 0 && imgEl) {
      const localSrc = `/posters/${type === 'tv' ? 'tv-' : ''}${id}.jpg`;
      setHeroImage(localSrc);
      imgEl.hidden = false;
      imgEl.onerror = () => {
        imgEl.style.display = 'none';
      };
    }

    window.addEventListener('resize', syncIntroClamp);

    function initFavorite(m) {
      const btn = root.querySelector('#favBtn');
      if (!btn) return;
      const label = btn.querySelector('strong span');
      const sync = () => {
        const active = window.KK.isFavorite(m.mediaType, m.id);
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
        if (label) label.textContent = active ? '已收藏' : '收藏';
      };
      btn.hidden = false;
      btn.addEventListener('click', () => {
        const active = window.KK.toggleFavorite(m);
        sync();
        window.KK.toast(active
          ? `已收藏《${m.title || '影片'}》`
          : `已取消收藏《${m.title || '影片'}》`);
      });
      sync();
    }

    /* ---------- 导演与主演：单行排列，超出一行用标题右侧按钮滚动 ---------- */

    function personNode(name, role, photo, isDirector) {
      const node = el('div', 'person' + (isDirector ? ' person--director' : ''));
      const avatar = el('span', 'person__avatar');
      if (photo) {
        const img = el('img');
        img.src = photo;
        img.alt = name;
        img.loading = 'lazy';
        avatar.appendChild(img);
      } else {
        avatar.textContent = (name || '?').slice(0, 1);
      }
      node.appendChild(avatar);
      node.appendChild(el('span', 'person__role', role));
      node.appendChild(el('b', '', name));
      return node;
    }

    function renderCrew(m) {
      const section = root.querySelector('#crewSection');
      if (!crewRow) return;
      clear(crewRow);
      const directorList = Array.isArray(m.directorList) ? m.directorList.filter((p) => p && p.name) : [];
      const directors = directorList.length
        ? directorList
        : (Array.isArray(m.directors) ? m.directors : []).map((name) => ({ name, photo: '' }));
      const actors = Array.isArray(m.cast) ? m.cast.slice(0, 6) : [];
      directors.forEach((p) => crewRow.appendChild(personNode(p.name, '导演', p.photo || '', true)));
      if (directors.length && actors.length) {
        const divider = el('div', 'crew-divider');
        divider.setAttribute('aria-hidden', 'true');
        crewRow.appendChild(divider);
      }
      actors.forEach((p) => crewRow.appendChild(personNode(p.name || '未知', p.character || '主演', p.photo || '')));
      if (!directors.length && !actors.length && section) section.hidden = true;
    }

    root.querySelectorAll('[data-crew-dir]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!crewRow) return;
        const dir = Number(btn.getAttribute('data-crew-dir')) || 1;
        const step = Math.max(260, crewRow.clientWidth - 120);
        crewRow.scrollBy({ left: dir * step, behavior: 'smooth' });
      });
    });

    /* 剧照行翻看按钮：与导演栏同一交互，整屏步进 */
    const stillsRowEl = root.querySelector('#stillsRow');
    root.querySelectorAll('[data-stills-dir]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!stillsRowEl) return;
        const dir = Number(btn.getAttribute('data-stills-dir')) || 1;
        const step = Math.max(300, stillsRowEl.clientWidth - 160);
        stillsRowEl.scrollBy({ left: dir * step, behavior: 'smooth' });
      });
    });

    /* ---------- 剧照 + 查看器：点击看原图 ---------- */

    const viewer = root.querySelector('#photoViewer');
    const viewerImg = root.querySelector('#photoViewerImg');
    const viewerCount = root.querySelector('#photoViewerCount');
    const viewerMeta = root.querySelector('#photoViewerMeta');
    const viewerClose = root.querySelector('.photoviewer__close');
    const viewerNavs = Array.from(root.querySelectorAll('[data-photo-dir]'));
    let stillPairs = [];      // 剧照数据（缩略图 → 原图）
    let viewerPairs = [];     // 查看器当前浏览的图（剧照或大海报）
    let viewerIndex = 0;
    let viewerTrigger = null;
    let viewerLabel = '剧照';
    let currentTitle = '影片';

    function syncViewerNav() {
      const single = viewerPairs.length < 2;
      viewerNavs.forEach((btn) => { btn.hidden = single; });
    }

    /* 右上角原图信息：分辨率来自 naturalWidth，大小取同源图片代理的 content-length */
    let metaToken = 0;
    let metaDims = '';
    let metaSize = 0;

    function formatBytes(bytes) {
      if (!bytes) return '';
      if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
      return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    }

    function renderViewerMeta() {
      if (!viewerMeta) return;
      viewerMeta.textContent = [metaDims, formatBytes(metaSize)].filter(Boolean).join(' · ');
    }

    function resetViewerMeta() {
      metaToken += 1;
      metaDims = '';
      metaSize = 0;
      renderViewerMeta();
      return metaToken;
    }

    function fetchViewerSize(token, url) {
      // 图片刚 load 完，force-cache 直接命中缓存，不重复下载
      fetch(url, { cache: 'force-cache' })
        .then((res) => {
          if (!res.ok) return 0;
          const len = Number(res.headers.get('content-length'));
          if (Number.isFinite(len) && len > 0) return len;
          return res.blob().then((blob) => blob.size);
        })
        .then((size) => {
          if (!size || token !== metaToken) return;
          metaSize = size;
          renderViewerMeta();
        })
        .catch(() => {});
    }

    function showStill(index) {
      const total = viewerPairs.length;
      if (!total) return;
      viewerIndex = ((index % total) + total) % total;
      const pair = viewerPairs[viewerIndex];
      resetViewerMeta();
      viewerImg.classList.remove('is-loaded');
      viewerImg.alt = `${currentTitle} ${viewerLabel} ${viewerIndex + 1}`;
      viewerImg.src = pair.full;
      if (viewerImg.complete && viewerImg.naturalWidth > 0) viewerImg.classList.add('is-loaded');
      viewerCount.textContent = `${viewerIndex + 1} / ${total}`;
      // 预载前后两张，翻看时少等
      [viewerIndex - 1, viewerIndex + 1].forEach((j) => {
        const p = viewerPairs[(j + total) % total];
        if (p && p !== pair) {
          const probe = new Image();
          probe.src = p.full;
        }
      });
    }

    function openViewer(pairs, index, trigger, label = '剧照') {
      if (!viewer || !Array.isArray(pairs) || !pairs.length) return;
      viewerPairs = pairs;
      viewerLabel = label;
      viewerTrigger = trigger || null;
      viewer.hidden = false;
      document.body.classList.add('photoviewer-open');
      syncViewerNav();
      showStill(index);
      if (viewerClose) viewerClose.focus();
    }

    function closeViewer() {
      if (!viewer || viewer.hidden) return;
      viewer.hidden = true;
      document.body.classList.remove('photoviewer-open');
      if (viewerTrigger && typeof viewerTrigger.focus === 'function') viewerTrigger.focus();
      viewerTrigger = null;
    }

    viewerImg.addEventListener('load', () => {
      viewerImg.classList.add('is-loaded');
      if (!viewer || viewer.hidden) return;
      metaDims = `${viewerImg.naturalWidth} × ${viewerImg.naturalHeight}`;
      renderViewerMeta();
      fetchViewerSize(metaToken, viewerImg.currentSrc || viewerImg.src);
    });
    viewerImg.addEventListener('error', () => {
      const pair = viewerPairs[viewerIndex];
      // 原图加载失败时退回 1280 宽的预览图
      if (pair && viewerImg.getAttribute('src') !== pair.preview) viewerImg.src = pair.preview;
    });
    if (viewer) {
      viewer.addEventListener('click', (event) => {
        if (event.target === viewer) closeViewer();
      });
      if (viewerClose) viewerClose.addEventListener('click', closeViewer);
      viewerNavs.forEach((btn) => {
        btn.addEventListener('click', () => {
          showStill(viewerIndex + (Number(btn.getAttribute('data-photo-dir')) || 1));
        });
      });
    }

    /* 大海报：点击当前画面查看原图（返回按钮除外；海报未就绪时忽略） */
    const heroFrame = root.querySelector('#detailFrame');
    if (heroFrame) {
      heroFrame.addEventListener('click', (event) => {
        if (event.target.closest('.dhero__back')) return;
        if (!imgEl || imgEl.hidden || imgEl.style.display === 'none') return;
        const src = imgEl.getAttribute('src');
        if (!src) return;
        openViewer([{ full: stillOriginal(src), preview: src }], 0, heroFrame, '大海报');
      });
    }

    const onViewerKey = (event) => {
      if (!viewer || viewer.hidden) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeViewer();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        showStill(viewerIndex - 1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        showStill(viewerIndex + 1);
      }
    };
    document.addEventListener('keydown', onViewerKey);

    /* ---------- 简介：超过三行被截断时，点击弹出气泡卡片显示全文 ---------- */

    let introOpen = false;

    function closeIntroPop() {
      if (!introOpen) return;
      introOpen = false;
      if (introPop) introPop.hidden = true;
      if (introEl) introEl.setAttribute('aria-expanded', 'false');
    }

    function openIntroPop() {
      if (!introPop || !introEl || introOpen) return;
      introPop.textContent = introEl.textContent;
      introPop.hidden = false;
      introOpen = true;
      introEl.setAttribute('aria-expanded', 'true');
    }

    function toggleIntroPop() {
      if (introOpen) closeIntroPop();
      else openIntroPop();
    }

    /** 文本或宽度变化后重新判断是否被截断；不再截断时收起气泡 */
    function syncIntroClamp() {
      if (!introEl) return;
      const over = introEl.scrollHeight > introEl.clientHeight + 2;
      introEl.classList.toggle('is-truncated', over);
      if (over) {
        introEl.tabIndex = 0;
      } else {
        introEl.removeAttribute('tabindex');
        closeIntroPop();
      }
    }

    if (introEl) {
      introEl.addEventListener('click', () => {
        if (introEl.classList.contains('is-truncated')) toggleIntroPop();
      });
      introEl.addEventListener('keydown', (event) => {
        if (!introEl.classList.contains('is-truncated')) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          toggleIntroPop();
        }
      });
    }

    const onIntroDocClick = (event) => {
      if (!introOpen) return;
      if (introEl && introEl.contains(event.target)) return;
      if (introPop && introPop.contains(event.target)) return;
      closeIntroPop();
    };
    const onIntroKey = (event) => {
      if (event.key === 'Escape' && introOpen) closeIntroPop();
    };
    document.addEventListener('click', onIntroDocClick);
    document.addEventListener('keydown', onIntroKey);

    function renderStills(m) {
      const section = root.querySelector('#stillsSection');
      const row = root.querySelector('#stillsRow');
      if (!section || !row) return;
      clear(row);
      const stills = Array.isArray(m.stills) ? m.stills.filter(Boolean) : [];
      stillPairs = stills.map((src) => ({ full: stillOriginal(src), preview: src }));
      const countEl = root.querySelector('#stillsCount');
      if (countEl) countEl.textContent = stills.length ? `${stills.length} 张` : '';
      // 没有剧照：整个板块不显示
      if (!stills.length) {
        section.hidden = true;
        return;
      }
      stills.forEach((src, i) => {
        const fig = el('button', 'still-ph');
        fig.type = 'button';
        fig.setAttribute('aria-label', `查看原图：${m.title || '影片'} 剧照 ${i + 1}`);
        const img = el('img');
        img.src = src;
        img.alt = `${m.title || '影片'} 剧照 ${i + 1}`;
        img.loading = 'lazy';
        fig.appendChild(img);
        fig.addEventListener('click', () => openViewer(stillPairs, i, fig));
        row.appendChild(fig);
      });
    }

    function showFatal(title, message) {
      if (cancelled) return;
      finishLoading();
      closeViewer();
      if (titleEl) titleEl.textContent = title;
      if (introEl) introEl.textContent = message;
      if (stateWrap) {
        stateWrap.hidden = false;
        clear(stateWrap).appendChild(stateBox(title, message, '回首页', () => ctx.navigate('/')));
      }
      if (hero) hero.style.display = 'none';
      ['.detail-facts', '.crew-section', '.stills-section'].forEach((selector) => {
        const node = root.querySelector(selector);
        if (node) node.style.display = 'none';
      });
    }

    async function boot() {
      if (!Number.isInteger(id) || id <= 0) {
        showFatal('影片编号不正确', '地址里的影片编号不对，回首页重新找一部。');
        return;
      }
      const res = await fetchJSON(`/api/detail/${type}/${id}`);
      if (cancelled) return;
      if (!res.ok) {
        showFatal('这部影片没加载出来', res.msg || '请稍后重试');
        return;
      }
      const m = res.data || {};
      if (!m.id) {
        showFatal('影片数据为空', '上游没有返回这部影片的信息。');
        return;
      }

      // 大海报：接口返回后修正地址（本地缓存原图优先，其次轮换原图，回退 w1280）
      const hd = m.posterHd || (Array.isArray(m.heroImages) && m.heroImages[0]) || m.backdrop;
      if (imgEl) {
        imgEl.alt = `${m.title || '影片'} 大海报`;
        if (hd) {
          setHeroImage(hd);
          imgEl.hidden = false;
          imgEl.style.display = '';
          imgEl.onerror = () => {
            imgEl.style.display = 'none';
          };
        } else {
          imgEl.hidden = true;
        }
      }
      initHeroRotation(m);

      currentTitle = m.title || '影片';
      if (titleEl) titleEl.textContent = m.title || '未命名';
      if (introEl) introEl.textContent = m.overview || '这部影片暂时没有中文简介。';
      syncIntroClamp();
      document.title = `kankan · ${m.title || '影片'}`;

      // 信息卡片：跳转 TMDB 原页面（电影/剧集路径不同）
      const tmdbType = m.mediaType === 'tv' ? 'tv' : 'movie';
      const tmdbCard = root.querySelector('#factTmdb');
      if (tmdbCard) {
        tmdbCard.href = `https://www.themoviedb.org/${tmdbType}/${m.id}`;
        tmdbCard.hidden = false;
      }

      setText('#factScore', m.score > 0 ? `${m.score.toFixed(1)} / 10` : '暂无');
      setText('#factYear', m.year || m.releaseDate || '—');
      setText('#factGenre', Array.isArray(m.genres) && m.genres.length ? m.genres.slice(0, 2).join(' / ') : '—');
      setText('#factRegion', Array.isArray(m.regions) && m.regions.length ? m.regions.join(' / ') : '—');
      const STATUS = {
        Released: '已上映',
        'Post Production': '后期制作',
        'In Production': '拍摄中',
        Planned: '计划中',
        Canceled: '已取消',
        Rumored: '传闻中',
        'Returning Series': '连载中',
        Ended: '已完结',
        Pilot: '试播集',
      };
      // 未上映统一显示「未上映」；已上映显示状态文案。
      // 剧集把总集数并入同一张卡片，如「已完结 · 62 集」，不额外占用一张卡片
      const statusText = STATUS[m.status] || m.status || '—';
      const base = isUnreleased(m) ? '未上映' : statusText;
      const episodes = m.mediaType === 'tv' ? Number(m.episodes) || 0 : 0;
      setText('#factStatus', episodes > 0 ? `${base} · ${episodes} 集` : base);

      initFavorite(m);
      renderCrew(m);
      renderStills(m);

      await waitHeroImage();
      if (cancelled) return;
      finishLoading();
    }

    const ready = boot().catch((err) => {
      console.error('[kankan] detail boot failed', err);
      showFatal('页面初始化失败', '请刷新重试');
    });

    return {
      ready,
      cleanup() {
        cancelled = true;
        clearTimeout(loadingTimer);
        stopHeroAuto();
        window.removeEventListener('resize', syncIntroClamp);
        document.removeEventListener('keydown', onViewerKey);
        document.removeEventListener('click', onIntroDocClick);
        document.removeEventListener('keydown', onIntroKey);
        document.body.classList.remove('photoviewer-open');
      },
    };
  }

  window.KKViews = Object.assign(window.KKViews || {}, {
    detail: { mount },
  });
})();
