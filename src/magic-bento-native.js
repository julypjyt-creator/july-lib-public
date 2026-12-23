/*!
 * magic-bento-native.js · v1.0
 * React Bits <MagicBento /> 的零构建原生 JS 移植版（shadcn 版跑不了 React 工程时用这个）
 * 源码移植自 reactbits.dev/components/magic-bento —— MIT + Commons Clause
 *
 * 用法（声明式，零 JS 也行）：
 *   <link rel="stylesheet" href="magic-bento.css">
 *   <script src="magic-bento-native.js"></script>
 *
 *   <div class="magic-bento"
 *        data-magic-bento
 *        data-columns="4" data-row-height="200" data-gap="12" data-radius="20"
 *        data-theme="dark" data-glow="#FF5C28"
 *        data-spotlight="true" data-border-glow="true" data-stars="true"
 *        data-tilt="true" data-magnetism="true" data-click="true" data-intro="true">
 *     <div class="magic-bento__cell" style="grid-column:span 2;grid-row:span 2">
 *       <div class="magic-bento__card">
 *         <div class="magic-bento__content">…自定义内容…</div>
 *       </div>
 *     </div>
 *   </div>
 *
 * 引擎会自动往每张 .magic-bento__card 里注入：
 *   .magic-bento__light（聚光）/ .magic-bento__stars（星尘 canvas）
 *   .magic-bento__rim（内描边）/ .magic-bento__border（追光边框 + 点击波）
 *
 * JS 方式：
 *   var bento = new MagicBentoNative(el, { glowColor:'#FF5C28', enableTilt:true });
 *   bento.set({ enableStars:false });   // 实时改参数
 *   bento.refresh();                    // 内容重绘后重新采集卡片
 *   MagicBentoNative.init();            // 扫描页面上所有 [data-magic-bento]
 *
 * 保留的官方效果：
 *   · 追光边框（border glow，光斑只染 1px 边）
 *   · 卡片内聚光（spotlight，径向渐变跟随指针）
 *   · 点击波（click wave，从点击点扩散的环形光）
 *   · 星尘粒子（stars，canvas，仅在指针附近可见）
 *   · 3D 倾斜 + 磁吸（弹簧阻尼积分，240Hz 子步）
 *   · 入场交错 + 内部图表动画重播（data-motion / data-intro）
 */
(function (global) {
  'use strict';

  var MIN_CELL = 150;
  var MIN_PAIR = 200;
  var STAGGER = 80;
  var TILT = 6;
  var MAGNET = 6;

  var THEMES = {
    dark: {
      '--mb-surface': 'linear-gradient(180deg, #1a1820 0%, #121116 100%)',
      '--mb-edge': 'rgba(255, 255, 255, 0.07)',
      '--mb-highlight': 'rgba(255, 255, 255, 0.06)',
      '--mb-shadow': '0 24px 48px -28px rgba(0, 0, 0, 0.85), 0 8px 18px -12px rgba(0, 0, 0, 0.6)',
      '--mb-tile': 'linear-gradient(180deg, #3a3644 0%, #27242f 100%)',
      '--mb-tile-edge': 'rgba(255, 255, 255, 0.07)',
      '--mb-tile-highlight': 'rgba(255, 255, 255, 0.12)',
      '--mb-tile-shadow': '0 4px 10px -4px rgba(0, 0, 0, 0.7)',
      '--mb-well': 'rgba(255, 255, 255, 0.03)',
      '--mb-well-edge': 'rgba(255, 255, 255, 0.06)',
      '--mb-ink': '#f4f4f5',
      '--mb-muted': 'rgba(244, 244, 245, 0.6)',
      '--mb-faint': 'rgba(244, 244, 245, 0.3)',
      '--mb-line': 'rgba(244, 244, 245, 0.1)',
      '--mb-secondary': '#a1a1aa',
      '--mb-secondary-ink': '#121016',
      '--mb-cursor-stroke': 'rgba(18, 16, 22, 0.9)',
      '--mb-ring': 'rgba(18, 16, 22, 0.85)',
      '--mb-focus': 'rgba(244, 244, 245, 0.5)',
      '--mb-glow-alpha': 0.85,
      '--mb-spot-alpha': 0.07
    },
    light: {
      '--mb-surface': 'linear-gradient(180deg, #ffffff 0%, #f7f7f9 100%)',
      '--mb-edge': 'rgba(24, 24, 27, 0.08)',
      '--mb-highlight': 'rgba(255, 255, 255, 1)',
      '--mb-shadow': '0 24px 48px -30px rgba(24, 24, 27, 0.28), 0 8px 18px -14px rgba(24, 24, 27, 0.16)',
      '--mb-tile': 'linear-gradient(180deg, #ffffff 0%, #f6f6f8 100%)',
      '--mb-tile-edge': 'rgba(24, 24, 27, 0.08)',
      '--mb-tile-highlight': 'rgba(255, 255, 255, 1)',
      '--mb-tile-shadow': '0 4px 10px -5px rgba(24, 24, 27, 0.22)',
      '--mb-well': 'rgba(24, 24, 27, 0.025)',
      '--mb-well-edge': 'rgba(24, 24, 27, 0.06)',
      '--mb-ink': '#18181b',
      '--mb-muted': 'rgba(24, 24, 27, 0.6)',
      '--mb-faint': 'rgba(24, 24, 27, 0.3)',
      '--mb-line': 'rgba(24, 24, 27, 0.08)',
      '--mb-secondary': '#71717a',
      '--mb-secondary-ink': '#ffffff',
      '--mb-cursor-stroke': '#ffffff',
      '--mb-ring': '#ffffff',
      '--mb-focus': 'rgba(24, 24, 27, 0.4)',
      '--mb-glow-alpha': 0.5,
      '--mb-spot-alpha': 0.035
    }
  };

  var INK = { dark: [244, 244, 245], light: [24, 24, 27] };

  var REPLAY = new Set([
    'magic-bento-draw', 'magic-bento-fade', 'magic-bento-grow', 'magic-bento-pop',
    'magic-bento-select', 'magic-bento-wait', 'magic-bento-run', 'magic-bento-check',
    'magic-bento-rail', 'magic-bento-switch-track', 'magic-bento-switch-knob'
  ]);

  var FLOW = new Set([
    'magic-bento-wait', 'magic-bento-run', 'magic-bento-check', 'magic-bento-rail', 'magic-bento-fade'
  ]);

  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }

  function parseRgb(value) {
    if (!value) return null;
    var text = String(value).trim();
    var hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
    if (hex) {
      var full = hex[1].length === 3 ? hex[1].replace(/./g, function (d) { return d + d; }) : hex[1];
      return [0, 2, 4].map(function (i) { return parseInt(full.slice(i, i + 2), 16); });
    }
    var numbers = text.match(/[\d.]+/g);
    if (numbers && numbers.length >= 3 && /^(rgba?\(|[\d.\s,]+$)/i.test(text)) {
      return numbers.slice(0, 3).map(function (c) { return clamp(Math.round(parseFloat(c)), 0, 255); });
    }
    return null;
  }

  function inkFor(rgb) {
    var r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? '#121016' : '#ffffff';
  }

  function finite(animation) {
    var timing = animation.effect && animation.effect.getTiming ? animation.effect.getTiming() : null;
    return timing ? timing.iterations !== Infinity : false;
  }

  function nameOf(animation) { return animation.animationName || ''; }

  function bool(v, dflt) {
    if (v === undefined || v === null || v === '') return dflt;
    if (typeof v === 'boolean') return v;
    return v !== 'false' && v !== '0';
  }

  function num(v, dflt) {
    if (v === undefined || v === null || v === '') return dflt;
    var n = parseFloat(v);
    return isNaN(n) ? dflt : n;
  }

  /* ---------- 单调三次样条：给折线/面积图用（官方 AnalyticsVisual 的曲线） ---------- */
  function curve(values, width, height) {
    var top = 6, bottom = 2;
    var low = Math.min.apply(null, values) * 0.7;
    var high = Math.max.apply(null, values);
    var span = high - low || 1;
    var points = values.map(function (value, index) {
      return [
        (index / (values.length - 1)) * width,
        top + (1 - (value - low) / span) * (height - top - bottom)
      ];
    });
    var count = points.length;
    var slopes = [];
    for (var i = 0; i < count - 1; i++) {
      slopes.push((points[i + 1][1] - points[i][1]) / (points[i + 1][0] - points[i][0]));
    }
    var tangents = points.map(function (_, idx) {
      if (idx === 0) return slopes[0];
      if (idx === count - 1) return slopes[count - 2];
      return slopes[idx - 1] * slopes[idx] > 0 ? (slopes[idx - 1] + slopes[idx]) / 2 : 0;
    });
    for (var j = 0; j < count - 1; j++) {
      if (slopes[j] === 0) { tangents[j] = 0; tangents[j + 1] = 0; continue; }
      var a = tangents[j] / slopes[j];
      var b = tangents[j + 1] / slopes[j];
      var length = a * a + b * b;
      if (length > 9) {
        var scale = 3 / Math.sqrt(length);
        tangents[j] = scale * a * slopes[j];
        tangents[j + 1] = scale * b * slopes[j];
      }
    }
    var line = 'M' + points[0][0].toFixed(2) + ',' + points[0][1].toFixed(2);
    var samples = [];
    for (var k = 0; k < count - 1; k++) {
      var x0 = points[k][0], y0 = points[k][1], x1 = points[k + 1][0], y1 = points[k + 1][1];
      var third = (x1 - x0) / 3;
      var c1 = [x0 + third, y0 + tangents[k] * third];
      var c2 = [x1 - third, y1 - tangents[k + 1] * third];
      line += ' C' + c1[0].toFixed(2) + ',' + c1[1].toFixed(2) + ' ' +
        c2[0].toFixed(2) + ',' + c2[1].toFixed(2) + ' ' + x1.toFixed(2) + ',' + y1.toFixed(2);
      for (var step = 0; step < 12; step++) {
        var t = step / 12, u = 1 - t;
        samples.push([
          u * u * u * x0 + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * x1,
          u * u * u * y0 + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * y1
        ]);
      }
    }
    samples.push(points[count - 1]);
    var area = line + ' L' + width.toFixed(2) + ',' + height.toFixed(2) + ' L0,' + height.toFixed(2) + ' Z';
    return { line: line, area: area, samples: samples };
  }

  function sampleAt(samples, x) {
    var index = 1;
    while (index < samples.length - 1 && samples[index][0] < x) index++;
    var x0 = samples[index - 1][0], y0 = samples[index - 1][1];
    var x1 = samples[index][0], y1 = samples[index][1];
    var t = x1 === x0 ? 0 : clamp((x - x0) / (x1 - x0), 0, 1);
    return y0 + (y1 - y0) * t;
  }

  /* =====================================================================
     引擎
     ===================================================================== */
  function MagicBento(root, options) {
    if (!root) throw new Error('[MagicBento] root is required');
    this.root = root;
    this.cells = [];
    this.cards = [];
    this.canvases = [];
    this.states = [];
    this.entered = false;
    this.cols = 1;
    this.raf = 0;
    this.destroyed = false;
    this._written = [];

    var d = root.dataset || {};
    this.settings = {
      columns: Math.max(1, Math.round(num(options && options.columns, num(d.columns, 4)))),
      rowHeight: num(options && options.rowHeight, num(d.rowHeight, 200)),
      gap: Math.max(0, num(options && options.gap, num(d.gap, 12))),
      radius: Math.max(0, num(options && options.radius, num(d.radius, 20))),
      theme: (options && options.theme) || d.theme || 'dark',
      glowColor: (options && options.glowColor) || d.glow || '',
      textAutoHide: bool(options && options.textAutoHide, bool(d.autohide, true)),
      enableBorderGlow: bool(options && options.enableBorderGlow, bool(d.borderGlow, true)),
      enableSpotlight: bool(options && options.enableSpotlight, bool(d.spotlight, true)),
      spotlightRadius: Math.max(40, num(options && options.spotlightRadius, num(d.spotlightRadius, 300))),
      enableStars: bool(options && options.enableStars, bool(d.stars, false)),
      particleCount: clamp(Math.round(num(options && options.particleCount, num(d.particles, 24))), 0, 120),
      enableTilt: bool(options && options.enableTilt, bool(d.tilt, false)),
      enableMagnetism: bool(options && options.enableMagnetism, bool(d.magnetism, false)),
      clickEffect: bool(options && options.clickEffect, bool(d.click, true)),
      intro: bool(options && options.intro, bool(d.intro, true)),
      disableAnimations: bool(options && options.disableAnimations, bool(d.disableAnimations, false))
    };

    this._init();
  }

  /* 主题：dark / light / auto（auto = 跟随 <html data-theme>，全站切换时不用重建实例） */
  MagicBento.prototype._palette = function () {
    var t = this.settings.theme;
    if (t === 'auto') {
      t = (document.documentElement.getAttribute('data-theme') || 'dark');
    }
    return t === 'light' ? 'light' : 'dark';
  };

  MagicBento.prototype._glow = function () {
    return parseRgb(this.settings.glowColor) || INK[this._palette()];
  };

  /* 把主题变量、网格、尺寸写到 root 上 */
  MagicBento.prototype._applyRoot = function () {
    var s = this.settings;
    var palette = this._palette();
    var glow = this._glow();
    var accent = parseRgb(s.glowColor) || INK[palette];
    var corner = Math.max(0, s.radius);
    var style = this.root.style;
    var theme = THEMES[palette];

    for (var key in theme) style.setProperty(key, theme[key]);
    style.setProperty('--mb-glow-rgb', glow.join(', '));
    style.setProperty('--mb-accent-rgb', accent.join(', '));
    style.setProperty('--mb-accent-ink', inkFor(accent));
    style.setProperty('--mb-radius', corner + 'px');
    style.setProperty('--mb-inner-radius', Math.round(clamp(corner * 0.5, 6, 12)) + 'px');
    style.setProperty('--mb-pad', Math.round(clamp(corner * 0.85, 14, 20)) + 'px');
    style.setProperty('--mb-spot-size', Math.max(40, s.spotlightRadius) + 'px');
    style.setProperty('--mb-border-size', Math.round(Math.max(40, s.spotlightRadius) * 0.75) + 'px');

    var span = Math.max(1, this.cols);
    style.gridTemplateColumns = 'repeat(' + span + ', minmax(0, 1fr))';
    style.gridAutoRows = span === 1 ? 'minmax(' + s.rowHeight + 'px, auto)' : s.rowHeight + 'px';
    style.gap = Math.max(0, s.gap) + 'px';

    if (s.textAutoHide) this.root.setAttribute('data-autohide', '');
    else this.root.removeAttribute('data-autohide');
  };

  /* 采集 cell / card，并注入装饰层 */
  MagicBento.prototype._collect = function () {
    var self = this;
    var cells = Array.prototype.slice.call(this.root.querySelectorAll('.magic-bento__cell'));
    this.cells = cells;
    this.cards = [];
    this.canvases = [];

    cells.forEach(function (cell, index) {
      var card = cell.querySelector('.magic-bento__card');
      if (!card) { self.cards.push(null); self.canvases.push(null); return; }
      self.cards.push(card);

      if (!card.querySelector('.magic-bento__light')) {
        var light = document.createElement('span');
        light.className = 'magic-bento__light';
        card.insertBefore(light, card.firstChild);
      }
      if (!card.querySelector('.magic-bento__stars')) {
        var canvas = document.createElement('canvas');
        canvas.className = 'magic-bento__stars';
        canvas.setAttribute('aria-hidden', 'true');
        var content = card.querySelector('.magic-bento__content');
        if (content) card.insertBefore(canvas, content);
        else card.appendChild(canvas);
      }
      if (!card.querySelector('.magic-bento__rim')) {
        var rim = document.createElement('span');
        rim.className = 'magic-bento__rim';
        card.appendChild(rim);
      }
      if (!card.querySelector('.magic-bento__border')) {
        var border = document.createElement('span');
        border.className = 'magic-bento__border';
        card.appendChild(border);
      }
      self.canvases.push(card.querySelector('.magic-bento__stars'));

      /* 响应式列数：窄了自动降列，span 也要跟着夹 */
      var span = Math.max(1, self.cols);
      var cs = Math.min(span, Math.max(1, Math.round(num(cell.dataset.colSpan, 1))));
      var rs = Math.max(1, Math.round(num(cell.dataset.rowSpan, 1)));
      cell.style.gridColumn = 'span ' + cs;
      cell.style.gridRow = 'span ' + rs;
      void index;
    });

    /* 新卡片补状态 */
    for (var i = this.states.length; i < this.cards.length; i++) {
      this.states.push({
        hot: 0, rx: 0, ry: 0, tx: 0, ty: 0,
        vrx: 0, vry: 0, vtx: 0, vty: 0,
        press: 1, vpress: 0, stars: 0,
        particles: null, active: false, drawn: false, written: {}
      });
    }
    this.states.length = this.cards.length;
    this.dirty = true;
  };

  MagicBento.prototype._init = function () {
    var self = this;
    var s = this.settings;

    this.reduced = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.motion = !s.disableAnimations && !this.reduced;
    this.playIntro = this.motion && s.intro;

    if (this.motion) this.root.setAttribute('data-motion', '');
    else this.root.removeAttribute('data-motion');
    if (this.playIntro) this.root.setAttribute('data-intro', '');
    else this.root.removeAttribute('data-intro');

    this.pointer = { x: -1e5, y: -1e5, inside: false, down: -1 };
    this.light = { x: -1e5, y: -1e5, near: 0, ready: false };
    this.wave = { x: 0, y: 0, t: -1, duration: 1.1, reach: 800 };
    this.rects = [];
    this.bounds = null;
    this.dirty = true;
    this.last = 0;
    this.visible = true;
    this.entered = !this.playIntro;
    this.lastFlow = [];

    this.cols = this._colsFor();
    this._applyRoot();
    this._collect();

    var frame = function (now) { self._frame(now); };
    this._frameFn = frame;

    this._onPointerMove = function (e) {
      self.pointer.x = e.clientX; self.pointer.y = e.clientY;
      self.pointer.inside = true; self._wake();
    };
    this._onPointerOut = function (e) {
      if (e.relatedTarget) return;
      self.pointer.inside = false; self.pointer.down = -1; self._wake();
    };
    this._onPointerDown = function (e) {
      self.pointer.x = e.clientX; self.pointer.y = e.clientY;
      self.pointer.inside = true;
      self.pointer.down = self._cardIndex(e.target);
      self._wake();
    };
    this._release = function () {
      if (self.pointer.down < 0) return;
      self.pointer.down = -1; self._wake();
    };
    this._onScroll = function () { self.dirty = true; self._wake(); };
    this._onClick = function (e) {
      var index = self._cardIndex(e.target);
      if (index < 0) return;
      if (e.detail === 0) {
        var rect = self.cards[index].getBoundingClientRect();
        self._activate(index, rect.left + rect.width / 2, rect.top + rect.height / 2);
      } else self._activate(index, e.clientX, e.clientY);
    };
    this._onKeyDown = function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var card = self.cards[self._cardIndex(e.target)];
      if (!card || e.target !== card || card.tagName === 'A') return;
      e.preventDefault();
      card.click();
    };

    global.addEventListener('pointermove', this._onPointerMove, { passive: true });
    global.addEventListener('pointerdown', this._onPointerDown, { passive: true });
    global.addEventListener('pointerup', this._release, { passive: true });
    global.addEventListener('pointercancel', this._release, { passive: true });
    global.addEventListener('scroll', this._onScroll, { passive: true, capture: true });
    global.addEventListener('resize', this._onScroll, { passive: true });
    document.addEventListener('pointerout', this._onPointerOut);
    this.root.addEventListener('click', this._onClick);
    this.root.addEventListener('keydown', this._onKeyDown);

    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(function () {
        var next = self._colsFor();
        if (next !== self.cols) { self.cols = next; self._applyRoot(); self._collect(); }
        self.dirty = true; self._wake();
      });
      this._ro.observe(this.root);
    }

    /* 入场：进视口才播，stagger 80ms */
    if (this.playIntro && typeof IntersectionObserver !== 'undefined') {
      this._gate = new IntersectionObserver(function (entries, observer) {
        if (!entries.some(function (en) { return en.isIntersecting; })) return;
        observer.disconnect();
        self._enter();
      }, { threshold: 0.15 });
      this._gate.observe(this.root);
    } else {
      this.entered = true;
      this.cells.forEach(function (cell) {
        cell.style.setProperty('--mb-delay', '0ms');
        cell.setAttribute('data-state', 'in');
      });
      if (this.motion && this.root.getAnimations) {
        var all = this.root.getAnimations({ subtree: true });
        for (var i = 0; i < all.length; i++) {
          if (REPLAY.has(nameOf(all[i])) && finite(all[i])) all[i].finish();
        }
      }
    }

    if (typeof IntersectionObserver !== 'undefined') {
      this._vis = new IntersectionObserver(function (entries) {
        self.visible = entries.some(function (en) { return en.isIntersecting; });
        /* 兜底：闸门（threshold 0.15）万一没触发，只要看得见就把入场补上，
           否则 entered 一直是 false，聚光/倾斜/星尘会永久失效 */
        if (self.visible && !self.entered && self.playIntro) self._enter();
        if (self.visible) { self.dirty = true; self._wake(); }
      });
      this._vis.observe(this.root);
    }

    this._wake();
  };

  MagicBento.prototype._colsFor = function () {
    var s = this.settings;
    var width = this.root.clientWidth || 1;
    var cell = function (count) { return (width - s.gap * (count - 1)) / count; };
    if (cell(s.columns) >= MIN_CELL) return s.columns;
    if (s.columns >= 2 && cell(2) >= MIN_PAIR) return 2;
    return 1;
  };

  MagicBento.prototype._cardIndex = function (target) {
    if (!(target instanceof Element)) return -1;
    var card = target.closest('.magic-bento__card');
    return card ? this.cards.indexOf(card) : -1;
  };

  MagicBento.prototype._measure = function () {
    this.dirty = false;
    var self = this;
    this.bounds = this.root.getBoundingClientRect();
    this.rects = this.cells.map(function (cell) { return cell ? cell.getBoundingClientRect() : null; });
    var ratio = Math.min(global.devicePixelRatio || 1, 2);
    this.canvases.forEach(function (canvas, index) {
      var rect = self.rects[index];
      if (!canvas || !rect) return;
      var width = Math.max(1, Math.round(rect.width * ratio));
      var height = Math.max(1, Math.round(rect.height * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width; canvas.height = height;
      }
    });
  };

  MagicBento.prototype._seed = function (index, rect) {
    var count = this.settings.particleCount;
    var state = this.states[index];
    if (state.particles && state.particles.length === count) return state.particles;
    state.particles = [];
    for (var i = 0; i < count; i++) {
      state.particles.push({
        x: Math.random() * rect.width,
        y: Math.random() * rect.height,
        vx: (Math.random() - 0.5) * 6,
        vy: -4 - Math.random() * 10,
        size: 0.6 + Math.random() * 1.1,
        phase: Math.random() * Math.PI * 2,
        rate: 1.2 + Math.random() * 2.4
      });
    }
    return state.particles;
  };

  MagicBento.prototype._drawStars = function (index, rect, state, lx, ly, dt, now) {
    var canvas = this.canvases[index];
    if (!canvas) return;
    var context = canvas.getContext('2d');
    if (!context) return;
    var ratio = canvas.width / Math.max(1, rect.width);
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (state.stars < 0.004) return;
    var s = this.settings;
    var particles = this._seed(index, rect);
    var reach = s.spotlightRadius * 0.75;
    var glow = this._glow();
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.y < -4) { p.y = rect.height + 4; p.x = Math.random() * rect.width; }
      if (p.x < -4) p.x = rect.width + 4;
      if (p.x > rect.width + 4) p.x = -4;
      var distance = Math.hypot(p.x - lx, p.y - ly) / reach;
      if (distance >= 1) continue;
      var falloff = 1 - distance * distance * (3 - 2 * distance);
      var twinkle = 0.55 + 0.45 * Math.sin(now * 0.001 * p.rate + p.phase);
      var alpha = state.stars * falloff * twinkle;
      if (alpha < 0.01) continue;
      context.fillStyle = 'rgba(' + glow[0] + ', ' + glow[1] + ', ' + glow[2] + ', ' + alpha.toFixed(3) + ')';
      context.beginPath();
      context.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      context.fill();
    }
  };

  MagicBento.prototype._replay = function (card, filter) {
    if (!this.motion || !card.getAnimations) return;
    var animations = card.getAnimations({ subtree: true });
    for (var i = 0; i < animations.length; i++) {
      var animation = animations[i];
      if (!filter.has(nameOf(animation)) || !finite(animation)) continue;
      var target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
      if (target instanceof Element && target.classList.contains('magic-bento__cursor')) continue;
      animation.currentTime = 0;
      animation.play();
    }
  };

  MagicBento.prototype._startWave = function (x, y, duration) {
    if (!this.motion || !this.bounds) return;
    var b = this.bounds;
    this.wave.x = x; this.wave.y = y;
    this.wave.t = 0;
    this.wave.duration = duration;
    this.wave.reach = Math.max(
      Math.hypot(x - b.left, y - b.top),
      Math.hypot(x - b.right, y - b.top),
      Math.hypot(x - b.left, y - b.bottom),
      Math.hypot(x - b.right, y - b.bottom)
    ) + 140;
  };

  MagicBento.prototype._activate = function (index, x, y) {
    var card = this.cards[index];
    if (!card) return;
    if (this.settings.clickEffect) {
      if (this.dirty) this._measure();
      this._startWave(x, y, 1.1);
      this._replay(card, REPLAY);
      this.lastFlow[index] = (global.performance || Date).now();
    }
    this._wake();
  };

  MagicBento.prototype._write = function (element, state, name, value) {
    if (state.written[name] === value) return;
    state.written[name] = value;
    element.style.setProperty(name, value);
  };

  MagicBento.prototype._frame = function (now) {
    this.raf = 0;
    if (this.destroyed) return;
    var dt = Math.min(0.05, (now - this.last) / 1000 || 0);
    this.last = now;
    if (this.dirty) this._measure();

    var s = this.settings;
    var self = this;
    var pointer = this.pointer;
    var light = this.light;
    var wave = this.wave;
    var busy = false;

    var margin = s.spotlightRadius * 0.5;
    var near = pointer.inside && this.bounds &&
      pointer.x > this.bounds.left - margin && pointer.x < this.bounds.right + margin &&
      pointer.y > this.bounds.top - margin && pointer.y < this.bounds.bottom + margin ? 1 : 0;

    if (!light.ready && near) { light.x = pointer.x; light.y = pointer.y; light.ready = true; }
    var follow = 1 - Math.exp(-dt / 0.05);
    light.x += (pointer.x - light.x) * follow;
    light.y += (pointer.y - light.y) * follow;
    var fade = 1 - Math.exp(-dt / (near > light.near ? 0.12 : 0.4));
    light.near += (near - light.near) * fade;
    if (Math.abs(near - light.near) < 0.002) light.near = near; else busy = true;
    if (Math.abs(pointer.x - light.x) + Math.abs(pointer.y - light.y) > 0.3) busy = true;

    var waveRadius = 0, waveAlpha = 0;
    if (wave.t >= 0) {
      wave.t += dt;
      var progress = Math.min(1, wave.t / wave.duration);
      waveRadius = wave.reach * (1 - Math.pow(1 - progress, 2.2));
      waveAlpha = Math.pow(1 - progress, 1.3);
      if (progress >= 1) { wave.t = -1; waveAlpha = 0; } else busy = true;
    }

    this.cards.forEach(function (card, index) {
      var rect = self.rects[index];
      if (!card || !rect) return;
      var state = self.states[index];
      var lx = light.x - rect.left, ly = light.y - rect.top;
      var px = pointer.x - rect.left, py = pointer.y - rect.top;
      var inside = pointer.inside && self.entered && px >= 0 && py >= 0 && px <= rect.width && py <= rect.height;

      if (inside !== state.active) {
        state.active = inside;
        if (inside) {
          card.setAttribute('data-active', '');
          if (now - (self.lastFlow[index] || -1e9) > 3200 && card.querySelector('.magic-bento__steps')) {
            self.lastFlow[index] = now;
            self._replay(card, FLOW);
          }
        } else card.removeAttribute('data-active');
      }

      var hotTarget = inside && s.enableSpotlight ? 1 : 0;
      state.hot += (hotTarget - state.hot) * (1 - Math.exp(-dt / (hotTarget > state.hot ? 0.14 : 0.32)));
      if (Math.abs(hotTarget - state.hot) < 0.002) state.hot = hotTarget; else busy = true;

      var u = clamp(px / Math.max(1, rect.width), 0, 1) - 0.5;
      var v = clamp(py / Math.max(1, rect.height), 0, 1) - 0.5;
      var tilt = inside && s.enableTilt && self.motion;
      var magnet = inside && s.enableMagnetism && self.motion;
      var targets = [
        tilt ? -v * 2 * TILT : 0,
        tilt ? u * 2 * TILT : 0,
        magnet ? u * 2 * MAGNET : 0,
        magnet ? v * 2 * MAGNET : 0
      ];
      var keys = [['rx', 'vrx'], ['ry', 'vry'], ['tx', 'vtx'], ['ty', 'vty']];
      var steps = Math.max(1, Math.ceil(dt / (1 / 240)));
      var h = dt / steps;
      keys.forEach(function (pair, k) {
        var key = pair[0], velocity = pair[1];
        for (var step = 0; step < steps; step++) {
          state[velocity] += (170 * (targets[k] - state[key]) - 20 * state[velocity]) * h;
          state[key] += state[velocity] * h;
        }
        if (Math.abs(targets[k] - state[key]) < 0.002 && Math.abs(state[velocity]) < 0.01) {
          state[key] = targets[k]; state[velocity] = 0;
        } else busy = true;
      });

      var pressTarget = pointer.down === index && s.clickEffect && self.motion ? 0.985 : 1;
      for (var st = 0; st < steps; st++) {
        state.vpress += (420 * (pressTarget - state.press) - 28 * state.vpress) * h;
        state.press += state.vpress * h;
      }
      if (Math.abs(pressTarget - state.press) < 0.0002 && Math.abs(state.vpress) < 0.001) {
        state.press = pressTarget; state.vpress = 0;
      } else busy = true;

      self._write(card, state, '--mb-x', lx.toFixed(1) + 'px');
      self._write(card, state, '--mb-y', ly.toFixed(1) + 'px');
      self._write(card, state, '--mb-near', (s.enableBorderGlow ? light.near : 0).toFixed(3));
      self._write(card, state, '--mb-hot', state.hot.toFixed(3));
      self._write(card, state, '--mb-rx', state.rx.toFixed(3) + 'deg');
      self._write(card, state, '--mb-ry', state.ry.toFixed(3) + 'deg');
      self._write(card, state, '--mb-tx', state.tx.toFixed(2) + 'px');
      self._write(card, state, '--mb-ty', state.ty.toFixed(2) + 'px');
      self._write(card, state, '--mb-press', state.press.toFixed(4));
      self._write(card, state, '--mb-wx', (wave.x - rect.left).toFixed(1) + 'px');
      self._write(card, state, '--mb-wy', (wave.y - rect.top).toFixed(1) + 'px');
      self._write(card, state, '--mb-wr', waveRadius.toFixed(1) + 'px');
      self._write(card, state, '--mb-wa', waveAlpha.toFixed(3));

      if (s.enableStars && self.canvases[index]) {
        var starTarget = inside && self.motion ? 1 : 0;
        state.stars += (starTarget - state.stars) * (1 - Math.exp(-dt / (starTarget ? 0.3 : 0.5)));
        if (state.stars < 0.004 && !starTarget) state.stars = 0;
        if (state.stars > 0 || starTarget) {
          self._drawStars(index, rect, state, lx, ly, dt, now);
          state.drawn = true; busy = true;
        } else if (state.drawn) {
          self._drawStars(index, rect, state, lx, ly, dt, now);
          state.drawn = false;
        }
      } else if (state.drawn && self.canvases[index]) {
        state.stars = 0;
        self._drawStars(index, rect, state, lx, ly, dt, now);
        state.drawn = false;
      }
    });

    if (busy && this.visible) this.raf = global.requestAnimationFrame(this._frameFn);
  };

  MagicBento.prototype._wake = function () {
    if (this.raf || !this.visible || this.destroyed) return;
    this.last = (global.performance || Date).now();
    this.raf = global.requestAnimationFrame(this._frameFn);
  };

  MagicBento.prototype._enter = function () {
    var self = this;
    this.entered = true;
    var order = 0;
    this.cells.forEach(function (cell) {
      if (!cell) return;
      cell.style.setProperty('--mb-delay', (order++ * STAGGER) + 'ms');
      cell.setAttribute('data-state', 'in');
    });
    if (this.dirty) this._measure();
    this._introTimer = global.setTimeout(function () {
      if (self.bounds) self._startWave(self.bounds.left, self.bounds.top, 1.7);
      self._wake();
    }, 260);
    this._settleTimer = global.setTimeout(function () {
      self.cells.forEach(function (cell) { if (cell) cell.style.setProperty('--mb-delay', '0ms'); });
    }, order * STAGGER + 2600);
    this._wake();
  };

  /* ---- 公开 API ---- */

  /* 实时改参数（调参台用） */
  MagicBento.prototype.set = function (patch) {
    var key;
    for (key in patch) {
      if (!Object.prototype.hasOwnProperty.call(this.settings, key)) continue;
      var value = patch[key];
      if (typeof this.settings[key] === 'boolean') value = bool(value, this.settings[key]);
      else if (typeof this.settings[key] === 'number') value = num(value, this.settings[key]);
      this.settings[key] = value;
    }
    this.settings.spotlightRadius = Math.max(40, this.settings.spotlightRadius);
    this.settings.particleCount = clamp(Math.round(this.settings.particleCount), 0, 120);
    this.settings.gap = Math.max(0, this.settings.gap);
    this.settings.columns = Math.max(1, Math.round(this.settings.columns));

    this.motion = !this.settings.disableAnimations && !this.reduced;
    if (this.motion) this.root.setAttribute('data-motion', '');
    else this.root.removeAttribute('data-motion');

    this.cols = this._colsFor();
    this._applyRoot();
    this._collect();
    this._wake();
    return this;
  };

  /* 内容重绘后重新采集（admin 那种 innerHTML 重绘场景） */
  MagicBento.prototype.refresh = function () {
    this._collect();
    if (!this.playIntro) this.entered = true;
    this.cells.forEach(function (cell) {
      if (!cell) return;
      if (cell.getAttribute('data-state') !== 'in') {
        cell.style.setProperty('--mb-delay', '0ms');
        cell.setAttribute('data-state', 'in');
      }
    });
    this._wake();
    return this;
  };

  /* 重播入场 */
  MagicBento.prototype.replayIntro = function () {
    var self = this;
    this.entered = false;
    this.root.setAttribute('data-intro', '');
    this.cells.forEach(function (cell) { if (cell) cell.removeAttribute('data-state'); });
    global.setTimeout(function () { self._enter(); }, 60);
    return this;
  };

  MagicBento.prototype.destroy = function () {
    this.destroyed = true;
    global.cancelAnimationFrame(this.raf);
    global.clearTimeout(this._settleTimer);
    global.clearTimeout(this._introTimer);
    if (this._gate) this._gate.disconnect();
    if (this._vis) this._vis.disconnect();
    if (this._ro) this._ro.disconnect();
    global.removeEventListener('pointermove', this._onPointerMove);
    global.removeEventListener('pointerdown', this._onPointerDown);
    global.removeEventListener('pointerup', this._release);
    global.removeEventListener('pointercancel', this._release);
    global.removeEventListener('scroll', this._onScroll, { capture: true });
    global.removeEventListener('resize', this._onScroll);
    document.removeEventListener('pointerout', this._onPointerOut);
    this.root.removeEventListener('click', this._onClick);
    this.root.removeEventListener('keydown', this._onKeyDown);
    this.root.removeAttribute('data-motion');
    this.root.removeAttribute('data-intro');
    this.root.__magicBento = null;
  };

  /* 扫描页面上所有 [data-magic-bento] */
  function init(scope) {
    scope = scope || document;
    var list = scope.querySelectorAll('[data-magic-bento]');
    Array.prototype.forEach.call(list, function (el) {
      if (el.__magicBento) return;
      el.__magicBento = new MagicBento(el);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { init(); });
  } else {
    init();
  }

  global.MagicBentoNative = MagicBento;
  MagicBento.init = init;
  MagicBento.curve = curve;
  MagicBento.sampleAt = sampleAt;
  MagicBento.parseRgb = parseRgb;
})(window);
