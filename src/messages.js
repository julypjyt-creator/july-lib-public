/* ============================================================
   messages.js — 「我的消息」列表页的渲染逻辑
   ------------------------------------------------------------
   只做渲染，鉴权与角标在 inbox.js。
   一条消息 = 有人回复了我的留言 / 评论。点进去要跳到原处：
     交流区  → community.html?b=<留言id>#b-<留言id>
     资源评论 → work.html?id=<assetId>&c=<评论id>#c-<评论id>

   页面打开即视为「看过」：整页已读。不做「逐条已读」——
   列表本身就是全部内容，非要用户一条条点开反而繁琐。
   ============================================================ */
(function () {
  var ALL = [];
  var FILTER = 'all';
  var LIMIT = 50;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function rel(ts) {
    var t = ts || 0;
    var diff = Date.now() - t;
    if (diff < 60e3) return '刚刚';
    if (diff < 3600e3) return Math.floor(diff / 60e3) + ' 分钟前';
    if (diff < 86400e3) return Math.floor(diff / 3600e3) + ' 小时前';
    if (diff < 7 * 86400e3) return Math.floor(diff / 86400e3) + ' 天前';
    var d = new Date(t);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function hrefOf(m) {
    if (m.kind === 'board') {
      return './community.html?b=' + encodeURIComponent(m.targetId) + '#b-' + encodeURIComponent(m.targetId);
    }
    return './work.html?id=' + encodeURIComponent(m.assetId || '')
      + '&c=' + encodeURIComponent(m.targetId) + '#c-' + encodeURIComponent(m.targetId);
  }

  function kindLabel(m) {
    if (m.kind === 'board') return '交流区';
    return m.assetTitle ? ('评论 · ' + m.assetTitle) : '资源评论';
  }

  /* 未读消息用左侧一道橙线 + 稍亮的底色标出来，不做加粗整段：
     中文正文加粗后笔画糊成一团，反而更难读。 */
  function itemHTML(m) {
    var av = m.avh
      ? '<div class="msg-av" data-avh="' + esc(m.avh) + '">' + esc((m.fromName || '?').charAt(0).toUpperCase()) + '</div>'
      : '<div class="msg-av">' + esc((m.fromName || '?').charAt(0).toUpperCase()) + '</div>';
    return '<a class="msg' + (m.read ? '' : ' unread') + '" href="' + hrefOf(m) + '">'
      + av
      + '<div class="msg-body">'
      + '<div class="msg-top"><b>' + esc(m.fromName || '有人') + '</b>'
      + '<span class="msg-do">回复了你</span>'
      + '<span class="msg-t">' + rel(m.at) + '</span></div>'
      + '<div class="msg-text">' + esc(m.text) + '</div>'
      + '<div class="msg-foot"><i class="msg-kind">' + esc(kindLabel(m)) + '</i>'
      + '<span class="msg-go">去看看 →</span></div>'
      + '</div></a>';
  }

  /* 头像：和详情页同一套接口，同一个 hash 只请求一次 */
  var AV = {}, WAIT = {};
  function paintAvatars(root) {
    var nodes = (root || document).querySelectorAll('[data-avh]');
    for (var i = 0; i < nodes.length; i++) {
      (function (el) {
        var h = el.getAttribute('data-avh');
        if (!h) return;
        if (AV[h] !== undefined) { if (AV[h]) apply(el, AV[h]); return; }
        if (WAIT[h]) { WAIT[h].push(el); return; }
        WAIT[h] = [el];
        fetch('/api/avatar?h=' + encodeURIComponent(h), { credentials: 'same-origin' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (d) {
            AV[h] = (d && d.avatar) || '';
            (WAIT[h] || []).forEach(function (e) { if (AV[h]) apply(e, AV[h]); });
            delete WAIT[h];
          })
          .catch(function () { AV[h] = ''; delete WAIT[h]; });
      })(nodes[i]);
    }
  }
  function apply(el, url) {
    el.style.backgroundImage = 'url("' + url + '")';
    el.classList.add('has-av');
    el.textContent = '';
  }

  function counts() {
    var unread = ALL.filter(function (m) { return !m.read; }).length;
    var board = ALL.filter(function (m) { return m.kind === 'board'; }).length;
    var cmt = ALL.length - board;
    return { all: ALL.length, board: board, comment: cmt, unread: unread };
  }

  function paintTabs() {
    var c = counts();
    setText('cAll', c.all);
    setText('cBoard', c.board);
    setText('cComment', c.comment);
    /* 未读 tab 没有就不显示 0，避免「未读 0」这种没意义的入口 */
    var ub = document.getElementById('cUnread');
    if (ub) { ub.textContent = c.unread; ub.hidden = c.unread <= 0; }
  }

  function setText(id, v) {
    var el = document.getElementById(id);
    if (el) el.textContent = v;
  }

  function filtered() {
    if (FILTER === 'board') return ALL.filter(function (m) { return m.kind === 'board'; });
    if (FILTER === 'comment') return ALL.filter(function (m) { return m.kind === 'comment'; });
    if (FILTER === 'unread') return ALL.filter(function (m) { return !m.read; });
    return ALL;
  }

  function render() {
    var list = document.getElementById('msgList');
    var empty = document.getElementById('msgEmpty');
    var more = document.getElementById('msgMore');
    if (!list) return;

    var rows = filtered();
    if (!rows.length) {
      list.innerHTML = '';
      if (empty) {
        empty.hidden = false;
        var isUnread = FILTER === 'unread';
        /* 空状态的文案要分情况：没消息 / 都看完了，是两种心情 */
        var b = empty.querySelector('b');
        var p = empty.querySelector('p');
        if (b) b.textContent = isUnread ? '没有未读消息' : '还没有人回复你';
        if (p) p.textContent = isUnread
          ? '回复都看过了。有新的会在这里出现。'
          : '在交流区留言、或在资源下面评论，别人回复你时，会在这里提醒。';
      }
      if (more) more.hidden = true;
    } else {
      if (empty) empty.hidden = true;
      list.innerHTML = rows.map(itemHTML).join('');
      paintAvatars(list);
      if (more) more.hidden = rows.length < ALL.length;
    }
    paintTabs();
  }

  function load() {
    return LibInbox.list(LIMIT).then(function (d) {
      ALL = (d && d.messages) || [];
      render();
      /* 列表已经全部呈现（未读也以橙色标出来了），这里再标已读。
         标记在后，所以用户第一眼还能看到哪些是新的。 */
      return LibInbox.markRead().then(function () {});
    }).catch(function (e) {
      if (e && e.code === 'unauthorized') {
        var g = document.getElementById('msgGate');
        if (g) g.hidden = false;
        var m = document.getElementById('msgMain');
        if (m) m.hidden = true;
        return;
      }
      var list = document.getElementById('msgList');
      if (list) list.innerHTML = '<div class="msg-err">加载失败，稍后重试</div>';
    });
  }

  /* 从 URL 的 ?tab= 进来时预选分类（顶栏红点跳 unread） */
  function boot() {
    if (!window.LibAuth || !LibAuth.isLoggedIn()) {
      var g = document.getElementById('msgGate');
      if (g) g.hidden = false;
      var mm = document.getElementById('msgMain');
      if (mm) mm.hidden = true;
      return;
    }

    var t = '';
    try { t = new URLSearchParams(location.search).get('tab') || ''; } catch (e) {}
    if (t === 'board' || t === 'comment' || t === 'unread') FILTER = t;

    document.querySelectorAll('.mtabs button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-f') === FILTER);
      b.onclick = function () {
        FILTER = b.getAttribute('data-f');
        document.querySelectorAll('.mtabs button').forEach(function (x) { x.classList.toggle('on', x === b); });
        render();
        try { history.replaceState(null, '', location.pathname + (FILTER === 'all' ? '' : '?tab=' + FILTER)); } catch (e) {}
      };
    });

    var rd = document.getElementById('msgReadAll');
    if (rd) rd.onclick = function () {
      LibInbox.markRead().then(function () {
        ALL.forEach(function (m) { m.read = true; });
        render();
      });
    };

    load();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
