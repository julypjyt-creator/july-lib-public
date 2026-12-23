/* ============================================================
   color.js — 封面取色（主色 + 配色板）
   ------------------------------------------------------------
   旧做法的问题：把所有非黑白像素直接求平均。
   蓝天空 + 白衬衫 + 米色皮肤 + 棕裙子一平均，就成了一块灰紫，
   图上最大的那块蓝反而消失了 —— 平均色等于"什么都不像"。

   现在的做法：缩小到 64×64 后按 RGB 分桶（每通道 4 位 = 4096 桶），
   每个桶记平均色、像素数、平均饱和度；再按
        score = 面积 × (0.55 + 饱和度 × 1.6)
   排序 —— 面积说话，同时给彩色一点加成，灰调不会被过度奖励。
   然后合并色距 < 42 的相邻桶，取前 5 个真实颜色当配色板。

   主色 = 排序第一簇；若第一簇几乎是灰的、而第二簇明显更彩且面积不
   算小，就用第二簇（卡片色点需要辨识度，不能给一块灰）。

   采样口径可以换（opts）—— 详情页的「重新取色」靠这个给出不同结果：
   跳白门槛、饱和度权重、裁剪比例都能调，默认值见 DEF。

   提供：
     LibColor.fromImageData(data, opts?) → { main, palette[] }
     LibColor.fromUrl(url, cb, opts?)    → cb({main,palette}, err)
     LibColor.fromImg(img, cb, opts?)
     LibColor.shades(hex, n)             → 同色系明暗（提取失败时的兜底）
     LibColor.DEF                        → 默认口径
   ============================================================ */
(function () {
  var N = 64;      /* 采样边长：64×64 = 4096 个像素，够看清大色块又不卡 */
  var BITS = 4;    /* 每通道保留 4 位 */

  /* 默认口径 = 最早那版的行为，别动它：上传时的自动取色、首页卡片色点
     都吃这套参数，改了等于让全站色号漂移。变体由调用方显式传 opts。 */
  var DEF = {
    skipLum: 246,    /* 亮过这个值… */
    skipSat: 0.055,  /* …且饱和度低于这个值，视为白底跳过 */
    base: 0.55,      /* 面积的基础权重 */
    satK: 1.6,       /* 饱和度的加成系数 */
    satPow: 1,       /* 饱和度先取这个次方（>1 = 更偏爱好颜色） */
    minDist: 42,     /* 色距小于它就算同一个色，合并 */
    N: N,            /* 采样边长 */
    cut: 0           /* 四边各裁掉的比例，避开排版图的留白与装饰 */
  };

  function opt(o, k) { return (o && o[k] != null) ? o[k] : DEF[k]; }

  function hexOf(r, g, b) {
    return '#' + [r, g, b].map(function (v) {
      var h = Math.max(0, Math.min(255, Math.round(v))).toString(16);
      return h.length < 2 ? '0' + h : h;
    }).join('').toUpperCase();
  }
  function rgbOf(hex) {
    var s = String(hex || '').trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(s)) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];  /* #abc → #aabbcc */
    if (!/^[0-9a-f]{6}$/i.test(s)) return null;
    var n = parseInt(s, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  function dist(a, b) {
    var dr = a.r - b.r, dg = a.g - b.g, db = a.b - b.b;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }

  function fromImageData(data, opts) {
    var skipLum = opt(opts, 'skipLum');
    var skipSat = opt(opts, 'skipSat');
    var base    = opt(opts, 'base');
    var satK    = opt(opts, 'satK');
    var satPow  = opt(opts, 'satPow');
    var minDist = opt(opts, 'minDist');
    var buckets = {};

    for (var i = 0; i < data.length; i += 4) {
      var a = data[i + 3];
      if (a < 128) continue;                       /* 透明像素跳过 */
      var r = data[i], g = data[i + 1], b = data[i + 2];
      var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      var lum = 0.299 * r + 0.587 * g + 0.114 * b;
      var sat = mx ? (mx - mn) / mx : 0;
      /* 近白底跳过：截图带白边、排版图留白时，白边不该抢走主色。
         近黑不跳 —— 黑色头发、黑背景是真内容。
         门槛可调：浅底排版图（服设拼图那种）把 skipLum 压到 210~226
         才能把米白背景真正剔出去，让裙子/头发这些有颜色的块浮上来。 */
      if (lum > skipLum && sat < skipSat) continue;

      var k = ((r >> BITS) << 8) | ((g >> BITS) << 4) | (b >> BITS);
      var o = buckets[k];
      if (!o) o = buckets[k] = { n: 0, r: 0, g: 0, b: 0, s: 0 };
      o.n++; o.r += r; o.g += g; o.b += b; o.s += sat;
    }

    var list = [];
    for (var k2 in buckets) {
      var o2 = buckets[k2];
      var cr = o2.r / o2.n, cg = o2.g / o2.n, cb = o2.b / o2.n;
      var cs = o2.s / o2.n;
      list.push({
        n: o2.n, r: cr, g: cg, b: cb, sat: cs,
        hex: hexOf(cr, cg, cb),
        score: o2.n * (base + Math.pow(cs, satPow) * satK)
      });
    }
    list.sort(function (x, y) { return y.score - x.score; });

    /* 合并相近色：同一个视觉色被分到几个桶时，不该在配色板里重复出现 */
    var merged = [];
    list.forEach(function (c) {
      for (var i = 0; i < merged.length; i++) {
        var m = merged[i];
        if (dist(c, m) < minDist) {
          var w = m.n + c.n;
          m.r = (m.r * m.n + c.r * c.n) / w;
          m.g = (m.g * m.n + c.g * c.n) / w;
          m.b = (m.b * m.n + c.b * c.n) / w;
          m.n = w;
          m.sat = (m.sat + c.sat) / 2;
          m.hex = hexOf(m.r, m.g, m.b);
          m.score += c.score * 0.6;
          return;
        }
      }
      merged.push(c);
    });
    merged.sort(function (x, y) { return y.score - x.score; });

    if (!merged.length) return { main: '', palette: [] };

    var palette = merged.slice(0, 5).map(function (c) { return c.hex; });
    var main = merged[0].hex;

    /* 第一簇是灰的、第二簇够彩且面积不悬殊 → 用第二簇当主色 */
    if (merged.length > 1) {
      var first = merged[0], second = merged[1];
      if (first.sat < 0.12 && second.sat > 0.28 && second.n > first.n * 0.5) {
        main = second.hex;
        /* 主色要出现在配色板里 */
        if (palette.indexOf(main) < 0) palette.unshift(main);
      }
    }

    return { main: main, palette: palette.slice(0, 5) };
  }

  /* 取像素：跨域图先 fetch 成 blob，再用 blob URL 解码。
     为什么不直接 new Image() + crossOrigin：
     详情大图那个 <img> 是不带 crossOrigin 加载的，Safari 会把带 crossOrigin 的
     同名请求复用那条普通缓存，canvas 于是被判「跨源污染」，getImageData 抛
     SecurityError —— 表现就是「点了重新取色毫无反应」（Chrome 分缓存，测不出来）。
     blob URL 与页面同源，永远读得到像素。 */
  function loadData(url, nPx, cut, cb) {
    function draw(img) {
      try {
        var cv = document.createElement('canvas');
        cv.width = nPx; cv.height = nPx;
        var g = cv.getContext('2d');
        var w = img.naturalWidth || img.width || nPx;
        var h = img.naturalHeight || img.height || nPx;
        if (cut) g.drawImage(img, w * cut, h * cut, w * (1 - cut * 2), h * (1 - cut * 2), 0, 0, nPx, nPx);
        else g.drawImage(img, 0, 0, nPx, nPx);
        cb(g.getImageData(0, 0, nPx, nPx).data, null);
      } catch (e) {
        cb(null, e);
      }
    }
    function decode(src, local) {
      var im = new Image();
      im.onload = function () { draw(im); if (local) URL.revokeObjectURL(src); };
      im.onerror = function () { if (local) URL.revokeObjectURL(src); cb(null, new Error('decode_failed')); };
      im.src = src;
    }
    /* 本地 blob / data URL 不会被污染，省掉一次 fetch */
    if (/^(blob:|data:)/.test(url)) { decode(url, false); return; }

    /* 同源代理兜底：跨域直取被拦（CORS 白名单没覆盖当前域名、Safari 跨源
       限制、canvas 被判污染）时，让服务端去拉图再回传 —— 同源，永远读得到像素。 */
    function viaProxy() {
      return fetch('/api/img?u=' + encodeURIComponent(url), { credentials: 'same-origin' })
        .then(function (r) {
          if (!r.ok) throw new Error('proxy_' + r.status);
          return r.blob();
        });
    }

    fetch(url, { mode: 'cors', credentials: 'omit' })
      .then(function (r) {
        if (!r.ok) throw new Error('http_' + r.status);
        return r.blob();
      })
      .catch(function () { return viaProxy(); })
      .then(function (b) { decode(URL.createObjectURL(b), true); })
      .catch(function (e) {
        /* 两条路都不通：给个能看懂的原因，别只丢一句失败 */
        if (e && /^proxy_/.test(e.message || '')) e = new Error('proxy_failed');
        cb(null, e);
      });
  }

  function fromImg(img, cb, opts) {
    try {
      var nPx = opt(opts, 'N'), cut = opt(opts, 'cut');
      var cv = document.createElement('canvas');
      cv.width = nPx; cv.height = nPx;
      var g = cv.getContext('2d');
      var w = img.naturalWidth || nPx, h = img.naturalHeight || nPx;
      if (cut) g.drawImage(img, w * cut, h * cut, w * (1 - cut * 2), h * (1 - cut * 2), 0, 0, nPx, nPx);
      else g.drawImage(img, 0, 0, nPx, nPx);
      cb(fromImageData(g.getImageData(0, 0, nPx, nPx).data, opts), null);
    } catch (e) {
      cb(null, e);   /* 跨域没放行会走到这里，调用方降级到 shades() */
    }
  }

  function fromUrl(url, cb, opts) {
    loadData(url, opt(opts, 'N'), opt(opts, 'cut'), function (data, err) {
      if (err) { cb(null, err); return; }
      cb(fromImageData(data, opts), null);
    });
  }

  /* 提取失败时的兜底：拿存下来的主色推同色系明暗 */
  function shades(hex, n) {
    var c = rgbOf(hex);
    if (!c) return [];
    var steps = [0, -0.34, -0.6, 0.28, 0.55];
    var out = [];
    for (var i = 0; i < (n || 5); i++) {
      var amt = steps[i % steps.length];
      out.push(hexOf(
        amt >= 0 ? c.r + (255 - c.r) * amt : c.r * (1 + amt),
        amt >= 0 ? c.g + (255 - c.g) * amt : c.g * (1 + amt),
        amt >= 0 ? c.b + (255 - c.b) * amt : c.b * (1 + amt)
      ));
    }
    return out;
  }

  window.LibColor = {
    fromImageData: fromImageData,
    fromImg: fromImg,
    fromUrl: fromUrl,
    shades: shades,
    hexOf: hexOf,
    rgbOf: rgbOf,
    DEF: DEF
  };
})();
