/* ============================================================
   nav-mobile.js — 窄屏第二行导航：把当前板块滚到中间
   ------------------------------------------------------------
   为什么需要：9 个板块在 390px 里放不下，第二行是横向滚动的。
   进「建筑装修」「合集」这种靠后的页面时，如果滚动位置停在最左边，
   用户看到的是「首页 服设 OC…」，压根不知道自己当前在哪。
   这里在加载后把 a.on 居中，只在 ≤860px 生效，桌面端不执行。

   注意用 getBoundingClientRect 算偏移，不要用 offsetLeft ——
   offsetLeft 是相对 offsetParent（这里通常是 .topbar），
   会把导航自身在顶栏里的左边距算进去，滚动位置会整体偏掉。
   ============================================================ */
(function () {
  var MQ = 860;

  function center() {
    if (window.innerWidth > MQ) return;
    var nav = document.querySelector('.topbar-in > .nav') || document.querySelector('.nav');
    if (!nav || nav.scrollWidth <= nav.clientWidth + 2) return;

    var on = nav.querySelector('a.on') || nav.querySelector('a[aria-current="page"]');
    if (!on) return;

    var n = nav.getBoundingClientRect();
    var r = on.getBoundingClientRect();
    var delta = (r.left - n.left) - (n.width - r.width) / 2;
    if (!delta) return;

    var to = Math.max(0, Math.min(nav.scrollWidth - nav.clientWidth, nav.scrollLeft + delta));
    if (Math.abs(to - nav.scrollLeft) < 2) return;
    nav.scrollLeft = to;   /* 首屏不做平滑滚动：用户还没看清就已经滑过去了 */
  }

  function boot() {
    center();
    /* 板块状态可能是接口回来后才画的（资源库、详情页的 a.on 会变），补两次 */
    setTimeout(center, 400);
    setTimeout(center, 1200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
  window.addEventListener('load', center);

  /* 转屏 / 拉窗口到桌面宽度时重算一次；转回窄屏也要重新居中 */
  var t;
  window.addEventListener('resize', function () {
    clearTimeout(t);
    t = setTimeout(center, 160);
  });
})();
