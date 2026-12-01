'use strict';

/**
 * 通用渲染：海报卡、空状态。只做 DOM 构建，不含业务逻辑。
 */

(function () {
  const { el, escapeHtml, icon, scoreText, dateText } = window.KK;

  /* ---------- 海报图按需加载 ----------
   * 1) 未进入视口（含横向滚动行）附近时不发请求，避免一次拉几十张图；
   * 2) 同一时刻最多 6 张在飞，防止带宽被瞬间打满、图片互相拖慢；
   * 3) 图片就绪后淡入，未就绪时显示海报卡自带的深色底，不产生跳动。
   */
  const IMG_CONCURRENCY = 6;
  const IMG_GUARD_MS = 15000; // 兜底：极端情况下不让并发额度泄漏
  const imgQueue = [];
  let imgRunning = 0;

  function pumpImages() {
    while (imgRunning < IMG_CONCURRENCY && imgQueue.length) {
      imgRunning += 1;
      imgQueue.shift()();
    }
  }

  function requestPoster(img, url) {
    let settled = false;
    let guard = 0;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      imgRunning -= 1;
      pumpImages();
    };
    guard = setTimeout(done, IMG_GUARD_MS);
    img.addEventListener('load', () => {
      img.classList.add('is-loaded');
      done();
    }, { once: true });
    img.addEventListener('error', done, { once: true });
    imgQueue.push(() => { img.src = url; });
    pumpImages();
  }

  const posterObserver = ('IntersectionObserver' in window)
    ? new IntersectionObserver((entries, obs) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        obs.unobserve(entry.target);
        const img = entry.target;
        const url = img.getAttribute('data-src');
        if (url) requestPoster(img, url);
      });
    }, { rootMargin: '600px 400px' }) // 纵向提前 600px、横向提前 400px 预取
    : null;

  /**
   * 海报卡：评分放右上角，底部显示片名 + 年份 · 类型
   * @param {object} movie
   */
  function posterCard(movie, index = 0, options = {}) {
    const link = el('a', 'pcard');
    // 卡片依次淡入：最多延迟 350ms，避免长列表等太久
    link.style.animationDelay = `${Math.min(index, 10) * 35}ms`;
    // 电影与剧集在 TMDB 是两套 id 空间，详情链接按类型区分
    const mediaPath = movie.mediaType === 'tv' ? 'tv' : 'movie';
    link.href = `/${mediaPath}/${encodeURIComponent(movie.id)}`;
    link.setAttribute('aria-label', `查看《${movie.title}》详情`);

    const poster = el('div', 'pcard__poster');
    if (movie.poster) {
      const img = el('img');
      img.alt = `${movie.title} 海报`;
      img.loading = 'lazy'; // 无 IntersectionObserver 时的原生兜底
      img.decoding = 'async';
      // 图床加载失败时优雅退化为渐变占位，同时保留右上角角标
      img.addEventListener('error', () => {
        poster.classList.add('pcard__poster--empty');
        img.remove();
        poster.insertBefore(el('span', '', movie.title || '暂无海报'), poster.firstChild);
      }, { once: true });
      poster.appendChild(img);
      if (posterObserver) {
        // 真正的 src 推迟到进入视口附近再赋值，由 observer 统一调度
        img.setAttribute('data-src', movie.poster);
        posterObserver.observe(img);
      } else {
        img.src = movie.poster;
      }
    } else {
      poster.classList.add('pcard__poster--empty');
      poster.textContent = '暂无海报';
    }

    const score = Number(movie.score) || 0;
    if (options.badge) {
      poster.appendChild(el('span', 'pcard__tag', options.badge));
    } else if (score > 0) {
      const badge = el('span', 'pcard__score');
      badge.innerHTML = `${icon('i-star')}<span>${escapeHtml(scoreText(score))}</span>`;
      poster.appendChild(badge);
    }

    link.appendChild(poster);

    const meta = el('div', 'pcard__meta');
    meta.appendChild(el('h3', 'pcard__title', movie.title || '未命名'));
    // 上映日期 · 类型（动画/剧集/电影）
    // options.dateLabel 可覆盖日期文案（如「未上映」）；options.hideType 只留日期，不拼类型
    let typeLabel = '';
    if (!options.hideType) {
      typeLabel = (movie.genreIds || []).includes(16) ? '动画'
        : movie.mediaType === 'tv' ? '剧集' : '电影';
    }
    const dateLabel = options.dateLabel !== undefined ? options.dateLabel : dateText(movie);
    const bits = [dateLabel, typeLabel].filter(Boolean).join(' · ');
    if (bits) meta.appendChild(el('p', 'pcard__date', bits));
    link.appendChild(meta);

    return link;
  }

  /** 空状态块 */
  function stateBox(title, message, actionText, onAction) {
    const box = el('div', 'statebox');
    box.appendChild(el('h3', '', title));
    if (message) box.appendChild(el('p', '', message));
    if (actionText && typeof onAction === 'function') {
      const btn = el('button', 'btn', actionText);
      btn.type = 'button';
      btn.addEventListener('click', onAction);
      box.appendChild(btn);
    }
    return box;
  }

  /** 骨架屏：海报卡 */
  function skeletonPosterCards(count) {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i += 1) {
      const card = el('div', 'pcard pcard--skeleton');
      card.appendChild(el('div', 'pcard__poster'));
      const meta = el('div', 'pcard__meta');
      meta.appendChild(el('div', 'pcard__title'));
      meta.appendChild(el('div', 'pcard__date'));
      card.appendChild(meta);
      frag.appendChild(card);
    }
    return frag;
  }

  window.KKRender = {
    posterCard,
    stateBox,
    skeletonPosterCards,
  };
})();
