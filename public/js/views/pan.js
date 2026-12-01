'use strict';

/**
 * 网盘搜索视图：盘搜 / 觅搜。
 */

(function () {
  const { fetchJSON, el, clear } = window.KK;
  const { stateBox } = window.KKRender;
  const { initReveal, register } = window.KKViewsCommon;

  function mountPan(root) {
    root.innerHTML = `
      <main>
        <section class="container">
          <div class="pan-search-row reveal" id="panSearchRow">
            <form class="library-bar pan-bar" id="panForm" role="search">
              <input id="panInput" type="search" name="q" placeholder="输入片名或剧名，回车或点右侧按钮搜索" aria-label="搜索网盘资源" autocomplete="off">
            </form>
            <div class="pan-engines" id="panEngines" role="group" aria-label="选择搜索引擎并开始搜索">
              <button class="pan-engine active" type="button" data-engine="pan" aria-pressed="true">盘搜</button>
              <button class="pan-engine" type="button" data-engine="mipan" aria-pressed="false">觅搜</button>
            </div>
          </div>

          <p class="pan-hint" id="panHint">盘搜结果最全，但较慢（约 10~30 秒）；输入片名或「片名 + 年份 + 画质」命中率更高。</p>

          <div class="pan-tabs" id="panTabs" aria-label="按网盘筛选"></div>
          <div class="pan-list" id="panList">
            <div class="pan-welcome" id="panWelcome">
              <h4 class="pan-welcome__title">欢迎来到网盘搜索</h4>
              <p class="pan-welcome__desc">输入片名或剧名，选择「盘搜」或「觅搜」，即可找到可用的网盘资源。</p>
            </div>
          </div>
          <p class="pan-note" id="panNote" hidden>结果由第三方公开接口返回，链接有效性与提取码以来源站点为准；本站不存储、不播放任何文件。</p>
        </section>
      </main>`;

    const revealCleanup = initReveal(root);
    const form = root.querySelector('#panForm');
    const input = root.querySelector('#panInput');
    const list = root.querySelector('#panList');
    const tabs = root.querySelector('#panTabs');
    const engines = root.querySelector('#panEngines');
    const hint = root.querySelector('#panHint');
    const note = root.querySelector('#panNote');
    if (!form || !input || !list) return { ready: Promise.resolve(), cleanup: revealCleanup };

    let seq = 0;
    let engine = 'pan';
    let all = [];
    let groups = [];
    let activeType = '';

    function engineHint() {
      return engine === 'pan'
        ? '盘搜结果最全，但较慢（约 10~30 秒）；输入片名或「片名 + 年份 + 画质」命中率更高。'
        : '觅搜响应快（约 1 秒），结果偏少；输入片名或「片名 + 年份 + 画质」命中率更高。';
    }

    function setHint(text) {
      if (!hint) return;
      hint.textContent = text;
      hint.hidden = false;
    }

    function setNote(text) {
      if (!note) return;
      if (!text) { note.hidden = true; return; }
      note.textContent = text;
      note.hidden = false;
    }

    function groupBy(items) {
      const map = new Map();
      items.forEach((x) => {
        const type = String(x.type || 'other');
        if (!map.has(type)) map.set(type, { type, label: String(x.label || type), items: [] });
        map.get(type).items.push(x);
      });
      return Array.from(map.values());
    }

    function copyPassword(text) {
      const done = () => setHint(`提取码 ${text} 已复制，去源站粘贴即可。`);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done)
          .catch(() => setHint(`提取码：${text}（请手动复制）`));
      } else {
        setHint(`提取码：${text}（请手动复制）`);
      }
    }

    function rowOf(item) {
      const row = el('div', 'pan-item');

      const main = el('div', 'pan-item__main');
      const title = el('a', 'pan-item__title', item.title || '未命名资源');
      title.href = item.url;
      title.target = '_blank';
      title.rel = 'noopener noreferrer';
      main.appendChild(title);

      const meta = el('span', 'pan-item__meta');
      meta.appendChild(el('span', 'pan-item__tag', item.label));
      (item.tags || []).forEach((t) => meta.appendChild(el('span', 'pan-item__q', t)));
      if (item.date) meta.appendChild(el('span', 'pan-item__date', item.date));
      main.appendChild(meta);
      row.appendChild(main);

      const side = el('div', 'pan-item__side');
      if (item.password) {
        const code = el('button', 'pan-item__code', `提取码 ${item.password}`);
        code.type = 'button';
        code.title = '点击复制提取码';
        code.addEventListener('click', () => copyPassword(item.password));
        side.appendChild(code);
      }
      const open = el('a', 'pan-item__open', '打开');
      open.href = item.url;
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      side.appendChild(open);
      row.appendChild(side);

      return row;
    }

    function paintTabs() {
      if (!tabs) return;
      clear(tabs);
      const mk = (label, type) => {
        const b = el('button', 'pan-tab', label);
        b.type = 'button';
        b.setAttribute('data-pan-type', type);
        b.classList.toggle('active', activeType === type);
        return b;
      };
      tabs.appendChild(mk(`全部 ${all.length}`, ''));
      groups.forEach((g) => tabs.appendChild(mk(`${g.label} ${g.items.length}`, g.type)));
    }

    function paintItems() {
      clear(list);
      const items = activeType
        ? (groups.find((g) => g.type === activeType) || { items: [] }).items
        : all;
      items.forEach((item) => list.appendChild(rowOf(item)));
    }

    function paint(items) {
      all = items;
      groups = groupBy(all);
      activeType = '';
      paintTabs();
      paintItems();
    }

    async function run(keyword) {
      const current = ++seq;
      const slow = engine === 'pan';
      clear(list);
      if (tabs) clear(tabs);
      setNote('');
      setHint(slow
        ? `正在用盘搜搜索「${keyword}」…盘搜较慢，约 10~30 秒，请稍候。`
        : `正在用觅搜搜索「${keyword}」…`);
      for (let i = 0; i < 3; i += 1) list.appendChild(el('div', 'pan-item pan-item--skeleton'));

      const res = await fetchJSON(`/api/pan/search?q=${encodeURIComponent(keyword)}&engine=${engine}`).catch(() => null);
      if (current !== seq) return;

      clear(list);

      if (!res || !res.ok) {
        setHint('');
        list.appendChild(stateBox(
          '搜索失败',
          (res && res.msg) || '网盘搜索接口暂时不可用，请稍后重试。',
          '重试',
          () => run(keyword),
        ));
        return;
      }

      const items = (res.data && res.data.list) || [];
      if (!items.length) {
        setHint('');
        list.appendChild(stateBox(
          '没有搜到资源',
          `「${keyword}」没有命中网盘资源。换个更短的关键词，或切到另一个引擎再试。`,
          '换个关键词',
          () => { input.value = ''; input.focus(); setHint(engineHint()); },
        ));
        return;
      }

      paint(items);
      setHint(`「${keyword}」共 ${items.length} 条结果，来自 ${groups.length} 个网盘。点提取码可复制，「打开」跳转源站。`);
      setNote('结果由第三方公开接口返回，链接有效性与提取码以来源站点为准；本站不存储、不播放任何文件。');
    }

    if (engines) {
      engines.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-engine]');
        if (!btn) return;

        engine = btn.getAttribute('data-engine') === 'mipan' ? 'mipan' : 'pan';
        engines.querySelectorAll('.pan-engine').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', String(on));
        });

        const keyword = input.value.trim();
        if (!keyword) {
          setHint('请先输入片名或剧名，再点「盘搜」或「觅搜」。');
          input.focus();
          return;
        }
        run(keyword);
      });
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const keyword = input.value.trim();
      if (!keyword) {
        clear(list);
        if (tabs) clear(tabs);
        setNote('');
        setHint('请先输入片名或剧名。');
        input.focus();
        return;
      }
      run(keyword);
    });

    if (tabs) {
      tabs.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-pan-type]');
        if (!btn) return;
        activeType = btn.getAttribute('data-pan-type') || '';
        paintTabs();
        paintItems();
      });
    }

    return {
      ready: Promise.resolve(),
      cleanup() {
        seq += 1; // 让在飞请求的结果失效
        revealCleanup();
      },
    };
  }

  register('pan', { mount: mountPan });
})();
