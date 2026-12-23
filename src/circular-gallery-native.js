/*!
 * circular-gallery-native.js · v1.0
 * React Bits「Circular Gallery」的零构建原生 JS 移植版
 * 源码参考 reactbits.dev/c/components/circular-gallery —— MIT + Commons Clause
 *
 * 用法：
 *   <script src="circular-gallery-native.js"></script>
 *   new CircularGalleryNative(el, { items:[{image,text,description,href}] })
 *
 * 与 React 版的能力对齐：
 *   WebGL2 弯曲卡片（32×24 网格，弧面 + 波浪形变）、贴图 cover 裁切、圆角、
 *   边缘渐隐、投影、灰度、拖拽 + 惯性 + 吸附、点击展开大图、键盘方向键 / Home / End / Esc、
 *   自动巡航、入场动画、IntersectionObserver 离屏停帧。
 *
 * 相对 React 版的三处改动（都是为「嵌在长页面里」做的必要修正）：
 *   1. wheel 默认只吃横向滚动（wheel:'x'）。React 版无条件 preventDefault，
 *      嵌在首页里会把页面纵向滚动卡死 —— 鼠标滚轮用户根本滚不过去。
 *   2. 不加载 Google Fonts（fontUrl 参数被忽略）。fonts.googleapis.com 在国内不可达，
 *      字体请求会挂到超时才回退。字体直接用传入的 font 字符串。
 *   3. 颜色支持 var(--x)：React 版把字符串直接喂给 canvas fillStyle，
 *      CSS 变量会解析失败变成黑色。深 / 浅主题切换时这里会跟着变。
 */
(function (global) {
  'use strict';

  var SEGMENTS_X = 32;
  var SEGMENTS_Y = 24;
  var INTRO_SECONDS = 1.4;
  var WORLD_HEIGHT = 16.57;
  var STEPS = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
  var DEFAULT_FONT = '600 30px "Helvetica Neue","PingFang SC",-apple-system,system-ui,sans-serif';

  var VERTEX = `#version 300 es
in vec2 aPosition;
uniform vec2 uResolution;
uniform vec2 uCenter;
uniform vec2 uSize;
uniform float uAngle;
uniform float uPad;
uniform float uWave;
uniform float uWaveTime;
uniform float uFocal;
out vec2 vLocal;
void main() {
  vec2 local = aPosition * (uSize + 2.0 * uPad);
  vec2 unit = local / max(uSize, vec2(1.0));
  float z = uWave * (sin(unit.x * 4.0 + uWaveTime) + cos(unit.y * 2.0 + uWaveTime)) * 0.5;
  float depth = uFocal / max(uFocal - z, 1.0);
  float c = cos(uAngle);
  float s = sin(uAngle);
  vec2 turned = vec2(c * local.x - s * local.y, s * local.x + c * local.y);
  vLocal = local;
  gl_Position = vec4((uCenter + turned * depth) / (uResolution * 0.5), 0.0, 1.0);
}`;

  var FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uTexture;
uniform vec2 uResolution;
uniform vec2 uSize;
uniform float uRadius;
uniform float uImageAspect;
uniform float uReady;
uniform vec3 uPlaceholder;
uniform float uGray;
uniform float uDim;
uniform float uAlpha;
uniform float uRing;
uniform vec3 uRingColor;
uniform float uRingWidth;
uniform float uRingGap;
uniform float uFade;
uniform float uShadow;
uniform float uBlur;
uniform vec2 uShadowOffset;
in vec2 vLocal;
out vec4 outColor;

float roundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float smoother(float x) {
  x = clamp(x, 0.0, 1.0);
  return x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
}

float edgeFade() {
  if (uFade <= 0.0) return 1.0;
  float u = gl_FragCoord.x / uResolution.x;
  return smoother(u / uFade) * smoother((1.0 - u) / uFade);
}

void main() {
  vec2 extent = uSize * 0.5;
  if (uShadow > 0.0) {
    float d = roundBox(vLocal - uShadowOffset, extent, uRadius);
    float a = uShadow * (1.0 - smoothstep(-uBlur, uBlur, d)) * uAlpha * edgeFade();
    outColor = vec4(0.0, 0.0, 0.0, a);
    return;
  }
  float d = roundBox(vLocal, extent, uRadius);
  float pixel = max(length(vec2(dFdx(d), dFdy(d))), 1e-4);
  float cover = clamp(0.5 - d / pixel, 0.0, 1.0);
  vec2 uv = vLocal / uSize + 0.5;
  float aspect = uSize.x / uSize.y;
  vec2 crop = aspect > uImageAspect ? vec2(1.0, uImageAspect / aspect) : vec2(aspect / uImageAspect, 1.0);
  vec3 image = texture(uTexture, (uv - 0.5) * crop + 0.5).rgb;
  vec3 color = mix(uPlaceholder, image, uReady);
  float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color = mix(color, vec3(luma), uGray) * (1.0 - uDim);
  float body = cover * mix(0.08, 1.0, uReady);
  float band = abs(d - uRingGap - uRingWidth * 0.5) - uRingWidth * 0.5;
  float ring = clamp(0.5 - band / pixel, 0.0, 1.0) * uRing;
  vec4 card = vec4(color * body, body);
  vec4 outline = vec4(uRingColor * ring, ring);
  outColor = (card + outline * (1.0 - card.a)) * uAlpha * edgeFade();
}`;

  var clamp = function (value, min, max) { return Math.min(max, Math.max(min, value)); };
  var mix = function (a, b, t) { return a + (b - a) * t; };
  var ease = function (value) { return value * value * (3 - 2 * value); };
  var wrap = function (value, length) { return ((value % length) + length) % length; };

  var fontScale = function (font) {
    var match = String(font).match(/(\d+(?:\.\d+)?)px/);
    return match ? parseFloat(match[1]) / 30 : 1;
  };

  var DEFAULTS = {
    items: [],
    bend: 3,
    textColor: '#ffffff',
    borderRadius: 0.05,
    font: DEFAULT_FONT,
    scrollSpeed: 2,
    scrollEase: 0.05,
    itemSize: 1,
    itemAspect: 0.78,
    gap: 0.26,
    wave: 1,
    fadeEdges: 0.12,
    shadow: 0.25,
    grayscale: false,
    showTitles: true,
    snap: true,
    autoScroll: 0,
    openOnClick: true,
    intro: true,
    /* 'x' = 只吃横向滚轮（纵向留给页面）；'all' = React 原版行为；'none' = 不响应滚轮 */
    wheel: 'x',
    ariaLabel: '作品展示',
    onItemClick: null,
    onActiveChange: null,
    dpr: 0
  };

  var compile = function (gl, type, source) {
    var shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
    gl.deleteShader(shader);
    return null;
  };

  var link = function (gl) {
    var vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
    var fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    var program = gl.createProgram();
    if (!vertex || !fragment || !program) return null;
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.bindAttribLocation(program, 0, 'aPosition');
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }
    var uniforms = {};
    var count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < count; i++) {
      var info = gl.getActiveUniform(program, i);
      if (info) uniforms[info.name] = gl.getUniformLocation(program, info.name);
    }
    return { program: program, uniforms: uniforms };
  };

  /* ------------------------------------------------------------------ */

  function CircularGalleryNative(root, options) {
    if (!root) throw new Error('CircularGalleryNative: 需要一个容器元素');
    this.root = root;
    this.s = {};
    var key;
    for (key in DEFAULTS) this.s[key] = DEFAULTS[key];
    if (options) for (key in options) this.s[key] = options[key];
    if (!Array.isArray(this.s.items)) this.s.items = [];

    this.items = this.s.items;
    this.activeIndex = 0;
    this.openState = false;
    this.fallback = false;
    this._build();
    this._init();
  }

  /* ---- DOM 骨架：与 React 版一一对应 ---- */
  CircularGalleryNative.prototype._build = function () {
    var root = this.root;
    root.classList.add('circular-gallery');
    root.setAttribute('role', 'region');
    root.setAttribute('aria-roledescription', 'carousel');
    root.setAttribute('aria-label', this.s.ariaLabel);
    root.style.color = this.s.textColor;

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'circular-gallery-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');

    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'circular-gallery-labels';
    this.labelLayer.setAttribute('aria-hidden', 'true');

    this.caption = document.createElement('div');
    this.caption.className = 'circular-gallery-caption';
    this.caption.setAttribute('aria-hidden', 'true');
    this.captionText = document.createElement('p');
    this.captionText.className = 'circular-gallery-caption-text';
    this.captionLink = document.createElement('a');
    this.captionLink.className = 'circular-gallery-caption-link';
    this.captionLink.textContent = '查看详情 →';
    this.captionLink.style.display = 'none';
    this.caption.appendChild(this.captionText);
    this.caption.appendChild(this.captionLink);

    this.closeBtn = document.createElement('button');
    this.closeBtn.type = 'button';
    this.closeBtn.className = 'circular-gallery-close';
    this.closeBtn.setAttribute('data-gallery-close', '');
    this.closeBtn.setAttribute('aria-label', '关闭');
    this.closeBtn.tabIndex = -1;
    this.closeBtn.innerHTML =
      '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">'
      + '<path d="M4 4l10 10M14 4L4 14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

    this.list = document.createElement('ul');
    this.list.className = 'circular-gallery-hidden';
    this.list.setAttribute('data-gallery-list', '');

    this.live = document.createElement('div');
    this.live.className = 'circular-gallery-hidden';
    this.live.setAttribute('aria-live', 'polite');

    root.appendChild(this.canvas);
    root.appendChild(this.labelLayer);
    root.appendChild(this.caption);
    root.appendChild(this.closeBtn);
    root.appendChild(this.list);
    root.appendChild(this.live);

    this.buttons = [];
    this._buildList();
  };

  CircularGalleryNative.prototype._buildList = function () {
    var self = this;
    var list = this.items;
    this.list.textContent = '';
    this.buttons = list.map(function (item, index) {
      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.tabIndex = index === self.activeIndex ? 0 : -1;
      var name = item.text || item.alt || '图片';
      btn.setAttribute('aria-label', name + '，第 ' + (index + 1) + ' 张，共 ' + list.length + ' 张');
      if (index === self.activeIndex) btn.setAttribute('aria-current', 'true');
      btn.textContent = name;
      btn.addEventListener('focus', function () { self._focusIndex(index); });
      btn.addEventListener('click', function () { self.open(index); });
      li.appendChild(btn);
      self.list.appendChild(li);
      return btn;
    });
  };

  /* ---- 颜色解析：支持 var(--x) ---- */
  CircularGalleryNative.prototype._parse = function (value) {
    var key = String(value);
    if (this.colorCache && this.colorCache[key]) return this.colorCache[key];
    var resolved = key;
    var m = key.match(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)/);
    if (m) {
      var v = '';
      try { v = getComputedStyle(this.root).getPropertyValue(m[1]).trim(); } catch (e) { v = ''; }
      resolved = v || (m[2] || '').trim() || '#ffffff';
    }
    var rgb = [1, 1, 1];
    if (this.probe) {
      var p = this.probe;
      p.clearRect(0, 0, 1, 1);
      p.fillStyle = '#ffffff';
      p.fillStyle = resolved;
      p.fillRect(0, 0, 1, 1);
      var d = p.getImageData(0, 0, 1, 1).data;
      rgb = [d[0] / 255, d[1] / 255, d[2] / 255];
    }
    if (!this.colorCache) this.colorCache = {};
    this.colorCache[key] = rgb;
    return rgb;
  };

  CircularGalleryNative.prototype._init = function () {
    var self = this;
    var root = this.root;
    var canvas = this.canvas;
    var labelLayer = this.labelLayer;
    var caption = this.caption;

    var gl = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false
      });
    } catch (e) { gl = null; }

    if (!gl) { this._fallback(); return; }

    var program = link(gl);
    if (!program) { this._fallback(); return; }
    var u = program.uniforms;
    this.gl = gl;

    var vertices = [];
    for (var y = 0; y <= SEGMENTS_Y; y++) {
      for (var x = 0; x <= SEGMENTS_X; x++) vertices.push(x / SEGMENTS_X - 0.5, y / SEGMENTS_Y - 0.5);
    }
    var indices = [];
    for (var j = 0; j < SEGMENTS_Y; j++) {
      for (var i = 0; i < SEGMENTS_X; i++) {
        var a = j * (SEGMENTS_X + 1) + i;
        var b = a + 1;
        var c = a + SEGMENTS_X + 1;
        var d = c + 1;
        indices.push(a, b, d, a, d, c);
      }
    }
    var vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    var vertexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    var indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

    var anisotropy = gl.getExtension('EXT_texture_filter_anisotropic');
    var blank = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, blank);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));

    this.probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });

    var reduce = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    this.reduce = reduce;

    var textures = new Map();
    var view = { width: 1, height: 1, ratio: 1 };
    var state = {
      scroll: 0, target: 0, velocity: 0,
      open: 0, openTarget: 0,
      intro: self.s.intro && !reduce ? 0 : 1,
      waveTime: 0, ring: 0, keyboard: false,
      hovered: null,
      hover: new Map(), focus: new Map(),
      drag: null, lastInput: 0,
      active: 0, spacing: 1
    };
    var cards = [];
    var pool = [];
    var raf = 0;
    var last = 0;
    var visible = true;
    var snapTimer = 0;
    var lastItems = null;
    var typing = false;
    var resizePending = false;

    var textureFor = function (url) {
      var existing = textures.get(url);
      if (existing) return existing;
      var entry = { texture: null, aspect: 1, ready: 0, loaded: false };
      textures.set(url, entry);
      var image = new Image();
      image.crossOrigin = 'anonymous';
      image.decoding = 'async';
      image.onload = function () {
        if (!textures.has(url)) return;
        var texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (anisotropy) {
          var max = gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
          gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
        }
        entry.texture = texture;
        entry.aspect = image.naturalWidth / Math.max(1, image.naturalHeight);
        entry.loaded = true;
        wake();
      };
      image.onerror = function () { entry.failed = true; wake(); };
      image.src = url;
      return entry;
    };

    var prune = function (list) {
      var keep = new Set(list.map(function (item) { return item.image; }));
      textures.forEach(function (entry, url) {
        if (keep.has(url)) return;
        if (entry.texture) gl.deleteTexture(entry.texture);
        textures.delete(url);
      });
    };

    var measure = function () {
      var s = self.s;
      var height = 0.6 * view.height * s.itemSize;
      var width = height * s.itemAspect;
      var scale = Math.min(1, (view.width * 0.82) / width);
      return { w: width * scale, h: height * scale, spacing: width * scale * (1 + s.gap) };
    };

    var arcOf = function (x) {
      var s = self.s;
      if (!s.bend) return { y: 0, angle: 0 };
      var depth = (Math.abs(s.bend) * view.height) / WORLD_HEIGHT;
      var half = Math.max(view.width, view.height * 1.9) / 2;
      var radius = (half * half + depth * depth) / (2 * depth);
      var reach = Math.min(Math.abs(x), half, radius * 0.999);
      var arc = radius - Math.sqrt(radius * radius - reach * reach);
      var angle = Math.sign(x) * Math.asin(reach / radius);
      return s.bend > 0 ? { y: -arc, angle: -angle } : { y: arc, angle: angle };
    };

    var captionSize = function () { return clamp(view.height * 0.045, 15, 22); };

    var ensurePool = function (spacing) {
      var size = Math.ceil(view.width / Math.max(spacing, 1)) + 8;
      if (pool.length === size) return;
      labelLayer.replaceChildren();
      pool = [];
      for (var k = 0; k < size; k++) {
        var el = document.createElement('span');
        el.className = 'circular-gallery-label';
        el.style.opacity = '0';
        labelLayer.appendChild(el);
        pool.push({ el: el, slot: null, font: '', text: '' });
      }
    };

    var layout = function () {
      var s = self.s;
      var list = s.items;
      var count = list.length;
      var m = measure();
      var w = m.w, h = m.h, spacing = m.spacing;
      state.spacing = spacing;
      var introEase = 1 - Math.pow(1 - state.intro, 3);
      var scroll = state.scroll + (1 - introEase) * spacing * 1.6;
      var margin = Math.max(20, Math.min(view.width, view.height) * 0.06);
      var baseLabel = h * 0.072 * fontScale(s.font);
      var openFrame = function (item) {
        var aspect = textureFor(item.image).aspect || w / h;
        var titleSpace = item.text && s.showTitles ? captionSize() * 2.4 : 0;
        var captionSpace = titleSpace + (item.description || item.href ? 52 : 0);
        var width = Math.min(view.width - margin * 2, (view.height - margin * 2 - captionSpace) * aspect);
        return { width: width, height: width / aspect, y: captionSpace / 2, titleSpace: titleSpace };
      };
      var activeFrame = openFrame(list[wrap(state.active, count)]);
      var spread = Math.max(0, activeFrame.width / 2 - w / 2);
      var activeX = state.active * spacing - scroll;
      var first = Math.floor((scroll - view.width / 2 - spacing * 2) / spacing);
      var lastSlot = Math.ceil((scroll + view.width / 2 + spacing * 2) / spacing);
      var next = [];
      var lead = null;
      for (var slot = first; slot <= lastSlot; slot++) {
        var index = wrap(slot, count);
        var item = list[index];
        var entry = textureFor(item.image);
        var focus = ease(state.focus.get(slot) || 0);
        var cx = slot * spacing - scroll;
        cx += Math.sign(cx - activeX) * state.open * (1 - focus) * spread;
        var arc = arcOf(cx);
        var frame = focus > 0 ? openFrame(item) : activeFrame;
        var order = Math.abs(slot * spacing - state.scroll) / spacing;
        var shown = ease(clamp(state.intro * 2.2 - order * 0.22, 0, 1));
        var hover = state.hover.get(slot) || 0;
        var lift = 1 + hover * 0.04 * (1 - focus);
        var card = {
          slot: slot, index: index, item: item, entry: entry,
          x: mix(cx, 0, focus),
          y: mix(arc.y, frame.y, focus) - (1 - shown) * h * 0.18,
          angle: arc.angle * (1 - focus),
          w: mix(w, frame.width, focus) * lift,
          h: mix(h, frame.height, focus) * lift,
          radius: s.borderRadius * Math.min(w, h),
          alpha: shown * mix(1, 0.12, state.open * (1 - focus)),
          dim: state.open * (1 - focus) * 0.4,
          gray: s.grayscale ? 1 - Math.max(hover, focus, slot === state.active ? state.ring : 0) : 0,
          focus: focus,
          labelAlpha: mix(1 - state.open, 1, focus),
          labelSize: mix(baseLabel, captionSize(), focus),
          frame: frame
        };
        if (!lead || focus > lead.focus) lead = card;
        next.push(card);
      }
      next.sort(function (p, q) { return p.focus - q.focus || Math.abs(q.x) - Math.abs(p.x); });
      cards = next;
      var f = lead && lead.focus > 0 ? lead.frame : activeFrame;
      return { w: w, h: h, spacing: spacing, openH: f.height, openY: f.y, titleSpace: f.titleSpace };
    };

    var draw = function (metrics) {
      var s = self.s;
      var ratio = view.ratio;
      var speed = Math.min(Math.abs(state.velocity) / Math.max(metrics.spacing * 4, 1), 1);
      var wavePx = reduce ? 0 : s.wave * speed * view.height * 0.08 * ratio;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(program.program);
      gl.bindVertexArray(vao);
      gl.uniform2f(u.uResolution, canvas.width, canvas.height);
      gl.uniform1f(u.uFocal, view.height * 1.207 * ratio);
      gl.uniform1f(u.uWaveTime, state.waveTime);
      gl.uniform1f(u.uFade, s.fadeEdges);
      gl.uniform3fv(u.uPlaceholder, self._parse(s.textColor));
      gl.uniform3fv(u.uRingColor, self._parse(s.textColor));
      gl.uniform1f(u.uRingWidth, 2 * ratio);
      gl.uniform1f(u.uRingGap, 5 * ratio);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(u.uTexture, 0);
      var count = SEGMENTS_X * SEGMENTS_Y * 6;
      var blur = Math.max(10, metrics.h * 0.09) * ratio;
      var place = function (card) {
        gl.uniform2f(u.uCenter, card.x * ratio, card.y * ratio);
        gl.uniform2f(u.uSize, card.w * ratio, card.h * ratio);
        gl.uniform1f(u.uAngle, card.angle);
        gl.uniform1f(u.uRadius, Math.min(card.radius, card.w / 2, card.h / 2) * ratio);
        gl.uniform1f(u.uWave, wavePx * (1 - card.focus));
        gl.uniform1f(u.uAlpha, card.alpha);
      };
      if (s.shadow > 0) {
        gl.uniform1f(u.uShadow, s.shadow);
        gl.uniform1f(u.uBlur, blur);
        gl.uniform2f(u.uShadowOffset, 0, -blur * 0.45);
        gl.uniform1f(u.uPad, blur * 1.6);
        gl.bindTexture(gl.TEXTURE_2D, blank);
        cards.forEach(function (card) {
          place(card);
          gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
        });
      }
      gl.uniform1f(u.uShadow, 0);
      gl.uniform1f(u.uPad, 10 * ratio);
      cards.forEach(function (card) {
        place(card);
        var entry = card.entry;
        gl.bindTexture(gl.TEXTURE_2D, entry.texture || blank);
        gl.uniform1f(u.uImageAspect, entry.aspect);
        gl.uniform1f(u.uReady, entry.failed ? 0 : entry.ready);
        gl.uniform1f(u.uGray, card.gray);
        gl.uniform1f(u.uDim, card.dim);
        gl.uniform1f(u.uRing, card.slot === state.active ? state.ring * (1 - card.focus) : 0);
        gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
      });
    };

    var placeLabels = function (metrics) {
      var s = self.s;
      ensurePool(metrics.spacing);
      var used = new Set();
      var font = s.font;
      var fade = function (value) {
        if (s.fadeEdges <= 0) return 1;
        var t = clamp(value / s.fadeEdges, 0, 1);
        return t * t * t * (t * (t * 6 - 15) + 10);
      };
      if (s.showTitles) {
        cards.forEach(function (card) {
          if (!card.item.text) return;
          var entry = pool[wrap(card.slot, pool.length)];
          used.add(entry);
          if (entry.slot !== card.slot || entry.text !== card.item.text) {
            entry.slot = card.slot;
            entry.text = card.item.text;
            entry.el.textContent = card.item.text;
          }
          if (entry.font !== font) {
            entry.font = font;
            entry.el.style.font = font;
          }
          var size = card.labelSize;
          var offset = card.h / 2 + size * 1.1;
          var lx = card.x + Math.sin(card.angle) * offset;
          var ly = card.y - Math.cos(card.angle) * offset;
          var cssX = view.width / 2 + lx;
          var cssY = view.height / 2 - ly;
          var edge = fade(cssX / view.width) * fade(1 - cssX / view.width);
          entry.el.style.fontSize = size + 'px';
          entry.el.style.color = s.textColor;
          entry.el.style.transform =
            'translate(' + cssX + 'px,' + cssY + 'px) translate(-50%,-50%) rotate(' + (-card.angle) + 'rad)';
          entry.el.style.opacity = String(card.alpha * card.labelAlpha * mix(edge, 1, card.focus));
        });
      }
      pool.forEach(function (entry) {
        if (used.has(entry)) return;
        if (entry.el.style.opacity !== '0') entry.el.style.opacity = '0';
      });
      var top = view.height / 2 - (metrics.openY - metrics.openH / 2) + metrics.titleSpace + 4;
      caption.style.transform = 'translate(-50%,' + top + 'px)';
      caption.style.opacity = String(ease(clamp((state.open - 0.5) / 0.5, 0, 1)));
      caption.style.color = s.textColor;
      if (caption.dataset.font !== font) {
        caption.dataset.font = font;
        caption.style.font = font;
        caption.style.fontWeight = '400';
      }
      caption.style.fontSize = (captionSize() * 0.8) + 'px';
    };

    var nearest = function () { return Math.round(state.target / Math.max(state.spacing, 1)); };

    var setActive = function (index) {
      self.activeIndex = index;
      for (var n = 0; n < self.buttons.length; n++) {
        var on = n === index;
        self.buttons[n].tabIndex = on ? 0 : -1;
        if (on) self.buttons[n].setAttribute('aria-current', 'true');
        else self.buttons[n].removeAttribute('aria-current');
      }
    };

    var setSlot = function (slot, announce) {
      if (announce === undefined) announce = true;
      var s = self.s;
      state.target = slot * state.spacing;
      if (slot !== state.active) {
        state.active = slot;
        var index = wrap(slot, s.items.length);
        if (announce) setActive(index);
        if (s.onActiveChange) s.onActiveChange(index);
      }
      wake();
    };

    var setOpen = function (flag) {
      self.openState = flag;
      if (flag) self.closeBtn.setAttribute('data-visible', ''); else self.closeBtn.removeAttribute('data-visible');
      self.closeBtn.tabIndex = flag ? 0 : -1;
      self.caption.setAttribute('aria-hidden', flag ? 'false' : 'true');
      /* 展开态才让「查看详情」可点：父级 caption 是 pointer-events:none（继承），
         不显式打开的话链接永远点不中，点击会穿透到 canvas 被当成「点空白」。 */
      if (flag) self.caption.setAttribute('data-open', ''); else self.caption.removeAttribute('data-open');
      if (flag) self.captionLink.setAttribute('data-enabled', ''); else self.captionLink.removeAttribute('data-enabled');
      self.captionLink.tabIndex = flag ? 0 : -1;
      var cur = self.items[self.activeIndex % self.items.length];
      var name = cur ? (cur.text || cur.alt || '图片') : '';
      self.live.textContent = flag && cur ? name + ' 已展开' : '';
      self._syncCaption();
    };

    var openSlot = function (slot) {
      setSlot(slot);
      state.openTarget = 1;
      setOpen(true);
      wake();
    };

    var close = function () {
      state.openTarget = 0;
      setOpen(false);
      wake();
    };

    function wake() {
      if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame);
    }

    /* 手动推进一帧。rAF 在后台标签页、无头浏览器、虚拟时间下不会被驱动，
       没有这个入口就没法在那些环境里验证状态机。 */
    function step(now) {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      frame(now);
    }

    function applyResize() {
      var s = self.s;
      view.width = Math.max(1, root.clientWidth);
      view.height = Math.max(1, root.clientHeight);
      view.ratio = Math.min(s.dpr || global.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(view.width * view.ratio));
      canvas.height = Math.max(1, Math.round(view.height * view.ratio));
      var before = state.spacing;
      var mm = measure();
      if (before > 1 && mm.spacing !== before) {
        state.scroll = (state.scroll / before) * mm.spacing;
        state.target = (state.target / before) * mm.spacing;
      }
      state.spacing = mm.spacing;
    }

    var frame = function (now) {
      raf = 0;
      if (resizePending) { resizePending = false; applyResize(); }
      if (!visible || document.hidden) return;
      var s = self.s;
      var dt = last ? clamp((now - last) / 1000, 0.0005, 0.05) : 1 / 60;
      last = now;
      if (s.items !== lastItems) {
        lastItems = s.items;
        prune(s.items);
        s.items.forEach(function (item) { textureFor(item.image); });
      }
      var idle = now - state.lastInput > 1800;
      var auto = s.autoScroll && !reduce && !state.drag && state.open < 0.01
        && state.hovered === null && !state.keyboard && idle;
      if (auto) state.target += s.autoScroll * state.spacing * 0.25 * dt;
      var follow = reduce ? 1 : 1 - Math.pow(1 - s.scrollEase, dt * 60);
      var before = state.scroll;
      state.scroll += (state.target - state.scroll) * follow;
      if (Math.abs(state.target - state.scroll) < 0.05) state.scroll = state.target;
      var velocity = (state.scroll - before) / dt;
      state.velocity += (velocity - state.velocity) * (1 - Math.exp(-dt / 0.08));
      if (Math.abs(state.velocity) < 0.5) state.velocity = 0;
      state.waveTime += dt * 2.4;
      var openFollow = reduce ? 1 : 1 - Math.exp(-dt / 0.14);
      state.open += (state.openTarget - state.open) * openFollow;
      if (Math.abs(state.openTarget - state.open) < 0.001) state.open = state.openTarget;
      state.ring += ((state.keyboard ? 1 : 0) - state.ring) * (1 - Math.exp(-dt / 0.1));
      if (Math.abs((state.keyboard ? 1 : 0) - state.ring) < 0.002) state.ring = state.keyboard ? 1 : 0;
      if (state.intro < 1) state.intro = Math.min(1, state.intro + dt / INTRO_SECONDS);
      var settling = false;
      state.hover.forEach(function (value, slot) {
        var goal = slot === state.hovered ? 1 : 0;
        var nx = value + (goal - value) * (1 - Math.exp(-dt / 0.12));
        if (Math.abs(goal - nx) < 0.002) {
          if (goal === 0) state.hover.delete(slot); else state.hover.set(slot, 1);
        } else { state.hover.set(slot, nx); settling = true; }
      });
      if (state.openTarget > 0 && !state.focus.has(state.active)) state.focus.set(state.active, 0);
      state.focus.forEach(function (value, slot) {
        var goal = state.openTarget > 0 && slot === state.active ? 1 : 0;
        var nx = reduce ? goal : value + (goal - value) * (1 - Math.exp(-dt / 0.16));
        if (Math.abs(goal - nx) < 0.001) {
          if (goal === 0) state.focus.delete(slot); else state.focus.set(slot, 1);
        } else { state.focus.set(slot, nx); settling = true; }
      });
      textures.forEach(function (entry) {
        if (!entry.loaded || entry.ready >= 1) return;
        entry.ready = reduce ? 1 : Math.min(1, entry.ready + dt / 0.45);
        settling = true;
      });
      var slot = auto ? Math.round(state.scroll / Math.max(state.spacing, 1)) : nearest();
      if (slot !== state.active && !state.drag) {
        state.active = slot;
        var index = wrap(slot, s.items.length);
        setActive(index);
        if (s.onActiveChange) s.onActiveChange(index);
        self._syncCaption();
      }
      var metrics = layout();
      draw(metrics);
      placeLabels(metrics);
      var moving = (s.autoScroll && !reduce)
        || state.scroll !== state.target
        || state.velocity !== 0
        || state.open !== state.openTarget
        || state.intro < 1
        || (state.ring !== 0 && state.ring !== 1)
        || settling;
      if (moving) raf = requestAnimationFrame(frame);
      else last = 0;
    };

    var resize = function () { resizePending = true; wake(); };

    var point = function (event) {
      var rect = root.getBoundingClientRect();
      return { x: event.clientX - rect.left - rect.width / 2, y: rect.height / 2 - (event.clientY - rect.top) };
    };

    var hit = function (pt) {
      for (var k = cards.length - 1; k >= 0; k--) {
        var card = cards[k];
        if (card.alpha < 0.05) continue;
        var dx = pt.x - card.x;
        var dy = pt.y - card.y;
        var c = Math.cos(-card.angle);
        var s = Math.sin(-card.angle);
        var lx = c * dx - s * dy;
        var ly = s * dx + c * dy;
        if (Math.abs(lx) <= card.w / 2 && Math.abs(ly) <= card.h / 2) return card;
      }
      return null;
    };

    var setPointer = function (card) {
      var slot = card ? card.slot : null;
      if (slot !== state.hovered) {
        state.hovered = slot;
        if (slot !== null && !state.hover.has(slot)) state.hover.set(slot, 0);
        wake();
      }
      if (card) root.setAttribute('data-pointer', ''); else root.removeAttribute('data-pointer');
    };

    var snapNow = function () {
      var s = self.s;
      if (!s.snap && state.open < 0.5) return;
      setSlot(nearest());
    };

    var onPointerDown = function (event) {
      if (event.button !== 0) return;
      if (event.target.closest && event.target.closest('[data-gallery-close]')) return;
      if (event.target.closest && event.target.closest('.circular-gallery-caption-link')) return;
      var p = point(event);
      state.drag = {
        id: event.pointerId, x0: event.clientX, y0: event.clientY,
        start: state.target, moved: false, samples: [], p: p
      };
      state.lastInput = performance.now();
      wake();
    };

    var onPointerMove = function (event) {
      var drag = state.drag;
      if (drag && drag.id === event.pointerId) {
        var dx = event.clientX - drag.x0;
        var dy = event.clientY - drag.y0;
        if (!drag.moved && Math.hypot(dx, dy) > 6) {
          if (Math.abs(dy) > Math.abs(dx) && event.pointerType !== 'mouse') { state.drag = null; return; }
          drag.moved = true;
          if (root.setPointerCapture) root.setPointerCapture(event.pointerId);
          root.setAttribute('data-dragging', '');
          setPointer(null);
        }
        if (drag.moved) {
          state.target = drag.start - dx * (self.s.scrollSpeed / 2);
          drag.samples.push({ x: event.clientX, t: performance.now() });
          if (drag.samples.length > 6) drag.samples.shift();
          state.lastInput = performance.now();
          wake();
        }
        return;
      }
      if (event.pointerType === 'mouse') setPointer(hit(point(event)));
    };

    var onPointerUp = function (event) {
      var drag = state.drag;
      if (!drag || drag.id !== event.pointerId) return;
      state.drag = null;
      root.removeAttribute('data-dragging');
      if (root.hasPointerCapture && root.hasPointerCapture(event.pointerId)) root.releasePointerCapture(event.pointerId);
      if (drag.moved) {
        var samples = drag.samples;
        if (samples.length > 1) {
          var a = samples[0];
          var b = samples[samples.length - 1];
          var span = Math.max(b.t - a.t, 16);
          var speed = ((b.x - a.x) / span) * 1000;
          state.target -= speed * 0.18 * (self.s.scrollSpeed / 2);
        }
        snapNow();
        return;
      }
      var card = hit(drag.p);
      var s = self.s;
      if (!card) { if (state.open > 0.5) close(); return; }
      if (s.onItemClick) s.onItemClick(card.item, card.index);
      if (!s.openOnClick) { setSlot(card.slot); return; }
      if (state.open > 0.5 && card.slot === state.active) close();
      else openSlot(card.slot);
    };

    var onPointerCancel = function (event) {
      var drag = state.drag;
      if (!drag || drag.id !== event.pointerId) return;
      state.drag = null;
      root.removeAttribute('data-dragging');
      snapNow();
    };

    var onPointerLeave = function () { setPointer(null); };

    var onWheel = function (event) {
      var s = self.s;
      if (s.wheel === 'none') return;
      var unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.height : 1;
      var ax = Math.abs(event.deltaX);
      var ay = Math.abs(event.deltaY);
      var delta = ax > ay ? event.deltaX : event.deltaY;
      if (!delta) return;
      /* wheel:'x' —— 纵向滚轮交还给页面，否则嵌在长页面里会把滚动卡死 */
      if (s.wheel === 'x' && ax <= ay) return;
      event.preventDefault();
      state.target += delta * unit * (s.scrollSpeed / 2);
      state.lastInput = performance.now();
      clearTimeout(snapTimer);
      snapTimer = setTimeout(snapNow, 140);
      wake();
    };

    var onKeyDown = function (event) {
      var s = self.s;
      var step = STEPS[event.key];
      state.lastInput = performance.now();
      if (step) {
        event.preventDefault();
        if (root.contains(document.activeElement) && document.activeElement !== root) state.keyboard = true;
        setSlot(nearest() + step);
        var index = wrap(state.active, s.items.length);
        if (root.contains(document.activeElement) && self.buttons[index]) self.buttons[index].focus({ preventScroll: true });
        return;
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        var base = nearest() - wrap(nearest(), s.items.length);
        setSlot(event.key === 'Home' ? base : base + s.items.length - 1);
        return;
      }
      if (event.key === 'Escape' && state.openTarget > 0) { event.preventDefault(); close(); }
    };

    var onFocusIn = function (event) {
      if (!event.target.closest || !event.target.closest('[data-gallery-list]')) return;
      state.keyboard = typing || (event.target.matches && event.target.matches(':focus-visible'));
      wake();
    };

    var onAnyKey = function (event) {
      if (event.key === 'Tab' || (event.key && event.key.indexOf('Arrow') === 0)) typing = true;
    };

    var onAnyPointer = function () { typing = false; };

    var onFocusOut = function (event) {
      if (root.contains(event.relatedTarget)) return;
      state.keyboard = false;
      wake();
    };

    var onVisibility = function () { last = 0; wake(); };

    var onTheme = function () {
      self.colorCache = null;
      wake();
    };

    var resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(root);
    var intersection = new IntersectionObserver(function (entries) {
      visible = entries.some(function (entry) { return entry.isIntersecting; });
      if (visible) { last = 0; wake(); }
    });
    intersection.observe(root);

    /* 深 / 浅主题切换：颜色缓存要作废，否则标签会停在旧主题的色值上 */
    this._themeObserver = new MutationObserver(onTheme);
    this._themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    root.addEventListener('pointerdown', onPointerDown);
    root.addEventListener('pointermove', onPointerMove);
    root.addEventListener('pointerup', onPointerUp);
    root.addEventListener('pointercancel', onPointerCancel);
    root.addEventListener('pointerleave', onPointerLeave);
    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener('keydown', onKeyDown);
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('keydown', onAnyKey, true);
    document.addEventListener('pointerdown', onAnyPointer, true);
    this.closeBtn.addEventListener('click', close);

    lastItems = self.s.items;
    lastItems.forEach(function (item) { textureFor(item.image); });
    applyResize();
    wake();

    var slotFor = function (index) {
      var count = self.s.items.length;
      var slot = nearest();
      var base = slot - wrap(slot, count) + index;
      return [base - count, base, base + count].reduce(function (best, value) {
        return Math.abs(value - slot) < Math.abs(best - slot) ? value : best;
      });
    };

    this._engine = {
      wake: wake,
      step: step,
      open: function (index) { openSlot(slotFor(index)); },
      focus: function (index) { setSlot(slotFor(index), false); },
      close: close,
      state: state,
      view: view,
      cards: function () { return cards; }
    };

    this._teardown = function () {
      cancelAnimationFrame(raf);
      clearTimeout(snapTimer);
      resizeObserver.disconnect();
      intersection.disconnect();
      if (self._themeObserver) self._themeObserver.disconnect();
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('pointermove', onPointerMove);
      root.removeEventListener('pointerup', onPointerUp);
      root.removeEventListener('pointercancel', onPointerCancel);
      root.removeEventListener('pointerleave', onPointerLeave);
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('keydown', onKeyDown);
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('keydown', onAnyKey, true);
      document.removeEventListener('pointerdown', onAnyPointer, true);
      self.closeBtn.removeEventListener('click', close);
      labelLayer.replaceChildren();
      textures.forEach(function (entry) { if (entry.texture) gl.deleteTexture(entry.texture); });
      gl.deleteTexture(blank);
      gl.deleteProgram(program.program);
      gl.deleteBuffer(vertexBuffer);
      gl.deleteBuffer(indexBuffer);
      gl.deleteVertexArray(vao);
      var lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      self.gl = null;
      self._engine = null;
    };
  };

  /* 展开态的说明文字 + 「查看详情」链接 */
  CircularGalleryNative.prototype._syncCaption = function () {
    var cur = this.items[this.activeIndex % this.items.length];
    if (!cur) return;
    this.captionText.textContent = cur.description || '';
    this.captionText.style.display = cur.description ? '' : 'none';
    if (cur.href) {
      this.captionLink.href = cur.href;
      this.captionLink.style.display = '';
    } else {
      this.captionLink.style.display = 'none';
    }
  };

  /* WebGL2 不可用时的降级：横向滚动条带，内容一样能看到 */
  CircularGalleryNative.prototype._fallback = function () {
    var self = this;
    this.fallback = true;
    this.root.classList.add('circular-gallery--fallback');
    this.canvas.style.display = 'none';
    this.labelLayer.style.display = 'none';
    this.caption.style.display = 'none';
    this.closeBtn.style.display = 'none';

    var strip = document.createElement('div');
    strip.className = 'circular-gallery-fallback';
    this.items.forEach(function (item) {
      var fig = document.createElement('figure');
      var img = document.createElement('img');
      img.src = item.image;
      img.alt = item.alt || item.text || '';
      img.loading = 'lazy';
      img.decoding = 'async';
      fig.appendChild(img);
      if (item.text) {
        var cap = document.createElement('figcaption');
        cap.textContent = item.text;
        fig.appendChild(cap);
      }
      if (item.href) {
        var a = document.createElement('a');
        a.href = item.href;
        a.setAttribute('aria-label', item.text || '查看详情');
        fig.appendChild(a);
      }
      strip.appendChild(fig);
    });
    this.root.appendChild(strip);
    this._fallbackStrip = strip;
    void self;
  };

  /* ---- 公开 API ---- */
  CircularGalleryNative.prototype.open = function (index) {
    if (this._engine) this._engine.open(index);
  };
  CircularGalleryNative.prototype.focus = function (index) {
    if (this._engine) this._engine.focus(index);
  };
  CircularGalleryNative.prototype.close = function () {
    if (this._engine) this._engine.close();
  };
  CircularGalleryNative.prototype.wake = function () {
    if (this._engine) this._engine.wake();
  };

  /* 运行中改参数：只改允许热改的键，其余需要重建 */
  CircularGalleryNative.prototype.set = function (patch) {
    if (!patch) return this;
    var HOT = {
      bend: 1, textColor: 1, borderRadius: 1, font: 1, scrollSpeed: 1, scrollEase: 1,
      itemSize: 1, itemAspect: 1, gap: 1, wave: 1, fadeEdges: 1, shadow: 1,
      grayscale: 1, showTitles: 1, snap: 1, autoScroll: 1, wheel: 1
    };
    for (var k in patch) {
      if (!HOT[k]) continue;
      this.s[k] = patch[k];
      if (k === 'textColor') this.root.style.color = patch[k];
    }
    if (this._engine) this._engine.wake();
    return this;
  };

  CircularGalleryNative.prototype.setItems = function (items) {
    this.items = Array.isArray(items) ? items : [];
    this.s.items = this.items;
    this.activeIndex = 0;
    if (this.fallback) {
      if (this._fallbackStrip) this._fallbackStrip.remove();
      this._fallback();
      this._buildList();
      return this;
    }
    this._buildList();
    this._syncCaption();
    if (this._engine) this._engine.wake();
    return this;
  };

  /* 主题切换后调用：清掉颜色缓存 */
  CircularGalleryNative.prototype.refreshTheme = function () {
    this.colorCache = null;
    if (this._engine) this._engine.wake();
    return this;
  };

  CircularGalleryNative.prototype.destroy = function () {
    if (this._teardown) { this._teardown(); this._teardown = null; }
    if (this._fallbackStrip) { this._fallbackStrip.remove(); this._fallbackStrip = null; }
    this.root.textContent = '';
    this.root.classList.remove('circular-gallery', 'circular-gallery--fallback');
    this.root.removeAttribute('role');
    this.root.removeAttribute('aria-roledescription');
    this.root.removeAttribute('aria-label');
    this.root.removeAttribute('data-pointer');
    this.root.removeAttribute('data-dragging');
  };

  global.CircularGalleryNative = CircularGalleryNative;
})(window);
