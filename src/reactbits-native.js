/*!
 * reactbits-native.js · v1.2
 * React Bits 组件的零构建原生 JS 移植版（GlareHover / ClickSpark / StrokeText / SplitText）
 * 源码移植自 reactbits.dev —— MIT + Commons Clause，个人与商用免费
 *
 * 用法：
 *   <script src="reactbits-native.js"></script>
 *   <div data-glare>…</div>               // 光扫
 *   <body data-clickspark>…</body>        // 点击迸发（自动铺满全屏）
 *   <h2 data-stroke-text="标题" data-stroke-size="38" data-stroke-trigger="scroll">标题</h2>
 *                                         // 描边写字 → 灌色（StrokeText）
 *   <h2 data-split-text="标题" data-split-effect="rise">标题</h2>
 *                                         // 逐字拆分 → 交错入场（SplitText）
 *
 * StrokeText 的 data-* 参数：
 *   strokeText / strokeSize / strokeWeight / strokeSpacing / strokeColor / strokeFill
 *   strokeWidth / strokeDraw / strokeFillDelay / strokeStagger / strokeEase
 *   strokeTrigger（mount|scroll|hover|loop）/ strokeFillMode（wipe|fade|none）
 *   strokeWipeFrom（left|right|top|bottom）/ strokeReverse / strokeShadow / strokeHoverRedraw
 * 颜色可写 CSS 变量，如 data-stroke-color="var(--accent)"。脚本没加载时保留原文字。
 *
 * SplitText 的 data-* 参数：
 *   splitText / splitEffect（rise|fade|blur|flip|pop|skew|wave）/ splitDelay（ms）/ splitDuration（s）
 *   splitEase / splitType（chars|words）/ splitStaggerFrom（start|end|center|edges|random）
 *   splitTrigger（view|load|hover|click）/ splitMask / splitLoop / splitLoopDelay
 *   splitHover（none|lift|wave|repel）/ splitHoverLift（位移幅度，em 倍数）/ splitHoverRadius（影响半径，em 倍数）
 *   splitAccent（强调色，可写 CSS 变量）/ splitThreshold / splitRootMargin
 * 标题需要先隐藏防闪烁时，在 <html> 上加 class="js"（.js .split-parent 初始隐藏）。
 *
 * 或用 JS：new ReactBitsNative.GlareHover(el, {...}) / new ReactBitsNative.StrokeText(el, {...})
 *          new ReactBitsNative.SplitText(el, {...})
 */
(function (global) {
  'use strict';

  var MOTION_OK = !global.matchMedia || !global.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ==========================================================
     GlareHover
     ========================================================== */
  function smootherstep(t) { return t * t * t * (t * (t * 6 - 15) + 10); }
  function bump(t, center, half) {
    var d = Math.abs(t - center);
    return d >= half ? 0 : smootherstep(1 - d / half);
  }
  var PROFILES = {
    streak: function (t, s) { return bump(t, .5, .06 + .16 * s) + .32 * bump(t, .5, .5); },
    twin: function (t, s) { return bump(t, .36, .08 + .18 * s) + .85 * bump(t, .7, .03 + .06 * s) + .26 * bump(t, .5, .5); },
    sheen: function (t, s) { return .55 * bump(t, .5, .25 + .25 * s) + .3 * bump(t, .5, .5); }
  };
  function buildGradient(color, opacity, variant, softness) {
    var p = PROFILES[variant] || PROFILES.streak;
    var stops = [];
    for (var i = 0; i < 33; i++) {
      var t = i / 32;
      var a = Math.round(Math.min(1, p(t, softness) * opacity) * 1000) / 10;
      stops.push('color-mix(in srgb, ' + color + ' ' + a + '%, transparent) ' + (t * 100).toFixed(1) + '%');
    }
    return 'linear-gradient(90deg, ' + stops.join(', ') + ')';
  }
  function easeCos(t) { return (1 - Math.cos(Math.PI * t)) / 2; }

  function GlareHover(root, o) {
    this.root = root;
    o = o || {};
    this.o = {
      glareColor: o.glareColor || '#ffffff',
      glareOpacity: o.glareOpacity != null ? o.glareOpacity : .5,
      glareAngle: o.glareAngle != null ? o.glareAngle : -45,
      glareSize: o.glareSize != null ? o.glareSize : 30,
      softness: o.softness != null ? o.softness : .6,
      variant: o.variant || 'streak',
      blendMode: o.blendMode || 'screen',
      rimGlint: o.rimGlint !== false,
      mode: o.mode || 'hover',
      transitionDuration: o.transitionDuration || 650,
      playOnce: !!o.playOnce
    };
    this.build();
    this.bind();
    this.measure();
  }

  GlareHover.prototype.build = function () {
    var root = this.root, o = this.o;
    root.classList.add('glare-hover');
    root.style.setProperty('--gh-blend', o.blendMode);
    this.paint();

    this.glare = document.createElement('span');
    this.glare.className = 'glare-hover__glare';
    this.glare.setAttribute('aria-hidden', 'true');

    this.band = document.createElement('span');
    this.band.className = 'glare-hover__band';
    this.glare.appendChild(this.band);

    if (o.rimGlint) {
      var rimBox = document.createElement('span');
      rimBox.className = 'glare-hover__rim';
      this.rim = document.createElement('span');
      this.rim.className = 'glare-hover__band glare-hover__band--rim';
      rimBox.appendChild(this.rim);
      this.glare.appendChild(rimBox);
    }
    root.appendChild(this.glare);

    this.geo = { band: 0, reach: 0, ux: 0, uy: -1, angle: 0 };
    this.st = {
      pos: -1e4, velocity: 0, target: 0,
      presence: o.mode === 'follow' ? 0 : 1,
      presenceTarget: o.mode === 'follow' ? 0 : 1,
      sweep: null
    };
    this.raf = 0;
    this.last = 0;
  };

  GlareHover.prototype.paint = function () {
    var o = this.o;
    this.root.style.setProperty('--gh-glare', buildGradient(o.glareColor, o.glareOpacity, o.variant, o.softness));
    this.root.style.setProperty('--gh-rim', buildGradient(o.glareColor, Math.min(1, o.glareOpacity * 1.8), o.variant, o.softness));
  };

  GlareHover.prototype.bands = function () {
    return [this.band, this.rim].filter(Boolean);
  };

  GlareHover.prototype.measure = function () {
    var w = this.root.clientWidth, h = this.root.clientHeight;
    if (!w || !h) return;
    var rad = this.o.glareAngle * Math.PI / 180;
    var ux = Math.sin(rad), uy = -Math.cos(rad);
    var diag = Math.hypot(w, h);
    var band = Math.max(8, diag * this.o.glareSize / 100);
    var reach = (Math.abs(w * ux) + Math.abs(h * uy)) / 2 + band / 2 + 2;
    this.geo.band = band; this.geo.reach = reach;
    this.geo.ux = ux; this.geo.uy = uy; this.geo.angle = this.o.glareAngle;
    var els = this.bands();
    for (var i = 0; i < els.length; i++) {
      els[i].style.width = band + 'px';
      els[i].style.height = (diag + band) + 'px';
    }
    if (!this.st.sweep && this.o.mode !== 'follow') {
      this.st.pos = this.st.pos > 0 ? reach : -reach;
    }
    this.write();
  };

  GlareHover.prototype.write = function () {
    var tf = 'translate(-50%, -50%) rotate(' + (this.geo.angle - 90) + 'deg) translateX(' + this.st.pos.toFixed(2) + 'px)';
    var els = this.bands();
    for (var i = 0; i < els.length; i++) els[i].style.transform = tf;
    this.glare.style.opacity = this.st.presence.toFixed(3);
  };

  GlareHover.prototype.wake = function () {
    if (this.raf || !MOTION_OK) return;
    this.last = performance.now();
    var self = this;
    this.raf = requestAnimationFrame(function (t) { self.frame(t); });
  };

  GlareHover.prototype.frame = function (now) {
    var self = this;
    var dt = Math.min(.05, (now - this.last) / 1000 || 0);
    this.last = now;
    var st = this.st, moving = false;

    if (st.sweep) {
      var s = st.sweep;
      var t = Math.min(1, (now - s.start) / s.duration);
      st.pos = s.from + (s.to - s.from) * easeCos(t);
      if (t < 1) moving = true; else st.sweep = null;
    } else if (this.o.mode === 'follow') {
      var steps = Math.max(1, Math.ceil(dt / (1 / 120)));
      var h = dt / steps;
      for (var i = 0; i < steps; i++) {
        st.velocity += (170 * (st.target - st.pos) - 24 * st.velocity) * h;
        st.pos += st.velocity * h;
      }
      var tau = st.presenceTarget > st.presence ? .18 : .4;
      st.presence += (st.presenceTarget - st.presence) * (1 - Math.exp(-dt / tau));
      moving = Math.abs(st.target - st.pos) > .05 || Math.abs(st.velocity) > .05 ||
        Math.abs(st.presenceTarget - st.presence) > .002;
      if (!moving) st.presence = st.presenceTarget;
    }
    this.write();
    this.raf = moving ? requestAnimationFrame(function (t) { self.frame(t); }) : 0;
  };

  GlareHover.prototype.sweep = function (sign) {
    if (!this.geo.reach || !MOTION_OK) return;
    var end = sign * this.geo.reach;
    var from = (this.st.sweep || Math.abs(this.st.pos) < this.geo.reach) ? this.st.pos : -end;
    if (from === end) return;
    this.st.sweep = { start: performance.now(), from: from, to: end, duration: this.o.transitionDuration };
    this.wake();
  };

  GlareHover.prototype.along = function (e) {
    var r = this.root.getBoundingClientRect();
    return (e.clientX - (r.left + r.width / 2)) * this.geo.ux +
      (e.clientY - (r.top + r.height / 2)) * this.geo.uy;
  };

  GlareHover.prototype.bind = function () {
    var self = this, r = this.root;

    r.addEventListener('pointerenter', function (e) {
      if (self.o.mode === 'hover') self.sweep(self.along(e) > 0 ? -1 : 1);
      else if (self.o.mode === 'follow') {
        if (self.st.presence < .02) {
          self.st.pos = Math.max(-self.geo.reach, Math.min(self.geo.reach, self.along(e)));
          self.st.velocity = 0;
        }
        self.st.presenceTarget = 1;
        self.follow(e);
      }
    });
    r.addEventListener('pointermove', function (e) {
      if (self.o.mode === 'follow') self.follow(e);
    });
    r.addEventListener('pointerleave', function (e) {
      if (self.o.mode === 'hover' && !self.o.playOnce) self.sweep(self.along(e) > 0 ? 1 : -1);
      if (self.o.mode === 'follow') { self.st.presenceTarget = 0; self.wake(); }
    });
    r.addEventListener('pointerdown', function (e) {
      if (self.o.mode === 'click') self.sweep(self.along(e) > 0 ? -1 : 1);
    });
    if (global.ResizeObserver) new ResizeObserver(function () { self.measure(); }).observe(r);
  };

  GlareHover.prototype.follow = function (e) {
    this.st.target = Math.max(-this.geo.reach, Math.min(this.geo.reach, this.along(e)));
    this.wake();
  };

  GlareHover.prototype.set = function (o) {
    for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) this.o[k] = o[k];
    if ('glareColor' in o || 'glareOpacity' in o || 'variant' in o || 'softness' in o) this.paint();
    this.st.sweep = null;
    if (o.mode) {
      this.st.presence = this.st.presenceTarget = o.mode === 'follow' ? 0 : 1;
    }
    this.measure();
  };

  GlareHover.prototype.destroy = function () {
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.glare && this.glare.parentNode) this.glare.parentNode.removeChild(this.glare);
    this.root.classList.remove('glare-hover');
  };

  /* ==========================================================
     ClickSpark
     ========================================================== */
  var EASE = {
    linear: function (t) { return t; },
    'ease-out': function (t) { return 1 - Math.pow(1 - t, 3); },
    'ease-in-out': function (t) { return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; },
    spring: function (t) { return 1 + 2.4 * Math.pow(t - 1, 3) + 1.4 * Math.pow(t - 1, 2); }
  };
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function smoothstep(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function channels(ctx, color) {
    ctx.fillStyle = color;
    var n = String(ctx.fillStyle);
    var h = /^#([0-9a-f]{6})$/i.exec(n);
    if (h) { var v = parseInt(h[1], 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; }
    var m = /^rgba?\(([^)]+)\)$/i.exec(n);
    if (m) return m[1].split(',').slice(0, 3).map(parseFloat);
    return [0, 0, 0];
  }

  function ClickSpark(o) {
    o = o || {};
    this.o = {
      colors: o.colors || ['#ffffff'],
      size: o.size != null ? o.size : 12,
      radius: o.radius != null ? o.radius : 32,
      count: clamp(Math.round(o.count != null ? o.count : 8), 1, 64),
      width: o.width != null ? o.width : 1.8,
      duration: o.duration != null ? o.duration : 560,
      ease: EASE[o.easing || 'ease-out'] || EASE['ease-out'],
      randomness: o.randomness != null ? o.randomness : .2,
      glow: o.glow != null ? o.glow : 0,
      target: o.target || global.document.body
    };
    this.bursts = [];
    this.raf = 0;
    this.layer = document.createElement('div');
    this.layer.setAttribute('aria-hidden', 'true');
    this.layer.style.cssText = 'position:fixed;inset:0;z-index:9999;pointer-events:none;overflow:visible';
    document.body.appendChild(this.layer);
    this.onDown = this.onDown.bind(this);
    window.addEventListener('pointerdown', this.onDown);
  }

  ClickSpark.prototype.onDown = function (e) {
    if (!MOTION_OK) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (this.o.target && this.o.target !== document.body && !this.o.target.contains(e.target)) return;
    this.spawn(e.clientX, e.clientY);
  };

  ClickSpark.prototype.spawn = function (cx, cy) {
    var s = this.o;
    var longest = s.duration * (1 + .25 * s.randomness);
    var reach = s.radius * (1 + .35 * s.randomness) + s.size * (1 + .4 * s.randomness) + s.width * 2 + 6;
    var box = {
      left: Math.max(cx - reach, 0), top: Math.max(cy - reach, 0),
      right: Math.min(cx + reach, global.innerWidth),
      bottom: Math.min(cy + reach + (s.duration * s.duration) * .0002, global.innerHeight)
    };
    if (box.right - box.left < 1 || box.bottom - box.top < 1) return;

    var ratio = Math.min(global.devicePixelRatio || 1, 2);
    var cv = document.createElement('canvas');
    cv.width = Math.ceil((box.right - box.left) * ratio);
    cv.height = Math.ceil((box.bottom - box.top) * ratio);
    cv.style.cssText = 'position:fixed;left:' + box.left + 'px;top:' + box.top + 'px;width:' +
      (box.right - box.left) + 'px;height:' + (box.bottom - box.top) + 'px;pointer-events:none';
    this.layer.appendChild(cv);
    var ctx = cv.getContext('2d');
    if (!ctx) { cv.remove(); return; }

    var offset = Math.floor(Math.random() * s.colors.length);
    var step = Math.PI * 2 / s.count;
    var sparks = [];
    for (var i = 0; i < s.count; i++) {
      var jitter = (Math.random() - .5) * s.randomness;
      var color = s.colors[(i + offset) % s.colors.length];
      var rgb = channels(ctx, color);
      sparks.push({
        angle: -Math.PI / 2 + step * i + jitter * step * .9,
        reach: 1 + (Math.random() - .5) * .7 * s.randomness,
        scale: 1 + (Math.random() - .5) * .8 * s.randomness,
        life: 1 + (Math.random() - .5) * .5 * s.randomness,
        color: color,
        glow: s.glow * (.35 + .65 * ((.2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2]) / 255))
      });
    }
    this.bursts.push({
      x: cx, y: cy, start: performance.now(), sparks: sparks,
      s: s, cv: cv, ctx: ctx, ratio: ratio, left: box.left, top: box.top
    });
    while (this.bursts.length > 32) this.bursts.shift().cv.remove();
    if (!this.raf) {
      var self = this;
      this.raf = requestAnimationFrame(function (t) { self.frame(t); });
    }
  };

  ClickSpark.prototype.frame = function (now) {
    var self = this;
    this.raf = 0;
    var list = this.bursts.slice();
    for (var i = 0; i < list.length; i++) {
      var b = list[i];
      var el = now - b.start;
      var ctx = b.ctx;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, b.cv.width, b.cv.height);
      ctx.setTransform(b.ratio, 0, 0, b.ratio, -b.left * b.ratio, -b.top * b.ratio);
      var alive = false;
      for (var j = 0; j < b.sparks.length; j++) {
        if (this.draw(ctx, b, b.sparks[j], el)) alive = true;
      }
      ctx.globalAlpha = 1;
      if (!alive) {
        b.cv.remove();
        var k = this.bursts.indexOf(b);
        if (k >= 0) this.bursts.splice(k, 1);
      }
    }
    if (this.bursts.length) this.raf = requestAnimationFrame(function (t) { self.frame(t); });
  };

  ClickSpark.prototype.draw = function (ctx, b, sp, el) {
    var s = b.s;
    var p = el / (s.duration * sp.life);
    if (p >= 1) return false;
    var e = s.ease(clamp(p, 0, 1));
    var dist = s.radius * sp.reach * e;
    var fade = 1 - smoothstep(.55, 1, p);
    if (fade <= 0) return true;
    var w = s.width * sp.scale;
    var len = s.size * sp.scale * Math.pow(1 - p, 1.6);
    var cos = Math.cos(sp.angle), sin = Math.sin(sp.angle);
    var x1 = b.x + cos * dist, y1 = b.y + sin * dist;
    var x2 = b.x + cos * (dist + Math.max(.01, len)), y2 = b.y + sin * (dist + Math.max(.01, len));
    ctx.strokeStyle = sp.color;
    ctx.lineCap = 'round';
    if (sp.glow > 0) {
      ctx.globalAlpha = fade * .14 * sp.glow;
      ctx.lineWidth = w * 4.5;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    }
    ctx.globalAlpha = fade;
    ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    return true;
  };

  ClickSpark.prototype.set = function (o) {
    var k;
    for (k in o) {
      if (Object.prototype.hasOwnProperty.call(o, k)) this.o[k] = o[k];
    }
    if (o.easing) this.o.ease = EASE[o.easing] || EASE['ease-out'];
    this.o.count = clamp(Math.round(this.o.count), 1, 64);
  };

  ClickSpark.prototype.destroy = function () {
    if (this.raf) cancelAnimationFrame(this.raf);
    window.removeEventListener('pointerdown', this.onDown);
    this.bursts.forEach(function (b) { b.cv.remove(); });
    this.bursts.length = 0;
    if (this.layer.parentNode) this.layer.parentNode.removeChild(this.layer);
  };

  /* ==========================================================
     StrokeText（描边写字 → 灌色）
     移植自 reactbits.dev 的 StrokeText，GSAP 时间线换成 rAF 补间。
     逐字 SVG <text>：先用 stroke-dashoffset 把轮廓画出来，再让填充从一侧扫进来。
     ========================================================== */
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var ST_EASE = {
    'power1.out': function (t) { return 1 - (1 - t) * (1 - t); },
    'power2.out': function (t) { return 1 - Math.pow(1 - t, 3); },
    'power3.out': function (t) { return 1 - Math.pow(1 - t, 4); },
    'power2.inOut': function (t) { return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; },
    'none': function (t) { return t; }
  };
  var ST_CSS = [
    '.stroke-text{display:block;width:100%;line-height:0}',
    '.stroke-text--hover{cursor:pointer}',
    '.stroke-text__svg{display:block;width:var(--stroke-text-width,auto);max-width:100%;height:auto;margin:0;overflow:visible}',
    '.stroke-text__stroke,.stroke-text__fill{-webkit-user-select:none;user-select:none}',
    '.stroke-text__sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;',
    'clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}'
  ].join('');
  var stSeq = 0;

  function stEl(name, attrs) {
    var el = document.createElementNS(SVG_NS, name);
    if (attrs) for (var k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }

  function StrokeText(root, o) {
    o = o || {};
    this.root = root;
    this.o = {
      text: o.text != null ? String(o.text) : (root.textContent || '').trim(),
      strokeColor: o.strokeColor || '#A78BFA',
      fillColor: o.fillColor || 'currentColor',
      strokeWidth: o.strokeWidth != null ? o.strokeWidth : 1.4,
      drawDuration: o.drawDuration != null ? o.drawDuration : 1.6,
      fillDelay: o.fillDelay != null ? o.fillDelay : 0.2,
      stagger: o.stagger != null ? o.stagger : 0.05,
      ease: o.ease || 'power2.out',
      trigger: o.trigger || 'mount',          // mount / scroll / hover / loop
      fillMode: o.fillMode || 'wipe',        // wipe / fade / none
      wipeFrom: o.wipeFrom || 'left',         // left / right / top / bottom
      fontSize: o.fontSize != null ? o.fontSize : 128,
      fontWeight: o.fontWeight != null ? o.fontWeight : 800,
      fontFamily: o.fontFamily || 'inherit',
      letterSpacing: o.letterSpacing != null ? o.letterSpacing : -4,
      reverse: !!o.reverse,
      shadow: !!o.shadow,
      shadowColor: o.shadowColor || null,
      hoverRedraw: !!o.hoverRedraw
    };
    this.uid = 'stroke-text-' + (++stSeq);
    this.chars = Array.from(this.o.text);
    this.dash = Math.max(this.o.fontSize * 7, 200);
    this.raf = 0;
    this.box = null;
    this.played = false;
    this.build();
  }

  StrokeText.prototype.textStyle = function () {
    var o = this.o;
    var fam = o.fontFamily;
    if (fam === 'inherit') {
      fam = global.getComputedStyle(this.root).fontFamily || 'inherit';
    }
    return 'font-family:' + fam + ';font-size:' + o.fontSize + 'px;font-weight:' + o.fontWeight +
      ';letter-spacing:' + o.letterSpacing + 'px';
  };

  StrokeText.prototype.build = function () {
    var o = this.o, root = this.root, self = this;
    var uid = this.uid;

    if (!document.getElementById('reactbits-native-styles')) {
      var st = document.createElement('style');
      st.id = 'reactbits-native-styles';
      st.textContent = ST_CSS;
      document.head.appendChild(st);
    }

    root.textContent = '';

    var wrap = document.createElement('span');
    wrap.className = 'stroke-text' + (o.trigger === 'hover' ? ' stroke-text--hover' : '');

    var svg = stEl('svg', { 'class': 'stroke-text__svg', 'aria-hidden': 'true', focusable: 'false' });
    var defs = stEl('defs');
    var clip = stEl('clipPath', { id: uid + '-wipe' });
    this.wipeRect = stEl('rect', { x: 0, y: 0, width: 0, height: 0 });
    clip.appendChild(this.wipeRect);
    defs.appendChild(clip);
    svg.appendChild(defs);

    var style = this.textStyle();
    this.strokes = [];
    this.fills = [];

    var fillG = stEl('g', { 'class': 'stroke-text__fill' });
    if (o.fillMode === 'wipe') fillG.setAttribute('clip-path', 'url(#' + uid + '-wipe)');
    var strokeG = stEl('g', { 'class': 'stroke-text__stroke' });

    this.chars.forEach(function (ch, i) {
      var f = stEl('text', { x: 0, y: 0 });
      f.setAttribute('style', style);
      f.style.fill = o.fillColor;
      f.textContent = ch;
      fillG.appendChild(f);
      self.fills.push(f);

      var s = stEl('text', { x: 0, y: 0 });
      s.setAttribute('style', style);
      s.style.fill = 'none';
      s.style.stroke = o.strokeColor;
      s.style.strokeWidth = o.strokeWidth;
      s.style.strokeLinejoin = 'round';
      s.style.strokeLinecap = 'round';
      s.style.strokeDasharray = self.dash;
      s.style.strokeDashoffset = self.dash;
      s.textContent = ch;
      strokeG.appendChild(s);
      self.strokes.push(s);
    });

    // 投影层（可选）：填充落下时从贴地抬起来
    this.drop = null;
    if (o.shadow && o.fillMode !== 'none') {
      this.drop = stEl('g', { 'class': 'stroke-text__shadow' });
      this.chars.forEach(function (ch) {
        var d = stEl('text', { x: 0, y: 0 });
        d.setAttribute('style', style);
        d.style.fill = o.shadowColor || o.strokeColor;
        d.style.opacity = 0;
        d.textContent = ch;
        self.drop.appendChild(d);
      });
      svg.insertBefore(this.drop, fillG);
    }

    svg.appendChild(fillG);
    svg.appendChild(strokeG);

    var sr = document.createElement('span');
    sr.className = 'stroke-text__sr';
    sr.textContent = o.text;

    wrap.appendChild(svg);
    wrap.appendChild(sr);
    root.appendChild(wrap);

    this.wrap = wrap;
    this.svg = svg;

    this.measure();

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { self.measure(); }, function () {});
    }
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(function () { self.measure(); });
      this.ro.observe(root);
    }

    this.bind();
  };

  /* 量出整串的包围盒与每个字的起始 x，定位逐字 <text> */
  StrokeText.prototype.measure = function () {
    var o = this.o, svg = this.svg;
    if (!svg || !svg.isConnected) return;
    var m = stEl('text', { x: 0, y: 0 });
    m.setAttribute('style', this.textStyle());
    m.style.visibility = 'hidden';
    m.textContent = o.text;
    svg.appendChild(m);

    var bbox;
    try { bbox = m.getBBox(); } catch (e) { bbox = null; }
    if (!bbox || !bbox.width) { svg.removeChild(m); return; }

    var xs = [], i;
    for (i = 0; i < this.chars.length; i++) {
      try { xs.push(m.getStartPositionOfChar(i).x); }
      catch (e2) { xs.push(bbox.x + bbox.width * i / this.chars.length); }
    }
    svg.removeChild(m);

    var pad = Math.max(o.strokeWidth, o.fontSize * 0.1);
    this.box = {
      x: bbox.x - pad, y: bbox.y - pad,
      width: bbox.width + pad * 2, height: bbox.height + pad * 2
    };

    for (i = 0; i < this.chars.length; i++) {
      this.strokes[i].setAttribute('x', xs[i]);
      this.fills[i].setAttribute('x', xs[i]);
      if (this.drop) this.drop.children[i].setAttribute('x', xs[i]);
    }

    svg.setAttribute('viewBox', [this.box.x, this.box.y, this.box.width, this.box.height].join(' '));
    this.wrap.style.setProperty('--stroke-text-width', this.box.width + 'px');

    if (this.played) this.setEnd(); else this.setStart();
  };

  StrokeText.prototype.wipeFrames = function () {
    var b = this.box, from = this.o.wipeFrom;
    var end = { x: b.x, y: b.y, width: b.width, height: b.height };
    if (from === 'right') return { start: { x: b.x + b.width, y: b.y, width: 0, height: b.height }, end: end };
    if (from === 'top') return { start: { x: b.x, y: b.y, width: b.width, height: 0 }, end: end };
    if (from === 'bottom') return { start: { x: b.x, y: b.y + b.height, width: b.width, height: 0 }, end: end };
    return { start: { x: b.x, y: b.y, width: 0, height: b.height }, end: end };
  };

  function setRect(r, f) {
    r.setAttribute('x', f.x); r.setAttribute('y', f.y);
    r.setAttribute('width', Math.max(0, f.width)); r.setAttribute('height', Math.max(0, f.height));
  }

  StrokeText.prototype.setStart = function () {
    var o = this.o, i;
    for (i = 0; i < this.strokes.length; i++) {
      this.strokes[i].style.strokeDashoffset = this.dash;
      this.strokes[i].style.strokeOpacity = 1;
    }
    if (o.fillMode === 'wipe') {
      for (i = 0; i < this.fills.length; i++) this.fills[i].style.opacity = 1;
      setRect(this.wipeRect, this.wipeFrames().start);
    } else if (o.fillMode === 'fade') {
      for (i = 0; i < this.fills.length; i++) this.fills[i].style.opacity = 0;
    }
    if (this.drop) {
      for (i = 0; i < this.drop.children.length; i++) this.drop.children[i].style.opacity = 0;
    }
  };

  StrokeText.prototype.setEnd = function () {
    var o = this.o, i;
    for (i = 0; i < this.strokes.length; i++) {
      this.strokes[i].style.strokeDashoffset = 0;
      this.strokes[i].style.strokeOpacity = 1;
    }
    if (o.fillMode === 'wipe') {
      for (i = 0; i < this.fills.length; i++) this.fills[i].style.opacity = 1;
      setRect(this.wipeRect, this.wipeFrames().end);
    } else if (o.fillMode === 'fade') {
      for (i = 0; i < this.fills.length; i++) this.fills[i].style.opacity = 1;
    }
    if (this.drop) {
      for (i = 0; i < this.drop.children.length; i++) this.drop.children[i].style.opacity = .5;
    }
  };

  StrokeText.prototype.play = function () {
    var self = this, o = this.o;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.setStart();
    this.played = true;

    var n = this.chars.length;
    var fillOn = o.fillMode !== 'none';
    var useWipe = fillOn && o.fillMode === 'wipe';
    var fillDur = Math.max(0.4, o.drawDuration * 0.5);
    var ease = ST_EASE[o.ease] || ST_EASE['power2.out'];
    var inOut = ST_EASE['power2.inOut'];
    var frames = this.wipeFrames();
    var span = Math.max(0, n - 1) * o.stagger;
    var fillAt = o.drawDuration + span + o.fillDelay;
    var total = fillAt + fillDur + 0.02;
    var t0 = performance.now();
    var lift = o.fontSize * 0.06;

    function order(i) { return o.reverse ? n - 1 - i : i; }

    function frame(now) {
      var t = (now - t0) / 1000, i, p, e;

      for (i = 0; i < n; i++) {
        p = clamp((t - order(i) * o.stagger) / o.drawDuration, 0, 1);
        self.strokes[i].style.strokeDashoffset = self.dash * (1 - ease(p));
      }

      if (useWipe) {
        p = clamp((t - fillAt) / fillDur, 0, 1);
        e = inOut(p);
        setRect(self.wipeRect, {
          x: frames.start.x + (frames.end.x - frames.start.x) * e,
          y: frames.start.y + (frames.end.y - frames.start.y) * e,
          width: frames.start.width + (frames.end.width - frames.start.width) * e,
          height: frames.start.height + (frames.end.height - frames.start.height) * e
        });
      } else if (fillOn) {
        for (i = 0; i < n; i++) {
          p = clamp((t - fillAt - order(i) * o.stagger) / fillDur, 0, 1);
          self.fills[i].style.opacity = 1 - Math.pow(1 - p, 3);
        }
      }

      if (self.drop && fillOn) {
        p = clamp((t - fillAt - fillDur * 0.3) / (fillDur * 1.4), 0, 1);
        e = 1 - Math.pow(1 - p, 4);
        for (i = 0; i < self.drop.children.length; i++) {
          self.drop.children[i].style.opacity = 0.5 * e;
          self.drop.children[i].setAttribute('transform', 'translate(' + (lift * e) + ',' + (lift * e) + ')');
        }
      }

      if (t < total) {
        self.raf = requestAnimationFrame(frame);
      } else {
        self.raf = 0;
        self.setEnd();
        if (o.trigger === 'loop') {
          self.loopTimer = setTimeout(function () { self.play(); }, 900);
        }
      }
    }

    this.raf = requestAnimationFrame(frame);
  };

  StrokeText.prototype.bind = function () {
    var self = this, o = this.o;

    if (!MOTION_OK) { this.setEnd(); this.played = true; return; }

    if (o.trigger === 'hover') {
      this.setEnd();
      this.played = true;              // 初始就是终态，量尺重算时别退回起始态
      this.onEnter = function () { self.play(); };
      this.root.addEventListener('pointerenter', this.onEnter);
      return;
    }

    if (o.trigger === 'scroll' && typeof IntersectionObserver !== 'undefined') {
      // 已经在视口里就立刻播，不等观察器回调（首屏标题、无头环境都靠这条）
      var r = this.root.getBoundingClientRect();
      var vh = global.innerHeight || document.documentElement.clientHeight || 0;
      if (r.top < vh * 0.82 && r.bottom > 0) { this.play(); return; }
      this.io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            self.io.disconnect();
            self.io = null;
            self.play();
          }
        });
      }, { rootMargin: '0px 0px -18% 0px', threshold: 0.1 });
      this.io.observe(this.root);
    } else {
      this.play();
    }

    if (o.hoverRedraw) {
      this.onEnter = function () {
        if (self.raf || !self.played) return;
        self.play();
      };
      this.root.addEventListener('pointerenter', this.onEnter);
    }
  };

  StrokeText.prototype.destroy = function () {
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.loopTimer) clearTimeout(this.loopTimer);
    if (this.io) this.io.disconnect();
    if (this.ro) this.ro.disconnect();
    if (this.onEnter) this.root.removeEventListener('pointerenter', this.onEnter);
    this.root.textContent = this.o.text;
    this.root.__strokeText = null;
  };

  /* ==========================================================
     SplitText（逐字拆分 → 交错入场）
     移植自 reactbits.dev 的 SplitText。
     GSAP + SplitText 插件换成：自己拆 <span> + rAF 补间；悬停弹簧物理原样保留。
     ========================================================== */
  var SP_STIFFNESS = 180, SP_DAMPING = 19, SP_KICK = 0.024;

  var SP_EASE = {
    'none': function (t) { return t; },
    'power1.out': function (t) { return 1 - (1 - t) * (1 - t); },
    'power2.out': function (t) { return 1 - Math.pow(1 - t, 3); },
    'power3.out': function (t) { return 1 - Math.pow(1 - t, 4); },
    'power1.in': function (t) { return t * t; },
    'power2.in': function (t) { return t * t * t; },
    'power3.in': function (t) { return t * t * t * t; },
    'power1.inOut': function (t) { return t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; },
    'power2.inOut': function (t) { return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; },
    'expo.out': function (t) { return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t); },
    'back.out(1.6)': function (t) { var c1 = 1.6, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
    // 波浪：先冲过头再回落
    'wave': function (t) { return 1 - Math.cos(t * Math.PI * 1.5) * Math.pow(1 - t, 1.2); }
  };

  var SP_CSS = [
    '.split-parent{display:inline-block;white-space:normal;word-wrap:break-word}',
    '.js .split-parent{visibility:hidden}',
    '.js .split-parent.split-ready{visibility:visible}',
    '.split-char,.split-word{display:inline-block;white-space:pre}',
    '.split-mask{display:inline-block;overflow:hidden;vertical-align:top}'
  ].join('');

  function spEffect(effect, em) {
    switch (effect) {
      case 'fade':
        return { from: { opacity: 0 }, to: { opacity: 1 }, ease: 'power2.inOut' };
      case 'blur':
        return {
          from: { opacity: 0, blur: Math.round(em * 1.4) / 10 },
          to: { opacity: 1, blur: 0 }, ease: 'power2.out'
        };
      case 'flip':
        return {
          from: { perspective: em * 6, origin: '50% 100%', opacity: 0, rotationX: -90 },
          to: { perspective: em * 6, origin: '50% 100%', opacity: 1, rotationX: 0 }, ease: 'power3.out'
        };
      case 'pop':
        return { from: { opacity: 0, scale: 0 }, to: { opacity: 1, scale: 1 }, ease: 'back.out(1.6)' };
      case 'skew':
        return {
          from: { origin: '50% 100%', opacity: 0, x: -em * 0.4, skewX: -24 },
          to: { origin: '50% 100%', opacity: 1, x: 0, skewX: 0 }, ease: 'expo.out'
        };
      case 'wave':
        return { from: { opacity: 0, y: em * 0.45 }, to: { opacity: 1, y: 0 }, ease: 'wave' };
      default:
        return { from: { opacity: 0, y: 40 }, to: { opacity: 1, y: 0 }, ease: 'power3.out' };
    }
  }

  /* 逐片延迟：start / end / center / edges / random（固定伪随机，每次重播顺序一致） */
  function spDistribute(n, from, each) {
    var out = [], i, mid = (n - 1) / 2;
    for (i = 0; i < n; i++) {
      var rank = i;
      if (from === 'end') rank = n - 1 - i;
      else if (from === 'center') rank = Math.abs(i - mid);
      else if (from === 'edges') rank = mid - Math.abs(i - mid);
      else if (from === 'random') rank = (i * 7919 + 13) % n;
      out.push(rank * each);
    }
    return out;
  }

  function spParseColor(c) {
    if (!c) return null;
    var probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden;color:' + c;
    (document.body || document.documentElement).appendChild(probe);
    var v = global.getComputedStyle(probe).color;
    probe.remove();
    var m = /rgba?\(([^)]+)\)/.exec(v || '');
    if (!m) return null;
    var p = m[1].split(',').map(parseFloat);
    return [p[0], p[1], p[2]];
  }

  function spMix(a, b, t) {
    if (!a || !b) return null;
    return 'rgb(' + Math.round(a[0] + (b[0] - a[0]) * t) + ',' +
      Math.round(a[1] + (b[1] - a[1]) * t) + ',' +
      Math.round(a[2] + (b[2] - a[2]) * t) + ')';
  }

  function spLerp(a, b, e) {
    var out = {}, k;
    for (k in a) {
      var av = a[k], bv = k in b ? b[k] : a[k];
      out[k] = (typeof av === 'number' && typeof bv === 'number') ? av + (bv - av) * e : (e < 1 ? av : bv);
    }
    for (k in b) if (!(k in out)) out[k] = b[k];
    return out;
  }

  function SplitText(root, o) {
    o = o || {};
    this.root = root;
    this.o = {
      text: o.text != null ? String(o.text) : (root.textContent || '').trim(),
      delay: o.delay != null ? o.delay : 50,            // 每片间隔 ms
      duration: o.duration != null ? o.duration : 1.25, // 每片时长 s
      ease: o.ease || null,
      splitType: o.splitType || 'chars',                // chars / words
      effect: o.effect || 'rise',                       // rise/fade/blur/flip/pop/skew/wave
      from: o.from || null,
      to: o.to || null,
      threshold: o.threshold != null ? o.threshold : 0.1,
      rootMargin: o.rootMargin != null ? o.rootMargin : '-100px',
      staggerFrom: o.staggerFrom || 'start',
      mask: !!o.mask,
      trigger: o.trigger || 'view',                     // view / load / hover / click
      loop: !!o.loop,
      loopDelay: o.loopDelay != null ? o.loopDelay : 1.5,
      hoverEffect: o.hoverEffect || 'none',             // none / lift / wave / repel
      hoverLift: o.hoverLift != null ? o.hoverLift : null,     // 位移幅度（em 倍数）
      hoverRadius: o.hoverRadius != null ? o.hoverRadius : null, // 影响半径（em 倍数）
      accentColor: o.accentColor || null
    };
    this.raf = 0;
    this.springRaf = 0;
    this.busy = false;
    this.revealed = false;
    this.centers = null;
    this.springs = [];
    this.kicks = [];
    this.pointer = { x: 0, y: 0, inside: false };
    this.build();
  }

  SplitText.prototype.build = function () {
    var o = this.o, root = this.root, self = this;

    if (!document.getElementById('reactbits-native-styles')) {
      var st = document.createElement('style');
      st.id = 'reactbits-native-styles';
      st.textContent = ST_CSS;
      document.head.appendChild(st);
    }
    if (!document.getElementById('reactbits-native-split-styles')) {
      var st2 = document.createElement('style');
      st2.id = 'reactbits-native-split-styles';
      st2.textContent = SP_CSS;
      document.head.appendChild(st2);
    }

    var em = parseFloat(global.getComputedStyle(root).fontSize) || 16;
    this.em = em;

    var custom = !!(o.from || o.to);
    var look = spEffect(o.effect, em);
    this.fromVars = custom ? Object.assign({ opacity: 0, y: 40 }, o.from || {}) : look.from;
    this.toVars = custom ? Object.assign({ opacity: 1, y: 0 }, o.to || {}) : look.to;
    this.easeName = o.ease || (custom ? 'power3.out' : look.ease);
    this.ease = SP_EASE[this.easeName] || SP_EASE['power3.out'];

    // 拆字
    root.textContent = '';
    root.classList.add('split-parent');
    root.style.display = 'inline-block';
    var clip = o.hoverEffect === 'none' && (custom || o.effect === 'rise' || o.effect === 'fade');
    root.style.overflow = clip ? 'hidden' : 'visible';
    if (o.trigger === 'click') root.style.cursor = 'pointer';

    var units = o.splitType === 'words' ? o.text.split(/(\s+)/) : Array.from(o.text);
    var pieces = [], movers = [];
    var frag = document.createDocumentFragment();

    units.forEach(function (unit) {
      if (!unit) return;
      if (/^\s+$/.test(unit)) { frag.appendChild(document.createTextNode(unit)); return; }
      var piece = document.createElement('span');
      piece.className = o.splitType === 'words' ? 'split-word' : 'split-char';
      piece.textContent = unit;
      piece.style.willChange = 'transform,opacity';
      if (o.mask) {
        var m = document.createElement('span');
        m.className = 'split-mask';
        m.appendChild(piece);
        frag.appendChild(m);
        movers.push(m);
      } else {
        frag.appendChild(piece);
        movers.push(piece);
      }
      pieces.push(piece);
    });

    root.appendChild(frag);
    this.pieces = pieces;
    this.movers = movers;
    this.order = spDistribute(pieces.length, o.staggerFrom, o.delay / 1000);

    // 强调色：从 accent 渐变回文字本色
    this.baseColor = spParseColor(global.getComputedStyle(root).color);
    this.accentColor = o.accentColor ? spParseColor(o.accentColor) : null;

    // 起始态：先摆好 from，避免首帧闪一下终态
    for (var i = 0; i < pieces.length; i++) this.apply(i, this.fromVars);
    root.classList.add('split-ready');

    if (!MOTION_OK) {
      this.settle();
      this.revealed = true;
      return;
    }

    this.bind();
  };

  SplitText.prototype.apply = function (i, v) {
    var el = this.pieces[i], s = el.style;
    if (v.perspective != null) s.transformPerspective = v.perspective + 'px';
    if (v.origin) s.transformOrigin = v.origin;
    if (v.opacity != null) s.opacity = v.opacity;
    var tf = '';
    if (v.x || v.y) tf += 'translate(' + (v.x || 0).toFixed(2) + 'px,' + (v.y || 0).toFixed(2) + 'px)';
    if (v.scale != null) tf += ' scale(' + v.scale.toFixed(4) + ')';
    if (v.skewX != null) tf += ' skewX(' + v.skewX.toFixed(2) + 'deg)';
    if (v.rotationX != null) tf += ' rotateX(' + v.rotationX.toFixed(2) + 'deg)';
    s.transform = tf || 'none';
    if (v.blur != null) s.filter = v.blur > 0.05 ? 'blur(' + v.blur.toFixed(2) + 'px)' : 'none';
    if (v.color) s.color = v.color;
  };

  /* 收尾：落到终态并清掉 will-change / filter，省一层合成 */
  SplitText.prototype.settle = function () {
    for (var i = 0; i < this.pieces.length; i++) {
      this.apply(i, this.toVars);
      var s = this.pieces[i].style;
      s.willChange = '';
      s.filter = '';
      if (this.accentColor) s.color = '';
    }
  };

  SplitText.prototype.run = function (dir, done) {
    var self = this, o = this.o;
    var n = this.pieces.length;
    if (!n) { if (done) done(); return; }

    var from = dir === 'in' ? this.fromVars : this.toVars;
    var to = dir === 'in' ? this.toVars : this.fromVars;
    var dur = dir === 'in' ? o.duration : Math.max(0.35, o.duration * 0.55);
    var ease = dir === 'in' ? this.ease : SP_EASE['power2.in'];
    var total = dur + (n - 1) * o.delay / 1000;
    var t0 = performance.now();

    if (this.raf) cancelAnimationFrame(this.raf);
    this.busy = true;

    function frame(now) {
      var t = (now - t0) / 1000;
      for (var i = 0; i < n; i++) {
        var p = clamp((t - self.order[i]) / dur, 0, 1);
        var v = spLerp(from, to, ease(p));
        if (self.accentColor) {
          if (dir === 'in') {
            var pa = clamp((t - self.order[i] - dur * 0.3) / (dur * 0.7), 0, 1);
            v.color = spMix(self.accentColor, self.baseColor, SP_EASE['power1.inOut'](pa));
          } else {
            v.color = spMix(self.baseColor, self.accentColor, SP_EASE['power1.in'](p));
          }
        }
        self.apply(i, v);
      }
      if (t < total) {
        self.raf = requestAnimationFrame(frame);
      } else {
        self.raf = 0;
        self.busy = false;
        if (dir === 'in') { self.settle(); self.revealed = true; }
        if (done) done();
      }
    }

    this.raf = requestAnimationFrame(frame);
  };

  SplitText.prototype.cycle = function () {
    var self = this;
    if (this.busy || !this.revealed || !this.pieces.length) return;
    this.run('out', function () {
      self.run('in', function () { self.queue(); });
    });
  };

  SplitText.prototype.queue = function () {
    var self = this;
    if (this.loopTimer) clearTimeout(this.loopTimer);
    if (this.o.loop) {
      this.loopTimer = setTimeout(function () { self.cycle(); }, this.o.loopDelay * 1000);
    }
  };

  SplitText.prototype.bind = function () {
    var self = this, o = this.o;

    var start = function () {
      self.run('in', function () { self.queue(); });
    };

    if (o.trigger === 'load') {
      start();
    } else {
      // 已在视口里就直接播，不等观察器回调
      var r = this.root.getBoundingClientRect();
      var vh = global.innerHeight || document.documentElement.clientHeight || 0;
      var m = /^(-?\d+(?:\.\d+)?)(px|em|rem|%)?$/.exec(o.rootMargin);
      var mv = m ? parseFloat(m[1]) : 0;
      var mu = m ? (m[2] || 'px') : 'px';
      var px = mu === 'px' ? mv : (mu === 'em' || mu === 'rem') ? mv * 16 : mv / 100 * vh;
      if (r.top < vh + px && r.bottom > 0) {
        start();
      } else if (typeof IntersectionObserver !== 'undefined') {
        this.io = new IntersectionObserver(function (entries) {
          entries.forEach(function (en) {
            if (en.isIntersecting) {
              self.io.disconnect();
              self.io = null;
              start();
            }
          });
        }, { threshold: o.threshold, rootMargin: '0px 0px ' + px + 'px 0px' });
        this.io.observe(this.root);
      } else {
        start();
      }
    }

    if (o.trigger === 'hover' || o.hoverEffect !== 'none') {
      this.onEnter = function (e) {
        self.locate(e);
        self.pointer.inside = true;
        if (o.trigger === 'hover') self.cycle();
        if (o.hoverEffect === 'none') return;
        self.measureCenters();
        if (o.hoverEffect === 'wave') {
          var now = performance.now();
          var speed = self.em * 9;
          var velocity = (self.em * 0.16) / SP_KICK;
          self.centers.forEach(function (c, index) {
            self.kicks.push({ index: index, velocity: velocity, at: now + (Math.abs(c.x - self.pointer.x) / speed) * 1000 });
          });
        }
        self.wake();
      };
      this.onMove = function (e) {
        self.locate(e);
        self.pointer.inside = true;
        if (!self.revealed || (o.hoverEffect !== 'lift' && o.hoverEffect !== 'repel')) return;
        if (!self.centers) self.measureCenters();
        self.wake();
      };
      this.onLeave = function () { self.pointer.inside = false; self.wake(); };
      this.root.addEventListener('pointerenter', this.onEnter);
      this.root.addEventListener('pointermove', this.onMove);
      this.root.addEventListener('pointerleave', this.onLeave);
    }

    if (o.trigger === 'click') {
      this.onClick = function () { self.cycle(); };
      this.root.addEventListener('click', this.onClick);
    }
  };

  SplitText.prototype.locate = function (e) {
    var box = this.root.getBoundingClientRect();
    this.pointer.x = e.clientX - box.left;
    this.pointer.y = e.clientY - box.top;
  };

  SplitText.prototype.measureCenters = function () {
    var self = this;
    var box = this.root.getBoundingClientRect();
    this.centers = this.movers.map(function (node, i) {
      var rect = node.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2 - box.left,
        y: rect.top + rect.height / 2 - box.top - (self.springs[i] ? self.springs[i].y : 0)
      };
    });
  };

  SplitText.prototype.wake = function () {
    if (this.springRaf) return;
    this.last = performance.now();
    var self = this;
    this.springRaf = requestAnimationFrame(function (now) { self.tick(now); });
  };

  SplitText.prototype.tick = function (now) {
    var self = this, o = this.o;
    this.springRaf = 0;
    var dt = Math.min(0.032, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    var mode = o.hoverEffect;
    var field = mode === 'lift' || mode === 'repel';
    var spots = field && this.pointer.inside && this.revealed ? this.centers : null;
    // repel 默认影响范围更大、推得更远，不然 38px 的字几乎看不出被推开
    var radius = this.em * (o.hoverRadius != null ? o.hoverRadius : (mode === 'repel' ? 1.9 : 1.15));
    var amp = this.em * (o.hoverLift != null ? o.hoverLift : (mode === 'repel' ? 0.42 : 0.2));
    var moving = false;

    for (var k = this.kicks.length - 1; k >= 0; k--) {
      if (now < this.kicks[k].at) continue;
      var sp = this.springs[this.kicks[k].index];
      if (sp) sp.vy -= this.kicks[k].velocity;
      this.kicks.splice(k, 1);
    }

    this.movers.forEach(function (node, i) {
      var spring = self.springs[i] || (self.springs[i] = { x: 0, y: 0, vx: 0, vy: 0 });
      var spot = spots ? spots[i] : null;
      var tx = 0, ty = 0;

      if (spot) {
        var ddx = spot.x - self.pointer.x;
        var ddy = spot.y - self.pointer.y;
        var nx = ddx / radius;
        var ny = ddy / (mode === 'repel' ? radius : radius * 1.4);
        var fall = Math.exp(-(nx * nx + ny * ny) * 0.5);
        if (mode === 'repel') {
          // 双向排斥：朝「字心 − 光标」的方向把字推走
          var len = Math.sqrt(ddx * ddx + ddy * ddy) || 1;
          tx = (ddx / len) * amp * fall;
          ty = (ddy / len) * amp * fall;
        } else {
          ty = -amp * fall;                 // lift：靠近就向上抬起
        }
      }

      spring.vx += (SP_STIFFNESS * (tx - spring.x) - SP_DAMPING * spring.vx) * dt;
      spring.vy += (SP_STIFFNESS * (ty - spring.y) - SP_DAMPING * spring.vy) * dt;
      spring.x += spring.vx * dt;
      spring.y += spring.vy * dt;

      if (Math.abs(tx - spring.x) < 0.02 && Math.abs(ty - spring.y) < 0.02 &&
          Math.abs(spring.vx) < 0.05 && Math.abs(spring.vy) < 0.05) {
        spring.x = tx; spring.y = ty;
        spring.vx = 0; spring.vy = 0;
      } else {
        moving = true;
      }

      node.style.translate = (Math.abs(spring.x) > 0.01 || Math.abs(spring.y) > 0.01)
        ? spring.x.toFixed(2) + 'px ' + spring.y.toFixed(2) + 'px' : '';
    });

    if (moving || this.kicks.length) {
      this.springRaf = requestAnimationFrame(function (t) { self.tick(t); });
    }
  };

  SplitText.prototype.destroy = function () {
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.springRaf) cancelAnimationFrame(this.springRaf);
    if (this.loopTimer) clearTimeout(this.loopTimer);
    if (this.io) this.io.disconnect();
    if (this.onEnter) this.root.removeEventListener('pointerenter', this.onEnter);
    if (this.onMove) this.root.removeEventListener('pointermove', this.onMove);
    if (this.onLeave) this.root.removeEventListener('pointerleave', this.onLeave);
    if (this.onClick) this.root.removeEventListener('click', this.onClick);
    this.movers.forEach(function (node) { node.style.translate = ''; });
    this.root.textContent = this.o.text;
    this.root.classList.remove('split-parent', 'split-ready');
    this.root.__splitText = null;
  };

  /* ==========================================================
     自动初始化（读 data-* 属性）
     ========================================================== */
  function num(el, key, dflt) {
    var v = el.dataset[key];
    return v === undefined || v === '' ? dflt : parseFloat(v);
  }

  function init(scope) {
    scope = scope || document;

    scope.querySelectorAll('[data-glare]').forEach(function (el) {
      if (el.__glareHover) return;
      el.__glareHover = new GlareHover(el, {
        mode: el.dataset.glareMode || 'hover',
        variant: el.dataset.glareVariant || 'streak',
        glareColor: el.dataset.glareColor || '#ffffff',
        glareOpacity: num(el, 'glareOpacity', .5),
        glareAngle: num(el, 'glareAngle', -45),
        glareSize: num(el, 'glareSize', 30),
        softness: num(el, 'glareSoftness', .6),
        blendMode: el.dataset.glareBlend || 'screen',
        rimGlint: el.dataset.glareRim !== 'false',
        transitionDuration: num(el, 'glareDuration', 650)
      });
    });

    scope.querySelectorAll('[data-clickspark]').forEach(function (el) {
      if (el.__clickSpark) return;
      var colors = (el.dataset.clicksparkColors || '#ffffff').split(',').map(function (s) { return s.trim(); });
      el.__clickSpark = new ClickSpark({
        colors: colors,
        size: num(el, 'clicksparkSize', 12),
        radius: num(el, 'clicksparkRadius', 32),
        count: num(el, 'clicksparkCount', 8),
        width: num(el, 'clicksparkWidth', 1.8),
        duration: num(el, 'clicksparkDuration', 560),
        glow: num(el, 'clicksparkGlow', 0),
        easing: el.dataset.clicksparkEasing || 'ease-out',
        target: el === document.body ? document.body : el
      });
    });

    scope.querySelectorAll('[data-stroke-text]').forEach(function (el) {
      if (el.__strokeText) return;
      var d = el.dataset;
      el.__strokeText = new StrokeText(el, {
        text: d.strokeText || (el.textContent || '').trim(),
        strokeColor: d.strokeColor || '#A78BFA',
        fillColor: d.strokeFill || 'currentColor',
        strokeWidth: num(el, 'strokeWidth', 1.4),
        drawDuration: num(el, 'strokeDraw', 1.6),
        fillDelay: num(el, 'strokeFillDelay', 0.2),
        stagger: num(el, 'strokeStagger', 0.05),
        ease: d.strokeEase || 'power2.out',
        trigger: d.strokeTrigger || 'mount',
        fillMode: d.strokeFillMode || 'wipe',
        wipeFrom: d.strokeWipeFrom || 'left',
        fontSize: num(el, 'strokeSize', 128),
        fontWeight: d.strokeWeight || 800,
        letterSpacing: num(el, 'strokeSpacing', -4),
        reverse: d.strokeReverse === 'true',
        shadow: d.strokeShadow === 'true',
        shadowColor: d.strokeShadowColor || null,
        hoverRedraw: d.strokeHoverRedraw === 'true'
      });
    });

    scope.querySelectorAll('[data-split-text]').forEach(function (el) {
      if (el.__splitText) return;
      var d = el.dataset;
      try {
        el.__splitText = new SplitText(el, {
          text: d.splitText || (el.textContent || '').trim(),
          effect: d.splitEffect || 'rise',
          delay: num(el, 'splitDelay', 50),
          duration: num(el, 'splitDuration', 1.25),
          ease: d.splitEase || null,
          splitType: d.splitType || 'chars',
          threshold: num(el, 'splitThreshold', 0.1),
          rootMargin: d.splitRootMargin != null ? d.splitRootMargin : '-100px',
          staggerFrom: d.splitStaggerFrom || 'start',
          mask: d.splitMask === 'true',
          trigger: d.splitTrigger || 'view',
          loop: d.splitLoop === 'true',
          loopDelay: num(el, 'splitLoopDelay', 1.5),
          hoverEffect: d.splitHover || 'none',
          hoverLift: d.splitHoverLift != null && d.splitHoverLift !== '' ? parseFloat(d.splitHoverLift) : null,
          hoverRadius: d.splitHoverRadius != null && d.splitHoverRadius !== '' ? parseFloat(d.splitHoverRadius) : null,
          accentColor: d.splitAccent || null
        });
      } catch (e) {
        // 拆字失败就退回普通文本，别把标题藏没了
        el.classList.add('split-ready');
        if (global.console) console.warn('[SplitText]', e);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { init(); });
  } else {
    init();
  }

  global.ReactBitsNative = {
    GlareHover: GlareHover,
    ClickSpark: ClickSpark,
    StrokeText: StrokeText,
    SplitText: SplitText,
    init: init
  };
})(window);
