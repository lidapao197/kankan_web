'use strict';

/**
 * 片名搜索视图：结果网格 + 分页。
 */

(function () {
  const { fetchJSON, el, clear } = window.KK;
  const { posterCard, stateBox, skeletonPosterCards } = window.KKRender;
  const { register } = window.KKViewsCommon;

  function mountSearch(root, ctx) {
    const q = (ctx.params.get('q') || '').trim();
    const page = Math.max(1, Number(ctx.params.get('page')) || 1);

    root.innerHTML = `
      <main>
        <section class="container">
          <p class="library-head" id="library-head">在顶部搜索框输入片名开始搜索。</p>
          <div id="library-list" class="poster-grid"></div>
          <nav id="library-pager" class="pager" aria-label="分页" hidden></nav>
        </section>
      </main>`;

    const list = root.querySelector('#library-list');
    const head = root.querySelector('#library-head');
    const pager = root.querySelector('#library-pager');
    let cancelled = false;

    function renderIntro() {
      if (head) head.textContent = '在顶部搜索框输入片名开始搜索。';
      if (list) {
        clear(list).appendChild(stateBox('还没输入片名', '在顶部搜索框输入片名，回车即可搜索。'));
      }
      if (pager) pager.hidden = true;
    }

    function renderPager(current, totalPages) {
      if (!pager) return;
      clear(pager);
      const total = Math.min(totalPages, 500);
      if (total <= 1) {
        pager.hidden = true;
        return;
      }
      pager.hidden = false;

      const makeBtn = (label, target, disabled = false) => {
        const btn = el('button', '', label);
        btn.type = 'button';
        btn.disabled = disabled;
        if (!disabled) {
          btn.addEventListener('click', () => {
            const params = new URLSearchParams();
            params.set('q', q);
            if (target > 1) params.set('page', String(target));
            ctx.navigate(`/search?${params.toString()}`, { replace: true });
          });
        }
        return btn;
      };

      pager.appendChild(makeBtn('上一页', current - 1, current <= 1));
      pager.appendChild(el('span', 'mono', `${current} / ${total}`));
      pager.appendChild(makeBtn('下一页', current + 1, current >= total));
    }

    async function load() {
      if (list) clear(list).appendChild(skeletonPosterCards(10));
      if (pager) pager.hidden = true;
      if (head) head.textContent = '正在搜索…';

      const res = await fetchJSON(`/api/search?q=${encodeURIComponent(q)}&page=${page}`);
      if (cancelled) return;

      if (!res.ok) {
        if (list) clear(list).appendChild(stateBox('搜索失败', res.msg || '请稍后重试', '重新搜索', load));
        if (head) head.textContent = '搜索失败';
        return;
      }

      const data = res.data || {};
      const items = Array.isArray(data.list) ? data.list : [];
      if (head) {
        head.textContent = `「${data.query || q}」找到 ${data.totalResults || 0} 条，第 ${data.page || 1} / ${data.totalPages || 1} 页`;
      }

      if (!items.length) {
        if (list) {
          clear(list).appendChild(stateBox(
            '没有匹配的影片',
            `「${q}」没有结果，试试换个写法或只搜主标题。`,
            '清空重搜',
            () => ctx.navigate('/search', { replace: true }),
          ));
        }
        return;
      }

      if (list) {
        clear(list);
        items.forEach((movie, i) => list.appendChild(posterCard(movie, i)));
      }
      renderPager(Number(data.page || 1), Number(data.totalPages || 1));
    }

    if (!q) {
      renderIntro();
      return { ready: Promise.resolve(), cleanup() { cancelled = true; } };
    }

    const ready = load();
    return {
      ready,
      cleanup() { cancelled = true; },
    };
  }

  register('search', { mount: mountSearch });
})();
