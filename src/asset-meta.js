/* ============================================================
   asset-meta.js — 原图规格的唯一来源
   生产环境这些值来自资源表（ORIGINAL 变体的 width / height / size_bytes），
   前端只负责展示与格式化。这里用素材索引推导，保证「每张图各自不同」。

   LibAsset.meta(asset)      → { w,h,ratio,size,sizeText,resText,fmt,color }
   LibAsset.ratio(w,h)       → '4:5' / '2.39:1'
   LibAsset.human(bytes)     → '12.4 MB'
   LibAsset.measure(url)     → Promise<{w,h,size}>  读真实文件（HEAD + naturalSize）
   ============================================================ */
(function () {
  /* 每像素字节数：按格式取的行业经验值，用于没有真实文件时推导体积 */
  var BPP = { PNG: 1.72, JPG: 0.38, JPEG: 0.38, WEBP: 0.24, PDF: 0.10, ASE: 0.03, PSD: 2.6 };

  function hash(s) {
    var h = 0;
    s = String(s || '');
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
  }

  function parseRes(res) {
    var m = String(res || '').match(/(\d+)\s*[×xX*]\s*(\d+)/);
    return m ? { w: parseInt(m[1], 10), h: parseInt(m[2], 10) } : { w: 0, h: 0 };
  }

  function gcd(a, b) { return b ? gcd(b, a % b) : a; }

  /* 比例：能约成小整数就用 4:5，否则退化成 2.39:1 */
  function ratio(w, h) {
    if (!w || !h) return '—';
    var g = gcd(w, h), a = w / g, b = h / g;
    if (a <= 40 && b <= 40) return a + ':' + b;
    var r = w / h;
    return r >= 1 ? r.toFixed(2) + ':1' : '1:' + (1 / r).toFixed(2);
  }

  function human(n) {
    if (!n) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }

  /* 同一份尺寸 × 格式下体积稳定可复现（±18% 让它看起来像真实文件） */
  function bytesFor(w, h, fmt, id) {
    if (!w || !h) return 0;
    var bpp = BPP[String(fmt || '').toUpperCase().split(' ')[0]] || 1.5;
    var jitter = 0.82 + (hash(id) % 37) / 100;
    return Math.round(w * h * bpp * jitter);
  }

  function of(id) {
    var list = window.LIB_ASSETS || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function meta(assetOrId) {
    var a = typeof assetOrId === 'string' ? of(assetOrId) : assetOrId;
    if (!a) return { fmt: '—', w: 0, h: 0, ratio: '—', size: 0, sizeText: '—', resText: '—', color: 'sRGB' };
    var d = parseRes(a.res);
    var size = a.bytes || bytesFor(d.w, d.h, a.fmt, a.id);
    return {
      id: a.id,
      fmt: a.fmt,
      w: d.w, h: d.h,
      ratio: ratio(d.w, d.h),
      size: size,
      sizeText: human(size),
      resText: d.w + ' × ' + d.h,
      color: a.color || 'sRGB'
    };
  }

  /* 读真实文件：有真实原图时，用它覆盖推导值（HEAD 拿体积，Image 拿宽高） */
  function measure(url) {
    return new Promise(function (resolve) {
      var out = { w: 0, h: 0, size: 0 };
      var done = function () { resolve(out); };
      fetch(url, { method: 'HEAD' }).then(function (r) {
        var len = parseInt(r.headers.get('content-length') || '0', 10);
        if (len) out.size = len;
        var img = new Image();
        img.onload = function () { out.w = img.naturalWidth; out.h = img.naturalHeight; done(); };
        img.onerror = done;
        img.src = url;
      }).catch(done);
    });
  }

  window.LibAsset = {
    meta: meta, of: of, ratio: ratio, human: human,
    parseRes: parseRes, bytesFor: bytesFor, measure: measure
  };
})();
