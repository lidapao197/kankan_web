'use strict';

/**
 * 华语片库视图：按平台查看最新首播剧集。
 */

(function () {
  const { fetchJSON, el, clear } = window.KK;
  const { posterCard, skeletonPosterCards } = window.KKRender;
  const { initReveal, register } = window.KKViewsCommon;

  const PLATFORM_IDS = { tencent: '2007', iqiyi: '1330', youku: '1419', mango: '1631' };
  const PLATFORMS = [
    { key: 'tencent', label: '腾讯视频' },
    { key: 'iqiyi', label: '爱奇艺' },
    { key: 'youku', label: '优酷' },
    { key: 'mango', label: '芒果TV' },
  ];

  const PLATFORM_MOVIES = {
    tencent: [
      { t: '三体', g: '科幻', s: 8.7, ph: 1 },
      { t: '庆余年', g: '古装', s: 8.0, ph: 3 },
      { t: '鬼吹灯', g: '冒险', s: 8.2, ph: 5 },
      { t: '全职高手', g: '动画', s: 8.4, ph: 7 },
      { t: '扫黑风暴', g: '犯罪', s: 7.9, ph: 2 },
      { t: '梦华录', g: '古装', s: 8.1, ph: 6 },
      { t: '沙海', g: '悬疑', s: 7.5, ph: 4 },
      { t: '斗罗大陆', g: '动画', s: 7.8, ph: 8 },
    ],
    iqiyi: [
      { t: '狂飙', g: '犯罪', s: 8.5, ph: 2 },
      { t: '苍兰诀', g: '奇幻', s: 8.1, ph: 4 },
      { t: '莲花楼', g: '古装', s: 8.3, ph: 6 },
      { t: '隐秘的角落', g: '悬疑', s: 8.9, ph: 8 },
      { t: '沉默的真相', g: '犯罪', s: 9.1, ph: 1 },
      { t: '风起洛阳', g: '古装', s: 7.6, ph: 3 },
      { t: '赘婿', g: '喜剧', s: 7.4, ph: 5 },
      { t: '宁安如梦', g: '古装', s: 7.2, ph: 7 },
    ],
    youku: [
      { t: '长安十二时辰', g: '古装', s: 8.8, ph: 3 },
      { t: '白夜追凶', g: '犯罪', s: 9.0, ph: 5 },
      { t: '山河令', g: '古装', s: 8.6, ph: 7 },
      { t: '知否知否', g: '古装', s: 8.4, ph: 1 },
      { t: '星汉灿烂', g: '古装', s: 7.9, ph: 4 },
      { t: '少年歌行', g: '动画', s: 8.2, ph: 6 },
      { t: '他是谁', g: '悬疑', s: 7.7, ph: 8 },
      { t: '重生之门', g: '悬疑', s: 7.3, ph: 2 },
    ],
    mango: [
      { t: '大宋少年志', g: '古装', s: 8.6, ph: 4 },
      { t: '御赐小仵作', g: '古装', s: 8.4, ph: 6 },
      { t: '锦心似玉', g: '古装', s: 7.8, ph: 8 },
      { t: '风犬少年的天空', g: '青春', s: 8.1, ph: 2 },
      { t: '我在他乡挺好的', g: '都市', s: 8.0, ph: 5 },
      { t: '陪你逐风飞翔', g: '青春', s: 7.5, ph: 7 },
      { t: '天涯小娘惹', g: '奇幻', s: 7.3, ph: 1 },
      { t: '双镜', g: '悬疑', s: 7.6, ph: 3 },
    ],
  };

  let platformKey = 'tencent';
  try {
    const saved = sessionStorage.getItem('kk-platform');
    if (saved && PLATFORM_IDS[saved]) platformKey = saved;
  } catch { /* 忽略 */ }

  function placeholderCard(item) {
    const card = el('div', 'pcard');
    const poster = el('div', `pcard__poster pcard__poster--empty ph-${item.ph}`);
    poster.appendChild(el('span', 'pcard__ph-t', item.t.slice(0, 2)));
    poster.appendChild(el('span', 'pcard__score', item.s.toFixed(1)));
    const meta = el('div', 'pcard__meta');
    meta.appendChild(el('h3', 'pcard__title', item.t));
    meta.appendChild(el('p', 'pcard__date', item.g));
    card.appendChild(poster);
    card.appendChild(meta);
    return card;
  }

  function mountHua(root) {
    root.innerHTML = `
      <main>
        <section class="container">
          <div class="platform-bar reveal" id="platformBar">
            ${PLATFORMS.map((p) => `<button class="platform-btn${p.key === platformKey ? ' active' : ''}" type="button" data-platform="${p.key}">${p.label}</button>`).join('')}
          </div>
          <div class="poster-grid" id="platformGrid"></div>
          <p class="grid-empty" id="platformEmpty" hidden>这个平台暂时没有内容。</p>
        </section>
      </main>`;

    const bar = root.querySelector('#platformBar');
    const grid = root.querySelector('#platformGrid');
    const tip = root.querySelector('#platformEmpty');
    const revealCleanup = initReveal(root);
    let cancelled = false;
    let seq = 0;

    async function renderPlatform(key) {
      if (!grid) return;
      const my = ++seq;
      grid.setAttribute('aria-busy', 'true');
      clear(grid).appendChild(skeletonPosterCards(8));

      const res = await fetchJSON(`/api/platform/tv?network=${PLATFORM_IDS[key]}&page=1`);
      if (cancelled || my !== seq) return;

      if (res.ok) {
        const list = Array.isArray(res.data && res.data.list) ? res.data.list : [];
        clear(grid);
        list.forEach((m, i) => grid.appendChild(posterCard(m, i)));
        grid.removeAttribute('aria-busy');
        if (tip) {
          tip.textContent = '这个平台暂时没有内容，换个平台看看。';
          tip.hidden = list.length > 0;
        }
        return;
      }

      // 接口失败：占位演示兜底，并明确标注，避免和真实结果混淆
      clear(grid);
      (PLATFORM_MOVIES[key] || []).forEach((item) => grid.appendChild(placeholderCard(item)));
      grid.removeAttribute('aria-busy');
      if (tip) {
        tip.textContent = '实时数据获取失败，下面显示的是占位演示数据（检查网络后刷新自动恢复）。';
        tip.hidden = false;
      }
    }

    const ready = renderPlatform(platformKey);

    if (bar) {
      bar.addEventListener('click', (event) => {
        const btn = event.target.closest('.platform-btn');
        if (!btn) return;
        bar.querySelectorAll('.platform-btn').forEach((b) => b.classList.toggle('active', b === btn));
        platformKey = btn.getAttribute('data-platform');
        try { sessionStorage.setItem('kk-platform', platformKey); } catch { /* 忽略 */ }
        renderPlatform(platformKey);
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

  register('hua', { mount: mountHua });
})();
