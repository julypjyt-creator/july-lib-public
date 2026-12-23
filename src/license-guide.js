/* ============================================================
   license-guide.js — 「版权使用说明」入口与浮窗（图库 / 合集页共用）
   ------------------------------------------------------------
   放在板块标题旁边，点开是一张把五档说清楚的卡片。

   内容不写死，全部从 license.js 的 TIERS 推出来 ——
   改档位定义只改那一个文件，这里不会和条款对不上。

   重点要讲清楚的是「署名」：用户不知道「必须署名」到底要做什么。
   所以浮窗里单独给一条人话解释 + 一句可以直接抄的示例文案。
   ============================================================ */
(function () {
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  var QN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">'
    + '<circle cx="12" cy="12" r="9"/><path d="M14.5 15.5a2.5 2.5 0 1 1-2.5-4 2 2 0 0 0 2-2 2.5 2.5 0 0 0-5 0"/>'
    + '<circle cx="12" cy="7" r=".9" fill="currentColor" stroke="none"/></svg>';

  /* 一档「能不能直接用」的结论 —— 从三个轴推，不额外维护一份列表 */
  function verdict(t) {
    if (!t.axes) return { text: '逐案签约', cls: 'neg' };
    if (t.axes.commercial && t.axes.derivative) return { text: '可直接用 · 含商用', cls: 'pos' };
    if (t.axes.derivative && !t.axes.commercial) return { text: '可直接用 · 仅非商业', cls: 'mid' };
    return { text: '仅个人浏览', cls: 'neg' };
  }

  function axesChips(t) {
    var L = window.LibLicense;
    var list = L.axesText(t.code);
    if (!list) return '<span class="lg-chip">按合同逐案约定</span>';
    /* 只留「对使用者有约束」的项：
       许可轴永远显示（可/禁都要看清），义务轴只在需要履行时才显示。
       否则 A 档会挂出「免署名 / 免相同方式共享」两个反义标签，
       占位置又容易让人误读成一种限制。 */
    return list.map(function (x) {
      if (x.must) {
        return x.ok ? '<span class="lg-chip req">需' + x.k + '</span>' : '';
      }
      return '<span class="lg-chip ' + (x.ok ? 'yes' : 'no') + '">'
        + (x.ok ? '可' : '禁') + x.k + '</span>';
    }).filter(Boolean).join('');
  }

  /* 每档一句人话，说明「拿它去做什么最合适」—— 避免只堆条款 */
  var PLAIN = {
    A: '随便用。商用、改图、拿去训练模型都行，连署名都不用。',
    B: '可以直接用，商用也行。发出来的作品里标一下我就好。',
    C: '可以直接用，但不能卖钱。改了之后再发，也要同样允许别人接着用。',
    D: '只能自己看、自己当壁纸。想商用或者改图，先来谈。',
    E: '公开授权不覆盖这一档，按需签约。'
  };

  function cardHtml(t) {
    var v = verdict(t);
    return '<div class="lg-card">'
      + '<div class="lg-ch">'
      +   '<span class="lg-code">' + esc(t.code) + '</span>'
      +   '<span class="lg-nm">' + esc(t.name) + '</span>'
      +   '<em>' + esc(t.en || '') + '</em>'
      +   '<span class="lg-verdict ' + v.cls + '">' + v.text + '</span>'
      + '</div>'
      + '<div class="lg-chips">' + axesChips(t) + '</div>'
      + '<div class="lg-plain">' + esc(PLAIN[t.code] || t.summary) + '</div>'
      + '</div>';
  }

  function bodyHtml() {
    var L = window.LibLicense;
    if (!L) return '<p>授权档位还没加载。</p>';

    return ''
      /* 开门见山：大多数人只关心「我能不能用」 */
      + '<div class="lg-lead">'
      +   '<b>A、B、C 三档可以直接拿走用</b>，不用来问我。'
      +   '其中 <b>C 档只能用于非商业</b>（不能卖、不能接商单）；<b>A 档连署名都不需要</b>。'
      + '</div>'

      /* 署名：这是最多人看不懂的一条，单独用人话讲 */
      + '<div class="lg-note">'
      +   '<div class="lg-note-h">'
      +     '<span class="lg-note-i">' + QN + '</span>什么是「署名」？'
      +   '</div>'
      +   '<p>就是<b>你发作品的时候，提一下这个素材是我做的</b>。不用长篇大论，'
      +     '在我能看到的地方 @ 一下，或者在简介/评论区写一句来源就够了。</p>'
      +   '<p>可以直接照抄这句：<code>素材来源于：https://julycreator.com 或者 @新奥尔良泡椒鱼头（b站）</code></p>'
      +   '<p class="dim">B、C 两档需要署名；A 档不需要。注明之后，别人也能顺着找到原图。</p>'
      + '</div>'

      + '<div class="lg-grid">'
      +   L.TIERS.map(cardHtml).join('')
      + '</div>'

      + '<div class="lg-foot">'
      +   '每张图的档位标在卡片右下角和详情页里。需要商用授权、独家买断或 AI 训练授权，'
      +   '直接到作品详情页点「申请商用授权」，或通过交流区联系我。'
      + '</div>';
  }

  var built = null;
  function modal() {
    if (built && document.body.contains(built)) return built;
    built = document.createElement('div');
    built.className = 'lg-mask';
    built.setAttribute('role', 'dialog');
    built.setAttribute('aria-modal', 'true');
    built.setAttribute('aria-label', '版权使用说明');
    built.innerHTML = '<div class="lg-modal">'
      + '<div class="lg-h">'
      +   '<span>版权使用说明</span>'
      +   '<button class="lg-x" aria-label="关闭">×</button>'
      + '</div>'
      + '<div class="lg-body" id="lgBody"></div>'
      + '</div>';
    document.body.appendChild(built);

    built.addEventListener('click', function (e) {
      if (e.target === built || e.target.closest('.lg-x')) close();
    });
    return built;
  }

  function open() {
    var m = modal();
    var body = m.querySelector('#lgBody');
    if (body) body.innerHTML = bodyHtml();
    m.classList.add('on');
    document.documentElement.style.overflow = 'hidden';
  }

  function close() {
    if (built) built.classList.remove('on');
    document.documentElement.style.overflow = '';
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') close();
  });

  /* 把入口按钮插到标题右边。
     A3 用 #pageTitle（切换模块时标题会变，按钮不能跟着被冲掉，
     所以挂在标题的父元素里、由 page 自己重建时不动它）；
     合集页用 .ph h1。两个选择器都试一遍，谁在就挂谁。 */
  function mount(sel) {
    var h = sel ? document.querySelector(sel)
                : (document.getElementById('pageTitle') || document.querySelector('.ph h1'));
    if (!h) return false;
    if (h.parentElement.querySelector('.lg-btn')) return true;

    var btn = document.createElement('button');
    btn.className = 'lg-btn';
    btn.type = 'button';
    btn.innerHTML = '<span class="lg-ic">©</span>版权使用说明';
    btn.addEventListener('click', open);

    /* h1 是块级元素，直接把按钮插在它后面会换行掉到标题下面。
       套一层 flex 让两者同排、按基线对齐；h1 节点本身不换，
       页面里按 id 取标题、改文字的代码都不受影响。 */
    if (!h.parentElement.classList.contains('lg-titlerow')) {
      var row = document.createElement('div');
      row.className = 'lg-titlerow';
      h.parentElement.insertBefore(row, h);
      row.appendChild(h);
      row.appendChild(btn);
    } else {
      h.parentElement.appendChild(btn);
    }
    return true;
  }

  window.LibLicenseGuide = { mount: mount, open: open, close: close };
})();
