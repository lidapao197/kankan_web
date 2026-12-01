'use strict';

/**
 * 全球影剧视图：最新上映 / 即将上映 / 动画。
 */

(function () {
  const { fetchJSON, clear } = window.KK;
  const { posterCard, skeletonPosterCards } = window.KKRender;
  const { initReveal, register } = window.KKViewsCommon;

  const WALL_FILTERS = [
    { key: 'latest', label: '最新上映' },
    { key: 'upcoming', label: '即将上映' },
    { key: 'anime', label: '动画' },
  ];
  const wallCache = { latest: null, upcoming: null, anime: null };
  const wallPending = {};
  let wallKey = 'latest';

  function wallUrl(key) {
    if (key === 'upcoming') return '/api/upcoming?limit=20';
    if (key === 'anime') return '/api/anime?limit=20';
    return '/api/latest?limit=20';
  }

  function ensureWall(key) {
    if (wallCache[key]) return Promise.resolve(wallCache[key]);
    if (!wallPending[key]) {
      wallPending[key] = fetchJSON(wallUrl(key))
        .then((r) => (r.ok && Array.isArray(r.data.list) ? r.data.list : []))
        .catch(() => [])
        .then((list) => {
          wallCache[key] = list;
          delete wallPending[key];
          return list;
        });
    }
    return wallPending[key];
  }

  function mountWall(root) {
    root.innerHTML = `
      <main>
        <section class="container">
          <div class="filter-bar reveal" id="filterBar">
            ${WALL_FILTERS.map((f) => `<button class="filter${f.key === wallKey ? ' active' : ''}" type="button" data-filter="${f.key}">${f.label}</button>`).join('')}
          </div>
          <div class="poster-grid" id="wallGrid"></div>
          <p class="grid-empty" id="gridEmpty" hidden>这个分类暂时没有海报。</p>
        </section>
      </main>`;

    const grid = root.querySelector('#wallGrid');
    const empty = root.querySelector('#gridEmpty');
    const bar = root.querySelector('#filterBar');
    const revealCleanup = initReveal(root);
    let cancelled = false;
    let seq = 0;

    function paint(list) {
      if (!grid) return;
      clear(grid);
      if (empty) empty.hidden = list.length > 0;
      list.forEach((m, i) => grid.appendChild(posterCard(m, i)));
    }

    function renderWall(key) {
      wallKey = key;
      const my = ++seq;
      if (wallCache[key]) {
        paint(wallCache[key]);
        return Promise.resolve();
      }
      if (empty) empty.hidden = true;
      if (grid) clear(grid).appendChild(skeletonPosterCards(10));
      return ensureWall(key).then((list) => {
        if (cancelled || my !== seq) return;
        paint(list);
      });
    }

    const ready = renderWall(wallKey);

    if (bar) {
      bar.addEventListener('click', (event) => {
        const btn = event.target.closest('.filter');
        if (!btn) return;
        bar.querySelectorAll('.filter').forEach((b) => b.classList.toggle('active', b === btn));
        renderWall(btn.getAttribute('data-filter'));
      });
    }

    return {
      ready,
      cleanup() {
        cancelled = true;
        revealCleanup();
      },
    };
  }

  register('wall', { mount: mountWall });
})();
