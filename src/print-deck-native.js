/*!
 * PrintDeck Native — 3D 翻卡照片墙
 * 复刻 moonpandaai.com 首屏 print deck 的「点击换图」动效，零依赖（CSS 3D + rAF）。
 *
 * 动效构成（与原站一致的 6 层）：
 *   1. 相片卡扇形排布：卡片按环形距离 delta 排成扇形，越远越靠后、越小、越暗
 *   2. 换图时新卡「揭起」：peel/lift 把新卡沿 Z 轴推向镜头，同时绕 Y/Z 轴倾斜
 *   3. 旧卡「甩出」：outgoing 把旧卡向后 + 侧向甩走
 *   4. 落位回弹：kick 在动画后段给一个过冲再收回（像铰链相片落回桌面）
 *   5. 背景虚化大图交叉淡入 + 换图瞬间的横向「阵风」位移
 *   6. 卡片上的高光扫过（--glide / --gleam）与标题逐字 3D 翻出
 *
 * 用法：
 *   var deck = new PrintDeck(el, {
 *     items: [{ image, text, description, href, alt, aspect? }],
 *     info: document.querySelector('.pd-info'),  // 可选：信息面板
 *     autoAspect: true,     // 按图片真实比例出卡（默认 true）
 *     aspect: 0.8,          // autoAspect 关闭 / 图片未加载时的兜底比例
 *     spread: 0.84,         // 扇形展开度（相对当前卡宽，横图自动收窄）
 *     autoplay: 7,          // 自动换图秒数，0 = 关闭
 *     delay: 0,             // 首次自动播放延迟（秒），多实例错峰用
 *     onOpen: function (item, i) {},   // 点击当前卡
 *     onChange: function (item, i) {}
 *   });
 *   deck.next(); deck.prev(); deck.select(3); deck.activeIndex; deck.set({ spread: .9 }); deck.destroy();
 */
(function (global) {
  'use strict';

  var clamp = function (x, lo, hi) {
    if (lo === undefined) lo = 0;
    if (hi === undefined) hi = 1;
    return Math.min(hi, Math.max(lo, x));
  };
  var mix = function (a, b, t) { return a + (b - a) * t; };
  var smooth = function (t) { t = clamp(t); return t * t * (3 - 2 * t); };
  var circle = function (x, n) { return ((x % n) + n) % n; };
  var damp = function (a, b, lambda, dt) { return mix(a, b, 1 - Math.exp(-lambda * dt)); };
  var TITLE_EASE = 'cubic-bezier(.18,.81,.18,1)';

  function setVar(el, k, v) {
    if (el.style.getPropertyValue(k) !== v) el.style.setProperty(k, v);
  }
  function el(tag, cls) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    return node;
  }
  // 横图扇形要收窄（否则两侧卡片被舞台裁掉太多），竖图保持原站展开度
  function spreadFor(aspect, base) {
    return base * (aspect >= 1 ? 0.6 : 0.82);
  }

  function PrintDeck(stage, options) {
    if (!stage) throw new Error('PrintDeck: stage element required');
    this.stage = stage;
    this.o = Object.assign({
      items: [],
      autoAspect: true,    // 按图片真实宽高比出卡（横图出横向相片卡）
      aspect: 0.8,         // 兜底比例（宽/高）：autoAspect 关闭或图片未加载时用
      spread: 0.84,        // 扇形展开度（相对当前卡宽，横图自动收窄）
      autoplay: 7,         // 自动换图秒数，0 关闭
      delay: 0,            // 首次自动播放延迟（秒），多实例错峰用
      info: null,          // 信息面板容器（可选）
      ariaLabel: '作品展示',
      onOpen: null,
      onChange: null
    }, options || {});

    this.items = this.o.items.slice();
    this.n = this.items.length;
    var o = this.o;
    this.aspects = this.items.map(function (it) {
      return (typeof it.aspect === 'number' && it.aspect > 0) ? it.aspect : o.aspect;
    });
    this.index = 0;
    this.pose = 0; this.start = 0; this.destination = 0;
    this.phase = 1; this.dir = 1; this.shift = 0;
    this.gust = 0; this.arc = 0; this.elapsed = 0;
    this.pt = { x: 0, y: 0 }; this.cursor = { x: 0, y: 0 };
    this.dragging = false; this.dragTo = 0; this.gesture = null; this.skipUntil = 0;
    this.hover = null; this.focused = false;
    this.auto = 0; this.visible = true; this.raf = 0; this.prev = 0;
    this.still = false;
    this.spanFrom = 0; this.spanTo = 0; this.spreadFrom = 0; this.spreadTo = 0;
    this.mq = global.matchMedia ? global.matchMedia('(prefers-reduced-motion: reduce)') : null;
    this.still = !!(this.mq && this.mq.matches);

    this._build();
    this._bind();
    this.size();
    this.spanFrom = this.spanTo = this.dims[0].w;
    this.spreadFrom = this.spreadTo = spreadFor(this.aspects[0], this.o.spread);
    this._apply(0, true);
    this.wake();
  }

  /* ------------------------------------------------------------------ 构建 */
  PrintDeck.prototype._build = function () {
    var self = this, stage = this.stage, o = this.o;
    stage.classList.add('pd');
    stage.setAttribute('role', 'group');
    stage.setAttribute('aria-label', o.ariaLabel);

    // 背景虚化层（两层交叉淡入）
    this.bg = el('div', 'pd-bg');
    this.bg.setAttribute('aria-hidden', 'true');
    this.bgImgs = [el('img'), el('img')];
    this.bgImgs.forEach(function (img) { img.alt = ''; img.decoding = 'async'; self.bg.append(img); });
    this.bgActive = -1;

    // 点击背景 = 下一张
    this.surface = el('button', 'pd-surface');
    this.surface.type = 'button';
    this.surface.tabIndex = -1;
    this.surface.setAttribute('aria-hidden', 'true');

    // 相片卡舞台
    this.deck = el('div', 'pd-deck');

    this.prints = this.items.map(function (item, i) {
      var b = el('button', 'pd-print');
      b.type = 'button';
      var ap = el('span', 'pd-aperture');
      var img = el('img');
      img.alt = item.alt || item.text || '';
      img.draggable = false;
      img.decoding = 'async';
      img.src = item.image;
      // 图片加载完成后按真实比例重排（横图自动变成横向相片卡）
      if (o.autoAspect && !(typeof item.aspect === 'number' && item.aspect > 0)) {
        var measure = function () {
          var nw = img.naturalWidth, nh = img.naturalHeight;
          if (!nw || !nh) return;
          var a = nw / nh;
          if (Math.abs(a - self.aspects[i]) < 0.02) return;
          self.aspects[i] = a;
          b.classList.toggle('wide', a >= 1);
          self.size();
          if (self.phase >= 1) {
            self.spanFrom = self.spanTo = self.dims[self.index].w;
            self.spreadFrom = self.spreadTo = spreadFor(self.aspects[self.index], self.o.spread);
            self.draw();
          }
        };
        img.addEventListener('load', measure);
        if (img.complete) measure();
      }
      ap.append(img);
      b.append(ap);
      b.classList.toggle('wide', self.aspects[i] >= 1);
      b.addEventListener('click', function (e) {
        if (performance.now() < self.skipUntil) return;
        if (i === self.index) { if (o.onOpen) o.onOpen(item, i); }
        else self.select(i);
      });
      b.addEventListener('pointerenter', function (e) {
        if (e.pointerType === 'mouse') { self.hover = i; self.wake(); }
      });
      b.addEventListener('pointerleave', function () {
        if (self.hover === i) { self.hover = null; self.wake(); }
      });
      b.addEventListener('focus', function () { self.focused = true; });
      b.addEventListener('blur', function () { self.focused = false; });
      self.deck.append(b);
      return b;
    });

    stage.append(this.bg, this.surface, this.deck);

    // 信息面板
    if (o.info) {
      o.info.classList.add('pd-info');
      o.info.innerHTML =
        '<div class="pd-idx"><b></b><i>/</i><span></span></div>' +
        '<h3 class="pd-title"></h3>' +
        '<p class="pd-desc"></p>' +
        '<a class="pd-link" href="#"><span>查看详情</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a>';
      this.infoIdx = o.info.querySelector('.pd-idx b');
      this.infoTotal = o.info.querySelector('.pd-idx span');
      this.infoTitle = o.info.querySelector('.pd-title');
      this.infoDesc = o.info.querySelector('.pd-desc');
      this.infoLink = o.info.querySelector('.pd-link');
      this.infoTotal.textContent = String(this.n);
    }
  };

  /* ------------------------------------------------------------------ 事件 */
  PrintDeck.prototype._bind = function () {
    var self = this, stage = this.stage;

    this.surface.addEventListener('click', function () {
      if (performance.now() < self.skipUntil) return;
      self.next();
    });

    stage.addEventListener('pointermove', function (e) {
      var r = stage.getBoundingClientRect();
      if (!r.width || !r.height) return;
      self.cursor.x = clamp((e.clientX - r.left) / r.width) * 2 - 1;
      self.cursor.y = clamp((e.clientY - r.top) / r.height) * 2 - 1;
      self.wake();
    }, { passive: true });
    stage.addEventListener('pointerleave', function () { self.cursor.x = self.cursor.y = 0; });

    stage.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || !e.isPrimary) return;
      if (!e.target.closest('.pd-surface,.pd-print,.pd-deck')) return;
      self.gesture = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
    });
    this._onMove = function (e) {
      var g = self.gesture;
      if (!g || g.id !== e.pointerId) return;
      var dx = g.x - e.clientX, dy = g.y - e.clientY;
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
        g.moved = true;
        self.drag(dx / (global.innerWidth < 721 ? 212 : 375));
      }
    };
    this._onEnd = function (e) {
      var g = self.gesture;
      if (!g || g.id !== e.pointerId) return;
      if (g.moved) {
        var dx = g.x - e.clientX;
        self.skipUntil = performance.now() + 350;
        if (Math.abs(dx) > 36 && e.type !== 'pointercancel') self.turn(Math.sign(dx));
        else self.drag(0);
      }
      self.gesture = null;
    };
    global.addEventListener('pointermove', this._onMove, { passive: true });
    global.addEventListener('pointerup', this._onEnd);
    global.addEventListener('pointercancel', this._onEnd);

    stage.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') { e.preventDefault(); self.next(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); self.prev(); }
    });

    if (global.ResizeObserver) {
      this.ro = new ResizeObserver(function () { self.size(); });
      this.ro.observe(stage);
    } else {
      global.addEventListener('resize', function () { self.size(); });
    }
    if (global.IntersectionObserver) {
      this.io = new IntersectionObserver(function (entries) {
        self.visible = entries[0].isIntersecting;
        if (self.visible) self.wake();
      });
      this.io.observe(stage);
    }
    document.addEventListener('visibilitychange', function () { self.wake(); });
    if (this.mq && this.mq.addEventListener) {
      this.mq.addEventListener('change', function (e) { self.still = e.matches; self.draw(); self.wake(); });
    }
  };

  /* ------------------------------------------------------------------ 尺寸 */
  PrintDeck.prototype.size = function () {
    var stage = this.stage, deck = this.deck;
    var w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    this.w = w; this.h = h;
    var dw = deck.clientWidth, dh = deck.clientHeight;
    this.dw = dw; this.dh = dh;

    // 每张卡按自身比例在「宽上限 / 高上限」内取最大尺寸：横图更宽、竖图更高
    var k = dw < 340 ? 0.8 : 1;   // 窄舞台收一点，避免扇形两侧被裁太多
    var maxH = dh * 0.86;
    this.dims = this.aspects.map(function (a) {
      var maxW = dw * (a >= 1 ? 0.62 : 0.42) * k;
      var cw = Math.min(maxW, maxH * a);
      return { w: cw, h: cw / a };
    });

    var self = this;
    this.prints.forEach(function (b, i) {
      var d = self.dims[i];
      b.style.width = d.w + 'px';
      b.style.height = d.h + 'px';
      b.style.marginLeft = (-d.w / 2) + 'px';
      b.style.marginTop = (-d.h / 2) + 'px';
      b.style.setProperty('--rim', Math.max(4.5, d.w * 0.021) + 'px');
    });

    // 透视距离：与原站同款取法，卡片在 Z 轴上的位移才有真实近大远小
    this.dist = Math.max(900, dh * 2.32, dw * 1.43);
    deck.style.perspective = this.dist + 'px';
    this.draw();
  };

  /* ------------------------------------------------------------------ 切换 */
  PrintDeck.prototype.select = function (n, cycling) {
    n = circle(n, this.n);
    if (n === this.index) { this.shift = 0; return; }
    var count = this.n;
    var step = circle(n - this.index + count / 2, count) - count / 2;
    this.dir = Math.sign(step) || 1;
    // 连续翻页时保持姿态连续；跨多张时从侧后方切入
    if (Math.abs(step) === 1 && Math.abs(this.destination - this.pose) < 1.35) {
      this.start = this.pose + this.shift;
      this.destination += step;
    } else {
      this.destination = n;
      this.start = n - this.dir * 0.62;
    }
    this.index = n;
    this.phase = this.still ? 1 : 0;
    this.gust = this.still ? 0 : 1;
    this.shift = 0;
    this.auto = 0;
    // 扇形跨度 / 展开度：从当前值平滑过渡到目标卡的比例（横竖混排时不跳变）
    this.spanFrom = this.spanNow || this.dims[n].w;
    this.spanTo = this.dims[n].w;
    this.spreadFrom = this.spreadNow || spreadFor(this.aspects[n], this.o.spread);
    this.spreadTo = spreadFor(this.aspects[n], this.o.spread);
    this._apply(n, false);
    this.wake();
  };
  PrintDeck.prototype.turn = function (step) { this.select(this.index + step); };
  PrintDeck.prototype.next = function () { this.turn(1); };
  PrintDeck.prototype.prev = function () { this.turn(-1); };

  PrintDeck.prototype.drag = function (n) {
    if (this.still) return;
    this.dragging = n !== 0;
    this.dragTo = clamp(n, -0.73, 0.73);
    if (this.dragging) this.shift = mix(this.shift, this.dragTo, 0.66);
    this.wake();
  };

  /* ------------------------------------------------------- DOM / 文案同步 */
  PrintDeck.prototype._apply = function (n, first) {
    var self = this, item = this.items[n], o = this.o;

    this.prints.forEach(function (b, i) {
      b.setAttribute('aria-pressed', String(i === n));
      b.tabIndex = i === n ? 0 : -1;
      b.setAttribute('aria-label', (item && i === n) ? (self.items[i].text || '') + ' · 当前' : (self.items[i].text || ''));
    });

    // 背景层交叉淡入
    var next = this.bgActive === 0 ? 1 : 0;
    var layer = this.bgImgs[next], key = n;
    if (layer.getAttribute('src') !== item.image) {
      layer.src = item.image;
      var done = function () {
        if (self.index !== key) return;
        self.bgActive = next;
        self.bgImgs.forEach(function (img, j) { img.classList.toggle('on', j === next); });
      };
      if (layer.decode) layer.decode().then(done, done); else done();
    } else {
      this.bgActive = next;
      this.bgImgs.forEach(function (img, j) { img.classList.toggle('on', j === next); });
    }

    if (o.info) {
      this.infoIdx.textContent = String(n + 1).padStart(2, '0');
      this.infoDesc.textContent = item.description || '';
      this.infoLink.href = item.href || '#';
      this._revealTitle(this.infoTitle, item.text || '', first);
    }
    if (o.onChange) o.onChange(item, n);
  };

  // 标题逐字 3D 翻出（rotateX + 景深 + 模糊 → 归位）
  PrintDeck.prototype._revealTitle = function (heading, name, first) {
    if (!heading) return;
    if (this.still || !heading.animate) { heading.textContent = name; return; }
    heading.setAttribute('aria-label', name);
    var parts = Array.from(name).map(function (ch) {
      var s = el('span'); s.textContent = ch; s.setAttribute('aria-hidden', 'true'); return s;
    });
    heading.replaceChildren.apply(heading, parts);
    parts.forEach(function (part, i) {
      part.animate([
        { opacity: 0, transform: 'perspective(550px) translate3d(14px,.6em,-80px) rotateX(-39deg)', filter: 'blur(9px)' },
        { opacity: 1, transform: 'perspective(550px) translate3d(0,0,0) rotateX(0deg)', filter: 'blur(0px)' }
      ], { duration: first ? 1080 : 715, delay: (first ? 120 : 55) + i * 48, fill: 'backwards', easing: TITLE_EASE });
    });
  };

  /* ------------------------------------------------------------------ 绘制 */
  PrintDeck.prototype.draw = function () {
    var n = this.n, o = this.o;
    if (!n || !this.dims) return;
    var p = this.still ? 1 : this.phase;
    // easeOutBack 风格的位移曲线：先冲过头再回落
    var travel = 1 - Math.pow(1 - p, 3.3) * (1 + 3.3 * p);
    var pose = this.pose = mix(this.start, this.destination, travel);
    var wave = Math.sin(Math.PI * travel);                       // 0→1→0，切换中段最大
    var pressure = wave + Math.abs(this.shift) * 0.95;
    var kick = Math.sin(Math.PI * clamp((p - 0.44) / 0.56)) * (1 - p) * 2.3;  // 落位过冲
    // 跨度与展开度随当前卡比例平滑过渡
    var span = this.spanNow = mix(this.spanFrom, this.spanTo, travel);
    var spread = this.spreadNow = mix(this.spreadFrom, this.spreadTo, travel);
    var pt = this.pt, dir = this.dir;
    var count = n;

    for (var k = 0; k < n; k++) {
      var elx = this.prints[k];
      var delta = circle(k - pose - this.shift + count / 2, count) - count / 2;
      var distance = Math.abs(delta), side = clamp(delta, -1, 1);

      if (distance >= 1.995) {
        if (elx.style.display !== 'none') elx.style.display = 'none';
        continue;
      }
      if (elx.style.display === 'none') elx.style.display = '';

      var lead = 1 - Math.abs(side);     // 1 = 正中，0 = 紧邻
      var tail = clamp(distance - 1);    // 第二层以外的衰减
      var arriving = k === this.index;
      var peel = arriving ? wave : 0;                                   // 新卡揭起
      var outgoing = (arriving ? 0 : wave) * clamp(-side * dir * 2);     // 旧卡甩出
      var lift = peel * 0.95 + Math.abs(this.shift) * lead * 0.61;
      var settle = arriving ? kick : 0;

      var x = side * spread * (1 - 0.35 * tail * tail) + dir * (peel * 0.091 - outgoing * 0.25 - settle * 0.098);
      var y = (lead - 1) * span * 0.053
            + span * (lift * 0.22 - outgoing * 0.117 - settle * 0.055 + this.arc * 0.036 * lead)
            - pt.y * lead * 15;
      var z = -span * ((1 - lead) * 0.445 + tail * 0.68)
            + span * (lift * 0.84 - outgoing * 0.49 + settle * 0.235 + this.arc * 0.18 * lead);

      var rx = -0.012 + pt.y * 0.158 * (0.55 + lead * 0.45) + lift * 0.24 - outgoing * 0.22;
      var ry = -0.145 * side + pt.x * 0.201 - 0.59 * lift * dir + 0.73 * outgoing * dir + 0.18 * settle * dir - 0.32 * this.shift;
      var rz = -0.16 * side - lead * 0.026 + dir * (peel * 0.24 + outgoing * 0.32 - settle * 0.097) + this.shift * 0.13;
      var scale = 1 - (1 - lead) * 0.12 - tail * 0.11 + peel * 0.092 + settle * 0.055 + lead * this.arc * 0.037;

      elx.style.transform =
        'translate3d(' + (span * x + pt.x * span * (lead * 0.046 - 0.016)).toFixed(2) + 'px,' + y.toFixed(2) + 'px,' + z.toFixed(2) + 'px) ' +
        'rotateX(' + rx.toFixed(4) + 'rad) rotateY(' + ry.toFixed(4) + 'rad) rotateZ(' + rz.toFixed(4) + 'rad) ' +
        'scale(' + scale.toFixed(4) + ')';
      elx.style.opacity = (1 - smooth(tail)).toFixed(3);
      elx.style.pointerEvents = distance > 1.32 ? 'none' : 'auto';
      elx.style.zIndex = String(1000 - Math.round(distance * 100));

      setVar(elx, '--shade', ((1 - lead) * 0.109 + tail * 0.06).toFixed(3));
      setVar(elx, '--sheen', clamp(0.55 - pt.x * 0.3 + side * 0.2).toFixed(3));
      setVar(elx, '--gleam', (Math.min(1, pressure) * 0.7 + this.arc * 0.11).toFixed(2));
      setVar(elx, '--glide', ((this.phase < 1 ? travel : clamp(0.53 + pt.x * 0.88 + this.shift)) * 190 - 45).toFixed(1) + '%');
    }

    // 背景：鼠标视差 + 换图瞬间的横向阵风
    var gx = -pt.x * 19 + dir * this.gust * 15, gy = -pt.y * 15, gs = 1.08 + 0.03 * this.gust;
    this.bg.style.transform = 'translate3d(' + gx.toFixed(2) + 'px,' + gy.toFixed(2) + 'px,0) scale(' + gs.toFixed(4) + ')';
  };

  /* ------------------------------------------------------------------ 时钟 */
  PrintDeck.prototype.tick = function (now) {
    if (!this.visible || document.hidden) { this.raf = 0; this.prev = 0; return; }
    var dt = this.prev ? Math.min(0.195, Math.min(1, (now - this.prev) / 1000)) : 0.017;
    this.prev = now;
    this.elapsed += dt;

    var k = 1 - Math.exp(-5.1 * dt);
    this.pt.x += (this.cursor.x - this.pt.x) * k;
    this.pt.y += (this.cursor.y - this.pt.y) * k;
    this.gust = clamp(this.gust - dt * 1.13);
    this.phase = clamp(this.phase + dt * 1.07);
    this.shift = damp(this.shift, this.dragging ? this.dragTo : 0, this.dragging ? 29 : 12, dt);
    var hot = !this.dragging && this.hover === this.index;
    this.arc = damp(this.arc, hot ? 1 : 0, 7, dt);

    // 自动换图：悬停 / 拖拽 / 聚焦 / 动画未完成时暂停
    if (this.o.autoplay > 0 && !this.still && this.phase >= 1 && this.hover === null &&
        !this.dragging && !this.focused && !this.gesture && this.elapsed >= this.o.delay) {
      this.auto += dt;
      if (this.auto >= this.o.autoplay) this.select(this.index + 1, true);
    }

    this.draw();
    this.raf = requestAnimationFrame(this._tick);
  };
  PrintDeck.prototype.wake = function () {
    if (this.raf || this.still || !this.visible) { if (this.still) this.draw(); return; }
    var self = this;
    this._tick = function (now) { self.tick(now); };
    this.raf = requestAnimationFrame(this._tick);
  };

  /* ------------------------------------------------------------------ API */
  // 重新按当前 autoAspect / aspect 计算每张卡比例（图片已加载的直接读真实尺寸）
  PrintDeck.prototype.recalcAspects = function () {
    var self = this, o = this.o;
    this.prints.forEach(function (b, i) {
      var it = self.items[i], img = b.querySelector('img');
      var fixed = typeof it.aspect === 'number' && it.aspect > 0;
      var a = o.aspect;
      if (fixed) a = it.aspect;
      else if (o.autoAspect && img.naturalWidth && img.naturalHeight) a = img.naturalWidth / img.naturalHeight;
      self.aspects[i] = a;
      b.classList.toggle('wide', a >= 1);
    });
    this.size();
    this.spanFrom = this.spanTo = this.dims[this.index].w;
    this.spreadFrom = this.spreadTo = spreadFor(this.aspects[this.index], this.o.spread);
    this.draw();
  };
  PrintDeck.prototype.set = function (patch) {
    Object.assign(this.o, patch || {});
    if (patch && ('spread' in patch || 'autoAspect' in patch || 'aspect' in patch)) {
      if ('autoAspect' in patch || 'aspect' in patch) { this.recalcAspects(); return; }
      this.spreadFrom = this.spreadTo = spreadFor(this.aspects[this.index], this.o.spread);
    }
    this.size();
  };
  Object.defineProperty(PrintDeck.prototype, 'activeIndex', {
    get: function () { return this.index; }
  });
  PrintDeck.prototype.destroy = function () {
    cancelAnimationFrame(this.raf);
    global.removeEventListener('pointermove', this._onMove);
    global.removeEventListener('pointerup', this._onEnd);
    global.removeEventListener('pointercancel', this._onEnd);
    if (this.ro) this.ro.disconnect();
    if (this.io) this.io.disconnect();
    this.stage.innerHTML = '';
    this.stage.classList.remove('pd');
  };

  global.PrintDeck = PrintDeck;
})(window);
