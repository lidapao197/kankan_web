'use strict';

/**
 * 全球影剧视图：最新上映 / 即将上映，均为 电影 / 剧集 / 动画 三行分类，
 * 分类标题右侧带数量与翻页按钮。
 */

(function () {
  const { fetchJSON, clear } = window.KK;
  const { posterCard, skeletonPosterCards } = window.KKRender;
  const { initReveal, register } = window.KKViewsCommon;

  const WALL_FILTERS = [
    { key: 'latest', label: '最新上映' },
    { key: 'upcoming', label: '即将上映' },
  ];
  const ROW_SECTIONS = [
    { key: 'movie', label: '电影' },
    { key: 'tv', label: '剧集' },
    { key: 'anime', label: '动画' },
  ];
  const ROW_LIMIT = 18;
  const ROWS_URL = { latest: '/api/latest/rows', upcoming: '/api/upcoming/rows' };
  const wallCache = { latest: null, upcoming: null };
  const wallPending = {};
  let wallKey = 'latest';

  function ensureRows(key) {
    if (!wallPending[key]) {
      wallPending[key] = fetchJSON(`${ROWS_URL[key]}?limit=${ROW_LIMIT}`)
        .then((r) => (r.ok && r.data ? r.data : {}))
        .catch(() => ({}))
        .then((rows) => {
          wallCache[key] = rows;
          delete wallPending[key];
          return rows;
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
          <div id="wallRows">
            ${ROW_SECTIONS.map((s) => `
            <section class="wall-section" data-row-section="${s.key}" hidden>
              <div class="section-head">
                <h3 class="section-title">${s.label}<span class="fav-count" data-row-count="${s.key}"></span></h3>
                <div class="row-nav">
                  <button class="row-btn" type="button" data-target="wallRow-${s.key}" data-dir="-1" aria-label="往回看">←</button>
                  <button class="row-btn" type="button" data-target="wallRow-${s.key}" data-dir="1" aria-label="往后看">→</button>
                </div>
              </div>
              <div class="poster-row" id="wallRow-${s.key}"></div>
            </section>`).join('')}
          </div>
          <p class="grid-empty" id="gridEmpty" hidden>这个分类暂时没有海报。</p>
        </section>
      </main>`;

    const rowsWrap = root.querySelector('#wallRows');
    const empty = root.querySelector('#gridEmpty');
    const bar = root.querySelector('#filterBar');
    const revealCleanup = initReveal(root);
    let cancelled = false;
    let seq = 0;

    /* 行按钮：一次翻一屏可见的海报（与首页同算法） */
    const onRowClick = (event) => {
      const btn = event.target.closest('.row-btn');
      if (!btn) return;
      const rowEl = root.querySelector(`#${btn.getAttribute('data-target')}`);
      if (!rowEl) return;
      const dir = Number(btn.getAttribute('data-dir')) || 1;
      const card = rowEl.querySelector('.pcard');
      const gap = parseFloat(getComputedStyle(rowEl).columnGap) || 18;
      const cardWidth = card ? card.getBoundingClientRect().width : 168;
      const visible = Math.max(1, Math.round(rowEl.clientWidth / (cardWidth + gap)));
      rowEl.scrollBy({ left: dir * (cardWidth + gap) * visible, behavior: 'smooth' });
    };
    root.addEventListener('click', onRowClick);

    function paintRows(rows) {
      let hasAny = false;
      ROW_SECTIONS.forEach((s) => {
        const sectionEl = root.querySelector(`[data-row-section="${s.key}"]`);
        const rowEl = root.querySelector(`#wallRow-${s.key}`);
        const list = Array.isArray(rows[s.key]) ? rows[s.key] : [];
        if (list.length) hasAny = true;
        if (sectionEl) sectionEl.hidden = list.length === 0;
        const countEl = sectionEl && sectionEl.querySelector(`[data-row-count="${s.key}"]`);
        if (countEl) countEl.textContent = list.length ? String(list.length) : '';
        if (!rowEl) return;
        clear(rowEl);
        // 行标题已标明分类，卡片下方只留上映日期
        list.forEach((m, i) => rowEl.appendChild(posterCard(m, i, { hideType: true })));
      });
      if (empty) empty.hidden = hasAny;
    }

    function showRowSkeletons() {
      ROW_SECTIONS.forEach((s) => {
        const sectionEl = root.querySelector(`[data-row-section="${s.key}"]`);
        const rowEl = root.querySelector(`#wallRow-${s.key}`);
        if (sectionEl) sectionEl.hidden = false;
        if (rowEl) clear(rowEl).appendChild(skeletonPosterCards(6));
      });
    }

    function renderWall(key) {
      wallKey = key;
      const my = ++seq;
      if (empty) empty.hidden = true;
      if (wallCache[key]) {
        paintRows(wallCache[key]);
        return Promise.resolve();
      }
      showRowSkeletons();
      return ensureRows(key).then((rows) => {
        if (cancelled || my !== seq) return;
        paintRows(rows);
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
        root.removeEventListener('click', onRowClick);
      },
    };
  }

  register('wall', { mount: mountWall });
})();
