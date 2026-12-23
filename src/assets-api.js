/* ============================================================
   assets-api.js — 从服务端拉资源库
   ------------------------------------------------------------
   search-data.js 里那套短字段是为了让检索内核（search-core.js）
   只跑内存数组、不关心网络。这个文件负责把接口返回的长字段
   映射成那套短字段，页面代码一行都不用改。

   接口：GET /api/assets
     → { assets: [{id,title,desc,module,tags,series,color,license,
                   w,h,size,downloads,likes,createdAt,web}], tags, total }

   后端没起时静默返回空数组，页面进空态，不报错。
   ============================================================ */
(function () {
  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function fmtDate(ts) {
    var d = new Date(ts || Date.now());
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function fmtOf(web) {
    var m = /\.([a-z0-9]+)(?:\?|$)/i.exec(web || '');
    return m ? m[1].toUpperCase().slice(0, 4) : '';
  }

  /* 接口字段 → 检索内核用的短字段 */
  function toCard(a) {
    return {
      id:    a.id,
      t:     a.title,
      m:     a.module || 'other',
      st:    a.subtype || '',
      tags:  a.tags || [],
      d:     a.desc || '',
      al:    [],
      py:    [],
      s:     a.series || '',
      lic:   a.license || '',
      dl:    a.downloads || 0,
      lk:    a.likes || 0,
      g:     1,
      date:  fmtDate(a.createdAt),
      ts:    a.createdAt || 0,          /* 排序用原始时间戳，date 只是展示字符串 */
      res:   (a.w && a.h) ? (a.w + '×' + a.h) : '',
      w:     a.w || 0,
      h:     a.h || 0,
      fmt:   fmtOf(a.web),
      img:   a.web || '',
      /* 卡片缩略图（OSS 现压的 600px webp）。列表一律用它，
         大图只在详情页用 —— 否则一屏 24 张就要拉好几 MB。 */
      imgT:  a.thumb || a.web || '',
      color: a.color || '',
      /* 库里存下来的配色板（管理员确认过的）。为空时详情页现场从图上取色 */
      palette: a.palette || [],
      ai:    !!a.ai,
      author: a.author || null,        /* { name, avh }：作者昵称 + 头像 hash */
      size:  a.size || 0,
      status: a.status || 'published'
    };
  }

  /* 顶部分类计数：详情/我的/搜索页的导航里写过 <span class="cnt">0</span>，
     以前没人填，于是一律显示 0，和首页对不上。数据一到就统一刷一遍。 */
  var NAV_LABEL = { illust: '插画', wall: '壁纸', outfit: '服设', oc: 'OC 资产', arch: '建筑装修', other: '其他' };

  function navKey(a) {
    var k = a.getAttribute('data-nav');
    if (k) return k;
    var label = '';
    [].forEach.call(a.childNodes, function (n) {
      if (n.nodeType === 3) label += n.nodeValue;      /* 只取文字节点，跳过 .cnt */
    });
    label = label.trim();
    for (var m in NAV_LABEL) { if (NAV_LABEL[m] === label) return m; }
    return '';
  }

  /* ---------- 导航件数的本地缓存 ----------
     /api/assets 回来之前，导航里的 .cnt 还是 0（或构建兜底值），
     从别的页切过来就会看到数字「从无到有跳出来」。
     把上次算出的 byModule 存在 localStorage，脚本一跑先把导航填上，
     接口回来再覆盖 —— 通常两个数完全一样，不会有二次跳动。
     与首页（A1）共用同一个键：那边写 total / byLicense，这里只更新 byModule / total。 */
  var STATS_KEY = 'ytlib-stats';

  function readStats() {
    try { return JSON.parse(localStorage.getItem(STATS_KEY) || 'null'); } catch (e) { return null; }
  }

  function saveStats(byModule, total) {
    try {
      var p = readStats() || {};
      localStorage.setItem(STATS_KEY, JSON.stringify({
        at: Date.now(),
        total: total,
        byModule: byModule,
        byLicense: p.byLicense || {},
        derivable: p.derivable || 0
      }));
    } catch (e) {}
  }

  function paintCachedNav() {
    var s = readStats();
    if (!s || !s.byModule || !(Date.now() - (s.at || 0) < 7 * 864e5)) return;
    /* 暴露给页面：列表还没到手时，页面自己的重绘（例如资源库的 renderHome）
       别把导航刷成 0，可以拿这份缓存顶上。 */
    window.__LIB_NAV_CACHE = s;
    document.querySelectorAll('.nav a').forEach(function (a) {
      var el = a.querySelector('.cnt');
      if (!el) return;
      var k = navKey(a);
      if (!k || s.byModule[k] == null) return;
      el.textContent = s.byModule[k];
    });
  }

  function paintNavCounts(list) {
    var c = {};
    list.forEach(function (a) {
      /* 导航计数只算已发布：后台身份会在详情页拿到草稿，别把草稿算进分类数 */
      if (a.status && a.status !== 'published') return;
      c[a.m] = (c[a.m] || 0) + 1;
    });
    document.querySelectorAll('.nav a').forEach(function (a) {
      var el = a.querySelector('.cnt');
      if (!el) return;
      var k = navKey(a);
      if (!k) return;
      el.textContent = c[k] || 0;
    });
    return c;
  }

  function apply(d) {
    var list = (d.assets || []).map(toCard);

    window.LIB_ASSETS = list;
    window.LIB_TAGS = (d.tags || []).map(function (t) { return { n: t.name, c: t.count }; });
    window.LIB_HOT = list.slice().sort(function (a, b) {
      return (b.dl + b.lk) - (a.dl + a.lk);
    }).slice(0, 12);
    window.LIB_OFFLINE = false;

    var navCounts = paintNavCounts(list);
    /* 总数只算已发布：带 scope=all 时列表里有草稿，别把草稿算进首页的门面数字 */
    saveStats(navCounts, list.filter(function (a) { return a.status === 'published'; }).length);
    document.dispatchEvent(new CustomEvent('lib-assets', { detail: list }));
    return list;
  }

  window.LibAssets = {
    /* opts.scope='all' 时连草稿/待审一起取；服务端只对已有上传权限的人放行，
       未登录或普通用户带这个参数也只会拿到已发布的。 */
    load: function (opts) {
      var url = '/api/assets' + (opts && opts.scope === 'all' ? '?scope=all' : '');
      return fetch(url, {
        credentials: 'same-origin',
        /* 不写 no-store：让浏览器按服务端给的 Cache-Control 缓存 10 秒。
           列表 → 详情 → 返回 这种来回跳转不用重复拉 40KB 的 JSON。
           后台带 scope=all 时服务端返回 no-store，仍然每次都拿最新。 */
        cache: 'default',
        headers: { 'Accept': 'application/json' }
      }).then(function (r) {
        var ct = r.headers.get('content-type') || '';
        if (!r.ok || ct.indexOf('json') < 0) throw new Error('not json');
        return r.json();
      }).then(apply).catch(function () {
        window.LIB_OFFLINE = true;
        document.dispatchEvent(new CustomEvent('lib-assets', { detail: [] }));
        return [];
      });
    },
    refresh: function (opts) { return window.LibAssets.load(opts); }
  };

  /* 先把上次的件数填上，不让导航空着等接口。
     脚本在 body 末尾时导航已解析完，这一次就生效；
     被放在 head 里时元素还没出来，挂到 DOMContentLoaded 再补一枪。 */
  paintCachedNav();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', paintCachedNav);
  }
})();
