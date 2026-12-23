/* ============================================================
   likes.js — 收藏（喜欢）状态的唯一真相源
   真实项目里这一层换成 API 调用即可，接口形状保持一致：
     GET    /api/likes             → string[]
     PUT    /api/likes/:assetId    → { liked:true }
     DELETE /api/likes/:assetId    → { liked:false }
   现在用 localStorage 实现，跨页面共享（同源），并派发 lib-likes 事件
   ============================================================ */
(function () {
  /* v2：空库起步，不再预置演示收藏；升版本让浏览器里的旧演示数据失效 */
  var KEY = 'ytlib-likes-v2';
  var SEED = [];
  /* 本地改过几次。用于避免「刚点的收藏被随后到达的服务端快照覆盖」——
     拉取前记下 rev，落地时 rev 变了就放弃覆盖。 */
  var rev = 0;

  function read() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY));
      return Array.isArray(v) ? v.filter(function (x) { return typeof x === 'string'; }) : null;
    } catch (e) { return null; }
  }
  function write(list) {
    rev++;
    try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) {}
    document.dispatchEvent(new CustomEvent('lib-likes', { detail: list }));
  }
  function ensure() {
    var v = read();
    if (v === null) { v = SEED.slice(); try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) {} }
    return v;
  }

  window.LibLikes = {
    list: function () { return ensure().slice(); },
    count: function () { return ensure().length; },
    has: function (id) { return ensure().indexOf(id) >= 0; },
    /* 返回 true = 现在已收藏 */
    toggle: function (id) {
      var v = ensure(), i = v.indexOf(id);
      if (i >= 0) v.splice(i, 1); else v.unshift(id);
      write(v);
      return i < 0;
    },
    remove: function (id) {
      var v = ensure(), i = v.indexOf(id);
      if (i >= 0) { v.splice(i, 1); write(v); }
    },
    /* 用服务端列表整体覆盖本地（登录/换设备后的对齐）。
       只发一次事件，避免 clear + 逐条 toggle 触发 N 次重渲染。 */
    set: function (list) {
      var v = (Array.isArray(list) ? list : [])
        .filter(function (x) { return typeof x === 'string'; })
        .filter(function (x, i, arr) { return arr.indexOf(x) === i; });
      write(v);
      return v;
    },
    /* 拉取前的版本号；配合 setFromServer 判断「期间用户有没有动过」 */
    rev: function () { return rev; },
    setFromServer: function (list, revAtRequest) {
      if (typeof revAtRequest === 'number' && revAtRequest !== rev) return false;
      window.LibLikes.set(list);
      return true;
    },
    clear: function () { write([]); },
    reset: function () { write(SEED.slice()); }
  };

  /* 跨标签页同步 */
  window.addEventListener('storage', function (e) {
    if (e.key === KEY) {
      document.dispatchEvent(new CustomEvent('lib-likes', { detail: read() || [] }));
    }
  });

  ensure();
})();
