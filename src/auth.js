/* ============================================================
   auth.js — 登录态与角色（服务端权威 + 本地缓存）
   ------------------------------------------------------------
   真相在服务端：
     GET  /api/auth/me       → { user: {email,name,role,perms[]} | null }
     POST /api/auth/logout
   这个文件里的 localStorage 只是「缓存」，为了首屏不闪一下。
   改缓存里的 role/perms 只能骗按钮显不显示，所有写操作都得
   过服务端的 requirePerm()，越权会拿到 403。

   后端没起来时（比如本地直接打开 html），sync 会失败，
   online() 变 false，界面按未登录处理，不报错。
   ============================================================ */
(function () {
  var KEY = 'ytlib-auth-v1';
  var API = '/api';

  var ROLES = {
    GUEST:  { name: '访客',       short: '访客' },
    ADMIN:  { name: '超级管理员', short: '超管' },
    EDITOR: { name: '内容编辑',   short: '编辑' },
    USER:   { name: '普通用户',   short: '用户' }
  };

  function read() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY));
      if (!v || !v.email) return null;
      return v;
    } catch (e) { return null; }
  }

  var state = { online: null, checked: false, busy: false };

  function write(u, silent) {
    try {
      if (u) localStorage.setItem(KEY, JSON.stringify(u));
      else localStorage.removeItem(KEY);
    } catch (e) {}
    if (!silent) {
      document.dispatchEvent(new CustomEvent('lib-auth', { detail: u }));
      renderSlots();
    }
  }

  function initial(name, email) {
    var n = (name || '').trim();
    if (n) return n.slice(0, 1).toUpperCase();
    return (email || '?').slice(0, 1).toUpperCase();
  }

  /* 6 位会员编号：服务端存整数（1 号固定是超管），展示统一补零 —— 2 → 000002。
     0 / 缺省返回 ''（还没发到号，界面上就别显示）。超过 6 位不截断。 */
  function userNo(n) {
    n = Number(n) || 0;
    if (n <= 0) return '';
    var s = String(n);
    while (s.length < 6) s = '0' + s;
    return s;
  }

  /* ---------- 顶栏：登录按钮 ↔ 头像 ---------- */
  function renderSlots() {
    var u = read();
    var logged = !!u;

    document.body.classList.toggle('logged-in', logged);
    document.body.classList.toggle('is-guest', !logged);
    document.body.classList.toggle('is-logged', logged);
    document.body.classList.toggle('auth-offline', state.online === false);

    document.querySelectorAll('.btn-login').forEach(function (n) {
      n.style.display = logged ? 'none' : '';
    });
    document.querySelectorAll('.uavwrap').forEach(function (n) {
      n.style.display = logged ? 'flex' : 'none';
    });

    var umName = document.getElementById('umName');
    var umMail = document.getElementById('umMail');
    var umRole = document.getElementById('umRole');
    if (umName) umName.textContent = logged ? (u.name || u.email) : '—';
    if (umMail) umMail.textContent = logged ? u.email : '—';
    if (umRole) umRole.textContent = logged ? (ROLES[u.role] || ROLES.USER).name : '—';

    /* 会员编号：下拉菜单里邮箱下面补一行「编号 000002」。
       各页菜单的 HTML 里没有这个槽，这里按需插一条，改一处全站生效。 */
    var umNo = document.getElementById('umNo');
    if (!umNo && umMail && umMail.parentNode) {
      umNo = document.createElement('em');
      umNo.id = 'umNo';
      umNo.style.cssText = 'display:block;font-style:normal;font-size:10.5px;color:var(--text3);margin-top:2px;letter-spacing:.04em';
      umMail.parentNode.insertBefore(umNo, umMail.nextSibling);
    }
    if (umNo) {
      var noTxt = logged ? userNo(u.no) : '';
      umNo.textContent = noTxt ? ('编号 ' + noTxt) : '';
      umNo.style.display = noTxt ? '' : 'none';
    }

    document.querySelectorAll('.uav, [data-auth-slot]').forEach(function (el) {
      if (!logged) return;
      el.title = (u.name || u.email) + ' · ' + (ROLES[u.role] || ROLES.USER).name;
      var dot = el.querySelector('.uav-dot');
      if (u.avatar) {
        el.style.backgroundImage = 'url("' + u.avatar + '")';
        el.style.backgroundSize = 'cover';
        el.textContent = '';
        if (dot) el.appendChild(dot);
      } else {
        el.textContent = initial(u.name, u.email);
        if (dot) el.appendChild(dot);
      }
    });

    document.querySelectorAll('[data-requires-login]').forEach(function (n) {
      n.classList.toggle('need-login', !u);
    });
    document.querySelectorAll('[data-requires-admin]').forEach(function (n) {
      n.style.display = can('admin.enter') ? '' : 'none';
    });
    document.querySelectorAll('[data-perm]').forEach(function (n) {
      n.style.display = can(n.getAttribute('data-perm')) ? '' : 'none';
    });
  }

  /* ---------- 收藏 / 下载：跟着账号走 ----------
     这两个模块的真相在服务端（userdata.likes / downloads），
     localStorage 只是缓存。以前只有「我的」页会去 /api/me 拉一次，
     结果换电脑登录后资源库里的心全是空的，点一下还会因为 toggle
     反向把服务端的收藏取消掉。现在放到这里：每个页面都会对齐。 */
  var inflight = null;
  function hydrateBag() {
    if (!window.LibLikes && !window.LibDownloads) return Promise.resolve(null);
    if (inflight) return inflight;
    var revAt = window.LibLikes ? LibLikes.rev() : 0;
    var dlRevAt = (window.LibDownloads && LibDownloads.rev) ? LibDownloads.rev() : 0;
    inflight = api('/me').then(function (d) {
      inflight = null;
      if (!d) return d;
      if (window.LibLikes && Array.isArray(d.likes)) {
        var ids = d.likes.map(function (a) { return a && a.id; }).filter(Boolean);
        LibLikes.setFromServer(ids, revAt);
      }
      if (window.LibDownloads && Array.isArray(d.downloads)) {
        /* 服务端返回 [{id, at}]：整体覆盖本地（而不是逐条 mark 叠加），
           这样同一台电脑换个账号登录，看到的是当前账号自己的下载履历。
           详情页的「你已下载过」标记靠这些 at 显示次数与上次时间。 */
        if (LibDownloads.setFromServer) {
          LibDownloads.setFromServer(d.downloads, dlRevAt);
        } else {
          d.downloads.forEach(function (r) {
            if (r && r.id) LibDownloads.mark(r.id);
          });
        }
      }
      return d;
    }).catch(function () { inflight = null; return null; });
    return inflight;
  }

  /* 退出登录 / 登录态失效时清掉本地收藏与下载缓存，
     免得同一台电脑换个人登录还看到上一个人的收藏。 */
  function clearBag() {
    try { if (window.LibLikes) LibLikes.clear(); } catch (e) {}
    try { if (window.LibDownloads) LibDownloads.clear(); } catch (e) {}
  }

  /* ---------- 与服务端对齐 ---------- */
  function syncMe() {
    if (state.busy) return Promise.resolve(read());
    state.busy = true;
    return fetch(API + '/auth/me', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Accept': 'application/json' }
    })
      .then(function (r) {
        var ct = r.headers.get('content-type') || '';
        if (!r.ok || ct.indexOf('json') < 0) throw new Error('bad response');
        return r.json();
      })
      .then(function (d) {
        state.online = true;
        state.checked = true;
        state.busy = false;
        var u = d.user || null;
        var cached = read();
        if (u) write(u, true);
        else if (cached) { write(null, true); clearBag(); }   /* 服务端说没登录 → 缓存过期 */
        renderSlots();
        state.bag = u ? hydrateBag() : Promise.resolve(null);
        return u;
      })
      .catch(function () {
        /* 后端没起 / 反代没配。保留缓存当降级视图，但标记出来 */
        state.online = false;
        state.checked = true;
        state.busy = false;
        renderSlots();
        return read();
      });
  }

  function can(perm) {
    var u = read();
    if (!u) return false;
    if (!u.perms || !u.perms.length) return false;   /* 没拿到权限点就当作无权 */
    return u.perms.indexOf(perm) >= 0 || u.perms.indexOf('*') >= 0;
  }

  /* ---------- 统一请求封装 ---------- */
  function api(path, body, method) {
    return fetch(API + path, {
      method: method || (body ? 'POST' : 'GET'),
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body ? { 'Content-Type': 'application/json' } : { 'Accept': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      var ct = r.headers.get('content-type') || '';
      if (ct.indexOf('json') < 0) {
        throw Object.assign(new Error('接口未部署'), { code: 'offline', status: r.status });
      }
      return r.json().then(function (d) {
        if (!r.ok) {
          throw Object.assign(new Error(d.error || ('http ' + r.status)), {
            code: d.error || 'http_' + r.status, status: r.status, data: d
          });
        }
        return d;
      });
    }, function (e) {
      throw Object.assign(new Error('网络中断'), { code: 'offline', cause: e });
    });
  }

  var readyP = syncMe();

  window.LibAuth = {
    ROLES: ROLES,
    API: api,
    current: read,
    /* 6 位会员编号格式化：LibAuth.userNo(2) → '000002'（0 / 空 → ''） */
    userNo: userNo,
    online: function () { return state.online; },
    checked: function () { return state.checked; },
    isLoggedIn: function () { return !!read(); },
    role: function () { var u = read(); return u ? u.role : 'GUEST'; },
    isAdmin: function () { return can('user.list'); },
    isEditor: function () { return can('admin.enter'); },
    can: can,
    perms: function () { var u = read(); return (u && u.perms) || []; },
    sync: syncMe,
    ready: readyP,
    /* 收藏/下载对齐完成的 promise。页面要基于「真实收藏」渲染时等它，
       否则可能先画出空的心再被覆盖。 */
    bag: function () {
      /* 登录态还没确认就别急着拉：未登录拉 /api/me 只会拿 401。
         等 ready 之后再判断一次，已登录才开始对齐。 */
      if (state.bag) return state.bag;
      state.bag = state.checked
        ? (read() ? hydrateBag() : Promise.resolve(null))
        : readyP.then(function (u) { return u ? (state.bag = hydrateBag()) : null; });
      return state.bag;
    },
    /* 登录成功后写入服务端返回的用户对象（含 role 与 perms） */
    set: function (user) {
      write(user);
      if (user) state.bag = hydrateBag();
      return user;
    },
    logout: function () {
      /* 先清本地，界面立刻变；再通知服务端删会话。
         即使请求失败，服务端的 session 也会自然过期。 */
      write(null);
      clearBag();
      state.bag = null;
      return api('/auth/logout', {}, 'POST').catch(function () {});
    },
    refresh: renderSlots
  };

  /* 未登录时点需要权限的东西，统一提示 */
  window.requireLogin = function (msg) {
    if (window.LibAuth && LibAuth.isLoggedIn()) return true;
    var t = document.getElementById('toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'toast';
      t.className = 'toast';
      document.body.appendChild(t);
    }
    var offline = state.online === false;
    t.innerHTML = '<b>' + (offline ? '登录服务未启动，暂时无法登录' : (msg || '登录后才能使用这个功能')) + '</b>' +
      (offline ? '' : '<a href="./A6-登录.html">去登录</a>');
    t.classList.add('on');
    clearTimeout(t._tm);
    t._tm = setTimeout(function () { t.classList.remove('on'); }, offline ? 4000 : 2600);
    return false;
  };

  /* 未登录时任何头像槽都不出现 */
  (function () {
    var st = document.createElement('style');
    st.textContent = 'body.is-guest .uav,body.is-guest .uavwrap{display:none!important}';
    (document.head || document.documentElement).appendChild(st);
  })();

  document.addEventListener('DOMContentLoaded', renderSlots);
  window.addEventListener('storage', function (e) {
    if (e.key === KEY) renderSlots();
  });
  renderSlots();
  syncMe();
})();
