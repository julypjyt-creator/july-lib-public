/*!
 * motion-config.js · v1.0
 * 动效配置中心：配置存取 + 角色权限 + 前后台共用
 *
 * 后台（A5-管理后台.html）用它改参数、管权限、发布
 * 前台（A3 等）用它读已发布的配置并渲染
 *
 *   <script src="../react-bits/reactbits-native.js"></script>
 *   <script src="motion-config.js"></script>
 *   <div data-motion-glare>…</div>
 *   <body data-motion-spark>
 */
(function (global) {
  'use strict';

  var K_STATE = 'ytlib:motion-state';
  var K_PERMS = 'ytlib:motion-perms';
  var K_IDENT = 'ytlib:motion-identity';

  /* ================= 默认配置 ================= */
  var DEFAULTS = {
    enabled: true,
    respectReducedMotion: true,
    glare: {
      enabled: true,
      mode: 'follow',        // 默认 follow
      variant: 'streak',
      color: '#ffffff',
      angle: -45,
      size: 30,
      opacity: 0.5,
      softness: 0.6,
      duration: 650,
      rim: true
    },
    spark: {
      enabled: true,
      colors: ['#FF5C28', '#ffffff', '#5DCAA5'],
      count: 10,
      radius: 34,
      size: 12,
      glow: 0.6
    },
    /* 首页「从这三个板块开始」的环形滚轴（circular-carousel.js）。
       前台读 published().carousel，后台「动效与交互 → 首页滚轴」改 draft。 */
    carousel: {
      enabled: true,
      preset: 'cylinder',     // cylinder 滚筒 / orbit 轨道 / wheel 竖轮
      autoplay: 'drift',      // drift 一直转 / step 逐张 / off 只靠拖
      direction: 'left',      // left / right
      count: 6,               // 每环几张
      cardWidth: 176,         // 卡片宽度 px（配合 bleed 决定正面那张有多大）
      aspect: 1.78,           // 卡片宽高比，横版图用 16:9
      bleed: 0.45,            // 0~0.6，环比容器宽出多少（两侧被裁），越大正面越突出
      stageH: 160,            // 图片区高度 px
      speed: 12,              // drift：度/秒
      interval: 3,            // step：秒/步
      tilt: -8,               // 俯仰角
      curve: 1,               // 0 = 平板，1 = 完全贴环面
      depthFade: 0.5,         // 越远越暗
      innerShade: 0.2,        // 环内侧（背面）亮度
      gap: 10,                // 卡片间距 px
      perspective: 1000,
      pauseOnHover: true,
      showBack: true,
      focusOnClick: true
    }
  };

  /* ================= 角色与权限 ================= */
  var ROLES = [
    { id: 'owner', name: '超级管理员', desc: '站点所有者，唯一可修改权限矩阵' },
    { id: 'admin', name: '管理员', desc: '可调整参数并直接发布到前台' },
    { id: 'editor', name: '内容编辑', desc: '可调整参数存草稿，发布需管理员操作' },
    { id: 'viewer', name: '访客 / 普通用户', desc: '后台不可见，仅消费已上线的效果' }
  ];

  var PERM_LABELS = [
    { k: 'view', name: '查看', desc: '能在后台看到「动效与交互」模块' },
    { k: 'edit', name: '修改', desc: '能调整参数，保存为草稿' },
    { k: 'publish', name: '发布', desc: '能把草稿推送到前台生效' },
    { k: 'manage', name: '管权限', desc: '能修改本权限矩阵自身' }
  ];

  var DEFAULT_PERMS = {
    owner: { view: 1, edit: 1, publish: 1, manage: 1 },
    admin: { view: 1, edit: 1, publish: 1, manage: 0 },
    editor: { view: 1, edit: 1, publish: 0, manage: 0 },
    viewer: { view: 0, edit: 0, publish: 0, manage: 0 }
  };

  /* ================= 存储 ================= */
  function read(key, fallback) {
    try {
      var raw = global.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function write(key, val) {
    try { global.localStorage.setItem(key, JSON.stringify(val)); return true; }
    catch (e) { return false; }
  }
  function merge(base, patch) {
    var out = JSON.parse(JSON.stringify(base));
    if (!patch) return out;
    for (var k in patch) {
      if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
      var v = patch[k];
      if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object') {
        for (var kk in v) if (Object.prototype.hasOwnProperty.call(v, kk)) out[k][kk] = v[kk];
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  function state() {
    var s = read(K_STATE, null);
    if (!s) {
      s = {
        draft: merge(DEFAULTS),
        published: merge(DEFAULTS),
        publishedAt: null,
        publishedBy: null
      };
    }
    s.draft = merge(DEFAULTS, s.draft);
    s.published = merge(DEFAULTS, s.published);
    return s;
  }
  function setState(s) { write(K_STATE, s); }

  /* ================= 权限 ================= */
  function perms() {
    var p = read(K_PERMS, null);
    if (!p) return JSON.parse(JSON.stringify(DEFAULT_PERMS));
    var out = {};
    for (var r in DEFAULT_PERMS) {
      out[r] = merge(DEFAULT_PERMS[r], p[r]);
    }
    return out;
  }
  function setPerms(p) { write(K_PERMS, p); }

  function identity() {
    var id = read(K_IDENT, null);
    return id && id in DEFAULT_PERMS ? id : 'owner';
  }
  function setIdentity(id) { write(K_IDENT, id); }

  function can(perm, roleId) {
    var r = roleId || identity();
    var p = perms()[r];
    return !!(p && p[perm]);
  }

  /* ================= 变更订阅 ================= */
  var subs = [];
  function onChange(cb) { if (typeof cb === 'function') subs.push(cb); }
  function emit(what) { subs.forEach(function (cb) { try { cb(what); } catch (e) {} }); }

  /* ================= 前台应用 ================= */
  var instances = { glare: [], spark: null };

  var STYLE_ID = 'motion-config-styles';
  var CSS = [
    '.glare-hover{position:relative;overflow:hidden;isolation:isolate}',
    '.glare-hover__glare{position:absolute;inset:0;z-index:2;border-radius:inherit;opacity:0;',
    'mix-blend-mode:var(--gh-blend,screen);pointer-events:none}',
    '.glare-hover__band{position:absolute;top:50%;left:50%;background:var(--gh-glare);will-change:transform}',
    '.glare-hover__rim{position:absolute;inset:0;padding:1px;border-radius:inherit;',
    '-webkit-mask-image:linear-gradient(#000 0 0),linear-gradient(#000 0 0);',
    '-webkit-mask-clip:content-box,border-box;-webkit-mask-composite:xor;',
    'mask-image:linear-gradient(#000 0 0),linear-gradient(#000 0 0);',
    'mask-clip:content-box,border-box;mask-composite:exclude}',
    '.glare-hover__band--rim{background:var(--gh-rim)}'
  ].join('');

  function ensureStyles() {
    if (global.document.getElementById(STYLE_ID)) return;
    var st = global.document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = CSS;
    global.document.head.appendChild(st);
  }

  function apply(scope) {
    scope = scope || global.document;
    var cfg = state().published;
    var RBN = global.ReactBitsNative;
    if (!RBN) return;

    ensureStyles();

    var reduced = cfg.respectReducedMotion &&
      global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var on = cfg.enabled && !reduced;

    // 光扫
    scope.querySelectorAll('[data-motion-glare]').forEach(function (el) {
      if (el.__mGlare) { el.__mGlare.destroy(); el.__mGlare = null; }
      if (!on || !cfg.glare.enabled) return;
      var g = cfg.glare;
      el.__mGlare = new RBN.GlareHover(el, {
        mode: g.mode, variant: g.variant, glareColor: g.color,
        glareAngle: g.angle, glareSize: g.size, glareOpacity: g.opacity,
        softness: g.softness, transitionDuration: g.duration,
        rimGlint: g.rim, blendMode: 'screen'
      });
    });

    // 点击迸发（挂在标记元素上，不铺满全屏，避免干扰表单点击）
    if (instances.spark) { instances.spark.destroy(); instances.spark = null; }
    var host = scope.querySelector('[data-motion-spark]');
    if (on && cfg.spark.enabled && host) {
      var s = cfg.spark;
      instances.spark = new RBN.ClickSpark({
        colors: s.colors, count: s.count, radius: s.radius,
        size: s.size, glow: s.glow, width: 1.8, duration: 560,
        target: host
      });
    }
  }

  /* ================= 对外 API ================= */
  global.MotionConfig = {
    DEFAULTS: DEFAULTS,
    ROLES: ROLES,
    PERM_LABELS: PERM_LABELS,
    DEFAULT_PERMS: DEFAULT_PERMS,

    state: state,
    draft: function () { return state().draft; },
    published: function () { return state().published; },

    saveDraft: function (cfg) {
      if (!can('edit')) return false;
      var s = state();
      s.draft = merge(s.draft, cfg);
      setState(s);
      emit('draft');
      return true;
    },
    publish: function () {
      if (!can('publish')) return false;
      var s = state();
      s.published = JSON.parse(JSON.stringify(s.draft));
      s.publishedAt = Date.now();
      s.publishedBy = identity();
      setState(s);
      emit('publish');
      apply();
      return true;
    },
    resetDraft: function () {
      if (!can('edit')) return false;
      var s = state();
      s.draft = merge(DEFAULTS);
      setState(s);
      emit('draft');
      return true;
    },
    discardToPublished: function () {
      var s = state();
      s.draft = JSON.parse(JSON.stringify(s.published));
      setState(s);
      emit('draft');
    },
    isDirty: function () {
      var s = state();
      return JSON.stringify(s.draft) !== JSON.stringify(s.published);
    },

    perms: perms,
    setPerms: function (p) {
      if (!can('manage')) return false;
      setPerms(p);
      emit('perms');
      return true;
    },
    identity: identity,
    setIdentity: function (id) { setIdentity(id); emit('identity'); },
    can: can,

    onChange: onChange,
    apply: apply
  };

  /* 前台自动应用 */
  function boot() {
    if (global.document.querySelector('[data-motion-glare],[data-motion-spark]')) apply();
  }
  if (global.document.readyState === 'loading') {
    global.document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
