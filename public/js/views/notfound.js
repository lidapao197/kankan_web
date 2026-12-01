'use strict';

/**
 * 404 视图：未知路由。
 */

(function () {
  const { stateBox } = window.KKRender;
  const { register } = window.KKViewsCommon;

  function mountNotFound(root, ctx) {
    root.innerHTML = `
      <main>
        <section class="container">
          <div id="notFoundBox"></div>
        </section>
      </main>`;
    const box = root.querySelector('#notFoundBox');
    if (box) {
      box.appendChild(stateBox(
        '没找到这个页面',
        '它可能已经搬家，或者地址拼错了。',
        '回首页',
        () => ctx.navigate('/'),
      ));
    }
    return { ready: Promise.resolve(), cleanup() {} };
  }

  register('notfound', { mount: mountNotFound });
})();
