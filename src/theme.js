/* ============================================================
   theme.js — 全站统一的深 / 浅色切换（必须放在 <head> 里同步加载）
   ------------------------------------------------------------
   以前的问题：每个页面各写各的。
     · 首页 A1 存的是 localStorage['jl-theme']，其它 11 个页面存的是
       ['ytlib-theme'] —— 两套键各存各的，在首页切了色，去别的页面照样是旧的。
     · 只有 登录/归档/我的/合集 4 个页面监听 storage 事件，剩下 8 个页面
       只在加载时读一次 —— 两个页面同时开着，在一边切换，另一边不跟着变。

   现在的做法：
     1. 全站只有一个权威键 'ytlib-theme'；旧的 'jl-theme' 只做一次性迁移，
        写入时两边都刷新，防止任何还读旧键的页面读到过期值。
     2. 监听 storage 事件：任意一个页面 / 标签页切换后，其它已打开的页面
        立刻跟着变，不需要刷新。
     3. 页面自己的 UI（设置面板里的选中态等）通过 LibTheme.onChange 订阅，
        跨页同步时也会跟着刷新。
     4. 地址栏 ?theme=light|dark 优先级最高，并且会写回存储，
        这样从带参数的链接进首页后，其它页面也跟着走。

   页面侧约定：
     · 切换按钮：onclick="LibTheme.toggle()" 或 setTheme('light')
     · 局部 UI 同步：LibTheme.onChange(function (t) { ... })
   ============================================================ */
(function () {
  var KEY = 'ytlib-theme';
  var LEGACY = ['jl-theme'];
  var subs = [];

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  function norm(t) { return (t === 'light' || t === 'dark') ? t : 'dark'; }

  /* 读偏好：权威键 → 旧键（一次性迁移）→ 默认深色 */
  function read() {
    var t = lsGet(KEY);
    if (!t) {
      for (var i = 0; i < LEGACY.length; i++) {
        var v = lsGet(LEGACY[i]);
        if (v === 'light' || v === 'dark') { t = v; lsSet(KEY, v); break; }
      }
    }
    var m = /[?&]theme=(light|dark)/.exec(location.search || '');
    if (m) { t = m[1]; save(t); }
    return norm(t);
  }

  function save(t) {
    lsSet(KEY, t);
    for (var i = 0; i < LEGACY.length; i++) lsSet(LEGACY[i], t);
  }

  function apply(t, persist) {
    t = norm(t);
    var root = document.documentElement;
    if (root.getAttribute('data-theme') !== t) root.setAttribute('data-theme', t);
    if (persist) save(t);
    for (var i = 0; i < subs.length; i++) {
      try { subs[i](t); } catch (e) {}
    }
  }

  window.LibTheme = {
    KEY: KEY,
    get: function () {
      return document.documentElement.getAttribute('data-theme') || read();
    },
    set: function (t) { apply(t, true); },
    toggle: function () { apply(this.get() === 'light' ? 'dark' : 'light', true); },
    onChange: function (fn) {
      if (typeof fn !== 'function') return;
      subs.push(fn);
      try { fn(this.get()); } catch (e) {}   /* 订阅即刻回调一次，省掉页面自己写初始化 */
    }
  };

  /* 跨页面 / 跨标签页实时同步：storage 事件只在「别的」文档里触发，
     所以本页自己切换走 apply()，别的页面走这里。 */
  window.addEventListener('storage', function (e) {
    if (!e.key) { apply(read(), false); return; }           /* localStorage.clear() */
    if (e.key === KEY || LEGACY.indexOf(e.key) >= 0) apply(e.newValue, false);
  });

  apply(read(), false);
})();
