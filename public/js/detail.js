'use strict';

/**
 * 详情视图：/movie/:id 与 /tv/:id
 * 大海报铺满屏幕：左下角片名/简介/信息卡片，右下角导演、主演头像两行。
 */

(function () {
  const { fetchJSON, el, clear, isUnreleased } = window.KK;
  const { stateBox } = window.KKRender;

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

        <!-- 大海报：通栏铺满屏幕，主图按原尺寸展示、铺不满处用同图模糊填充 -->
        <section class="dhero" id="detailHero">
          <div class="dhero__bg ph" id="detailBg"></div>
          <img class="dhero__img" id="detailImg" alt="" hidden>
          <div class="dhero__shade"></div>
          <div class="dhero__blur ph" id="detailBlur"></div>
          <button class="hero-refresh" id="heroRotate" type="button" hidden aria-label="换一张海报">
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
          <div class="dhero__bottom">
            <div class="dhero__left">
              <h1 class="dhero__title" id="detailTitle">加载中…</h1>
              <p class="dhero__intro" id="detailIntro"></p>
              <div class="dhero__facts">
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
            </div>
            <div class="dhero__cast" id="detailCast">
              <div class="hcast-row" id="castDirectors"></div>
              <div class="hcast-row" id="castActors"></div>
            </div>
          </div>
        </section>
      </main>`;

    const stateWrap = root.querySelector('#detailState');
    const hero = root.querySelector('#detailHero');
    const bgLayer = root.querySelector('#detailBg');
    const blur = root.querySelector('#detailBlur');
    const imgEl = root.querySelector('#detailImg');
    const titleEl = root.querySelector('#detailTitle');
    const introEl = root.querySelector('#detailIntro');
    const rotateBtn = root.querySelector('#heroRotate');
    const rowDirectors = root.querySelector('#castDirectors');
    const rowActors = root.querySelector('#castActors');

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

    /* ---------- 大海报：点右上角刷新按钮换图；接口只返回高清图，不足两张不显示按钮 ---------- */

    /** 背景铺不满时用同图模糊填充：底图与底部模糊带同步换图 */
    function setHeroBackdrops(url) {
      [bgLayer, blur].forEach((node) => {
        if (!node) return;
        if (url) {
          node.style.backgroundImage = `url("${url}")`;
          node.classList.remove('ph');
        } else {
          node.style.backgroundImage = '';
          node.classList.add('ph');
        }
      });
    }

    function syncHeroCount() {
      if (rotateBtn) rotateBtn.setAttribute('aria-label', `换一张海报（${heroIndex + 1}/${heroList.length}）`);
    }

    function initHeroRotation(m) {
      heroList = Array.isArray(m.heroImages) ? m.heroImages.filter(Boolean) : [];
      if (heroList.length < 2 || !rotateBtn) return;
      const current = imgEl ? imgEl.getAttribute('src') : '';
      const idx = current ? heroList.indexOf(current) : -1;
      heroIndex = idx >= 0 ? idx : 0;
      rotateBtn.hidden = false;
      syncHeroCount();
      rotateBtn.addEventListener('click', () => {
        rotateHero();
        startHeroAuto();
      });
      startHeroAuto();
    }

    /** 每 8 秒自动换下一张；手动点击按钮会重置倒计时 */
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
          imgEl.src = src;
          imgEl.hidden = false;
          imgEl.style.display = '';
          imgEl.classList.remove('is-swapping');
        }, 180);
      }
      setHeroBackdrops(src);
      syncHeroCount();
      heroBusy = false;
    }

    function setText(selector, value) {
      const node = root.querySelector(selector);
      if (node) node.textContent = value;
    }

    /* 先显示本地已缓存的大海报（命中即秒开；未缓存 404 时静默退回渐变） */
    if (Number.isInteger(id) && id > 0 && imgEl) {
      const localSrc = `/posters/${type === 'tv' ? 'tv-' : ''}${id}.jpg`;
      imgEl.src = localSrc;
      imgEl.hidden = false;
      imgEl.onerror = () => {
        imgEl.style.display = 'none';
        setHeroBackdrops('');
      };
      setHeroBackdrops(localSrc);
      const probe = new Image();
      probe.onerror = () => setHeroBackdrops('');
      probe.src = localSrc;
    }

    /* 按钮与底部信息贴着“海报图片”的边：图片居中、两侧模糊填充时按图片实际位置量出左右内衬 */
    function syncHeroFrame() {
      if (!hero || !imgEl) return;
      const style = document.documentElement.style;
      const hr = hero.getBoundingClientRect();
      const ir = imgEl.getBoundingClientRect();
      const show = ir.width > 0 && hr.width > 0;
      style.setProperty('--dhero-inset-l', `${show ? Math.max(0, Math.round(ir.left - hr.left)) : 0}px`);
      style.setProperty('--dhero-inset-r', `${show ? Math.max(0, Math.round(hr.right - ir.right)) : 0}px`);
    }

    const heroObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(syncHeroFrame) : null;
    if (heroObserver) {
      if (hero) heroObserver.observe(hero);
      if (imgEl) heroObserver.observe(imgEl);
    }
    window.addEventListener('resize', syncHeroFrame);
    syncHeroFrame();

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

    /* 右下角头像行：有头像放头像，没有头像的用透明文字占位 */
    function castNode(person) {
      const name = person.name || '未知';
      const node = el('span', 'hcast');
      const avatar = el('span', 'hcast__avatar');
      if (person.photo) {
        const img = el('img');
        img.src = person.photo;
        img.alt = name;
        img.loading = 'lazy';
        avatar.appendChild(img);
      } else {
        node.classList.add('hcast--text');
        avatar.textContent = name.slice(0, 1);
      }
      node.appendChild(avatar);
      node.appendChild(el('em', 'hcast__name', name));
      node.title = name;
      return node;
    }

    function renderHeroCast(m) {
      const list = Array.isArray(m.directorList) ? m.directorList.filter((p) => p && p.name) : [];
      const directors = list.length
        ? list
        : (Array.isArray(m.directors) ? m.directors : []).map((name) => ({ name, photo: '' }));
      const actors = Array.isArray(m.cast) ? m.cast.slice(0, 6) : [];
      if (rowDirectors) {
        clear(rowDirectors);
        if (directors.length) {
          rowDirectors.appendChild(el('span', 'hcast-label', '导演'));
          directors.forEach((p) => rowDirectors.appendChild(castNode(p)));
        } else {
          rowDirectors.hidden = true;
        }
      }
      if (rowActors) {
        clear(rowActors);
        if (actors.length) {
          rowActors.appendChild(el('span', 'hcast-label', '主演'));
          actors.forEach((p) => rowActors.appendChild(castNode(p)));
        } else {
          rowActors.hidden = true;
        }
      }
      if (!directors.length && !actors.length) {
        const castBox = root.querySelector('#detailCast');
        if (castBox) castBox.hidden = true;
      }
    }

    function showFatal(title, message) {
      if (cancelled) return;
      finishLoading();
      if (titleEl) titleEl.textContent = title;
      if (introEl) introEl.textContent = message;
      if (stateWrap) {
        stateWrap.hidden = false;
        clear(stateWrap).appendChild(stateBox(title, message, '回首页', () => ctx.navigate('/')));
      }
      if (hero) hero.style.display = 'none';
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
      setHeroBackdrops(hd);
      if (imgEl) {
        imgEl.alt = `${m.title || '影片'} 大海报`;
        if (hd) {
          if (imgEl.getAttribute('src') !== hd) imgEl.src = hd;
          imgEl.hidden = false;
          imgEl.style.display = '';
          imgEl.onerror = () => {
            imgEl.style.display = 'none';
            setHeroBackdrops('');
          };
        } else {
          imgEl.hidden = true;
        }
      }
      initHeroRotation(m);

      if (titleEl) titleEl.textContent = m.title || '未命名';
      if (introEl) introEl.textContent = m.overview || '这部影片暂时没有中文简介。';
      document.title = `${m.title || '影片'} · kankan`;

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
      renderHeroCast(m);

      await waitHeroImage();
      if (cancelled) return;
      syncHeroFrame();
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
        window.removeEventListener('resize', syncHeroFrame);
        if (heroObserver) heroObserver.disconnect();
        const style = document.documentElement.style;
        style.removeProperty('--dhero-inset-l');
        style.removeProperty('--dhero-inset-r');
      },
    };
  }

  window.KKViews = Object.assign(window.KKViews || {}, {
    detail: { mount },
  });
})();
