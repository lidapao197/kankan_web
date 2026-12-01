'use strict';

/**
 * 视图公共工具：详情链接、渐入动画、视图注册。
 * 所有视图模块依赖本文件先加载。
 */

(function () {
  function detailHref(item) {
    const type = item && item.mediaType === 'tv' ? 'tv' : 'movie';
    return `/${type}/${encodeURIComponent((item && item.id) || 0)}`;
  }

  /** 渐入动画：切页后重新观察当前视图里的 .reveal */
  function initReveal(root) {
    const nodes = Array.prototype.slice.call(root.querySelectorAll('.reveal'));
    if (!nodes.length) return () => {};
    if (!('IntersectionObserver' in window)) {
      nodes.forEach((node) => node.classList.add('in'));
      return () => {};
    }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('in');
        io.unobserve(entry.target);
      });
    }, { threshold: 0.12 });
    nodes.forEach((node) => io.observe(node));
    return () => io.disconnect();
  }

  /** 注册视图，供 app.js 路由调用 */
  function register(name, view) {
    window.KKViews = window.KKViews || {};
    window.KKViews[name] = view;
  }

  window.KKViewsCommon = { detailHref, initReveal, register };
})();
