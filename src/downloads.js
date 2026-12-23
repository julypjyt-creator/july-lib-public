/* ============================================================
   downloads.js — 下载履历（谁下过哪张）
   ------------------------------------------------------------
   每条记录 { id, at }：id 是资源编号，at 是下载时间（毫秒）。
   同一张图下载多次就是多条 —— 详情页据此告诉用户「下载过几次、
   上次什么时候」，列表卡片只关心有没有（has）。
   旧版存的是裸 id 字符串，读的时候按 at=0 兼容，不丢老记录。

   真相在服务端 userdata[email].downloads（POST /api/download 写入），
   localStorage 只是缓存：auth.js 每个页面拉到 /api/me 后调 setFromServer() 对齐。
   事件：'lib-downloads'（detail = string[]，去重后的 id 列表，新的在前）
   ============================================================ */
(function () {
  var KEY = 'ytlib-downloads-v2';
  var MAX = 1000;   /* 与服务端每人保留的条数一致，本地不做无限增长 */
  var rev = 0;     /* 本地改动计数：拉 /api/me 期间又下了一张，别被旧快照盖掉 */

  function norm(x) {
    if (typeof x === 'string') return x ? { id: x, at: 0 } : null;
    if (x && typeof x === 'object' && x.id) return { id: String(x.id), at: Number(x.at) || 0 };
    return null;
  }
  function read() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY));
      if (!Array.isArray(v)) return [];
      return v.map(norm).filter(Boolean).slice(0, MAX);
    } catch (e) { return []; }
  }
  function idsOf(recs) {
    var out = [];
    recs.forEach(function (r) { if (out.indexOf(r.id) < 0) out.push(r.id); });
    return out;
  }
  function save(recs) {
    try { localStorage.setItem(KEY, JSON.stringify(recs)); } catch (e) {}
    document.dispatchEvent(new CustomEvent('lib-downloads', { detail: idsOf(recs) }));
  }
  function write(recs) { rev++; save(recs); }

  window.LibDownloads = {
    /* 去重后的 id 列表，最近下载的在前 —— 列表卡片点亮下载图标用 */
    list: function () { return idsOf(read()); },
    count: function () { return idsOf(read()).length; },
    has: function (id) { return !!id && idsOf(read()).indexOf(id) >= 0; },
    /* 这张图下过几次、最近一次什么时候；没下过返回 null */
    info: function (id) {
      if (!id) return null;
      var n = 0, at = 0;
      read().forEach(function (r) {
        if (r.id !== id) return;
        n++;
        if (r.at > at) at = r.at;
      });
      return n ? { n: n, at: at } : null;
    },
    mark: function (id, at) {
      if (!id) return;
      var v = read();
      v.unshift({ id: String(id), at: Number(at) || Date.now() });
      if (v.length > MAX) v.length = MAX;
      write(v);
    },
    unmark: function (id) {
      var v = read(), out = v.filter(function (r) { return r.id !== id; });
      if (out.length !== v.length) write(out);
    },
    clear: function () { write([]); },

    /* 拉取前的版本号；配合 setFromServer 判断「期间用户有没有新下载」 */
    rev: function () { return rev; },
    /* 用服务端记录整体覆盖本地（登录 / 换设备 / 多账号切换后的对齐）。
       recs: [{id, at}]。拉取期间本地又下过新图时，保留本地那份，
       只补服务端有而本地没有的 id —— 宁可少算次数，不能把刚下的弄丢。 */
    setFromServer: function (recs, revAtRequest) {
      var srv = (Array.isArray(recs) ? recs : []).map(norm).filter(Boolean).slice(0, MAX);
      if (typeof revAtRequest === 'number' && revAtRequest !== rev) {
        var local = read(), have = {};
        local.forEach(function (r) { have[r.id] = 1; });
        srv.forEach(function (r) { if (!have[r.id]) local.push(r); });
        local.sort(function (a, b) { return b.at - a.at; });
        save(local.slice(0, MAX));
        return;
      }
      save(srv);
    }
  };

  /* 跨标签页同步 */
  window.addEventListener('storage', function (e) {
    if (e.key === KEY) {
      document.dispatchEvent(new CustomEvent('lib-downloads', { detail: idsOf(read()) }));
    }
  });
})();
