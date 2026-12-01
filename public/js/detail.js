'use strict';

/**
 * 详情视图：/movie/:id 与 /tv/:id
 * 大海报模糊背景 + 左下角片名/简介；下方信息小卡片、导演主演、剧照。
 */

(function () {
  const { fetchJSON, el, clear, isUnreleased } = window.KK;
  const { stateBox } = window.KKRender;

  function mount(root, ctx) {
    const type = ctx.route.params.type === 'tv' ? 'tv' : 'movie';
    const id = Number(ctx.route.params.id) || 0;

    root.innerHTML = `
      <main>
        <div id="detailState" class="container" hidden></div>

        <!-- 大海报：模糊背景铺满，片名与简介固定在左下角，收藏按钮在右下角 -->
        <section class="dhero" id="detailHero">
          <div class="dhero__blur ph" id="detailBlur"></div>
          <img class="dhero__img" id="detailImg" alt="" hidden>
          <div class="dhero__shade"></div>
          <div class="dhero__info">
            <h1 class="dhero__title" id="detailTitle">加载中…</h1>
            <p class="dhero__intro" id="detailIntro"></p>
          </div>
          <div class="dhero__actions">
            <button class="fav-btn" id="favBtn" type="button" aria-pressed="false" hidden>
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg>
              <span>收藏</span>
            </button>
          </div>
        </section>

        <!-- 信息小卡片 -->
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
          </div>
        </section>

        <!-- 导演与主演 -->
        <section class="container crew-section">
          <div class="section-head crew-head">
            <h3>导演与主演</h3>
            <div class="row-nav">
              <button class="row-btn" type="button" data-crew-dir="-1" aria-label="往回看">←</button>
              <button class="row-btn" type="button" data-crew-dir="1" aria-label="往后看">→</button>
            </div>
          </div>
          <div class="crew-row" id="crewRow"></div>
        </section>

        <!-- 剧照 -->
        <section class="container stills-section">
          <h3>剧照预览</h3>
          <div class="stills-row" id="stillsRow"></div>
        </section>
      </main>`;

    const stateWrap = root.querySelector('#detailState');
    const hero = root.querySelector('#detailHero');
    const blur = root.querySelector('#detailBlur');
    const imgEl = root.querySelector('#detailImg');
    const titleEl = root.querySelector('#detailTitle');
    const introEl = root.querySelector('#detailIntro');
    const crewRow = root.querySelector('#crewRow');

    let cancelled = false;

    function setText(selector, value) {
      const node = root.querySelector(selector);
      if (node) node.textContent = value;
    }

    /* 主演行：标题右侧的前进/后退按钮，一次滚动约一屏宽 */
    root.querySelectorAll('[data-crew-dir]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!crewRow) return;
        const dir = Number(btn.getAttribute('data-crew-dir')) || 1;
        const step = Math.max(260, crewRow.clientWidth - 120);
        crewRow.scrollBy({ left: dir * step, behavior: 'smooth' });
      });
    });

    /* 先显示本地已缓存的大海报（命中即秒开；未缓存 404 时静默退回渐变） */
    if (Number.isInteger(id) && id > 0 && imgEl) {
      const localSrc = `/posters/${type === 'tv' ? 'tv-' : ''}${id}.jpg`;
      imgEl.src = localSrc;
      imgEl.hidden = false;
      imgEl.onerror = () => {
        imgEl.style.display = 'none';
        if (blur) blur.classList.add('ph');
      };
      if (blur) {
        blur.style.backgroundImage = `url("${localSrc}")`;
        blur.classList.remove('ph');
        const probe = new Image();
        probe.onerror = () => {
          blur.style.backgroundImage = '';
          blur.classList.add('ph');
        };
        probe.src = localSrc;
      }
    }

    function initFavorite(m) {
      const btn = root.querySelector('#favBtn');
      if (!btn) return;
      const label = btn.querySelector('span');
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
      if (!crewRow) return;
      clear(crewRow);
      const directors = Array.isArray(m.directors) ? m.directors : [];
      directors.forEach((name) => {
        crewRow.appendChild(personNode(name, '导演', '', true));
      });
      if (directors.length) {
        const divider = el('div', 'crew-divider');
        divider.setAttribute('aria-hidden', 'true');
        crewRow.appendChild(divider);
      }
      (Array.isArray(m.cast) ? m.cast : []).slice(0, 6).forEach((p) => {
        crewRow.appendChild(personNode(p.name || '未知', p.character || '主演', p.photo || ''));
      });
    }

    function renderStills(m) {
      const section = root.querySelector('.stills-section');
      const row = root.querySelector('#stillsRow');
      if (!row) return;
      clear(row);
      const stills = Array.isArray(m.stills) ? m.stills.filter(Boolean) : [];
      // 没有剧照：整个板块不显示
      if (!stills.length) {
        if (section) section.style.display = 'none';
        return;
      }
      stills.forEach((src, i) => {
        const fig = el('div', 'still-ph');
        const img = el('img');
        img.src = src;
        img.alt = `${m.title || '影片'} 剧照 ${i + 1}`;
        img.loading = 'lazy';
        fig.appendChild(img);
        row.appendChild(fig);
      });
    }

    function showFatal(title, message) {
      if (cancelled) return;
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

      // 大海报：接口返回后修正地址（本地缓存原图优先，回退 w1280）与文案
      const hd = m.posterHd || m.backdrop;
      if (hd && blur) {
        blur.style.backgroundImage = `url("${hd}")`;
        blur.classList.remove('ph');
      } else if (blur) {
        blur.classList.add('ph');
      }
      if (imgEl) {
        imgEl.alt = `${m.title || '影片'} 大海报`;
        if (hd) {
          if (imgEl.getAttribute('src') !== hd) imgEl.src = hd;
          imgEl.hidden = false;
          imgEl.style.display = '';
          imgEl.onerror = () => {
            imgEl.style.display = 'none';
            if (blur) blur.classList.add('ph');
          };
        } else {
          imgEl.hidden = true;
        }
      }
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
      renderCrew(m);
      renderStills(m);
    }

    const ready = boot().catch((err) => {
      console.error('[kankan] detail boot failed', err);
      showFatal('页面初始化失败', '请刷新重试');
    });

    return {
      ready,
      cleanup() { cancelled = true; },
    };
  }

  window.KKViews = Object.assign(window.KKViews || {}, {
    detail: { mount },
  });
})();
