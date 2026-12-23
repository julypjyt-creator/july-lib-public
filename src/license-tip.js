/* ============================================================
   license-tip.js — 授权等级说明浮层（图库页 / 搜索页共用）
   ------------------------------------------------------------
   两块能力：
   1) 生成档位的说明内容（档位名 + 三/五个轴 + 条款要点）
   2) 单例浮层：鼠标移到任意 [data-lic] / .qmark 元素上就弹出来

   为什么不把浮层写进各页面自己的 DOM：
   - 图库的筛选面板 .panel-body 是 overflow-y:auto，浮层会被裁掉；
   - 搜索页的分面是窄栏，同样放不下。
   统一挂 body + position:fixed，按锚点算位置，页面里不用再管定位。

   依赖 license.js（window.LibLicense）。改档位定义只改那一个文件。
   ============================================================ */
(function () {
  var QICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">'
    + '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.2 1-1.2 1.9"/>'
    + '<circle cx="12" cy="17.2" r=".9" fill="currentColor" stroke="none"/></svg>';

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  /* 档位说明内容 */
  function tipHtml(code) {
    var L = window.LibLicense;
    var t = L ? L.get(code) : null;
    if (!t) return '';

    var ax = L.axesText(code);
    /* 两类轴语义不同，样式不能共用：
       - 许可轴（商用/二创/训练）：可 = 绿，禁 = 灰 + 删除线
       - 义务轴（署名/相同方式共享）：须 = 橙（有义务要履行），不要求 = 灰但不划掉 */
    var axesHtml = ax ? ax.map(function (x) {
      if (x.must) {
        return '<span class="qt-ax' + (x.ok ? ' req' : '') + '">' + x.k + (x.ok ? '：须' : '：不要求') + '</span>';
      }
      return '<span class="qt-ax ' + (x.ok ? 'yes' : 'no') + '">' + x.k + (x.ok ? '：可' : '：禁') + '</span>';
    }).join('') : '<span class="qt-ax">按合同逐案约定</span>';

    /* 条款第 0 条是「本作品采用…授权」这种标题式句子，对读者没信息量，跳过 */
    var body = (t.terms || []).slice(1).filter(function (p) { return p.trim().length > 6; });
    var termsHtml = body.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('');

    return '<div class="qt-h">' + esc(t.code) + ' · ' + esc(t.name) + '<em>' + esc(t.en || '') + '</em></div>'
      + '<div class="qt-sub">' + esc(t.summary) + '</div>'
      + '<div class="qt-axes">' + axesHtml + '</div>'
      + '<div class="qt-terms">' + termsHtml + '</div>'
      + '<div class="qt-more">完整条款见资源详情页</div>';
  }

  /* 单例浮层 */
  var tipEl = null;
  function el() {
    if (tipEl && document.body.contains(tipEl)) return tipEl;
    tipEl = document.createElement('div');
    tipEl.className = 'qtip';
    tipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(tipEl);
    return tipEl;
  }

  function show(anchor, code) {
    var html = tipHtml(code);
    if (!html) return;
    var e = el();
    e.innerHTML = html;
    e.classList.add('on');

    /* 先量尺寸再定位。
       横向：默认落在锚点右侧（避开图库的筛选面板，不遮挡其它选项）；
       右侧放不下时退回左对齐锚点，再不够就压进视口。
       纵向：优先顶部对齐锚点，太高时按视口夹住。 */
    var a = anchor.getBoundingClientRect();
    var w = e.offsetWidth, h = e.offsetHeight;
    var gap = 12, pad = 8;

    var nextTo = a.right + gap;
    var flipped = false;
    if (nextTo + w > window.innerWidth - pad) {
      nextTo = Math.min(a.right - w + 6, window.innerWidth - w - pad);
      flipped = true;
    }
    nextTo = Math.max(pad, nextTo);

    var top = Math.min(a.top - 6, window.innerHeight - h - pad);
    top = Math.max(pad, top);

    e.classList.toggle('flip', flipped);
    e.style.left = Math.round(nextTo) + 'px';
    e.style.top = Math.round(top) + 'px';

    /* 箭头对准锚点中线 */
    var ay = a.top + a.height / 2 - top;
    e.style.setProperty('--arrow-y', Math.round(Math.max(14, Math.min(ay, h - 14))) + 'px');
  }

  function hide() {
    if (tipEl) tipEl.classList.remove('on');
  }

  function anchorOf(node) {
    if (!node || !node.closest) return null;
    return node.closest('.qmark') || node.closest('[data-lic].lbadge') || node.closest('.fopt[data-lic]');
  }

  document.addEventListener('mouseover', function (e) {
    var a = anchorOf(e.target);
    if (a && a.dataset.lic) show(a, a.dataset.lic);
  });
  document.addEventListener('mouseout', function (e) {
    if (anchorOf(e.target)) hide();
  });
  document.addEventListener('focusin', function (e) {
    var a = anchorOf(e.target);
    if (a && a.dataset.lic) show(a, a.dataset.lic);
  });
  document.addEventListener('focusout', function (e) {
    if (anchorOf(e.target)) hide();
  });

  /* 触摸设备没有 hover：点问号切换。
     用捕获阶段拦掉，否则这一下会被当成「点到了筛选选项」。 */
  document.addEventListener('click', function (e) {
    var q = e.target.closest && e.target.closest('.qmark');
    if (!q) return;
    e.preventDefault();
    e.stopPropagation();
    if (tipEl && tipEl.classList.contains('on')) hide();
    else show(q, q.dataset.lic);
  }, true);

  window.addEventListener('scroll', hide, { passive: true, capture: true });
  window.addEventListener('resize', hide);

  window.LibLicenseTip = { show: show, hide: hide, html: tipHtml, icon: QICON };
})();
