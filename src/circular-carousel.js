/*!
 * circular-carousel.js · v1.0
 * React Bits「Circular Carousel」的零构建原生 JS 移植版
 * 源码参考 reactbits.dev/c/components/circular-carousel —— MIT + Commons Clause
 *
 * 用法：
 *   <script src="circular-carousel.js"></script>
 *   new CircularCarousel(el, { items:[{src,alt,title,subtitle}], preset:'cylinder' })
 *
 * 与 React 版的能力对齐：
 *   preset   cylinder / orbit / wheel      （panorama 未移植）
 *   autoplay drift / step / off
 *   拖拽 + 惯性 + 松手吸附、悬停暂停、点击聚焦、指针视差、景深衰减、卡片弯曲
 *
 * 实现要点：
 *   每张卡片被切成 S 条（slices），每条单独做 3D 变换贴在环面上 —— 这就是「可弯曲卡片」。
 *   环的旋转只改 .cc-ring 一处 transform；景深明暗只改每张卡片的 CSS 变量 --a，
 *   所以每帧只有 1 + N 次样式写入，12 张卡也不掉帧。
 */
(function (global) {
  'use strict';

  var REDUCED = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var DEG = Math.PI / 180;

  /* ---------- 预设 ---------- */
  var PRESETS = {
    cylinder: { axis: 'y', tilt: -6, perspective: 1000, curve: 1, orbit: false },
    orbit:    { axis: 'y', tilt: -4, perspective: 1100, curve: 0, orbit: true },
    wheel:    { axis: 'x', tilt: 0,  perspective: 1000, curve: 1, orbit: false }
  };

  var DEFAULTS = {
    items: [],
    preset: 'cylinder',
    cardWidth: 128,
    aspectRatio: 1.5,
    gap: 10,
    bleed: 0,             // 0~0.6：允许环比容器宽出多少（两侧卡片被容器裁掉），用来把正面那张放大
    curve: null,          // null = 用预设值
    tilt: null,
    perspective: null,
    autoplay: 'drift',    // drift / step / off
    speed: 14,            // drift：度/秒
    interval: 3,          // step：秒/步
    direction: 'left',    // left / right
    draggable: true,
    momentum: 0.6,
    snap: true,
    pauseOnHover: true,
    focusOnClick: true,
    parallax: 0.3,
    depthFade: 0.55,
    fadeColor: '#0A0A0C',
    innerShade: 0.35,     // 背面（环内侧）亮度，越大越暗
    showBack: true,       // false = 背面卡片直接隐藏
    cornerRadius: 6,
    slices: 8,            // 每张卡切几条，越多越圆（curve=0 时自动降为 1）
    captions: false,
    onChange: null,
    onItemClick: null
  };

  /* ---------- 一次性注入样式 ---------- */
  var CSS = [
    '.cc{position:relative;overflow:hidden;user-select:none;-webkit-user-select:none;touch-action:pan-y;cursor:grab}',
    '.cc.drag{cursor:grabbing}',
    '.cc-stage{position:absolute;left:50%;top:50%;width:0;height:0;transform-origin:0 0}',
    '.cc-ring{position:absolute;left:0;top:0;width:0;height:0;transform-style:preserve-3d}',
    '.cc-card{position:absolute;left:0;top:0;width:0;height:0;transform-style:preserve-3d}',
    '.cc-slice{position:absolute;overflow:hidden;background:var(--surface3,#1E1E24)}',
    '.cc-in{position:absolute;top:0;background-size:cover;background-position:center;background-repeat:no-repeat}',
    '.cc-sh{position:absolute;inset:0;background:var(--cc-fade,#000);opacity:var(--a,0);pointer-events:none}',
    '.cc-cap{position:absolute;left:0;right:0;bottom:0;padding:10px 14px;display:flex;align-items:baseline;gap:10px;',
    '  font-size:12px;color:var(--text2,#8E8D8F);pointer-events:none;transition:opacity .25s}',
    '.cc-cap b{color:var(--text,#EDECEA);font-weight:500;font-size:13px}',
    '.cc-cap i{font-style:normal;margin-left:auto;font-size:11px;color:var(--text3,#5C5B5E);font-variant-numeric:tabular-nums}',
    '.cc-intro{opacity:0;transform:translateY(26px) scale(.94);transition:opacity .7s cubic-bezier(.2,.8,.3,1),transform .9s cubic-bezier(.2,.8,.3,1)}',
    '.cc-intro.in{opacity:1;transform:none}',
    '@media (prefers-reduced-motion:reduce){.cc-intro{opacity:1;transform:none;transition:none}}'
  ].join('\n');

  function injectCSS() {
    if (document.getElementById('cc-style')) return;
    var s = document.createElement('style');
    s.id = 'cc-style';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function norm180(a) { a = (a + 180) % 360; if (a < 0) a += 360; return a - 180; }

  /* ==========================================================
     构造函数
     ========================================================== */
  function CircularCarousel(el, opts) {
    injectCSS();
    this.el = typeof el === 'string' ? document.querySelector(el) : el;
    if (!this.el) throw new Error('CircularCarousel: 容器不存在');
    this.o = {};
    var k;
    for (k in DEFAULTS) this.o[k] = DEFAULTS[k];
    for (k in (opts || {})) this.o[k] = opts[k];

    this.items = this.o.items.slice();
    this.n = this.items.length;
    this.rot = 0;              // 当前环角度（度）
    this.vel = 0;              // 角速度（度/秒）
    this.dirSign = this.o.direction === 'right' ? 1 : -1;
    this.dragging = false;
    this.hover = false;
    this.tween = null;         // 点击聚焦时的目标角
    this.hold = 0;             // 聚焦后暂停自动播放的剩余秒数
    this.stepT = 0;
    this.front = -1;
    this.cards = [];
    this.par = { x: 0, y: 0, tx: 0, ty: 0 };
    this.destroyed = false;

    this.build();
    this.bind();
    this.layout();
    this.load();
    this.last = performance.now();
    var self = this;
    var loop = function (t) {
      if (self.destroyed) return;
      /* 整个环不在视口里就不跑：首页有 3 个环，滚出屏幕后还在每帧写样式纯属浪费。
         回到视口时把 last 归零，避免 dt 一下子跳很大。 */
      if (self.offscreen) { self.last = t; self.raf = requestAnimationFrame(loop); return; }
      self.frame(t);
      self.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  var P = CircularCarousel.prototype;

  /* ---------- 几何参数 ---------- */
  P.geom = function () {
    var o = this.o, p = PRESETS[o.preset] || PRESETS.cylinder;
    var n = Math.max(1, this.n);
    var W = o.cardWidth;
    var H = Math.round(W / (o.aspectRatio || 1));
    var step = 360 / n;
    /* 卡片沿环排布方向的边长：axis=y 用宽，axis=x（竖轮）用高 */
    var span = p.axis === 'x' ? H : W;
    /* 弦长 = span + gap，反推半径，卡片之间正好留出 gap */
    var R = (span + o.gap) / (2 * Math.sin(Math.PI / n));
    var curve = o.curve == null ? p.curve : o.curve;
    var S = curve > 0.02 ? Math.max(2, o.slices) : 1;
    return {
      p: p, W: W, H: H, R: R, span: span, step: step, curve: curve, S: S,
      tilt: o.tilt == null ? p.tilt : o.tilt,
      persp: o.perspective == null ? p.perspective : o.perspective
    };
  };

  /* ---------- 建 DOM ---------- */
  P.build = function () {
    var o = this.o, self = this;
    this.el.classList.add('cc');
    this.el.style.setProperty('--cc-fade', o.fadeColor);
    this.el.innerHTML = '';

    var stage = document.createElement('div');
    stage.className = 'cc-stage cc-intro';
    var ring = document.createElement('div');
    ring.className = 'cc-ring';
    stage.appendChild(ring);
    this.el.appendChild(stage);
    this.stage = stage;
    this.ring = ring;

    this.items.forEach(function (it, i) {
      var card = document.createElement('div');
      card.className = 'cc-card';
      card.dataset.i = i;
      ring.appendChild(card);
      self.cards.push({ el: card, slices: [], a: 0 });
    });

    if (o.captions) {
      var cap = document.createElement('div');
      cap.className = 'cc-cap';
      cap.innerHTML = '<b></b><span></span><i></i>';
      this.el.appendChild(cap);
      this.capEl = cap;
    }
    this.el.setAttribute('role', 'group');
    this.el.setAttribute('aria-label', this.items.map(function (it) { return it.alt || it.title || ''; })
      .filter(Boolean).join(' / ') || '图片轮播');
  };

  /* ---------- 布局：把切片贴到环面上 ---------- */
  P.layout = function () {
    var o = this.o, g = this.geom(), self = this;
    var W = g.W, H = g.H, R = g.R, S = g.S, curve = g.curve, span = g.span;
    var axis = g.p.axis;
    var rotFn = axis === 'x' ? 'rotateX' : 'rotateY';

    this.cards.forEach(function (c, i) {
      var theta = i * g.step;
      c.theta = theta;
      c.el.innerHTML = '';
      c.slices = [];
      for (var j = 0; j < S; j++) {
        var sl = document.createElement('div');
        sl.className = 'cc-slice';
        sl.dataset.i = i;
        /* 切片在卡片内的弧长偏移（以卡片中心为 0） */
        var xj = ((j + 0.5) / S - 0.5) * span;
        /* axis=y：环竖着放，切片沿横向展开；axis=x：环横着放，切片沿纵向展开。
           s 用来统一两种轴向的正负号（rotateX 的 y 位移与 rotateY 的 x 位移方向相反）。 */
        var s = axis === 'x' ? -1 : 1;
        var beta = s * (xj / R) * curve;              // 弧度：切片相对卡片中心的转角
        var L = xj * (1 - curve) + R * Math.sin(beta) * s * curve;   // 切向位移
        var Z = (R * Math.cos(beta) - R) * curve;                     // 径向位移（往后凹）
        var sw = W / S + 0.6;                        // 0.6px 重叠，避免接缝
        var sh = H / S + 0.6;
        var off = (j / S) * (axis === 'x' ? H : W);  // 这条切片对应图片的哪一段

        if (axis === 'x') {
          sl.style.cssText = 'left:' + (-W / 2) + 'px;top:' + (-sh / 2) + 'px;width:' + W + 'px;height:' + sh +
            'px;transform:translate3d(0,' + L.toFixed(2) + 'px,' + Z.toFixed(2) + 'px) rotateX(' +
            (beta / DEG).toFixed(3) + 'deg);border-radius:' + (j === 0 ? o.cornerRadius + 'px ' + o.cornerRadius + 'px 0 0' :
              (j === S - 1 ? '0 0 ' + o.cornerRadius + 'px ' + o.cornerRadius + 'px' : '0'));
        } else {
          sl.style.cssText = 'left:' + (-sw / 2) + 'px;top:' + (-H / 2) + 'px;width:' + sw + 'px;height:' + H +
            'px;transform:translate3d(' + L.toFixed(2) + 'px,0,' + Z.toFixed(2) + 'px) rotateY(' +
            (beta / DEG).toFixed(3) + 'deg);border-radius:' + (j === 0 ? o.cornerRadius + 'px 0 0 ' + o.cornerRadius + 'px' :
              (j === S - 1 ? '0 ' + o.cornerRadius + 'px ' + o.cornerRadius + 'px 0' : '0'));
        }
        if (S === 1) sl.style.borderRadius = o.cornerRadius + 'px';
        if (!o.showBack) sl.style.backfaceVisibility = 'hidden';

        var inn = document.createElement('div');
        inn.className = 'cc-in';
        if (axis === 'x') {
          inn.style.cssText = 'left:0;width:' + W + 'px;height:' + H + 'px;top:' + (-off) + 'px';
        } else {
          inn.style.cssText = 'left:' + (-off) + 'px;width:' + W + 'px;height:' + H + 'px;top:0';
        }
        var it = self.items[i];
        if (it && it.src) inn.style.backgroundImage = 'url("' + it.src.replace(/"/g, '%22') + '")';

        var sh = document.createElement('div');
        sh.className = 'cc-sh';

        sl.appendChild(inn);
        sl.appendChild(sh);
        c.el.appendChild(sl);
        c.slices.push(sl);
      }
      /* 卡片整体：落在环上；orbit 额外反向转回来，始终正对镜头 */
      var t = rotFn + '(' + theta + 'deg) translateZ(' + R.toFixed(2) + 'px)';
      if (g.p.orbit) t += ' ' + rotFn + '(-' + theta + 'deg)';
      c.el.style.transform = t;
    });

    this.stage.style.perspective = g.persp + 'px';
    this.stage.style.perspectiveOrigin = '0 0';
    this.fit();
    this.apply();
  };

  /* ---------- 自适应：环比容器大就整体缩小 ---------- */
  P.fit = function () {
    var g = this.geom();
    var o = this.o;
    var cw = this.el.clientWidth || 1;
    var ch = this.el.clientHeight || 1;
    var vert = g.p.axis === 'x';
    /* bleed：主动让环比容器宽出一点（两侧卡片被容器边缘裁掉），把正面那张放大。
       0 = 整个环完整可见；越大正面越突出。 */
    var bleed = clamp(+o.bleed || 0, 0, 0.6);
    var k = 1 - bleed;
    /* 需要的宽高：竖环只看卡片宽 + 一点余量；横环看 2R + 卡片宽。
       留 3% 余量，orbit 预设下两侧卡片是正对镜头的，正好卡在容器边上会显挤。 */
    var needW = (vert ? g.W * 1.1 : (2 * g.R + g.W) * k) * 1.03;
    var needH = (vert ? (2 * g.R + g.H) * k : g.H * 1.35 + Math.abs(g.tilt) * 2.2) * 1.03;
    var s = Math.min(1, cw / needW, ch / needH);
    this.scale = s;
    this.stage.style.transform = 'scale(' + s.toFixed(4) + ')';
  };

  /* ---------- 图片预载，载完播放入场 ---------- */
  P.load = function () {
    var self = this, left = this.items.length;
    if (!left) { this.stage.classList.add('in'); return; }
    var done = function () {
      left--;
      if (left <= 0) self.stage.classList.add('in');
    };
    this.items.forEach(function (it) {
      if (!it.src) return done();
      var im = new Image();
      im.onload = done;
      im.onerror = done;
      im.src = it.src;
    });
    setTimeout(function () { self.stage.classList.add('in'); }, 1500);   // 兜底：最多等 1.5s
  };

  /* ---------- 交互 ---------- */
  P.bind = function () {
    var o = this.o, self = this, el = this.el;
    if (!o.draggable) el.style.cursor = 'default';

    el.addEventListener('pointerdown', function (e) {
      if (!o.draggable || e.button > 0) return;
      self.dragging = true;
      self.moved = 0;
      self.tween = null;
      self.px = e.clientX;
      self.pt = performance.now();
      self.dv = 0;
      el.classList.add('drag');
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
    });

    el.addEventListener('pointermove', function (e) {
      /* 视差：镜头朝指针方向倾一点 */
      var r = el.getBoundingClientRect();
      self.par.tx = ((e.clientX - r.left) / r.width - 0.5) * 2;
      self.par.ty = ((e.clientY - r.top) / r.height - 0.5) * 2;
      if (!self.dragging) return;
      var dx = e.clientX - self.px;
      var now = performance.now();
      var dt = Math.max(1, now - self.pt) / 1000;
      var g = self.geom();
      var degPerPx = 360 / (2 * Math.PI * g.R * (self.scale || 1));
      var d = dx * degPerPx;
      self.rot += d;
      self.moved += Math.abs(dx);
      self.dv = d / dt;                                // 拖拽角速度
      self.px = e.clientX;
      self.pt = now;
      self.vel = self.dv;
    });

    var up = function (e) {
      if (!self.dragging) return;
      self.dragging = false;
      el.classList.remove('drag');
      try { el.releasePointerCapture(e.pointerId); } catch (err) {}
      if (performance.now() - self.pt > 90) self.vel = 0;  // 停住再松手 = 不甩
      self.dirSign = self.vel > 0 ? 1 : -1;               // 甩的方向决定后续漂移方向
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);

    el.addEventListener('pointerenter', function () { self.hover = true; });
    el.addEventListener('pointerleave', function () { self.hover = false; self.par.tx = 0; self.par.ty = 0; });

    /* 滚轴常被放在 <a> 里（首页三卡整块都是链接）。按住拖动时浏览器会启动
       原生的「拖链接」，把 pointer 事件抢走 —— 必须挡掉，否则只能拖一次。 */
    el.addEventListener('dragstart', function (e) { e.preventDefault(); });

    /* 拖过就不算点击（避免拖完手一松就跳走） */
    el.addEventListener('click', function (e) {
      if (self.moved > 6) { e.preventDefault(); e.stopPropagation(); self.moved = 0; return; }
      var t = e.target.closest ? e.target.closest('.cc-slice') : null;
      if (!t) return;
      var i = +t.dataset.i;
      if (o.focusOnClick) self.focus(i);
      if (typeof o.onItemClick === 'function') o.onItemClick(self.items[i], i, e);
    }, true);

    el.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft') { self.nudge(1); e.preventDefault(); }
      else if (e.key === 'ArrowRight') { self.nudge(-1); e.preventDefault(); }
    });
    el.tabIndex = el.tabIndex || 0;

    if (global.ResizeObserver) {
      this.ro = new ResizeObserver(function () { self.fit(); });
      this.ro.observe(el);
    } else {
      global.addEventListener('resize', function () { self.fit(); });
    }

    /* 离开视口就停帧（见构造函数里的 loop）。rootMargin 留 200px，
       滚回来时不用等它完全进视口才开始转。 */
    if (global.IntersectionObserver) {
      this.io = new IntersectionObserver(function (ents) {
        self.offscreen = !ents[ents.length - 1].isIntersecting;
      }, { rootMargin: '200px 0px' });
      this.io.observe(el);
    }
  };

  P.nudge = function (dir) {
    var g = this.geom();
    this.tween = this.rot + dir * g.step;
    this.hold = 1.4;
  };

  /* 点击某张卡：转到正面 */
  P.focus = function (i) {
    var g = this.geom();
    var goal = -i * g.step;
    var diff = norm180(goal - this.rot);
    this.tween = this.rot + diff;
    this.hold = 1.8;
    this.vel = 0;
  };

  /* ---------- 每帧 ---------- */
  P.frame = function (t) {
    var o = this.o, dt = Math.min(0.05, (t - this.last) / 1000);
    this.last = t;
    if (dt <= 0) return;

    var g = this.geom();
    var paused = o.pauseOnHover && this.hover && !this.dragging;

    if (!this.dragging) {
      var target = 0;
      if (this.tween != null) {
        var k = 1 - Math.exp(-dt * 7);
        this.rot += (this.tween - this.rot) * k;
        this.vel = 0;
        if (Math.abs(this.tween - this.rot) < 0.15) { this.rot = this.tween; this.tween = null; }
      } else {
        if (this.hold > 0) this.hold -= dt;
        else if (o.autoplay === 'drift' && !paused) target = this.dirSign * o.speed;
        else if (o.autoplay === 'step' && !paused) {
          this.stepT += dt;
          if (this.stepT >= o.interval) { this.stepT = 0; this.tween = this.rot + this.dirSign * g.step; }
        }
        /* 惯性：momentum 越大，甩出去的滑行越久 */
        var tau = Math.abs(this.vel) > Math.abs(target) + 1 ? 0.22 + o.momentum * 0.9 : 0.3;
        this.vel += (target - this.vel) * (1 - Math.exp(-dt / tau));
        this.rot += this.vel * dt;

        /* 停下来时吸附到最近一张卡 */
        if (o.snap && o.autoplay === 'off' && Math.abs(this.vel) < 40) {
          var goal = Math.round(this.rot / g.step) * g.step;
          this.rot += (goal - this.rot) * (1 - Math.exp(-dt * 9));
        }
      }
    }

    /* 视差缓动 */
    this.par.x += (this.par.tx - this.par.x) * (1 - Math.exp(-dt * 5));
    this.par.y += (this.par.ty - this.par.y) * (1 - Math.exp(-dt * 5));

    this.apply();
  };

  /* ---------- 写样式：环角度 + 每张卡的景深明暗 ---------- */
  P.apply = function () {
    var o = this.o, g = this.geom(), axis = g.p.axis;
    var rot = this.rot;
    var tilt = g.tilt + (axis === 'y' ? this.par.y * -4 * o.parallax : 0);
    var lean = (axis === 'y' ? this.par.x * 6 : this.par.y * 6) * o.parallax;

    this.ring.style.transform = axis === 'x'
      ? 'rotateY(' + lean.toFixed(3) + 'deg) rotateX(' + (rot + tilt).toFixed(3) + 'deg)'
      : 'rotateX(' + tilt.toFixed(3) + 'deg) rotateY(' + (rot + lean).toFixed(3) + 'deg)';

    for (var i = 0; i < this.cards.length; i++) {
      var c = this.cards[i];
      var a = norm180(c.theta + rot);
      var d = (1 - Math.cos(a * DEG)) / 2;            // 0 = 正对镜头，1 = 正背面
      var alpha = o.depthFade * d;
      if (Math.abs(a) > 90) alpha = Math.max(alpha, 1 - o.innerShade);
      if (Math.abs(alpha - c.a) > 0.004) {
        c.a = alpha;
        c.el.style.setProperty('--a', alpha.toFixed(3));
      }
      if (g.p.orbit) {
        /* orbit：卡片始终正对镜头，需要把环的角度抵消掉 */
        var f = axis === 'x' ? 'rotateX' : 'rotateY';
        var back = axis === 'x' ? -(c.theta + rot) : -(c.theta + rot + lean);
        c.el.style.transform = f + '(' + c.theta + 'deg) translateZ(' + g.R.toFixed(2) + 'px) ' +
          f + '(' + back.toFixed(3) + 'deg)';
      }
    }

    /* 正面那张卡 */
    var fi = ((Math.round(-rot / g.step) % this.n) + this.n) % this.n;
    if (fi !== this.front) {
      this.front = fi;
      if (this.capEl) {
        var it = this.items[fi] || {};
        this.capEl.children[0].textContent = it.title || '';
        this.capEl.children[1].textContent = it.subtitle || '';
        this.capEl.children[2].textContent = (fi + 1) + ' / ' + this.n;
      }
      if (typeof o.onChange === 'function') o.onChange(fi, this.items[fi]);
    }
  };

  /* ---------- 运行时改参数 ---------- */
  P.set = function (patch) {
    for (var k in patch) this.o[k] = patch[k];
    if ('direction' in patch) this.dirSign = this.o.direction === 'right' ? 1 : -1;
    this.tween = null;
    this.hold = 0;
    this.layout();
  };

  P.setItems = function (items) {
    this.items = items.slice();
    this.n = this.items.length;
    this.cards = [];
    this.build();
    this.layout();
    this.load();
  };

  P.destroy = function () {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    if (this.ro) this.ro.disconnect();
    if (this.io) this.io.disconnect();
    this.el.innerHTML = '';
    this.el.classList.remove('cc');
  };

  global.CircularCarousel = CircularCarousel;
  global.CircularCarousel.PRESETS = PRESETS;
})(window);
