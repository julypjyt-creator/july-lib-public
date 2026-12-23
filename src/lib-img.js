/* ============================================================
   lib-img.js — 图片地址与变体（接入真实图片后启用）
   ------------------------------------------------------------
   解决的核心问题：
   原图是 PNG（1.8–3 MB），但页面上只需要几百像素宽的预览。
   浏览器要的是 WebP，下载要的是原 PNG —— 两者可以同时成立：

     浏览  → ?x-oss-process=image/resize,w_800/format,webp/quality,q_80
     下载  → 不带参数，原文件字节不变

   实测（同一张 3.01 MB 的 PNG，OSS 原生处理，无需自建转码服务）：
     原图          3085 KB
     VIEW  w_1600   285 KB   （10.8×）
     CARD  w_800    141 KB   （21.9×）
     THUMB w_400     38 KB   （80.8×）

   用法：
     LibImg.card('il-01.png')   → 卡片图（WebP，141 KB 级）
     LibImg.view('il-01.png')   → 详情大图（WebP，285 KB 级）
     LibImg.original('il-01.png') → 原图地址（需要登录态签名）
   ============================================================ */
(function () {
  /* 图片域名与前缀：改成你自己的 CDN / 对象存储域名 */
  var HOST = 'https://cdn.example.com/';
  var PREFIX = 'public/web/';

  var V = {
    view:  'image/resize,w_1600/format,webp/quality,q_82',
    card:  'image/resize,w_800/format,webp/quality,q_80',
    thumb: 'image/resize,w_400/format,webp/quality,q_78',
    /* 需要保留透明通道时用 png，体积大一些但不出白底 */
    cardPng: 'image/resize,w_800/format,png'
  };

  function full(key) {
    if (!key) return '';
    if (/^https?:\/\//.test(key)) return key;      // 已经是完整 URL
    return HOST + PREFIX + String(key).replace(/^\/+/, '');
  }

  window.LibImg = {
    host: HOST,
    prefix: PREFIX,
    /* 原图：不加处理参数，服务端返回原始字节 */
    original: function (key) { return full(key); },
    /* 带处理的变体：浏览器直接拿到 WebP */
    variant: function (key, name) {
      var base = full(key);
      if (!base) return '';
      var proc = V[name] || V.card;
      return base + (base.indexOf('?') >= 0 ? '&' : '?') + 'x-oss-process=' + proc;
    },
    view:  function (key) { return this.variant(key, 'view'); },
    card:  function (key) { return this.variant(key, 'card'); },
    thumb: function (key) { return this.variant(key, 'thumb'); },

    /* 响应式 srcset：一个标签覆盖三种屏宽，浏览器自己挑 */
    srcset: function (key) {
      return [
        this.thumb(key) + ' 400w',
        this.card(key)  + ' 800w',
        this.view(key)  + ' 1600w'
      ].join(', ');
    },

    /* 有真实图片时给卡片套上，没有就保持 CSS 渐变占位 */
    applyCard: function (el, key) {
      if (!el || !key) return;
      var img = new Image();
      img.onload = function () {
        el.style.backgroundImage = 'url("' + LibImg.card(key) + '")';
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
        el.classList.add('has-img');
      };
      img.src = LibImg.card(key);
    }
  };
})();
