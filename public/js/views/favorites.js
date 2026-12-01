'use strict';

/**
 * 收藏视图：按电影 / 电视 / 动画分区，每区一行横向海报，标题右侧带前后翻页按钮。
 */

(function () {
  const { fetchJSON, el, clear, readFavorites, FAV_KEY, isUnreleased } = window.KK;
  const { posterCard, stateBox } = window.KKRender;
  const { register } = window.KKViewsCommon;

  const FAV_CATEGORIES = [
    { key: 'movie', label: '电影' },
    { key: 'tv', label: '电视' },
    { key: 'anime', label: '动画' },
  ];
  const favEnrichTried = new Set(); // 旧收藏补集数时，失败不重复请求

  /** 收藏卡右上角：电影显示 HD / 未上映；剧集显示 未上映 / 已更新 X 集 / 已完结 X 集 */
  function favoriteBadge(item) {
    if (item.mediaType !== 'tv') {
      const raw = String((item && item.releaseDate) || '').trim();
      // 只有年份或没有日期时无法判断是否上映，沿用年份兜底
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return window.KK.yearOf(item) || '电影';
      return isUnreleased(item) ? '未上映' : 'HD';
    }

    // 剧集：未上映优先于集数信息
    if (isUnreleased(item)) return '未上映';

    const episodes = Number(item.episodes) || 0;
    if (!episodes) return '剧集';
    const status = String(item.status || '');
    const ended = status === 'Ended'
      || status === 'Canceled'
      || (status === '' && item.inProduction === false);
    return ended ? `已完结 ${episodes} 集` : `已更新 ${episodes} 集`;
  }

  /** 按上映时间升序：日期越大越靠后，无日期的排最后 */
  function sortByRelease(list) {
    return list.slice().sort((a, b) => {
      const da = String(a.releaseDate || '');
      const db = String(b.releaseDate || '');
      if (!da && !db) return 0;
      if (!da) return 1;
      if (!db) return -1;
      return da.localeCompare(db);
    });
  }

  function mountFavorites(root, ctx) {
    root.innerHTML = `
      <main>
        <div class="container" id="favBody"></div>
      </main>`;

    const body = root.querySelector('#favBody');
    let cancelled = false;

    function categoryOf(item) {
      const genreIds = Array.isArray(item.genreIds) ? item.genreIds : [];
      if (genreIds.includes(16)) return 'anime';
      return item.mediaType === 'tv' ? 'tv' : 'movie';
    }

    function groupFavorites(list) {
      const groups = { movie: [], tv: [], anime: [] };
      list.forEach((item) => groups[categoryOf(item)].push(item));
      return groups;
    }

    /** 一个分类：标题 + 前后按钮 + 一行海报 */
    function sectionOf(cat, items) {
      const gridId = `favGrid-${cat.key}`;
      const section = el('section', 'fav-row');

      const head = el('div', 'section-head');
      const title = el('h3', 'section-title', cat.label);
      title.appendChild(el('span', 'fav-count', String(items.length)));
      head.appendChild(title);

      const nav = el('div', 'row-nav');
      [-1, 1].forEach((dir) => {
        const btn = el('button', 'row-btn', dir < 0 ? '←' : '→');
        btn.type = 'button';
        btn.setAttribute('data-target', gridId);
        btn.setAttribute('data-dir', String(dir));
        btn.setAttribute('aria-label', dir < 0 ? '往回看' : '往后看');
        nav.appendChild(btn);
      });
      head.appendChild(nav);
      section.appendChild(head);

      const grid = el('div', 'poster-row');
      grid.id = gridId;
      items.forEach((item, i) => grid.appendChild(posterCard(item, i, {
        badge: favoriteBadge(item),
        // 卡片下方只留剧名与上映日期；上映状态统一由右上角角标表达
        hideType: true,
      })));
      section.appendChild(grid);

      return section;
    }

    function paint() {
      if (cancelled || !body) return;
      const list = readFavorites();
      clear(body);

      if (!list.length) {
        body.appendChild(stateBox(
          '还没有收藏',
          '打开任意影片详情页，点击「收藏」按钮，收藏的影片就会出现在这里。',
          '看看热门',
          () => ctx.navigate('/'),
        ));
        return;
      }

      const groups = groupFavorites(list);
      FAV_CATEGORIES
        .filter((cat) => groups[cat.key].length > 0)
        .forEach((cat) => body.appendChild(sectionOf(cat, sortByRelease(groups[cat.key]))));
    }

    /* 前后按钮：一次翻一屏可见的海报（与首页同算法） */
    const onRowClick = (event) => {
      const btn = event.target.closest('.row-btn');
      if (!btn) return;
      const grid = root.querySelector(`#${btn.getAttribute('data-target')}`);
      if (!grid) return;
      const dir = Number(btn.getAttribute('data-dir')) || 1;
      const card = grid.querySelector('.pcard');
      const gap = parseFloat(getComputedStyle(grid).columnGap) || 18;
      const cardWidth = card ? card.getBoundingClientRect().width : 168;
      const visible = Math.max(1, Math.round(grid.clientWidth / (cardWidth + gap)));
      grid.scrollBy({ left: dir * (cardWidth + gap) * visible, behavior: 'smooth' });
    };
    root.addEventListener('click', onRowClick);

    /* 旧收藏没有集数：进入收藏页时补拉一次详情，拿到集数和连载状态后重绘 */
    function enrichEpisodes() {
      const targets = readFavorites().filter((item) => item.mediaType === 'tv'
        && !Number(item.episodes) && !favEnrichTried.has(item.id));
      if (!targets.length) return;
      targets.forEach((item) => favEnrichTried.add(item.id));

      const queue = targets.slice();
      let updated = 0;
      async function worker() {
        while (queue.length && !cancelled) {
          const item = queue.shift();
          const res = await fetchJSON(`/api/detail/tv/${item.id}`);
          if (cancelled) return;
          const data = res.ok ? (res.data || {}) : {};
          if (!data.id) continue;
          const changed = window.KK.updateFavoriteMeta('tv', item.id, {
            episodes: Number(data.episodes) || 0,
            seasons: Number(data.seasons) || 0,
            status: String(data.status || ''),
            inProduction: !!data.inProduction,
          });
          if (changed) updated += 1;
        }
      }

      Promise
        .all(Array.from({ length: Math.min(4, queue.length) }, () => worker()))
        .then(() => {
          if (!cancelled && updated > 0) paint();
        });
    }

    paint();
    enrichEpisodes();

    const onStorage = (event) => { if (event.key === FAV_KEY) paint(); };
    const onVisibility = () => { if (!document.hidden) paint(); };
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisibility);

    return {
      ready: Promise.resolve(),
      cleanup() {
        cancelled = true;
        window.removeEventListener('storage', onStorage);
        document.removeEventListener('visibilitychange', onVisibility);
        root.removeEventListener('click', onRowClick);
      },
    };
  }

  register('favorites', { mount: mountFavorites });
})();
