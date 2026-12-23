/* ============================================================
   inbox.js — 站内消息（被回复提醒）的前端公共部分
   ------------------------------------------------------------
   两件事：
     1. 顶栏「我的消息」那枚红色数字 —— 每个页面都要有，所以单独抽成
        脚本，挂在 umenu 里而不是手抄进 10 个 html。
     2. 角标轮询（60s 一次 + 切回标签页立刻刷 + 焦点回到页面刷）。
        不做 WebSocket / SSE：这站的更新频率是「一天几条回复」，
        长连接纯属浪费。60 秒的延迟对「已读未回」这个场景完全够。

   服务端接口：
     GET  /api/inbox/count   → { unread, loggedIn }
     GET  /api/inbox?limit=  → { messages[], total, unread }
     POST /api/inbox/read    → { ids?: [] }  不传 ids = 全部已读

   未登录一律静默：不打接口、不显示角标、不报错。
   ============================================================ */
(function () {
  var POLL = 60000;
  var timer = null;
  var last = -1;

  function logged() {
    return !!(window.LibAuth && LibAuth.isLoggedIn && LibAuth.isLoggedIn());
  }

  /* 99+ 与微信一致：三位数会把这枚小角标撑成一条横杠 */
  function fmt(n) {
    n = Number(n) || 0;
    return n > 99 ? '99+' : String(n);
  }

  function cssHidden(el, hide) {
    /* CSS 用 :not([hidden]) 才生效的写法太重，这里统一用 attribute 开关 */
    if (hide) el.setAttribute('hidden', '');
    else el.removeAttribute('hidden');
  }

  /* ---------- 角标 ---------- */
  function paint(n) {
    var num = Number(n) || 0;
    var changed = num !== last;
    last = num;

    /* 菜单项右侧的数字 */
    var cnt = document.querySelector('[data-inbox-count]');
    /* 菜单没打开、或还没登录（.uavwrap 被 auth.js 隐藏）时，
         setAttribute 比 .hidden 可靠 —— 
         显式设 style.display='' 会被 auth.js 的 !important 规则覆盖，
         但这里只清 attribute，不碰 style，互不干扰。 */
    if (cnt) { cnt.textContent = fmt(num); cssHidden(cnt, num <= 0); }

    /* 头像上的红点：菜单没打开时也能看见。已有绿点在的话红点压在上面 */
    var dot = document.querySelector('.uav .uav-inbox');
    if (!dot) {
      var av = document.querySelector('.uav');
      if (av) {
        dot = document.createElement('i');
        dot.className = 'uav-inbox';
        dot.setAttribute('hidden', '');
        av.appendChild(dot);
      }
    }
    if (dot) cssHidden(dot, num <= 0);

    /* 同一个标签页里别的页面改过已读，告诉当前页一声 */
    if (changed) {
      try { document.dispatchEvent(new CustomEvent('lib-inbox', { detail: { unread: num } })); } catch (e) {}
    }
  }

  function refresh() {
    if (!logged()) { paint(0); return Promise.resolve(0); }
    return fetch('/api/inbox/count', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        var n = (d && d.unread) || 0;
        paint(n);
        return n;
      })
      .catch(function () { return last < 0 ? 0 : last; });
  }

  /* 页面里用 <a class="um-item"> 包住菜单项，样式由各页原有 CSS 管；
     数字单独一个 <span data-inbox-count>，红底白字。
     这里只加一条最小的公共样式：红点与数字，避免 10 个 html 各抄一遍。 */
  function injectStyle() {
    if (document.getElementById('lib-inbox-css')) return;
    var st = document.createElement('style');
    st.id = 'lib-inbox-css';
    st.textContent = [
      '.uav-inbox{position:absolute;top:-2px;right:-2px;width:9px;height:9px;border-radius:50%;',
      'background:#E24B4A;border:2px solid var(--bg,#0A0A0C);box-sizing:content-box;pointer-events:none;z-index:2}',
      '.umi-count{min-width:18px;height:16px;padding:0 5px;border-radius:9px;background:#E24B4A;color:#fff;',
      'font-size:10px;font-weight:600;line-height:16px;text-align:center;font-variant-numeric:tabular-nums;',
      'letter-spacing:0;flex-shrink:0}',
      '.umi-count[hidden]{display:none!important}',
      '.uav-inbox[hidden]{display:none!important}'
    ].join('');
    (document.head || document.documentElement).appendChild(st);
  }

  function loop() {
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (document.visibilityState === 'visible') refresh();
      loop();
    }, POLL);
  }

  /* ---------- 对外 ---------- */
  window.LibInbox = {
    refresh: refresh,
    paint: paint,
    /* 列表页自己算完未读数后同步一下顶栏，省一次请求 */
    set: paint,
    fmt: fmt,
    /* 全部或部分标已读 */
    markRead: function (ids) {
      if (!logged()) return Promise.resolve(0);
      var body = ids && ids.length ? { ids: ids } : {};
      return LibAuth.API('/inbox/read', body).then(function (d) {
        paint((d && d.unread) || 0);
        return (d && d.changed) || 0;
      });
    },
    list: function (limit) {
      if (!logged()) return Promise.reject(Object.assign(new Error('未登录'), { code: 'unauthorized' }));
      return LibAuth.API('/inbox?limit=' + (limit || 50), null, 'GET');
    }
  };

  /* 首次绘制：本机缓存过上次的数字，先画出来避免「0 → 3」的跳动，
     再拉真实值。缓存只用来占位，不参与判断。 */
  function boot() {
    injectStyle();
    var cached = 0;
    try { cached = Number(sessionStorage.getItem('ytlib-inbox-n')) || 0; } catch (e) {}
    if (cached > 0) paint(cached);

    if (window.LibAuth) {
      LibAuth.ready.then(refresh, refresh);
    } else {
      refresh();
    }
    loop();
  }

  /* 切回标签页 / 窗口重新聚焦：立刻刷一次（用户刚去看完别的页面回来） */
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') refresh();
  });
  window.addEventListener('focus', function () { refresh(); });
  /* 登录 / 注销后状态变了，重算 */
  document.addEventListener('lib-auth', function () { refresh(); });

  /* 每次拿到新数字存一份，供下次首屏占位 */
  document.addEventListener('lib-inbox', function (e) {
    var n = (e.detail && e.detail.unread) || 0;
    try { sessionStorage.setItem('ytlib-inbox-n', String(n)); } catch (_) {}
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
