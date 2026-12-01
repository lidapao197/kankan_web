'use strict';

/**
 * 首页视图：海报轮播 + 今日热门。
 */

(function () {
  const { fetchJSON, el, clear } = window.KK;
  const { posterCard, stateBox, skeletonPosterCards } = window.KKRender;
  const { detailHref, initReveal, register } = window.KKViewsCommon;

  const homeCache = { hot: null };

  /* ---------- 从海报取色：生成与当前海报同色系的背景渐变光 ---------- */

  let glowCtx = null;

  function rgbToHsl(rgb) {
    const [r, g, b] = rgb.map((v) => v / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h / 6, s, l];
  }

  function hslToRgb(hsl) {
    const [h, s, l] = hsl;
    if (s === 0) {
      const v = Math.round(l * 255);
      return [v, v, v];
    }
    const hue = (p, q, t) => {
      let x = t;
      if (x < 0) x += 1;
      if (x > 1) x -= 1;
      if (x < 1 / 6) return p + (q - p) * 6 * x;
      if (x < 1 / 2) return q;
      if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return [hue(p, q, h + 1 / 3), hue(p, q, h), hue(p, q, h - 1 / 3)]
      .map((v) => Math.round(v * 255));
  }

  function averageColor(data, size, fromRow, toRow) {
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let y = fromRow; y < toRow; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const i = (y * size + x) * 4;
        if (data[i + 3] < 128) continue;
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        n += 1;
      }
    }
    return n ? [r / n, g / n, b / n] : null;
  }

  /** 取平均色 → 保留色相、提高饱和度与亮度，避免光晕发灰 */
  function glowColor(rgb, lightness) {
    if (!rgb) return null;
    const [h, s] = rgbToHsl(rgb);
    if (s < 0.12) return null; // 黑白海报不硬造颜色
    return hslToRgb([h, Math.min(0.9, Math.max(0.45, s)), lightness]);
  }

  function sampleGlow(img) {
    if (!img || !img.complete || !img.naturalWidth) return null;
    try {
      const size = 24;
      if (!glowCtx) {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        glowCtx = canvas.getContext('2d', { willReadFrequently: true });
      }
      glowCtx.clearRect(0, 0, size, size);
      glowCtx.drawImage(img, 0, 0, size, size);
      const { data } = glowCtx.getImageData(0, 0, size, size);
      const top = glowColor(averageColor(data, size, 0, Math.floor(size / 3)), 0.66);
      const bottom = glowColor(averageColor(data, size, Math.floor(size * 2 / 3), size), 0.5);
      if (!top && !bottom) return null;
      return [top || bottom, bottom || top];
    } catch {
      return null;
    }
  }

  function applyHeroGlow(carousel, img) {
    const colors = sampleGlow(img);
    if (!colors) return;
    carousel.style.setProperty('--hero-glow-a', `rgba(${colors[0].join(', ')}, 0.42)`);
    carousel.style.setProperty('--hero-glow-b', `rgba(${colors[1].join(', ')}, 0.3)`);
  }

  function buildHero(root, list) {
    const carousel = root.querySelector('#heroCarousel');
    const heroText = root.querySelector('#heroText');
    if (!carousel || !list.length) return () => {};

    clear(carousel);
    let cur = 0;
    let timer = null;
    const ROTATE_MS = 4500;

    list.forEach((m) => {
      const a = el('a', 'hposter');
      a.href = detailHref(m);
      a.setAttribute('aria-label', `查看《${m.title}》详情`);
      if (m.poster) {
        const img = el('img', 'hposter__img');
        img.src = m.poster;
        img.alt = `${m.title} 海报`;
        img.loading = 'lazy';
        img.decoding = 'async';
        img.addEventListener('error', () => {
          if (!a.contains(img)) return;
          a.replaceChild(el('span', 'hposter__fallback', (m.title || '').slice(0, 2)), img);
        }, { once: true });
        a.appendChild(img);
      } else {
        a.appendChild(el('span', 'hposter__fallback', (m.title || '').slice(0, 2)));
      }
      carousel.appendChild(a);
    });
    const posters = Array.prototype.slice.call(carousel.children);

    function layout() {
      const total = posters.length;
      posters.forEach((poster, i) => {
        const rel = (i - cur + total) % total;
        poster.classList.remove('pos-0', 'pos-r', 'pos-l', 'pos-hide');
        poster.classList.add(rel === 0 ? 'pos-0' : rel === 1 ? 'pos-r' : rel === total - 1 ? 'pos-l' : 'pos-hide');
      });
    }

    function renderText() {
      const m = list[cur];
      if (!heroText) return;
      heroText.classList.remove('fx-run');
      void heroText.offsetWidth; // 强制 reflow 以重启动画
      const title = root.querySelector('#heroTitle');
      const meta = root.querySelector('#heroMeta');
      const intro = root.querySelector('#heroIntro');
      const link = root.querySelector('#heroDetail');
      if (title) title.textContent = m.title || '未命名';
      if (meta) {
        meta.textContent = [
          m.year,
          window.KK.genreText(m),
          m.score > 0 ? `评分 ${window.KK.scoreText(m.score)}` : '',
        ].filter(Boolean).join(' · ');
      }
      if (intro) intro.textContent = m.overview || '暂无简介';
      if (link) link.href = detailHref(m);

      // 背景渐变光跟随当前海报取色
      const currentPoster = posters[cur];
      const posterImg = currentPoster ? currentPoster.querySelector('.hposter__img') : null;
      if (posterImg) {
        if (posterImg.complete) applyHeroGlow(carousel, posterImg);
        else posterImg.addEventListener('load', () => applyHeroGlow(carousel, posterImg), { once: true });
      }

      heroText.classList.add('fx-run');
    }

    function go(n) {
      cur = (n + list.length) % list.length;
      layout();
      renderText();
    }
    function stop() { if (timer) clearInterval(timer); timer = null; }
    function start() {
      stop();
      timer = setInterval(() => go(cur + 1), ROTATE_MS);
    }

    layout();
    renderText();
    start();

    const onEnter = () => stop();
    const onLeave = () => start();
    const onVisibility = () => { if (document.hidden) stop(); else start(); };
    carousel.addEventListener('mouseenter', onEnter);
    carousel.addEventListener('mouseleave', onLeave);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      stop();
      carousel.removeEventListener('mouseenter', onEnter);
      carousel.removeEventListener('mouseleave', onLeave);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }

  function mountHome(root) {
    root.innerHTML = `
      <header class="home-area" id="home">
        <div class="container hero-grid">
          <div class="hero-text fx-run" id="heroText">
            <span class="hero-tag fx fx-1">今日推荐</span>
            <h1 class="fx fx-2" id="heroTitle">加载中…</h1>
            <p class="desc fx fx-3" id="heroMeta"></p>
            <p class="desc fx fx-3" id="heroIntro"></p>
            <div class="hero-actions fx fx-4">
              <a href="/" class="bttn-default" id="heroDetail">查看详情</a>
            </div>
          </div>
          <div class="hero-carousel" id="heroCarousel" aria-label="推荐海报轮播"></div>
        </div>
      </header>

      <section class="section-padding" id="hot">
        <div class="container">
          <div class="section-head reveal">
            <h3 class="section-title">今日热门</h3>
            <div class="row-nav">
              <button class="row-btn" type="button" data-target="hotGrid" data-dir="-1" aria-label="往回看">←</button>
              <button class="row-btn" type="button" data-target="hotGrid" data-dir="1" aria-label="往后看">→</button>
            </div>
          </div>
          <div class="poster-row" id="hotGrid"></div>
        </div>
      </section>`;

    const hotGrid = root.querySelector('#hotGrid');
    let cancelled = false;
    let heroCleanup = () => {};
    const revealCleanup = initReveal(root);

    const onRowClick = (event) => {
      const btn = event.target.closest('.row-btn');
      if (!btn) return;
      const grid = root.querySelector(`#${btn.getAttribute('data-target')}`);
      if (!grid) return;
      const dir = Number(btn.getAttribute('data-dir')) || 1;

      // 一次翻一屏可见的海报：桌面 6 张，窄屏按实际可见数量计算
      const card = grid.querySelector('.pcard');
      const gap = parseFloat(getComputedStyle(grid).columnGap) || 18;
      const cardWidth = card ? card.getBoundingClientRect().width : 168;
      const visible = Math.max(1, Math.round(grid.clientWidth / (cardWidth + gap)));
      grid.scrollBy({ left: dir * (cardWidth + gap) * visible, behavior: 'smooth' });
    };
    root.addEventListener('click', onRowClick);

    function paintHot(list) {
      if (!hotGrid) return;
      if (!list.length) {
        clear(hotGrid).appendChild(stateBox(
          '数据没加载出来',
          '请确认服务已启动，再点击重试。',
          '重新加载',
          () => location.reload(),
        ));
        return;
      }
      clear(hotGrid);
      list.forEach((m, i) => hotGrid.appendChild(posterCard(m, i)));
      heroCleanup();
      heroCleanup = buildHero(root, list.slice(0, 5));
    }

    function loadList(cacheKey, grid, paint) {
      if (homeCache[cacheKey]) {
        paint(homeCache[cacheKey]);
        return Promise.resolve();
      }
      if (grid) clear(grid).appendChild(skeletonPosterCards(6));
      return fetchJSON(`/api/home/${cacheKey}`)
        .then((r) => (r.ok && Array.isArray(r.data) ? r.data : []))
        .catch(() => [])
        .then((list) => {
          homeCache[cacheKey] = list;
          if (!cancelled) paint(list);
        });
    }

    const hotReady = loadList('hot', hotGrid, paintHot);

    return {
      ready: hotReady,
      cleanup() {
        cancelled = true;
        heroCleanup();
        revealCleanup();
        root.removeEventListener('click', onRowClick);
      },
    };
  }

  register('home', { mount: mountHome });
})();
