'use strict';
/* ============================================================
   server.js — July LIB 登录服务（零第三方依赖）
   ------------------------------------------------------------
   只做一件事：邮箱验证码登录 + 会话。
   监听 127.0.0.1:8790，由 nginx 把 /api/ 反代过来。

   接口：
     POST /api/auth/send      {email}            → 发六位验证码
     POST /api/auth/verify    {email, code}      → 校验并下发会话
     GET  /api/auth/me                           → 当前用户
     POST /api/auth/logout                       → 注销
     POST /api/auth/profile   {name, avatar}     → 改显示名 / 头像
     GET  /api/health                            → 自检

   角色判定在服务端：ADMIN_EMAILS 里的邮箱是超管，其他一律 USER。
   前端那份 auth.js 只是缓存，改了也没用。
   ============================================================ */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Store = require('./store');
const mailer = require('./mailer');
const roles = require('./roles');
const storage = require('./storage');
const risk = require('./risk');

/* ---------------- 标签属性（分组） ----------------
   前后端共用这一套。前台筛选栏的每个分组就从这里来，
   所以「后台给标签选属性」= 「前台多一个筛选分区」，不用改前端代码。
   要加新属性只需要往这个数组里加一个词。 */
const TAG_GROUPS = ['题材', '风格', '主体', '色彩', '用途', '部件', '空间', '阶段'];
const TAG_NO_GROUP = '未分组';

function normGroup(g) {
  const s = String(g || '').trim().slice(0, 10);
  if (!s) return '';
  return TAG_GROUPS.indexOf(s) >= 0 ? s : null;   /* null = 非法属性 */
}

/* ---------------- 配置 ---------------- */
function envFile(file) {
  try {
    const t = fs.readFileSync(file, 'utf8');
    t.split('\n').forEach(function (line) {
      line = line.trim();
      if (!line || line.charAt(0) === '#') return;
      const i = line.indexOf('=');
      if (i < 0) return;
      const k = line.slice(0, i).trim();
      let v = line.slice(i + 1).trim();
      if (/^".*"$/.test(v) || /^'.*'$/.test(v)) v = v.slice(1, -1);
      if (process.env[k] === undefined) process.env[k] = v;
    });
  } catch (e) {}
}
envFile(path.join(__dirname, '.env'));

const E = process.env;
const CFG = {
  port: Number(E.PORT || 8790),
  siteUrl: String(E.SITE_URL || ('http://127.0.0.1:' + (E.PORT || 8790))).replace(/\/+$/, ''),
  dataDir: E.DATA_DIR || path.join(__dirname, 'data'),
  /* 静态站模板目录（handleWorkPage 读 work.html 注入动态 head） */
  siteDir: E.SITE_DIR || '/var/www/july-lib',
  adminEmails: String(E.ADMIN_EMAILS || 'admin@example.com')
    .split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean),
  siteName: E.SITE_NAME || 'July LIB',
  cookieSecure: E.COOKIE_SECURE === '1',
  allowDevCode: E.ALLOW_DEV_CODE === '1',
  codeTtl: 10 * 60 * 1000,
  sessionTtl: 30 * 24 * 3600 * 1000,
  mail: {
    provider: (E.MAIL_PROVIDER || 'console').toLowerCase(),
    from: E.MAIL_FROM || 'noreply@example.com',
    fromName: E.MAIL_FROM_NAME || 'July LIB',
    host: E.SMTP_HOST || '',
    port: Number(E.SMTP_PORT || 465),
    secure: E.SMTP_SECURE === '' || E.SMTP_SECURE === undefined ? undefined : E.SMTP_SECURE === '1',
    user: E.SMTP_USER || '',
    pass: E.SMTP_PASS || '',
    key: E.RESEND_KEY || '',
    logFile: E.MAIL_LOG || path.join(E.DATA_DIR || path.join(__dirname, 'data'), 'codes.log')
  },
  /* 每人每天的原图下载上限（会员体系以后再做，先留一个可调的口子） */
  dailyDownloadLimit: Number(E.DOWNLOAD_DAILY_LIMIT || 300),
  /* 同一个 IP 每天的上限：挡"注册一堆小号"批量拉图，正常办公室 NAT 用一个 IP 也不至于超 */
  dailyIpDownloadLimit: Number(E.DOWNLOAD_DAILY_IP_LIMIT || 300),
  /* 原图签名有效期：够点下载，又不至于变成可长期外传的链接 */
  downloadLinkTtl: Number(E.DOWNLOAD_LINK_TTL || 300),
  /* 风控阈值：默认值写在 risk.js 里，这里允许 .env 逐项覆盖 */
  risk: risk.thresholds(E),
  /* 严重告警发到这里，默认跟超管名单一致 */
  alertTo: String(E.RISK_ALERT_TO || E.ADMIN_EMAILS || 'admin@example.com')
    .split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean)
};

if (!fs.existsSync(CFG.dataDir)) fs.mkdirSync(CFG.dataDir, { recursive: true });
const store = new Store(path.join(CFG.dataDir, 'db.json'));
const OSS = storage.cfg(E);

/* 子类型是后来才加的概念，老库里没有这一项。
   首次启动补上原先写死在新建表单里的三条，避免下拉突然变空。 */
if (!store.data.subtypes || !store.data.subtypes.length) {
  store.data.subtypes = ['单幅作品', '壁纸（含多尺寸）', '四视图'].map(function (n) {
    return { name: n, desc: '', createdAt: Date.now(), createdBy: 'system' };
  });
  store.save();
}

/* ---------- 用户编号（no）----------
   每位用户一个按注册先后发放的 6 位编号：存整数 1..N，展示时左侧补零（000001）。
   规则：
     · 1 号固定留给超管：优先 ADMIN_EMAILS 里第一个已注册的账号（就是站点主本人），
       没匹配到就取最早注册的 ADMIN；
     · 其余用户按 createdAt 升序（同毫秒按 email 字典序兜底）依次发 2、3、4…；
     · 已经有编号的一个都不动（新注册的人由 store.upsertUser 接着发 max+1），
       只补「还没有编号」的 —— 幂等，之后每次重启都是空跑。
   只在启动时跑一次：首次部署把老用户补齐（线上 267 人），编号一经发放不再变化。 */
(function backfillUserNos() {
  const users = store.data.users;
  const keys = Object.keys(users);
  const need = keys.filter(function (k) { return !(Number(users[k].no) > 0); });
  if (!need.length) return;

  let max = 0;
  keys.forEach(function (k) {
    const n = Number(users[k].no) || 0;
    if (n > max) max = n;
  });

  /* 只在「一个编号都还没发过」时把 1 号留给超管；后续补发（理论上的）接着往后排 */
  if (max === 0) {
    const owner = CFG.adminEmails.map(function (e) { return String(e).toLowerCase(); })
      .filter(function (e) { return users[e]; })[0]
      || keys.filter(function (k) { return users[k].role === 'ADMIN'; })
             .sort(function (a, b) { return (users[a].createdAt || 0) - (users[b].createdAt || 0); })[0];
    if (owner) { users[owner].no = 1; max = 1; }
  }

  need.filter(function (k) { return !(Number(users[k].no) > 0); })
    .sort(function (a, b) {
      return ((users[a].createdAt || 0) - (users[b].createdAt || 0)) || (a < b ? -1 : a > b ? 1 : 0);
    })
    .forEach(function (k) { users[k].no = ++max; });

  store.save();
  console.log('[users] 用户编号已补发 ' + need.length + ' 人（当前最大编号 ' + max + '）');
})();

/* ---------------- 工具 ---------------- */
const sha = function (s) { return crypto.createHash('sha256').update(s).digest('hex'); };
const now = function () { return Date.now(); };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function roleOf(email) {
  return CFG.adminEmails.indexOf(String(email).toLowerCase()) >= 0 ? 'ADMIN' : 'USER';
}

function json(res, code, obj, headers) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  }, headers || {}));
  res.end(body);
}

/* 读请求体。默认 32KB 足够所有普通接口；
   头像（dataURL）单条就要 30KB 以上，所以那个接口单独放宽到 200KB。
   注意：超限时 destroy 连接，前端看到的是网络错误（TypeError），
   所以放行阈值必须比前端压缩后的目标体积大得多。 */
function readBody(req, maxBytes) {
  const limit = Number(maxBytes) || 32768;
  return new Promise(function (resolve, reject) {
    let n = 0;
    const chunks = [];
    req.on('data', function (c) {
      n += c.length;
      if (n > limit) { reject(new Error('body_too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () {
      if (!n) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('bad_json')); }
    });
    req.on('error', reject);
  });
}

function cookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach(function (p) {
    const i = p.indexOf('=');
    if (i < 0) return;
    out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function clientIp(req) {
  return (req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '')
    .split(',')[0].trim() || (req.socket.remoteAddress || '');
}

const COOKIE = 'jl_sess';

function setSessionCookie(res, token, maxAge) {
  const parts = [
    COOKIE + '=' + token,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=' + Math.floor(maxAge / 1000)
  ];
  if (CFG.cookieSecure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  const parts = [COOKIE + '=', 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (CFG.cookieSecure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

/* 从 cookie 取当前用户 */
function currentUser(req) {
  const token = cookies(req)[COOKIE];
  if (!token) return null;
  const h = sha(token);
  const s = store.getSession(h);
  if (!s) return null;
  if (s.exp < now()) { store.dropSession(h); store.save(); return null; }
  const u = store.getUser(s.email);
  if (!u || u.disabled) return null;
  /* 临时封禁到期自动失效，不需要人再点一次「启用」 */
  if (u.banUntil && u.banUntil > now()) return null;
  /* 滑动续期：剩不到 7 天时自动延长 */
  if (s.exp - now() < 7 * 24 * 3600e3) {
    s.exp = now() + CFG.sessionTtl;
    store.save();
  }
  return publicUser(u);
}

function publicUser(u) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    bio: u.bio || '',
    avatar: u.avatar || '',
    /* 会员编号（整数 1..N，展示时左侧补零成 6 位）：注册即发放，永不变更 */
    no: Number(u.no) || 0,
    role: u.role,
    roleLabel: (roles.ROLES[u.role] || roles.ROLES.USER).label,
    perms: roles.permsOf(u.role),
    disabled: !!u.disabled,
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt,
    /* 风控相关的账号状态。这几个字段只影响下载额度与告警判定，
       不改变角色权限，所以不用进 roles.js 的能力矩阵。 */
    dlLimit: u.dlLimit || 0,          /* 0 = 用站点默认额度 */
    banUntil: u.banUntil || 0,
    watch: !!u.watch,
    trusted: !!u.trusted
  };
}

/* 权限闸门：没登录 401，权限不够 403。返回用户或 null（已发响应） */
function requirePerm(req, res, perm) {
  const u = currentUser(req);
  if (!u) { json(res, 401, { error: 'unauthorized' }); return null; }
  if (!roles.can(u.role, perm)) {
    json(res, 403, { error: 'forbidden', need: perm, role: u.role });
    return null;
  }
  return u;
}

function countAdmins() {
  return Object.keys(store.data.users).filter(function (k) {
    const u = store.data.users[k];
    return u.role === 'ADMIN' && !u.disabled;
  }).length;
}

function isProtectedAdmin(email) {
  return CFG.adminEmails.indexOf(String(email).toLowerCase()) >= 0;
}

/* 限流：同键 1 小时内最多 n 次 */
function hitRate(key, n) {
  const t = now();
  const arr = (store.data.throttle[key] || []).filter(function (x) { return t - x < 3600e3; });
  if (arr.length >= n) return { ok: false, retryAfter: Math.ceil((3600e3 - (t - arr[0])) / 1000) };
  arr.push(t);
  store.data.throttle[key] = arr;
  return { ok: true };
}

/* ---------------- 业务 ---------------- */
async function handleSend(req, res) {
  const b = await readBody(req);
  const email = String(b.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return json(res, 400, { error: 'bad_email' });

  const ip = clientIp(req);
  const rEmail = hitRate('e:' + email, 5);
  if (!rEmail.ok) return json(res, 429, { error: 'rate_limited', scope: 'email', retryAfter: rEmail.retryAfter });
  const rIp = hitRate('i:' + ip, 20);
  if (!rIp.ok) return json(res, 429, { error: 'rate_limited', scope: 'ip', retryAfter: rIp.retryAfter });

  /* 60 秒冷却 */
  const prev = store.data.codes[email];
  if (prev && now() - prev.sentAt < 58e3) {
    return json(res, 429, {
      error: 'too_soon',
      retryAfter: Math.ceil((60e3 - (now() - prev.sentAt)) / 1000)
    });
  }

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const salt = crypto.randomBytes(8).toString('hex');
  store.data.codes[email] = {
    hash: sha(code + '|' + email + '|' + salt),
    salt: salt,
    exp: now() + CFG.codeTtl,
    tries: 0,
    sentAt: now()
  };
  store.save();

  const msg = mailer.codeMail(code, email, CFG.siteName);
  msg.to = email;
  msg.from = CFG.mail.from;
  msg.fromName = CFG.mail.fromName;

  try {
    await mailer.send(CFG.mail, msg, code);
  } catch (e) {
    console.error('[mail] 发送失败:', e.message);
    delete store.data.codes[email];
    store.save();
    const payload = { error: 'mail_failed' };
    /* 控制台里能直接看到发信失败的原因，方便第一次配置时排错 */
    if (CFG.allowDevCode) payload.detail = e.message;
    return json(res, 502, payload);
  }

  const out = { ok: true, ttl: Math.floor(CFG.codeTtl / 1000), masked: email.replace(/^(.{2}).*(@.*)$/, '$1***$2') };
  /* 仅自测用：把码回给前端，生产务必关闭 */
  if (CFG.allowDevCode && CFG.mail.provider === 'console') out.devCode = code;
  json(res, 200, out);
}

async function handleVerify(req, res) {
  const b = await readBody(req);
  const email = String(b.email || '').trim().toLowerCase();
  const code = String(b.code || '').replace(/\D/g, '');
  if (!EMAIL_RE.test(email)) return json(res, 400, { error: 'bad_email' });
  if (code.length !== 6) return json(res, 400, { error: 'bad_code', triesLeft: '?' });

  const rec = store.data.codes[email];
  if (!rec) return json(res, 410, { error: 'code_expired' });
  if (rec.exp < now()) {
    delete store.data.codes[email]; store.save();
    return json(res, 410, { error: 'code_expired' });
  }
  if (rec.tries >= 5) {
    delete store.data.codes[email]; store.save();
    return json(res, 429, { error: 'too_many_tries' });
  }

  rec.tries++;
  if (sha(code + '|' + email + '|' + rec.salt) !== rec.hash) {
    store.save();
    return json(res, 400, { error: 'bad_code', triesLeft: Math.max(0, 5 - rec.tries) });
  }

  /* 通过 */
  delete store.data.codes[email];
  const existed = !!store.getUser(email);

  /* 风控封禁：验证码是对的，但账号在封禁期内。
     这里明确告诉对方「封到什么时候」，比让他一直重发验证码更好 —— 
     反正他也知道自己被限制了，隐瞒只会变成反复尝试。 */
  const prev = store.getUser(email);
  if (prev && prev.banUntil && prev.banUntil > now()) {
    store.save();
    return json(res, 403, { error: 'banned', until: prev.banUntil, reason: prev.banNote || '' });
  }

  const u = store.upsertUser(email, { role: roleOf(email) });

  /* 注册口径 = 首次登录：只有这里（验证码通过）才算注册时间。
     老用户没有 firstLoginAt，用建档时间兜底；管理员邀请建号（invitedAt）
     要等本人第一次登录才记 firstLoginAt，不能拿邀请时间充数。 */
  if (!u.firstLoginAt) {
    u.firstLoginAt = u.invitedAt ? now() : (u.createdAt || now());
  }

  const token = crypto.randomBytes(32).toString('base64url');
  store.putSession(sha(token), {
    email: email,
    at: now(),
    exp: now() + CFG.sessionTtl,
    ip: clientIp(req),
    ua: String(req.headers['user-agent'] || '').slice(0, 160)
  });
  store.save();

  setSessionCookie(res, token, CFG.sessionTtl);
  json(res, 200, { ok: true, user: publicUser(u), isNew: !existed });
}

function handleMe(req, res) {
  const u = currentUser(req);
  json(res, 200, { user: u, site: CFG.siteName, loggedIn: !!u });
}

async function handleLogout(req, res) {
  const token = cookies(req)[COOKIE];
  if (token) {
    store.dropSession(sha(token));
    store.save();
  }
  clearSessionCookie(res);
  json(res, 200, { ok: true });
}

async function handleProfile(req, res) {
  const me = currentUser(req);
  if (!me) return json(res, 401, { error: 'unauthorized' });
  /* 头像 dataURL 走这个接口，单独放宽请求体上限 */
  const b = await readBody(req, 200000);
  const patch = {};
  if (typeof b.name === 'string') {
    const n = b.name.trim().slice(0, 16);
    if (n.length < 2) return json(res, 400, { error: 'bad_name' });
    patch.name = n;
  }
  if (typeof b.bio === 'string') {
    patch.bio = b.bio.trim().slice(0, 160);
  }
  if (typeof b.avatar === 'string') {
    /* 前端会先压到 30KB 以内；这里留足余量，避免细节多的图被误拒 */
    if (b.avatar.length > 150000) return json(res, 400, { error: 'avatar_too_large' });
    if (b.avatar && !/^data:image\/(webp|png|jpeg);base64,/.test(b.avatar)) {
      return json(res, 400, { error: 'bad_avatar' });
    }
    patch.avatar = b.avatar;
  }
  const u = store.upsertUser(me.email, patch);
  store.save();
  json(res, 200, { ok: true, user: publicUser(u) });
}

/* ---------------- 用户与角色管理 ---------------- */
function handleRoles(req, res) {
  json(res, 200, { roles: roles.ROLES, caps: roles.CAPS, perms: roles.PERMS });
}

function handleUsers(req, res) {
  if (!requirePerm(req, res, 'user.list')) return;

  /* 未处理告警数：用户行上直接显示「报过几次」，不用点进去才知道 */
  const alertCount = {};
  (store.data.alerts || []).forEach(function (a) {
    if (a.status !== 'new' || !a.email) return;
    alertCount[a.email] = (alertCount[a.email] || 0) + 1;
  });

  const list = Object.keys(store.data.users).map(function (k) {
    const u = store.data.users[k];
    const online = Object.keys(store.data.sessions).some(function (t) {
      const s = store.data.sessions[t];
      return s.email === k && s.exp > now();
    });
    return {
      id: u.id,
      email: u.email,
      name: u.name,
      /* 会员编号（整数；6 位补零由前端负责，超管固定 1 号） */
      no: Number(u.no) || 0,
      role: u.role,
      roleLabel: (roles.ROLES[u.role] || roles.ROLES.USER).label,
      disabled: !!u.disabled,
      online: online,
      protected: isProtectedAdmin(k),
      avh: avHash(k),
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt,
      /* 风控态 */
      dlLimit: u.dlLimit || 0,
      banUntil: u.banUntil || 0,
      banned: !!(u.banUntil && u.banUntil > now()),
      watch: !!u.watch,
      trusted: !!u.trusted,
      alerts: alertCount[k] || 0,
      dlToday: downloadsToday(k),
      /* 累计量：下载记录每人最多留 1000 条（store.addDownload），
         所以 dlTotal 是「可见记录数」，长用账号最多显示到 1000。
         收藏存的是资源 id、去重后全量保留，favTotal 是真实收藏数。 */
      dlTotal: (store.userBag(k).downloads || []).length,
      favTotal: (store.userBag(k).likes || []).length
    };
  });
  const weight = { ADMIN: 0, EDITOR: 1, USER: 2 };
  list.sort(function (a, b) {
    /* 有未处理告警的排前面，其次是角色权重，最后按最近登录 */
    return (b.alerts - a.alerts) || (weight[a.role] - weight[b.role]) || (b.lastLoginAt - a.lastLoginAt);
  });
  json(res, 200, { users: list, total: list.length, admins: countAdmins(), defaultLimit: CFG.dailyDownloadLimit });
}

async function handleUserRole(req, res) {
  const me = requirePerm(req, res, 'user.role');
  if (!me) return;
  const b = await readBody(req);
  const email = String(b.email || '').trim().toLowerCase();
  const role = String(b.role || '').toUpperCase();
  if (!roles.ROLES[role]) return json(res, 400, { error: 'bad_role' });
  if (email === me.email) return json(res, 400, { error: 'cannot_change_self' });
  const u = store.getUser(email);
  if (!u) return json(res, 404, { error: 'no_user' });
  if (isProtectedAdmin(email) && role !== 'ADMIN') return json(res, 400, { error: 'protected_admin' });
  if (u.role === 'ADMIN' && role !== 'ADMIN' && countAdmins() <= 1) {
    return json(res, 400, { error: 'last_admin' });
  }
  u.role = role;
  store.save();
  json(res, 200, { ok: true, user: publicUser(u) });
}

async function handleUserDisable(req, res) {
  const me = requirePerm(req, res, 'user.disable');
  if (!me) return;
  const b = await readBody(req);
  const email = String(b.email || '').trim().toLowerCase();
  const off = !!b.disabled;
  if (email === me.email) return json(res, 400, { error: 'cannot_change_self' });
  const u = store.getUser(email);
  if (!u) return json(res, 404, { error: 'no_user' });
  if (off && isProtectedAdmin(email)) return json(res, 400, { error: 'protected_admin' });
  if (off && u.role === 'ADMIN' && countAdmins() <= 1) return json(res, 400, { error: 'last_admin' });
  u.disabled = off;
  if (off) store.dropUserSessions(email);
  store.save();
  json(res, 200, { ok: true, user: publicUser(u) });
}

async function handleUserInvite(req, res) {
  if (!requirePerm(req, res, 'user.invite')) return;
  const b = await readBody(req);
  const email = String(b.email || '').trim().toLowerCase();
  const role = String(b.role || 'EDITOR').toUpperCase();
  if (!EMAIL_RE.test(email)) return json(res, 400, { error: 'bad_email' });
  if (role !== 'EDITOR' && role !== 'USER') return json(res, 400, { error: 'bad_role' });
  if (store.getUser(email)) return json(res, 409, { error: 'exists' });
  const u = store.upsertUser(email, { role: role });
  /* 邀请只算「预建账号」：firstLoginAt 留空，等本人首次登录才计注册 */
  u.invitedAt = now();
  store.save();
  json(res, 200, { ok: true, user: publicUser(u) });
}

async function handleRevoke(req, res) {
  if (!requirePerm(req, res, 'user.disable')) return;
  const b = await readBody(req);
  const email = String(b.email || '').trim().toLowerCase();
  store.dropUserSessions(email);
  store.save();
  json(res, 200, { ok: true });
}

/* ---------------- 资源库 ---------------- */

/* 配色板入库前的统一口径：大写 #RRGGBB、去重、最多 5 个。
   这是「管理员确认过的配色」，只用来展示和复制，不参与任何计算。 */
function normPalette(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  v.forEach(function (c) {
    const s = String(c || '').trim().toUpperCase();
    if (!/^#[0-9A-F]{6}$/.test(s)) return;
    if (out.indexOf(s) < 0) out.push(s);
  });
  return out.slice(0, 5);
}

function toPublic(a) {
  return {
    id: a.id,
    title: a.title,
    desc: a.desc || '',
    module: a.module || 'other',
    subtype: a.subtype || '',
    tags: a.tags || [],
    series: a.series || '',
    color: a.color || '',
    /* 存下来的配色板：详情页优先用它，没有才现场从图上取色 */
    palette: normPalette(a.palette),
    ai: !!a.ai,
    license: a.license || '',
    slug: a.slug || '',
    w: a.w || 0,
    h: a.h || 0,
    size: a.size || 0,
    status: a.status,
    downloads: a.downloads || 0,
    likes: a.likes || 0,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt || 0,
    /* 作者公开信息：只给昵称和头像 hash，不暴露邮箱 */
    author: a.uploadedBy ? { name: displayNameOf(a.uploadedBy), avh: avHash(a.uploadedBy) } : null,
    web: (a.keys && a.keys.web && OSS.bucket) ? storage.publicUrl(OSS, a.keys.web) : '',
    /* 卡片用的缩略图：让 OSS 现压到 600px 宽再转 webp。
       1600px 的原 Web 图单张 200–400KB，卡片实际只显示 300px 左右，
       直接拉原图等于把 80% 的流量扔了。详情页仍然用 web 那张大图。 */
    thumb: (a.keys && a.keys.web && OSS.bucket)
      ? storage.publicUrl(OSS, a.keys.web) + '?x-oss-process=image/resize,w_600/format,webp/quality,q_80'
      : ''
  };
}

/* ---------------- 首页「最近上新」 ----------------
   GET /api/latest?limit=8 → { items:[{id,title,module,license,thumb,w,h,createdAt}], total }
   只回卡片要用的字段，不把 1300+ 条全量塞给首页。 */
function handleLatest(req, res) {
  const limit = Math.min(12, Math.max(1, Number(req._url.searchParams.get('limit') || 8) || 8));
  const list = store.listAssets()
    .filter(function (a) { return a.status === 'published'; })
    .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
  const items = list.slice(0, limit).map(function (a) {
    const p = toPublic(a);
    return { id: p.id, title: p.title, module: p.module, license: p.license,
             thumb: p.thumb, w: p.w, h: p.h, createdAt: p.createdAt };
  });
  json(res, 200, { items: items, total: list.length }, { 'Cache-Control': 'public, max-age=60' });
}

/* ---------------- 相似作品（真相似） ----------------
   GET /api/similar?id=xxx → { id, items:[{id, why, sharedTags, score}] }
   打分（越高越前，全部可解释）：
     · 同系列（series 非空且相等） +8
     · 共享标签：每命中一个 +3；全库 >25% 都有的泛标签只 +1
     · 配色相近：两套 palette 逐色找最近色的均值 d（RGB 欧氏，0~441）；d<70 时 +(1-d/70)*3
     · 同 subtype（非空）+1、同 module +0.6
     · 热度微调：min(1, ln(1+下载+收藏)/6)*0.6
   why 取最强特征：同系列 > 同标签(≥2) > 近似配色 > 同标签(1) > 同分区 > 热门推荐。
   只在已发布里找，最多 6 条。 */
function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function paletteDistance(p, q) {
  let sum = 0, cnt = 0;
  p.forEach(function (pc) {
    const a = hexToRgb(pc);
    if (!a) return;
    let best = Infinity;
    q.forEach(function (qc) {
      const b = hexToRgb(qc);
      if (!b) return;
      const d = Math.sqrt(Math.pow(a[0] - b[0], 2) + Math.pow(a[1] - b[1], 2) + Math.pow(a[2] - b[2], 2));
      if (d < best) best = d;
    });
    if (best < Infinity) { sum += best; cnt++; }
  });
  return cnt ? sum / cnt : Infinity;
}
function handleSimilar(req, res) {
  const id = String(req._url.searchParams.get('id') || '');
  const cur = store.getAsset(id);
  if (!cur || cur.status !== 'published') return json(res, 404, { error: 'no_asset' });
  const all = store.listAssets().filter(function (a) { return a.status === 'published' && a.id !== cur.id; });
  const n = all.length || 1;
  const freq = {};
  all.forEach(function (a) { (a.tags || []).forEach(function (t) { freq[t] = (freq[t] || 0) + 1; }); });
  const curTags = Array.isArray(cur.tags) ? cur.tags : [];
  const curPal = normPalette(cur.palette);
  const scored = all.map(function (a) {
    const aTags = Array.isArray(a.tags) ? a.tags : [];
    const shared = curTags.filter(function (t) { return aTags.indexOf(t) >= 0; });
    let score = 0;
    shared.forEach(function (t) { score += ((freq[t] || 0) / n > 0.25) ? 1 : 3; });
    const sameSeries = !!(cur.series && a.series === cur.series);
    if (sameSeries) score += 8;
    if (cur.subtype && a.subtype === cur.subtype) score += 1;
    if (a.module === cur.module) score += 0.6;
    let d = Infinity;
    const ap = normPalette(a.palette);
    if (curPal.length >= 2 && ap.length >= 2) {
      d = paletteDistance(curPal, ap);
      if (d < 70) score += (1 - d / 70) * 3;
    }
    score += Math.min(1, Math.log(1 + (a.downloads || 0) + (a.likes || 0)) / 6) * 0.6;
    let why = '热门推荐';
    if (sameSeries) why = '同系列';
    else if (shared.length >= 2) why = '同标签：' + shared.slice(0, 2).join(' / ');
    else if (d < 45) why = '近似配色';
    else if (shared.length === 1) why = '同标签：' + shared[0];
    else if (a.module === cur.module) why = '同分区';
    return { id: a.id, why: why, sharedTags: shared.slice(0, 2), score: Math.round(score * 100) / 100 };
  }).sort(function (x, y) { return y.score - x.score; }).slice(0, 6);
  json(res, 200, { id: cur.id, items: scored }, { 'Cache-Control': 'public, max-age=300' });
}

/* ---------------- 分享落地页 /s/:id ----------------
   GET /s/<id> → 极轻 HTML（正确的 title/description/og:image），随后立刻 location.replace 到详情页。
   为什么不在详情页里用 JS 改 title：微信/飞书/QQ 抓链接不执行 JS，只有服务端返回的 <head> 才进分享卡片。 */
const SHARE_SITE = CFG.siteUrl;
const SHARE_LIC = { A: '开放共享', B: '署名共享', C: '非商用共创', D: '个人欣赏', E: '商业授权' };

function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function sendHtml(res, code, html, cache) {
  res.writeHead(code, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'Cache-Control': cache || 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(html);
}
function handleSharePage(req, res, rawId) {
  let id = '';
  try { id = decodeURIComponent(String(rawId || '')).replace(/\/+$/, ''); } catch (e) { id = ''; }
  const a = /^[A-Za-z0-9_-]{3,40}$/.test(id) ? store.getAsset(id) : null;
  if (!a || a.status !== 'published') {
    return sendHtml(res, 404,
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>页面不存在 · July LIB</title><meta name="robots" content="noindex">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
      '<body style="background:#0B0B0D;color:#EDECEA;font-family:-apple-system,PingFang SC,sans-serif;padding:48px 24px">' +
      '<p>这条素材不存在或尚未公开。</p><p><a style="color:#FF5C28" href="/">回首页</a></p></body></html>');
  }
  const pub = toPublic(a);
  const title = pub.title || '素材';
  const target = SHARE_SITE + '/work.html?id=' + encodeURIComponent(id);
  const licTxt = pub.license ? ('授权 ' + pub.license + (SHARE_LIC[pub.license] ? ' · ' + SHARE_LIC[pub.license] : '')) : '';
  const tags = (pub.tags || []).slice(0, 4).join(' / ');
  const desc = [tags, licTxt, '可下载原图'].filter(Boolean).join(' · ').slice(0, 120);
  const ogImg = pub.web
    ? pub.web + (pub.web.indexOf('?') >= 0 ? '&' : '?') + 'x-oss-process=image/resize,m_lfit,w_1200,h_1200/format,jpg/quality,q_85'
    : SHARE_SITE + '/og.png';
  const ogTitle = title + ' · July LIB';
  const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + escHtml(ogTitle) + '</title>' +
    '<meta name="description" content="' + escHtml(desc) + '">' +
    '<link rel="canonical" href="' + escHtml(target) + '">' +
    '<meta property="og:type" content="article">' +
    '<meta property="og:site_name" content="July LIB">' +
    '<meta property="og:title" content="' + escHtml(ogTitle) + '">' +
    '<meta property="og:description" content="' + escHtml(desc) + '">' +
    '<meta property="og:image" content="' + escHtml(ogImg) + '">' +
    '<meta property="og:url" content="' + escHtml(target) + '">' +
    '<meta name="twitter:card" content="summary_large_image">' +
    '<meta name="twitter:title" content="' + escHtml(ogTitle) + '">' +
    '<meta name="twitter:description" content="' + escHtml(desc) + '">' +
    '<meta name="twitter:image" content="' + escHtml(ogImg) + '">' +
    '<script>location.replace(' + JSON.stringify(target) + ');</script>' +
    '</head><body style="background:#0B0B0D;color:#EDECEA;font-family:-apple-system,PingFang SC,sans-serif;padding:48px 24px">' +
    '<p><a style="color:#FF5C28" href="' + escHtml(target) + '">查看《' + escHtml(title) + '》</a></p></body></html>';
  sendHtml(res, 200, html, 'public, max-age=300');
}

/* ---------------- 标签落地页 /tag/:tag ----------------
   GET /tag/<标签> → 极轻 HTML（title / description / canonical / og），随后立刻
   location.replace 到搜索页 ?tag=。微信 / 飞书抓链接不执行 JS，靠服务端这份 head；
   站内标签链接 + sitemap 都指到这里，让「水手服 / 赛博朋克」这类词有可收录的入口。
   nginx 把 /tag/ 反代到本服务（与 /s/ 同一套）。 */
const TAG_MOD_NAMES = { outfit: '服设', oc: 'OC 资产', illust: '插画', wall: '壁纸', arch: '建筑装修', other: '其他' };
function handleTagPage(req, res, rawTag) {
  let tag = '';
  try { tag = decodeURIComponent(String(rawTag || '')).replace(/\/+$/, ''); } catch (e) { tag = ''; }
  tag = tag.trim();
  const notFound = function () {
    return sendHtml(res, 404,
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>标签不存在 · July LIB</title><meta name="robots" content="noindex">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
      '<body style="background:#0B0B0D;color:#EDECEA;font-family:-apple-system,PingFang SC,sans-serif;padding:48px 24px">' +
      '<p>这个标签下还没有素材。</p><p><a style="color:#FF5C28" href="/">回首页</a></p></body></html>');
  };
  if (!tag || tag.length > 24) return notFound();

  const hits = store.listAssets().filter(function (a) {
    return a.status === 'published' && (a.tags || []).indexOf(tag) >= 0;
  }).sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
  if (!hits.length) return notFound();
  const pubHits = hits.map(toPublic);

  const selfUrl = SHARE_SITE + '/tag/' + encodeURIComponent(tag);
  const target = SHARE_SITE + '/search.html?tag=' + encodeURIComponent(tag);
  const title = '「' + tag + '」素材';
  const mods = {};
  pubHits.forEach(function (a) { const m = a.module || 'other'; mods[m] = (mods[m] || 0) + 1; });
  const modTxt = Object.keys(mods).sort(function (x, y) { return mods[y] - mods[x]; })
    .map(function (k) { return (TAG_MOD_NAMES[k] || k) + ' ' + mods[k]; }).join(' / ');
  const desc = pubHits.length + ' 件「' + tag + '」相关素材 · ' + modTxt + ' · 分级授权，下载原图';
  const first = pubHits[0];
  const ogImg = first && first.web
    ? first.web + (first.web.indexOf('?') >= 0 ? '&' : '?') + 'x-oss-process=image/resize,m_lfit,w_1200,h_1200/format,jpg/quality,q_85'
    : SHARE_SITE + '/og.png';
  const ogTitle = title + ' · July LIB';
  const listHtml = pubHits.slice(0, 24).map(function (a) {
    return '<li style="margin:6px 0"><a style="color:#FF8A5F" href="/work.html?id=' + encodeURIComponent(a.id) + '">'
      + escHtml(a.title || '素材') + '</a></li>';
  }).join('');
  const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + escHtml(ogTitle) + '</title>' +
    '<meta name="description" content="' + escHtml(desc) + '">' +
    '<link rel="canonical" href="' + escHtml(selfUrl) + '">' +
    '<meta property="og:type" content="website">' +
    '<meta property="og:site_name" content="July LIB">' +
    '<meta property="og:title" content="' + escHtml(ogTitle) + '">' +
    '<meta property="og:description" content="' + escHtml(desc) + '">' +
    '<meta property="og:image" content="' + escHtml(ogImg) + '">' +
    '<meta property="og:url" content="' + escHtml(selfUrl) + '">' +
    '<meta name="twitter:card" content="summary_large_image">' +
    '<meta name="twitter:title" content="' + escHtml(ogTitle) + '">' +
    '<meta name="twitter:description" content="' + escHtml(desc) + '">' +
    '<meta name="twitter:image" content="' + escHtml(ogImg) + '">' +
    '<script>location.replace(' + JSON.stringify(target) + ');</script>' +
    '</head><body style="background:#0B0B0D;color:#EDECEA;font-family:-apple-system,PingFang SC,sans-serif;padding:48px 24px;line-height:1.7">' +
    '<h1 style="font-size:20px">' + escHtml(title) + ' <span style="color:#8E8D8F;font-size:13px;font-weight:400">' + pubHits.length + ' 件</span></h1>' +
    '<ul style="list-style:none;padding:0;max-width:640px">' + listHtml + '</ul>' +
    '<p><a style="color:#FF5C28" href="' + escHtml(target) + '">在资源库查看全部 ' + pubHits.length + ' 件 →</a></p></body></html>';
  sendHtml(res, 200, html, 'public, max-age=300');
}

/* ---------------- 详情页直链 /work.html?id=xxx 的动态 head ----------------
   nginx 把 /work.html 反代到本服务（location = /work.html）。
   有合法已发布 id 时，把模板 HTML 的 <title> / description / og:* / twitter:*
   换成该素材的（文案与 /s/<id> 同口径），其余字节原样返回 ——
   地址栏直接复制 work.html?id= 发群，也能出素材标题与缩略图。
   无 id / 无效 / 未发布 / 模板读不到：原样返回（页面自己的 JS 负责「找不到」）。 */
const _workTmpl = { mtime: 0, html: '' };
function domEsc(v) {
  return String(v == null ? '' : v).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}
function readWorkTemplate() {
  const file = path.join(CFG.siteDir, 'work.html');
  try {
    const st = fs.statSync(file);
    if (!_workTmpl.html || st.mtimeMs !== _workTmpl.mtime) {
      _workTmpl.html = fs.readFileSync(file, 'utf8');
      _workTmpl.mtime = st.mtimeMs;
    }
    return _workTmpl.html;
  } catch (e) { return ''; }
}
function handleWorkPage(req, res) {
  const tmpl = readWorkTemplate();
  if (!tmpl) return json(res, 404, { error: 'template_missing' });
  const id = String((req._url.searchParams.get('id') || ''));
  const a = /^[A-Za-z0-9_-]{3,40}$/.test(id) ? store.getAsset(id) : null;
  if (!a || a.status !== 'published') return sendHtml(res, 200, tmpl, 'no-cache');

  const pub = toPublic(a);
  const title = pub.title || '素材';
  const licTxt = pub.license ? ('授权 ' + pub.license + (SHARE_LIC[pub.license] ? ' · ' + SHARE_LIC[pub.license] : '')) : '';
  const tags = (pub.tags || []).slice(0, 4).join(' / ');
  const desc = [tags, licTxt, '可下载原图'].filter(Boolean).join(' · ').slice(0, 120);
  const pageUrl = SHARE_SITE + '/work.html?id=' + encodeURIComponent(id);
  const ogImg = pub.web
    ? pub.web + (pub.web.indexOf('?') >= 0 ? '&' : '?') + 'x-oss-process=image/resize,m_lfit,w_1200,h_1200/format,jpg/quality,q_85'
    : SHARE_SITE + '/og.png';
  const ogTitle = title + ' · July LIB';

  function swap(html, re, val) {
    return html.replace(re, function (m, pre, post) { return pre + domEsc(val) + post; });
  }
  let html = tmpl;
  html = swap(html, /(<title>)[^<]*(<\/title>)/, ogTitle);
  html = swap(html, /(<meta name="description" content=")[^"]*(")/, desc);
  html = swap(html, /(<meta property="og:title" content=")[^"]*(")/, ogTitle);
  html = swap(html, /(<meta property="og:description" content=")[^"]*(")/, desc);
  html = swap(html, /(<meta property="og:image" content=")[^"]*(")/, ogImg);
  html = swap(html, /(<meta name="twitter:title" content=")[^"]*(")/, ogTitle);
  html = swap(html, /(<meta name="twitter:description" content=")[^"]*(")/, desc);
  html = swap(html, /(<meta name="twitter:image" content=")[^"]*(")/, ogImg);
  html = swap(html, /(<meta property="og:type" content=")[^"]*(")/, 'article');
  /* 素材图不一定是 1200×630：去掉固定尺寸那两行，补 og:url + canonical 指向本素材 */
  html = html.replace(/\s*<meta property="og:image:width"[^>]*>\s*<meta property="og:image:height"[^>]*>/, '');
  html = html.replace(/(<meta property="og:image" content="[^"]*">)/, function (m) {
    return m + '\n<meta property="og:url" content="' + domEsc(pageUrl) + '">'
             + '\n<link rel="canonical" href="' + domEsc(pageUrl) + '">';
  });
  return sendHtml(res, 200, html, 'no-cache');
}

function handleAssets(req, res) {
  const u = currentUser(req);

  /* 默认（前台）只返回已发布。
     后台管理表格要看到草稿和待审，得显式带 ?scope=all，
     否则「下线」在老板自己的浏览器里等于没下 —— 他还是超管，照样能看见。 */
  const wantAll = String(req._url.searchParams.get('scope') || '') === 'all'
    && !!u && roles.can(u.role, 'asset.upload');

  const list = store.listAssets()
    .filter(function (a) {
      if (a.status === 'published') return true;
      if (!wantAll) return false;
      return a.uploadedBy === u.email || roles.can(u.role, 'asset.review');
    })
    .sort(function (a, b) { return b.createdAt - a.createdAt; })
    .map(toPublic);

  /* 标签聚合，前台筛选栏直接可用 */
  const tagCount = {};
  list.forEach(function (a) {
    (a.tags || []).forEach(function (t) { tagCount[t] = (tagCount[t] || 0) + 1; });
  });
  const tags = Object.keys(tagCount).map(function (t) {
    return { name: t, count: tagCount[t] };
  }).sort(function (a, b) { return b.count - a.count; });

  /* 前台列表允许浏览器缓存 10 秒：来回翻页（列表→详情→返回）不用重拉，
     而上传新作品最多 10 秒后就能看到，不至于让人以为没传上去。
     只要带了 scope=all（后台那次），一律不缓存 —— 否则访客版本会被缓存下来，
     登录进后台还看到没有草稿的旧列表。 */
  const isAll = String(req._url.searchParams.get('scope') || '') === 'all';
  json(res, 200, { assets: list, tags: tags, total: list.length },
    { 'Cache-Control': isAll ? 'no-store' : 'private, max-age=10' });
}

/* 站点统计：首页要显示「共多少件 / 各分区多少件 / 各授权档多少件」。
   原来首页把这些数字写死在页面里，加素材后就过期了。
   单独开一个轻量接口，前端一次请求就能刷新，不必把 1000+ 条资源全拉下来。 */
function handleStats(req, res) {
  const byModule = {};
  const byLicense = {};
  let total = 0;
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  let weekNew = 0;

  store.listAssets().forEach(function (a) {
    if (a.status !== 'published') return;      /* 只统计已发布，和前台列表口径一致 */
    total++;
    if ((a.createdAt || 0) >= weekAgo) weekNew++;
    const m = a.module || 'other';
    byModule[m] = (byModule[m] || 0) + 1;
    const l = a.license || '?';
    byLicense[l] = (byLicense[l] || 0) + 1;
  });

  /* A / B / C 三档允许二次创作，前端直接用这个数 */
  const derivable = (byLicense.A || 0) + (byLicense.B || 0) + (byLicense.C || 0);

  json(res, 200, {
    total: total,
    derivable: derivable,
    weekNew: weekNew,
    byModule: byModule,
    byLicense: byLicense,
    updatedAt: Date.now()
  }, { 'Cache-Control': 'private, max-age=10' });
}

/* ---------------- 数据概览：按天趋势 / 模块 / 标签 ----------------
   口径（前端文案与此保持一致，别改一处忘另一处）：
   · 下载：userdata[email].downloads[].at，按「北京时间自然日」切桶，
     与下载额度统计同一套边界（CN_OFFSET / DAY_MS 定义在本文件下方）
   · 收藏：新记录是 { id, at }；老记录是裸 id 字符串，没有时间，
     只能计入累计、进不了按天曲线 —— 这部分用 likesUndated 单独回报，
     前端必须如实标注，不能假装它们不存在，也不能编一个时间塞进图里
   · 注册：users[].firstLoginAt（第一次验证码登录通过的时间），按同一套北京时间自然日切桶；
     老用户没有 firstLoginAt 的以 createdAt 兜底；被邀请建号（invitedAt）但未登录过的不计入
   · 模块 / 标签：全时段累计。标签口径是「该标签下所有资源的下载/收藏量之和」，
     一张图挂多个标签就各记一次（标签热度的通行算法） */
function handleStatsBoard(req, res) {
  if (!requirePerm(req, res, 'stats.view')) return;

  const q = req._url.searchParams;
  const days = Math.min(365, Math.max(1, Number(q.get('days') || 14) || 14));

  const today = Math.floor((Date.now() + CN_OFFSET) / DAY_MS) * DAY_MS - CN_OFFSET;
  const from = today - (days - 1) * DAY_MS;

  const daily = [];
  for (let i = 0; i < days; i++) {
    const ts = from + i * DAY_MS;
    daily.push({
      date: new Date(ts + CN_OFFSET).toISOString().slice(0, 10),
      downloads: 0,
      likes: 0,
      signups: 0
    });
  }

  const modDl = {}, modLk = {};
  const tagDl = {}, tagLk = {};
  let likesUndated = 0, likesEst = 0, dlTotal = 0, lkTotal = 0;

  const bucketOf = function (ts) {
    if (!ts) return -1;
    const i = Math.floor((ts - from) / DAY_MS);
    return (i >= 0 && i < days) ? i : -1;
  };

  /* 注册人数：按「第一次登录」的时间切桶（firstLoginAt）。
     老数据没有该字段的以 createdAt 兜底；被邀请但还没登录过的不计入。 */
  let signupTotal = 0;
  Object.keys(store.data.users || {}).forEach(function (k) {
    const u = store.data.users[k] || {};
    const at = u.firstLoginAt || (u.invitedAt ? 0 : (u.createdAt || 0));
    if (!at) return;
    signupTotal++;
    const i = bucketOf(at);
    if (i >= 0) daily[i].signups++;
  });

  Object.keys(store.data.userdata || {}).forEach(function (email) {
    const bag = store.data.userdata[email] || {};

    (bag.downloads || []).forEach(function (d) {
      if (!d || !d.id) return;
      const a = store.getAsset(d.id);
      /* 资源已删除、记录还留着：不计入统计。这样 totals 与资源上的
         downloads 计数完全对齐，KPI 和图表不会出现差一两个的尴尬 */
      if (!a) return;
      dlTotal++;
      const mod = a.module || 'other';
      modDl[mod] = (modDl[mod] || 0) + 1;
      (a.tags || []).forEach(function (t) { tagDl[t] = (tagDl[t] || 0) + 1; });
      const i = bucketOf(d.at || 0);
      if (i >= 0) daily[i].downloads++;
    });

    (bag.likes || []).forEach(function (x) {
      const id = Store.likeId(x);
      if (!id) return;
      const a = store.getAsset(id);
      if (!a) return;
      lkTotal++;
      const mod = a.module || 'other';
      modLk[mod] = (modLk[mod] || 0) + 1;
      (a.tags || []).forEach(function (t) { tagLk[t] = (tagLk[t] || 0) + 1; });
      const at = Store.likeAt(x);
      if (!at) { likesUndated++; return; }
      /* 这些时间是靠历史备份快照回溯推断的（atEst），前端要标明，
         别让人以为是逐次精确记录 */
      if (x && typeof x === 'object' && x.atEst) likesEst++;
      const i = bucketOf(at);
      if (i >= 0) daily[i].likes++;
    });
  });

  const modAssets = {};
  store.listAssets().forEach(function (a) {
    const m = a.module || 'other';
    modAssets[m] = (modAssets[m] || 0) + 1;
  });

  const modKeys = {};
  Object.keys(modDl).forEach(function (k) { modKeys[k] = 1; });
  Object.keys(modLk).forEach(function (k) { modKeys[k] = 1; });
  Object.keys(modAssets).forEach(function (k) { modKeys[k] = 1; });

  const modules = Object.keys(modKeys).map(function (m) {
    return {
      module: m,
      assets: modAssets[m] || 0,
      downloads: modDl[m] || 0,
      likes: modLk[m] || 0
    };
  }).sort(function (a, b) {
    return (b.downloads + b.likes) - (a.downloads + a.likes) || b.assets - a.assets;
  });

  const topN = function (map, n) {
    return Object.keys(map).map(function (k) {
      return { name: k, count: map[k] };
    }).sort(function (a, b) {
      return b.count - a.count || a.name.localeCompare(b.name);
    }).slice(0, n);
  };

  json(res, 200, {
    days: days,
    from: daily[0].date,
    to: daily[days - 1].date,
    daily: daily,
    likesUndated: likesUndated,
    likesEst: likesEst,
    totals: { downloads: dlTotal, likes: lkTotal, signups: signupTotal },
    modules: modules,
    tags: { download: topN(tagDl, 10), like: topN(tagLk, 10) }
  }, { 'Cache-Control': 'private, max-age=30' });
}

function handleAssetOne(req, res) {
  const id = String(req._url.searchParams.get('id') || '');
  const a = store.getAsset(id);
  if (!a) return json(res, 404, { error: 'no_asset' });

  const u = currentUser(req);
  if (a.status !== 'published') {
    const ok = u && (a.uploadedBy === u.email || roles.can(u.role, 'asset.review'));
    if (!ok) return json(res, 404, { error: 'no_asset' });
  }
  json(res, 200, { asset: toPublic(a) });
}

/* 图片像素代理：浏览器取色时跨域被拦（OSS 的 CORS 白名单没覆盖到当前域名、
   Safari 的跨源限制、canvas 被判污染）时，前端退到这条同源路径拿图。
   只放行公开预览图前缀 —— private/original 绝不放行，否则等于绕开签名直取原图。 */
const IMG_PROXY_HOST = String(E.IMG_PROXY_HOST || storage.host(OSS) || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
const IMG_PROXY_PREFIX = '/public/web/';
const IMG_PROXY_MAX = 12 * 1024 * 1024;   /* 预览图 200–600KB，12MB 是兜底上限 */

async function handleImgProxy(req, res) {
  const raw = String(req._url.searchParams.get('u') || '');
  let t;
  try { t = new URL(raw); } catch (e) { return json(res, 400, { error: 'bad_url' }); }
  if (t.protocol !== 'https:' || t.hostname !== IMG_PROXY_HOST) return json(res, 403, { error: 'host_not_allowed' });
  if (t.pathname.indexOf(IMG_PROXY_PREFIX) !== 0) return json(res, 403, { error: 'path_not_allowed' });

  try {
    const r = await fetch(t.toString(), { headers: { Accept: 'image/*' } });
    if (!r.ok) return json(res, 502, { error: 'upstream_' + r.status });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > IMG_PROXY_MAX) return json(res, 413, { error: 'too_large' });
    res.writeHead(200, {
      'Content-Type': r.headers.get('content-type') || 'image/jpeg',
      'Content-Length': buf.length,
      'Cache-Control': 'private, max-age=600',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(buf);
  } catch (e) {
    json(res, 502, { error: 'upstream_failed' });
  }
}

/* 上传前的签名：前端拿这个表单自己 POST 到 OSS */
async function handleUploadSign(req, res) {
  const u = requirePerm(req, res, 'asset.upload');
  if (!u) return;
  if (!storage.ready(OSS)) return json(res, 503, { error: 'storage_not_ready' });

  const b = await readBody(req);
  const kind = b.kind === 'original' ? 'original' : 'web';
  const ext = String(b.ext || 'bin').replace(/[^a-zA-Z0-9]/g, '').slice(0, 5) || 'bin';
  const key = storage.makeKey(ext);

  const maxSize = kind === 'original' ? 60 * 1024 * 1024 : 8 * 1024 * 1024;
  const r = storage.signPost(OSS, {
    key: key,
    private: kind === 'original',
    maxSize: maxSize,
    ttl: 600
  });

  json(res, 200, r);
}

async function handleAssetCreate(req, res) {
  const u = requirePerm(req, res, 'asset.upload');
  if (!u) return;

  const b = await readBody(req);
  const title = String(b.title || '').trim().slice(0, 60);
  if (title.length < 2) return json(res, 400, { error: 'bad_title' });

  const webKey = String(b.webKey || '');
  const origKey = String(b.originalKey || '');
  if (!webKey || webKey.indexOf(OSS.publicPrefix) !== 0) return json(res, 400, { error: 'bad_key' });
  if (origKey && origKey.indexOf(OSS.privatePrefix) !== 0) return json(res, 400, { error: 'bad_key' });

  const canPublish = roles.can(u.role, 'asset.publish');
  const id = 'a_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');

  const a = {
    id: id,
    title: title,
    desc: String(b.desc || '').slice(0, 2000),
    module: String(b.module || 'other').slice(0, 20),
    /* 子类型存名字而不是编码：改名时批量搬引用，和系列一个套路 */
    subtype: String(b.subtype || '').slice(0, 40),
    tags: Array.isArray(b.tags) ? b.tags.slice(0, 20).map(function (t) { return String(t).slice(0, 20); }) : [],
    series: String(b.series || '').slice(0, 40),
    color: /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '',
    palette: normPalette(b.palette),
    ai: b.ai === true || b.ai === 'true',
    license: String(b.license || '').slice(0, 40),
    slug: String(b.slug || '').replace(/[^a-zA-Z0-9\-]/g, '').slice(0, 60),
    keys: { web: webKey, original: origKey },
    w: Number(b.w) || 0,
    h: Number(b.h) || 0,
    size: Number(b.size) || 0,
    status: canPublish ? 'published' : 'review',
    downloads: 0,
    likes: 0,
    uploadedBy: u.email,
    createdAt: Date.now()
  };

  store.putAsset(a);

  /* 上传时填的系列名自动进系列库，省得先去建一次 */
  if (a.series && !store.getSeries(a.series)) {
    store.putSeries({ name: a.series, desc: '', createdAt: Date.now(), createdBy: u.email });
  }

  /* 新标签自动进标签库，省得每次手工补一遍 */
  a.tags.forEach(function (t) {
    if (!store.getTag(t)) {
      store.putTag({ name: t, group: TAG_NO_GROUP, createdAt: Date.now(), createdBy: u.email });
    }
  });

  /* 填了一个库里没有的子类型，也顺手建上 */
  if (a.subtype && !store.getSubtype(a.subtype)) {
    store.putSubtype({ name: a.subtype, desc: '', createdAt: Date.now(), createdBy: u.email });
  }

  store.save();
  json(res, 200, { ok: true, asset: toPublic(a), pendingReview: !canPublish });
}

async function handleAssetDelete(req, res) {
  if (!requirePerm(req, res, 'asset.delete')) return;
  const b = await readBody(req);
  const a = store.getAsset(String(b.id || ''));
  if (!a) return json(res, 404, { error: 'no_asset' });
  store.delAsset(a.id);
  store.save();
  /* OSS 上的对象不在这里删 —— 记录先留着，误删时还能找回文件 */
  json(res, 200, { ok: true });
}

/* 编辑已有资源：只改元信息，不动文件本身 */
async function handleAssetUpdate(req, res) {
  const u = requirePerm(req, res, 'asset.edit');
  if (!u) return;
  const b = await readBody(req);
  const a = store.getAsset(String(b.id || ''));
  if (!a) return json(res, 404, { error: 'no_asset' });

  if (typeof b.title === 'string') {
    const t = b.title.trim().slice(0, 80);
    if (!t) return json(res, 400, { error: 'bad_title' });
    a.title = t;
  }
  if (typeof b.desc === 'string')   a.desc = b.desc.trim().slice(0, 400);
  if (typeof b.module === 'string') a.module = String(b.module).trim().slice(0, 20) || 'other';
  if (Array.isArray(b.tags)) {
    a.tags = b.tags.slice(0, 20).map(function (t) { return String(t).trim().slice(0, 20); })
      .filter(function (t) { return t; });
  }
  if (typeof b.series === 'string') a.series = b.series.trim().slice(0, 40);
  if (typeof b.subtype === 'string') a.subtype = b.subtype.trim().slice(0, 40);
  if (typeof b.slug === 'string')   a.slug = b.slug.trim().slice(0, 60);
  if (typeof b.color === 'string')  a.color = b.color.slice(0, 20);
  /* 配色板：详情页管理员重取色后回写。传 [] 表示清掉，回到「现场取色」 */
  if (b.palette !== undefined) a.palette = normPalette(b.palette);
  if (typeof b.ai === 'boolean')    a.ai = b.ai;
  if (typeof b.license === 'string') a.license = b.license.trim().slice(0, 40);

  /* 状态归审核接口管，这里只在有发布权时兜底接受 */
  if (typeof b.status === 'string' && ['draft', 'review', 'published', 'rejected'].indexOf(b.status) >= 0) {
    if (roles.can(u.role, 'asset.publish')) a.status = b.status;
  }

  a.updatedAt = now();
  a.updatedBy = u.email;

  /* 改完顺手把系列 / 标签补进各自的库，避免出现「资源上有、库里没有」 */
  if (a.series && !store.getSeries(a.series)) {
    store.putSeries({ name: a.series, desc: '', createdAt: now(), createdBy: u.email });
  }
  (a.tags || []).forEach(function (t) {
    if (!store.getTag(t)) store.putTag({ name: t, group: TAG_NO_GROUP, createdAt: now(), createdBy: u.email });
  });

  store.save();
  json(res, 200, { ok: true, asset: toPublic(a) });
}

async function handleAssetReview(req, res) {
  const u = requirePerm(req, res, 'asset.review');
  if (!u) return;
  const b = await readBody(req);
  const a = store.getAsset(String(b.id || ''));
  if (!a) return json(res, 404, { error: 'no_asset' });
  const st = String(b.status || '');
  if (['published', 'draft', 'rejected'].indexOf(st) < 0) return json(res, 400, { error: 'bad_status' });
  a.status = st;
  a.reviewedBy = u.email;
  a.reviewedAt = Date.now();
  store.save();
  json(res, 200, { ok: true, asset: toPublic(a) });
}

/* ---------------- 收藏与下载 ----------------
   请求体：{ id, liked?: boolean }
   带 liked 时是幂等「设置」（重复点同一个值不会翻转，换设备后本地状态
   与服务端不同步也不会出现「点收藏反而取消」）；
   不带 liked 时退回 toggle，兼容旧调用。
   计数只在状态真的变了时才 ±1，避免老 toggle 造成的计数漂移。 */
async function handleLike(req, res) {
  const u = requirePerm(req, res, 'asset.favorite');
  if (!u) return;
  const b = await readBody(req);
  const a = store.getAsset(String(b.id || ''));
  if (!a) return json(res, 404, { error: 'no_asset' });

  const want = (typeof b.liked === 'boolean') ? b.liked : null;
  const r = want === null
    ? store.toggleLike(u.email, a.id)
    : store.setLike(u.email, a.id, want);

  if (r.changed !== false) {
    a.likes = Math.max(0, (a.likes || 0) + (r.liked ? 1 : -1));
  }
  store.save();
  json(res, 200, { ok: true, liked: r.liked, likes: a.likes });
}

function handleMy(req, res) {
  const u = currentUser(req);
  if (!u) return json(res, 401, { error: 'unauthorized' });
  const bag = store.userBag(u.email);
  /* 已下线的资源不该继续出现在「我的收藏」里；收藏记录本身保留，
     重新上线后会自己回来。
     收藏记录有「裸 id」与「{id,at}」两种形状，统一过 Store.likeId。 */
  const likes = bag.likes.map(function (x) {
    const a = store.getAsset(Store.likeId(x));
    if (!a || a.status !== 'published') return null;
    return toPublic(a);
  }).filter(Boolean);

  json(res, 200, {
    likes: likes,
    /* 下载履历：{ id, at }。列表卡片用它点亮已下载图标，详情页图下的
       「你已下载过这张原图（共 N 次 · 上次 X）」也靠它 —— 换设备登录
       也能看到自己之前下过的。以前只给最近 200 条，服务端明明留了 1000 条，
       下得多的用户前面那批就点不亮了，现在全量给（上限仍是 1000）。
       ip 是风控证据，不往前端吐。 */
    downloads: bag.downloads.map(function (d) {
      return { id: d.id, at: d.at };
    }),
    storageReady: storage.ready(OSS)
  });
}

/* ---------------- 下载配额 ----------------
   按「北京时间自然日」统计，每人每天默认 100 张。
   会员体系以后再做，这里先把口子留好：额度只看数量，不看资源大小。
   统计直接用已有的下载记录（store.addDownload 里的 at），不额外存计数，
   避免出现"记录删了但计数没减"的对不上账。 */
const DAY_MS = 86400e3;
const CN_OFFSET = 8 * 3600e3;

function cnDayStart(ts) {
  const t = ts || Date.now();
  return Math.floor((t + CN_OFFSET) / DAY_MS) * DAY_MS - CN_OFFSET;
}

function downloadsToday(email) {
  const start = cnDayStart();
  const bag = store.userBag(email);
  return (bag.downloads || []).filter(function (d) { return (d.at || 0) >= start; }).length;
}

/* 单个账号可以被人为限流（后台「限流」动作写 u.dlLimit）。
   这是比封号更轻的处置：他能继续用站，只是额度比别人低，
   多数刷图的人在被限到 5 张/天之后就自己走了。 */
function quotaOf(email) {
  const u = store.getUser(email);
  const limit = (u && u.dlLimit > 0) ? u.dlLimit : CFG.dailyDownloadLimit;
  const used = downloadsToday(email);
  return {
    limit: limit,
    used: used,
    left: Math.max(0, limit - used),
    resetAt: cnDayStart() + DAY_MS
  };
}

/* IP 维度的日计数：只放内存里，进程重启就清空。
   够用来挡"当天注册小号批量刷"，不需要落盘，也就不会写坏数据文件。 */
const ipDaily = new Map();

function ipQuota(ip) {
  const day = String(cnDayStart());
  const key = day + '|' + (ip || 'unknown');
  if (ipDaily.size > 20000) {
    /* 跨天/异常增长时整体清一次，避免长期占内存 */
    for (const k of ipDaily.keys()) {
      if (k.indexOf(day + '|') !== 0) ipDaily.delete(k);
    }
    if (ipDaily.size > 20000) ipDaily.clear();
  }
  const used = ipDaily.get(key) || 0;
  return {
    key: key,
    used: used,
    limit: CFG.dailyIpDownloadLimit,
    resetAt: cnDayStart() + DAY_MS
  };
}

function ipBump(key) {
  ipDaily.set(key, (ipDaily.get(key) || 0) + 1);
}

/* ---------------- 头像 ----------------
   头像存在用户表里（dataURL）。为了不在评论列表里塞几十 KB 的 base64，
   对外只暴露 sha1 前 16 位的 hash，前端按 hash 单独取一次并可缓存。 */
function avHash(email) {
  return crypto.createHash('sha1').update(String(email || '').toLowerCase()).digest('hex').slice(0, 16);
}

function handleAvatar(req, res) {
  const h = String(req._url.searchParams.get('h') || '').toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(h)) return json(res, 400, { error: 'bad_hash' });

  const users = store.data.users || {};
  let avatar = '';
  Object.keys(users).forEach(function (email) {
    if (avatar) return;
    if (avHash(email) === h) avatar = users[email].avatar || '';
  });

  /* 头像基本不变，让浏览器自己缓存一天，省掉重复请求 */
  json(res, 200, { avatar: avatar }, { 'Cache-Control': 'private, max-age=86400' });
}

/* ---------------- 评论 ----------------
   存在 store.data.comments 里，按资源 id 过滤。
   读接口公开（未登录也能看），写接口要求登录且有 asset.comment。

   结构是「一层楼」：顶层评论 parentId 为空，回复的 parentId 指向楼 id。
   不做无限嵌套——回复谁都会落到同一层楼里，和 B 站一样只有两级。
   这样删除权限也好定义：
     · 自己发的，自己能删
     · 楼主能删自己楼里别人的回复
     · 有审核权（超管）能删任意
   删楼会连带删掉这层楼下的回复，不留孤儿。 */
const COMMENT_MAX = 500;
const COMMENT_MAX_REPLIES = 100;    /* 单层楼最多 100 条回复，挡刷屏 */
const COMMENT_COOLDOWN = 8000;      /* 同一个人 8 秒内只能发一条，挡连点 */
const lastCommentAt = new Map();

function displayNameOf(email) {
  const key = String(email || '').toLowerCase();
  const u = store.getUser(key);
  const nm = (u && u.name) ? String(u.name).trim() : '';
  /* 名字恰好等于邮箱前缀 —— 那是历史遗留的自动填充（老代码建号时写的），
     不当成真昵称，否则评论区照样顶着一串数字。 */
  if (nm && nm !== key.split('@')[0]) return nm;
  /* 没设昵称就给「访客 + 短哈希」：同一个人前后一致，但看不出邮箱。 */
  const h = crypto.createHash('sha1').update(key).digest('hex').slice(0, 4);
  return '访客 ' + h;
}

/* 评论上存的 name 是发表时的快照。老数据里可能存的就是邮箱前缀，
   这里认出来换成访客名 —— 否则历史评论还是顶着那串数字。 */
function nameOfComment(c) {
  const email = String(c.email || '').toLowerCase();
  const stored = String(c.name || '').trim();
  if (!stored || stored === email.split('@')[0]) return displayNameOf(email);
  return stored;
}

/* 谁能删这条：
   自己 / 超管 / 这层楼的楼主（只对本楼内的回复）。 */
function canDeleteComment(c, root, me) {
  if (!me) return false;
  const my = String(me.email || '').toLowerCase();
  if (String(c.email || '').toLowerCase() === my) return true;
  if (roles.can(me.role, 'asset.review')) return true;
  if (root && String(root.email || '').toLowerCase() === my) return true;
  return false;
}

function toPublicComment(c, me, root) {
  const isMine = !!me && String(me.email || '').toLowerCase() === String(c.email || '').toLowerCase();
  return {
    id: c.id,
    assetId: c.assetId,
    parentId: c.parentId || '',
    name: nameOfComment(c),
    avh: avHash(c.email),
    text: c.text,
    at: c.at,
    mine: isMine,
    /* 是否「楼主删别人的回复」，前端拿来换个提示文案 */
    host: !!root && String(root.email || '').toLowerCase() === String((me && me.email) || '').toLowerCase()
      && String(c.email || '').toLowerCase() !== String((me && me.email) || '').toLowerCase(),
    canDelete: canDeleteComment(c, root, me)
  };
}

/* ---------------- 站点配置 ----------------
   后台「站点配置」原来是一张纯静态表单：输入框写死 value、保存按钮没有 onclick，
   点了毫无反应。这里补上真正的读写。读公开（前台要用站点名和描述），写要 config.edit。 */
const SITE_DEFAULT = {
  name: 'July LIB',
  tagline: '视觉物料档案 · 插画 / 服设 / OC',
  desc: '可下载的插画、壁纸、服设与 OC 设定素材库。',
  icp: '',
  contactEmail: 'contact@example.com',
  originalNeedLogin: true,
  guestWebDownload: true,
  showDownloadCount: false,
  signTtl: 60,
  theme: 'dark',
  cardRatio: 'mid',
  filterOpen: true
};

function siteOf() {
  const s = store.data.site || {};
  const out = {};
  Object.keys(SITE_DEFAULT).forEach(function (k) {
    out[k] = (s[k] === undefined || s[k] === null) ? SITE_DEFAULT[k] : s[k];
  });
  return out;
}

function handleSite(req, res) {
  json(res, 200, { site: siteOf() }, { 'Cache-Control': 'private, max-age=10' });
}

async function handleSiteSave(req, res) {
  const u = requirePerm(req, res, 'config.edit');
  if (!u) return;
  const b = await readBody(req);
  const cur = siteOf();

  if (typeof b.name === 'string' && b.name.trim()) cur.name = b.name.trim().slice(0, 40);
  if (typeof b.tagline === 'string')    cur.tagline = b.tagline.trim().slice(0, 80);
  if (typeof b.desc === 'string')       cur.desc = b.desc.trim().slice(0, 300);
  if (typeof b.icp === 'string')        cur.icp = b.icp.trim().slice(0, 60);
  if (typeof b.contactEmail === 'string') {
    const m = b.contactEmail.trim().slice(0, 120);
    if (m && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m)) return json(res, 400, { error: 'bad_email' });
    cur.contactEmail = m;
  }
  ['originalNeedLogin', 'guestWebDownload', 'showDownloadCount', 'filterOpen'].forEach(function (k) {
    if (typeof b[k] === 'boolean') cur[k] = b[k];
  });
  if (b.signTtl !== undefined) {
    const n = Number(b.signTtl);
    if ([60, 300, 900].indexOf(n) >= 0) cur.signTtl = n;
  }
  if (typeof b.theme === 'string' && ['dark', 'light', 'auto'].indexOf(b.theme) >= 0) cur.theme = b.theme;
  if (typeof b.cardRatio === 'string' && ['small', 'mid', 'large', 'xl'].indexOf(b.cardRatio) >= 0) cur.cardRatio = b.cardRatio;

  store.data.site = cur;
  store.save();
  json(res, 200, { ok: true, site: cur });
}

/* ---------------- 商用授权申请 ----------------
   详情页那个「申请商用授权」以前是纯前端假动作：填完只把弹窗换成「已提交」，
   一个字节都没发出去，站主永远收不到。这里补上真正的落库 + 邮件通知。 */
const applyRate = new Map();        /* ip → 上次提交时间 */
const APPLY_COOLDOWN = 60e3;        /* 同一 IP 一分钟一次；正常用户不会连点 */

async function handleApplyCreate(req, res) {
  const b = await readBody(req);
  const assetId = String(b.assetId || '');
  const a = store.getAsset(assetId);
  if (!a) return json(res, 404, { error: 'no_asset' });

  const email = String(b.email || '').trim().slice(0, 120);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json(res, 400, { error: 'bad_email' });
  }

  const ip = clientIp(req);
  const wait = APPLY_COOLDOWN - (Date.now() - (applyRate.get(ip) || 0));
  if (wait > 0) return json(res, 429, { error: 'too_soon', retryAfter: Math.ceil(wait / 1000) });
  applyRate.set(ip, Date.now());

  const rec = {
    id: 'ap_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
    assetId: assetId,
    assetTitle: a.title,
    name: String(b.name || '').trim().slice(0, 40),
    email: email,
    use: String(b.use || '').slice(0, 60),
    scale: String(b.scale || '').slice(0, 60),
    budget: String(b.budget || '').slice(0, 60),
    note: String(b.note || '').slice(0, 2000),
    at: Date.now(),
    ip: ip,
    status: 'new'
  };

  if (!Array.isArray(store.data.applies)) store.data.applies = [];
  store.data.applies.unshift(rec);
  if (store.data.applies.length > 500) store.data.applies.length = 500;
  store.save();

  /* 邮件发不出去不影响用户看到「已提交」，只写日志 */
  notifyApply(rec).catch(function (e) {
    console.error('[apply] 通知邮件失败:', e.message);
  });

  json(res, 201, { ok: true, id: rec.id });
}

function notifyApply(rec) {
  const to = CFG.alertTo[0];
  if (!to || CFG.mail.provider === 'console') {
    console.log('[apply] 新授权申请 · ' + rec.email + ' · ' + rec.assetTitle);
    return Promise.resolve();
  }

  const row = function (k, v) {
    return v ? '<div style="padding:5px 0;font-size:13px;color:#B9B8BB;line-height:1.65">'
      + '<span style="color:#6E6E76">' + k + '</span>　' + v + '</div>' : '';
  };

  const html = [
    '<div style="margin:0;padding:28px 20px;background:#0A0A0C;font-family:-apple-system,\'PingFang SC\',Arial,sans-serif">',
    '<div style="max-width:520px;margin:0 auto;background:#111114;border:1px solid #26262E;border-radius:8px;padding:26px 24px">',
    '<div style="font-size:11px;letter-spacing:.2em;color:#FF5C28;margin-bottom:14px">LICENSE REQUEST</div>',
    '<div style="font-size:18px;color:#EDECEA;margin-bottom:4px">有人申请商用授权</div>',
    '<div style="font-size:13px;color:#8A8A92;margin-bottom:18px">' + awardTitle(rec.assetTitle) + '</div>',
    '<div style="border-top:1px solid #24242C;padding-top:12px">',
    row('申请人', rec.name || '（未填）'),
    row('邮箱', '<a href="mailto:' + rec.email + '" style="color:#FF5C28;text-decoration:none">' + rec.email + '</a>'),
    row('使用场景', rec.use),
    row('项目规模', rec.scale),
    row('预算区间', rec.budget),
    row('补充说明', rec.note ? '<span style="color:#EDECEA">' + rec.note.replace(/</g, '&lt;') + '</span>' : ''),
    '</div>',
    '<div style="margin-top:20px"><a href="' + CFG.siteUrl + '/admin.html" ',
    'style="display:inline-block;background:#FF5C28;color:#fff;text-decoration:none;',
    'font-size:13px;padding:9px 18px;border-radius:5px">去后台处理</a></div>',
    '</div></div>'
  ].join('');

  const text = '新的商用授权申请\n\n资源：' + rec.assetTitle
    + '\n申请人：' + (rec.name || '（未填）')
    + '\n邮箱：' + rec.email
    + '\n使用场景：' + (rec.use || '-')
    + '\n项目规模：' + (rec.scale || '-')
    + '\n预算：' + (rec.budget || '-')
    + '\n说明：' + (rec.note || '-')
    + '\n\n后台处理：' + CFG.siteUrl + '/admin.html\n';

  const msg = {
    to: to,
    subject: '【授权申请】' + rec.email + ' · ' + rec.assetTitle,
    text: text,
    html: html
  };
  msg.fromName = CFG.mail.fromName;
  return mailer.send(CFG.mail, msg);
}

function awardTitle(t) {
  return String(t || '').replace(/</g, '&lt;');
}

function handleApplies(req, res) {
  const u = requirePerm(req, res, 'asset.review');
  if (!u) return;

  const q = req._url.searchParams;
  const status = String(q.get('status') || '');
  const list = (store.data.applies || [])
    .filter(function (x) { return !status || x.status === status; })
    .map(function (x) {
      const a = store.getAsset(x.assetId);
      return {
        id: x.id,
        assetId: x.assetId,
        assetTitle: a ? a.title : (x.assetTitle || '（资源已删除）'),
        assetAlive: !!a,
        name: x.name || '',
        email: x.email,
        use: x.use || '',
        scale: x.scale || '',
        budget: x.budget || '',
        note: x.note || '',
        at: x.at,
        status: x.status || 'new'
      };
    });

  json(res, 200, {
    applies: list,
    total: list.length,
    newCount: (store.data.applies || []).filter(function (x) { return (x.status || 'new') === 'new'; }).length
  }, { 'Cache-Control': 'no-store' });
}

async function handleApplyStatus(req, res) {
  const u = requirePerm(req, res, 'asset.review');
  if (!u) return;
  const b = await readBody(req);
  const rec = (store.data.applies || []).filter(function (x) { return x.id === b.id; })[0];
  if (!rec) return json(res, 404, { error: 'no_apply' });
  if (b.status === 'new' || b.status === 'done') rec.status = b.status;
  store.save();
  json(res, 200, { ok: true, apply: rec });
}

/* 后台「评论」页：所有资源的评论混在一起按时间倒序，
   带资源标题，点一下能跳到对应详情页。只给有审核权的人看。 */
function handleAllComments(req, res) {
  const u = requirePerm(req, res, 'asset.review');
  if (!u) return;

  const q = req._url.searchParams;
  const limit = Math.min(300, Number(q.get('limit') || 120));
  const onlyTop = String(q.get('top') || '') === '1';   /* 只看楼主，忽略回复 */

  const all = (store.data.comments || [])
    .filter(function (c) { return !onlyTop || !c.parentId; })
    .slice()
    .sort(function (a, b) { return (b.at || 0) - (a.at || 0); });

  const rows = all.slice(0, limit).map(function (c) {
    const a = store.getAsset(c.assetId);
    return {
      id: c.id,
      assetId: c.assetId,
      assetTitle: a ? a.title : '（资源已删除）',
      assetAlive: !!a,
      parentId: c.parentId || '',
      email: c.email,
      name: nameOfComment(c),
      text: c.text,
      at: c.at
    };
  });

  json(res, 200, {
    comments: rows,
    total: all.length,
    counts: {
      all: (store.data.comments || []).length,
      top: (store.data.comments || []).filter(function (c) { return !c.parentId; }).length
    }
  }, { 'Cache-Control': 'no-store' });
}

function handleComments(req, res) {
  /* 后台要的是「全站最新评论」，不是某一资源的 —— 走 scope=all 分支 */
  if (String(req._url.searchParams.get('scope') || '') === 'all') {
    return handleAllComments(req, res);
  }

  const id = String(req._url.searchParams.get('assetId') || '');
  if (!id) return json(res, 400, { error: 'bad_asset' });

  const me = currentUser(req);
  const flat = store.listComments(id);         /* 时间倒序，新的在前 */

  const repliesOf = {};
  const tops = [];
  const known = {};

  flat.forEach(function (c) {
    if (!c.parentId) { tops.push(c); known[c.id] = c; }
  });
  flat.forEach(function (c) {
    if (!c.parentId) return;
    (repliesOf[c.parentId] = repliesOf[c.parentId] || []).push(c);
  });

  const out = tops.map(function (c) {
    /* flat 是倒序，同一层楼里的回复要反过来排成「先来后到」 */
    const rs = (repliesOf[c.id] || []).slice().reverse();
    const pub = toPublicComment(c, me, c);
    pub.replyCount = rs.length;
    pub.replies = rs.map(function (r) { return toPublicComment(r, me, c); });
    return pub;
  });

  /* 历史脏数据兜底：父楼没了但回复还在，直接当顶层显示，
     总比在界面上凭空消失强 */
  flat.forEach(function (c) {
    if (c.parentId && !known[c.parentId]) {
      const pub = toPublicComment(c, me, c);
      pub.replyCount = 0;
      pub.replies = [];
      out.push(pub);
    }
  });

  json(res, 200, { comments: out, total: flat.length });
}

async function handleCommentCreate(req, res) {
  const u = requirePerm(req, res, 'asset.comment');
  if (!u) return;

  const b = await readBody(req);
  const assetId = String(b.assetId || '');
  const text = String(b.text || '').replace(/\s+/g, ' ').trim();

  if (!text) return json(res, 400, { error: 'empty' });
  if (text.length > COMMENT_MAX) return json(res, 400, { error: 'too_long', max: COMMENT_MAX });

  const a = store.getAsset(assetId);
  if (!a || a.status !== 'published') return json(res, 404, { error: 'no_asset' });

  /* 回复：parentId 必须是同一资源的评论；回复「回复」也归到同一层楼 */
  let rootId = '';
  let repliedTo = null;     /* 被直接回复的那条，用来决定提醒谁 */
  if (b.parentId) {
    const p = store.getComment(String(b.parentId));
    if (!p || p.assetId !== assetId) return json(res, 404, { error: 'no_parent' });
    rootId = p.parentId || p.id;
    repliedTo = p;

    const used = store.listComments(assetId).filter(function (x) { return x.parentId === rootId; }).length;
    if (used >= COMMENT_MAX_REPLIES) {
      return json(res, 429, { error: 'too_many_replies', limit: COMMENT_MAX_REPLIES });
    }
  }

  const key = String(u.email).toLowerCase();
  const last = lastCommentAt.get(key) || 0;
  const wait = COMMENT_COOLDOWN - (Date.now() - last);
  if (wait > 0) return json(res, 429, { error: 'too_soon', retryAfter: Math.ceil(wait / 1000) });
  lastCommentAt.set(key, Date.now());

  const rec = {
    id: 'c_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
    assetId: assetId,
    parentId: rootId,
    email: key,
    name: displayNameOf(key),
    text: text,
    at: Date.now()
  };
  store.addComment(rec);

  /* 被回复了就发提醒：直接回复的人 + 楼主（同一个人会自动去重）。
     楼主自己也可能是被回复的那个，notifyReply 内部按邮箱去重。 */
  if (repliedTo) {
    const root = rootId ? (store.getComment(rootId) || repliedTo) : repliedTo;
    notifyReply({
      recipients: [{ to: repliedTo.email }, { to: root.email }],
      from: key, fromName: rec.name, at: rec.at,
      kind: 'comment', targetId: repliedTo.id, parentId: rootId || null,
      assetId: assetId, assetTitle: a.title || '', text: text
    });
  }

  store.save();

  const fired = risk.checkPost({
    store: store, T: CFG.risk, user: u, email: key,
    ip: clientIp(req), ua: String(req.headers['user-agent'] || '').slice(0, 160),
    kind: 'comment'
  });
  if (fired.length) { store.save(); notifyAlerts(fired); }

  const root = rootId ? (store.getComment(rootId) || rec) : rec;
  json(res, 201, { ok: true, comment: toPublicComment(rec, u, root) });
}

async function handleCommentDelete(req, res) {
  const u = currentUser(req);
  if (!u) return json(res, 401, { error: 'unauthorized' });

  const b = await readBody(req);
  const c = store.getComment(String(b.id || ''));
  if (!c) return json(res, 404, { error: 'no_comment' });

  const root = c.parentId ? (store.getComment(c.parentId) || c) : c;

  const my = String(u.email).toLowerCase();
  const own = String(c.email || '').toLowerCase() === my;
  const host = String(root.email || '').toLowerCase() === my;
  if (!own && !host && !roles.can(u.role, 'asset.review')) {
    return json(res, 403, { error: 'forbidden' });
  }

  /* 删楼连带删回复；删回复只删这一条 */
  const n = store.deleteCommentTree(c.id);

  /* 被删掉的评论，指向它的提醒一起收掉：
     点进一条「有人回复你」，结果原帖已经没了，比不提醒更糟。 */
  const gone = [c.id];
  if (!c.parentId) {
    store.listComments(c.assetId).forEach(function (x) { if (x.parentId === c.id) gone.push(x.id); });
    gone.push(c.id);
  }
  store.dropInboxByTarget(gone);

  store.save();
  json(res, 200, { ok: true, deleted: n });
}

/* ---------------- 交流区：公告 + 留言板 ----------------
   公告只有一条（最新的覆盖旧的），只有超管能改（config.edit）。
   留言板独立于作品评论：不属于任何资源，登录用户都能发。 */
const BOARD_MAX = 800;              /* 单条留言字数 */
const BOARD_COOLDOWN = 8000;        /* 同一个人 8 秒内一条 */
const BOARD_REPLY_COOLDOWN = 3000;  /* 楼内回复放宽到 3 秒，对话不至于卡 */
const BOARD_REPLY_MAX = 200;        /* 一条主楼最多容纳多少条回复 */
const lastBoardAt = new Map();

function boardPublic(b, me, floor) {
  const my = me ? String(me.email || '').toLowerCase() : '';
  const mine = !!me && String(b.email || '').toLowerCase() === my;
  const likedBy = Array.isArray(b.likedBy) ? b.likedBy : [];
  return {
    id: b.id,
    name: b.name || displayNameOf(b.email),
    avh: avHash(b.email),
    text: b.text,
    at: b.at,
    floor: floor || 0,          /* 楼层号，0 = 楼内回复不编号 */
    parentId: b.parentId || null,
    replyTo: b.replyTo || null,
    mine: mine,
    likes: likedBy.length,                        /* 点赞数（所有人看到的同一个数） */
    liked: !!my && likedBy.indexOf(my) >= 0,      /* 我点过没有 */
    canDelete: mine || (!!me && roles.can(me.role, 'asset.review'))
  };
}

function handleNotice(req, res) {
  json(res, 200, { notice: store.data.notice || null });
}

async function handleNoticeSave(req, res) {
  const u = requirePerm(req, res, 'config.edit');
  if (!u) return;

  const b = await readBody(req);
  const text = String(b.text || '').replace(/\r/g, '').trim().slice(0, 2000);
  if (!text) return json(res, 400, { error: 'empty' });

  const rec = { text: text, at: Date.now(), by: String(u.email).toLowerCase(), name: displayNameOf(u.email) };
  store.setNotice(rec);
  store.save();
  json(res, 200, { ok: true, notice: rec });
}

function handleBoard(req, res) {
  const me = currentUser(req);
  const all = store.listBoard();

  /* 楼层号按「时间正序」编：最早的一楼、最新的号最大。
     不能按显示位置编 —— 那样一来新人发言，所有人的楼层号都会变，引用就失效了。 */
  const tops = all
    .filter(function (b) { return !b.parentId; })
    .sort(function (a, b) { return a.at - b.at; });

  const floorOf = {};
  tops.forEach(function (b, i) { floorOf[b.id] = i + 1; });

  /* 回复按时间正序挂在主楼下，避免倒序导致对话读不通 */
  const repliesOf = {};
  all.forEach(function (b) {
    if (!b.parentId) return;
    if (!floorOf[b.parentId]) return;   /* 主楼已被删，回复不再露出 */
    (repliesOf[b.parentId] = repliesOf[b.parentId] || []).push(b);
  });
  Object.keys(repliesOf).forEach(function (k) {
    repliesOf[k].sort(function (a, b) { return a.at - b.at; });
  });

  /* 主楼列表按显示顺序反转：最新主楼排最上面（维持现有观感），
     但每条的 floor 号是固定的正序号。 */
  const posts = tops.slice().reverse().map(function (b) {
    const o = boardPublic(b, me, floorOf[b.id]);
    o.replies = (repliesOf[b.id] || []).map(function (r) { return boardPublic(r, me, 0); });
    o.replyCount = o.replies.length;
    return o;
  });

  json(res, 200, {
    posts: posts,
    total: posts.length,
    replies: all.filter(function (b) { return b.parentId; }).length
  });
}

/* 算某条主楼的楼层号。和 handleBoard 用同一套规则（时间正序），
   保证发完立刻显示的数字和刷新后一致。 */
function floorOfPost(id) {
  const tops = store.listBoard()
    .filter(function (b) { return !b.parentId; })
    .sort(function (a, b) { return a.at - b.at; });
  const i = tops.findIndex(function (b) { return b.id === id; });
  return i >= 0 ? i + 1 : 0;
}

async function handleBoardPost(req, res) {
  const u = requirePerm(req, res, 'asset.comment');
  if (!u) return;

  const b = await readBody(req);
  const text = String(b.text || '').replace(/\s+/g, ' ').trim();
  if (!text) return json(res, 400, { error: 'empty' });
  if (text.length > BOARD_MAX) return json(res, 400, { error: 'too_long', max: BOARD_MAX });

  const key = String(u.email).toLowerCase();

  /* 回复：parentId 必须指向一条真实存在的主楼。
     只做两层 —— 传进来的 parentId 若本身是回复，则归到它所属的主楼，
     这样前端不用管嵌套，后端也不会出现三层以上的孤儿。 */
  let parentId = null;
  let replyTo = null;
  let repliedTo = null;     /* 被直接回复的那条留言（可能是主楼，也可能是楼内回复） */
  const raw = String(b.parentId || '').trim();
  if (raw) {
    const p = store.getBoard(raw);
    if (!p) return json(res, 404, { error: 'no_post' });
    repliedTo = p;
    parentId = p.parentId || p.id;
    const target = store.getBoard(parentId);
    if (!target) return json(res, 404, { error: 'no_post' });

    const siblings = store.listBoard().filter(function (x) { return x.parentId === parentId; });
    if (siblings.length >= BOARD_REPLY_MAX) {
      return json(res, 400, { error: 'reply_full', max: BOARD_REPLY_MAX });
    }
    /* 回复的是楼内另一条回复时，记下「回复 @某人」 */
    replyTo = p.parentId ? String(p.name || displayNameOf(p.email)) : null;
  }

  const wait_s = parentId ? BOARD_REPLY_COOLDOWN : BOARD_COOLDOWN;
  const last = lastBoardAt.get(key) || 0;
  const wait = wait_s - (Date.now() - last);
  if (wait > 0) return json(res, 429, { error: 'too_soon', retryAfter: Math.ceil(wait / 1000) });
  lastBoardAt.set(key, Date.now());

  const rec = {
    id: 'b_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
    email: key,
    name: displayNameOf(key),
    text: text,
    at: Date.now()
  };
  if (parentId) { rec.parentId = parentId; if (replyTo) rec.replyTo = replyTo; }

  store.addBoard(rec);

  /* 提醒被回复的人 + 楼层楼主（去重后最多两人）。
     targetId 记的是「被回复的那条」，前台靠它定位到具体楼层。 */
  if (repliedTo) {
    const host = store.getBoard(parentId);
    notifyReply({
      recipients: [{ to: repliedTo.email }, { to: host ? host.email : '' }],
      from: key, fromName: rec.name, at: rec.at,
      kind: 'board', targetId: repliedTo.id, parentId: parentId, text: text
    });
  }

  store.save();

  const fired = risk.checkPost({
    store: store, T: CFG.risk, user: u, email: key,
    ip: clientIp(req), ua: String(req.headers['user-agent'] || '').slice(0, 160),
    kind: 'board'
  });
  if (fired.length) { store.save(); notifyAlerts(fired); }

  json(res, 201, {
    ok: true,
    post: boardPublic(rec, u, parentId ? 0 : floorOfPost(rec.id)),
    parentId: parentId || null
  });
}

async function handleBoardDelete(req, res) {
  const u = currentUser(req);
  if (!u) return json(res, 401, { error: 'unauthorized' });

  const b = await readBody(req);
  const rec = store.getBoard(String(b.id || ''));
  if (!rec) return json(res, 404, { error: 'no_post' });

  const mine = String(rec.email || '').toLowerCase() === String(u.email).toLowerCase();
  if (!mine && !roles.can(u.role, 'asset.review')) return json(res, 403, { error: 'forbidden' });

  /* 连带删掉的子回复也一起收提醒，只删这一条就只收它一条 */
  const doomed = [rec.id];
  if (!rec.parentId) {
    store.listBoard().forEach(function (x) { if (x.parentId === rec.id) doomed.push(x.id); });
  }
  store.dropInboxByTarget(doomed);

  store.deleteBoard(rec.id);
  store.save();
  json(res, 200, { ok: true });
}

/* 留言点赞：主楼和楼内回复都能点。
   权限跟「发留言」一致（asset.comment）—— 能说话的人就能点赞，
   访客点了会被 401 挡回，前端提示去登录。
   请求体：{ id, liked?: boolean }；带 liked 是幂等设置，不带走 toggle。
   点赞人记在留言自己的 likedBy 上，留言被删时自然一起消失。 */
async function handleBoardLike(req, res) {
  const u = requirePerm(req, res, 'asset.comment');
  if (!u) return;

  const b = await readBody(req);
  const id = String(b.id || '');
  if (!store.getBoard(id)) return json(res, 404, { error: 'no_post' });

  const want = (typeof b.liked === 'boolean') ? b.liked : null;
  const r = store.setBoardLike(u.email, id, want);
  if (!r) return json(res, 404, { error: 'no_post' });

  store.save();
  json(res, 200, { ok: true, liked: r.liked, likes: r.likes });
}

/* ---------------- 站内消息（被回复提醒） ----------------
   数据在 store.data.inbox，收件人是 to（邮箱）。
   规则只有三条，写死在这里，免得各处自己判断：
     1. 自己回复自己 → 不记
     2. 交流区回复 → 提醒「被回复的那条留言的作者」；
        如果是楼内回复，顺带也给主楼楼主记一条（楼主关心自己的楼）
     3. 资源评论回复 → 提醒「被回复的那条评论的作者」+ 该评论所在主楼的楼主
   两条都发会产生重复吗？不会 —— 同一次回复里收件人用 Set 去重。 */

function pushInbox(opts) {
  const to = String(opts.to || '').toLowerCase();
  const from = String(opts.from || '').toLowerCase();
  if (!to || !from || to === from) return null;

  /* 同一个 targetId + 同一个收件人 + 10 秒内已经记过，就不重复记。
     前端连点两下「回复」时会出现两条一模一样的回复，提醒没必要也来两条。 */
  const dup = (store.data.inbox || []).some(function (m) {
    return m.to === to && m.targetId === opts.targetId && from === m.from
      && Math.abs((m.at || 0) - opts.at) < 10e3;
  });
  if (dup) return null;

  return store.addInbox({
    id: 'm_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
    to: to,
    from: from,
    fromName: opts.fromName || displayNameOf(from),
    kind: opts.kind,                  /* 'board' | 'comment' */
    targetId: opts.targetId,          /* 被回复的那条（锚点定位到它） */
    parentId: opts.parentId || null,   /* 所在主楼 */
    assetId: opts.assetId || null,     /* 资源评论才有 */
    assetTitle: opts.assetTitle || '', /* 发送时快照，资源改名/删除后列表里还有个说法 */
    text: String(opts.text || '').slice(0, 300),  /* 回复正文摘要，列表里直接看得到，不用点进去 */
    at: opts.at,
    readAt: null
  });
}

/* 一次回复里可能提醒多个人，统一入口，收件人自动去重 */
function notifyReply(opts) {
  const at = opts.at || Date.now();
  const seen = {};
  const out = [];
  (opts.recipients || []).forEach(function (r) {
    const to = String((r && r.to) || '').toLowerCase();
    if (!to || seen[to]) return;
    seen[to] = 1;
    const rec = pushInbox(Object.assign({}, opts, { to: to, at: at }));
    if (rec) out.push(rec);
  });
  return out;
}

function inboxPublic(m) {
  return {
    id: m.id,
    kind: m.kind,
    fromName: m.fromName || displayNameOf(m.from),
    avh: avHash(m.from),
    targetId: m.targetId,
    parentId: m.parentId || null,
    assetId: m.assetId || null,
    assetTitle: m.assetTitle || '',
    text: m.text,
    at: m.at,
    read: !!m.readAt
  };
}

/* 未读数单独一个轻接口：顶栏每页都要轮询，不能把列表一起拖下来 */
function handleInboxCount(req, res) {
  const u = currentUser(req);
  if (!u) return json(res, 200, { unread: 0, loggedIn: false }, { 'Cache-Control': 'no-store' });
  json(res, 200, { unread: store.inboxUnread(u.email), loggedIn: true }, { 'Cache-Control': 'no-store' });
}

function handleInbox(req, res) {
  const u = currentUser(req);
  if (!u) return json(res, 401, { error: 'unauthorized' });

  const q = req._url.searchParams;
  const limit = Math.min(200, Number(q.get('limit') || 50));
  const got = store.listInbox(u.email, limit);

  json(res, 200, {
    messages: got.rows.map(inboxPublic),
    total: got.total,
    unread: store.inboxUnread(u.email)
  }, { 'Cache-Control': 'no-store' });
}

async function handleInboxRead(req, res) {
  const u = currentUser(req);
  if (!u) return json(res, 401, { error: 'unauthorized' });

  const b = await readBody(req);
  const ids = Array.isArray(b.ids) ? b.ids.map(String) : null;
  const n = store.markInboxRead(u.email, ids);
  if (n) store.save();
  json(res, 200, { ok: true, changed: n, unread: store.inboxUnread(u.email) });
}

async function handleDownload(req, res) {
  const u = requirePerm(req, res, 'asset.download');
  if (!u) return;
  if (!storage.ready(OSS)) return json(res, 503, { error: 'storage_not_ready' });

  const b = await readBody(req);
  const a = store.getAsset(String(b.id || ''));
  if (!a || a.status !== 'published') return json(res, 404, { error: 'no_asset' });
  if (!a.keys || !a.keys.original) return json(res, 404, { error: 'no_original' });

  /* 先查额度再签名：额度用完连链接都不给，避免"签了但下不了"的怪状态 */
  const q = quotaOf(u.email);
  if (q.used >= q.limit) {
    return json(res, 429, {
      error: 'quota_exceeded',
      scope: 'account',
      limit: q.limit,
      used: q.used,
      resetAt: q.resetAt,
      retryAfter: Math.max(1, Math.ceil((q.resetAt - Date.now()) / 1000))
    });
  }

  /* 同一 IP 的日上限：防"注册一堆小号"绕过账号额度 */
  const iq = ipQuota(clientIp(req));
  if (iq.used >= iq.limit) {
    return json(res, 429, {
      error: 'quota_exceeded',
      scope: 'ip',
      limit: iq.limit,
      used: iq.used,
      resetAt: iq.resetAt,
      retryAfter: Math.max(1, Math.ceil((iq.resetAt - Date.now()) / 1000))
    });
  }

  const ttl = CFG.downloadLinkTtl;
  const url = storage.signGet(OSS, a.keys.original, ttl);
  const ext = String(a.keys.original.split('.').pop() || 'png').toLowerCase();

  const ip = clientIp(req);
  /* 记录只留 id + 时间 + IP 三样。
     标题、尺寸、体积这些都能从资源本身查到，存进每条下载记录里是重复数据：
     500 条上限乘以每人，纯属白占体积。IP 是风控追证据用的，必须留。
     时间序列也不能省 —— 突发/连拍判定全靠它。 */
  store.addDownload(u.email, {
    id: a.id,
    at: Date.now(),
    ip: ip
  });
  a.downloads = (a.downloads || 0) + 1;
  ipBump(iq.key);
  risk.noteIp(ip, u.email);
  store.save();

  /* 先落库再判定：判定要读刚写进去的这条记录 */
  const fired = risk.checkDownload({
    store: store,
    T: CFG.risk,
    user: u,
    email: u.email,
    ip: ip,
    ua: String(req.headers['user-agent'] || '').slice(0, 160),
    asset: a,
    quota: q,
    limit: q.limit,
    ipAccounts: risk.ipAccounts(ip)
  });
  if (fired.length) {
    store.save();
    notifyAlerts(fired);
  }

  json(res, 200, {
    ok: true,
    url: url,
    filename: (a.slug || a.id) + '.' + ext,
    expire: ttl,
    quota: { limit: q.limit, used: q.used + 1, left: Math.max(0, q.limit - q.used - 1) }
  });
}

/* ---------------- 风控告警 ----------------
   告警是「提示人去判断」，不是「自动执法」。
   所以这里只做两件事：落库给后台看，严重的发一封邮件。
   不发短信、不自动封号 —— 误封一个真实用户，代价比漏掉一个抓图的更大。 */

const LEVEL_CN = { info: '提示', warn: '警告', crit: '严重' };

function alertLine(a) {
  const d = a.detail || {};
  const bits = [];
  if (d.count) bits.push(d.count + ' 次');
  if (d.used) bits.push('已用 ' + d.used + '/' + d.limit);
  if (d.pairs) bits.push('连拍 ' + d.pairs + ' 次');
  if (d.accounts) bits.push(d.accounts + ' 个账号同 IP');
  if (d.assets) bits.push('素材 ' + d.assets.join(', '));
  return '· [' + (LEVEL_CN[a.level] || a.level) + '] ' + a.label +
    (bits.length ? '（' + bits.join('，') + '）' : '') + '\n    ' + a.email +
    (a.ip ? ' · ' + a.ip : '') + ' · ' + new Date(a.at).toLocaleString('zh-CN');
}

function notifyAlerts(list) {
  const crit = (list || []).filter(function (a) { return a && a.level === 'crit'; });
  if (!crit.length) return;

  const text = 'July LIB 风控提醒 · ' + crit.length + ' 条严重告警\n\n' +
    crit.map(alertLine).join('\n\n') +
    '\n\n处理后到后台「风控」里可以标记状态、限流或封禁。\n' + CFG.siteUrl + '/admin.html\n';

  if (!CFG.risk.mailOnCrit || CFG.mail.provider === 'console') {
    console.log('[risk] ' + crit.map(function (a) { return a.label + ' ' + a.email; }).join(' | '));
    return;
  }

  const html = [
    '<div style="margin:0;padding:28px 20px;background:#0A0A0C;font-family:-apple-system,\'PingFang SC\',Arial,sans-serif">',
    '<div style="max-width:520px;margin:0 auto;background:#111114;border:1px solid #26262E;border-radius:8px;padding:26px 24px">',
    '<div style="font-size:11px;letter-spacing:.2em;color:#FF5C28;margin-bottom:14px">RISK ALERT</div>',
    '<div style="font-size:18px;color:#EDECEA;margin-bottom:16px">' + crit.length + ' 条严重告警</div>',
    crit.map(function (a) {
      return '<div style="border-top:1px solid #24242C;padding:12px 0;font-size:13px;color:#B9B8BB;line-height:1.7">' +
        '<b style="color:#EDECEA">' + a.label + '</b><br>' +
        a.email + (a.ip ? ' · ' + a.ip : '') +
        '<br><span style="color:#6E6D70;font-size:12px">' + new Date(a.at).toLocaleString('zh-CN') + '</span>' +
        '</div>';
    }).join(''),
    '<a href="' + CFG.siteUrl + '/admin.html" style="display:inline-block;margin-top:18px;padding:9px 16px;',
    'background:#FF5C28;color:#fff;text-decoration:none;border-radius:5px;font-size:13px">进后台处理</a>',
    '</div></div>'
  ].join('');

  const msg = {
    to: CFG.alertTo[0],
    from: CFG.mail.from,
    fromName: CFG.mail.fromName,
    subject: '【风控】' + crit[0].label + (crit.length > 1 ? ' 等 ' + crit.length + ' 条' : ''),
    text: text,
    html: html
  };
  mailer.send(CFG.mail, msg).catch(function (e) {
    console.error('[risk] 告警邮件发送失败:', e.message);
  });
}

function handleAlerts(req, res) {
  if (!requirePerm(req, res, 'user.list')) return;
  const q = req._url.searchParams;
  const status = String(q.get('status') || 'new');
  const level = String(q.get('level') || '');
  const email = String(q.get('email') || '').toLowerCase();
  const limit = Math.min(200, Number(q.get('limit') || 60));

  const all = Array.isArray(store.data.alerts) ? store.data.alerts : [];
  const list = all.filter(function (a) {
    if (status !== 'all' && a.status !== status) return false;
    if (level && a.level !== level) return false;
    if (email && a.email !== email) return false;
    return true;
  }).slice(0, limit);

  const open = all.filter(function (a) { return a.status === 'new'; });
  json(res, 200, {
    alerts: list,
    counts: {
      open: open.length,
      crit: open.filter(function (a) { return a.level === 'crit'; }).length,
      warn: open.filter(function (a) { return a.level === 'warn'; }).length,
      info: open.filter(function (a) { return a.level === 'info'; }).length,
      total: all.length
    },
    thresholds: CFG.risk
  });
}

async function handleAlertStatus(req, res) {
  if (!requirePerm(req, res, 'user.list')) return;
  const b = await readBody(req);
  const id = String(b.id || '');
  const st = String(b.status || '');
  if (['new', 'ack', 'done'].indexOf(st) < 0) return json(res, 400, { error: 'bad_status' });
  const a = (store.data.alerts || []).filter(function (x) { return x.id === id; })[0];
  if (!a) return json(res, 404, { error: 'no_alert' });
  a.status = st;
  a.note = String(b.note || a.note || '').slice(0, 200);
  a.handledAt = now();
  store.save();
  json(res, 200, { ok: true, alert: a });
}

/* 一键清空已处置的告警。未处理的不让批量删 —— 那等于把提醒关掉。 */
async function handleAlertPurge(req, res) {
  if (!requirePerm(req, res, 'user.disable')) return;
  const before = (store.data.alerts || []).length;
  store.data.alerts = (store.data.alerts || []).filter(function (a) { return a.status === 'new'; });
  store.save();
  json(res, 200, { ok: true, removed: before - store.data.alerts.length });
}

/* ---------------- 用户处置 ----------------
   四个动作，力度从轻到重：
     trusted  白名单    —— 不再检测
     watch    观察名单  —— 命中任何规则都按严重级报
     dlLimit  限流      —— 额度降到指定张数
     ban      临时封禁  —— 指定天数内不能登录，到期自动恢复
   都要求 user.disable 权限，也就是只有超管能动。 */
async function handleUserLimit(req, res) {
  const me = requirePerm(req, res, 'user.disable');
  if (!me) return;
  const b = await readBody(req);
  const email = String(b.email || '').trim().toLowerCase();
  if (email === me.email) return json(res, 400, { error: 'cannot_change_self' });
  const u = store.getUser(email);
  if (!u) return json(res, 404, { error: 'no_user' });
  const n = Math.max(0, Math.min(1000, Number(b.limit || 0)));
  u.dlLimit = n;
  store.save();
  json(res, 200, { ok: true, user: publicUser(u) });
}

async function handleUserBan(req, res) {
  const me = requirePerm(req, res, 'user.disable');
  if (!me) return;
  const b = await readBody(req);
  const email = String(b.email || '').trim().toLowerCase();
  if (email === me.email) return json(res, 400, { error: 'cannot_change_self' });
  if (isProtectedAdmin(email)) return json(res, 400, { error: 'protected_admin' });
  const u = store.getUser(email);
  if (!u) return json(res, 404, { error: 'no_user' });
  if (u.role === 'ADMIN' && countAdmins() <= 1) return json(res, 400, { error: 'last_admin' });

  const days = Math.max(0, Math.min(365, Number(b.days || 0)));
  if (days > 0) {
    u.banUntil = now() + days * 86400e3;
    u.banNote = String(b.note || '').slice(0, 120);
    /* 已经在线的会话立刻失效，别让他关掉页面再刷新就绕过去 */
    store.dropUserSessions(email);
  } else {
    u.banUntil = 0;
    u.banNote = '';
  }
  store.save();
  json(res, 200, { ok: true, user: publicUser(u) });
}

async function handleUserWatch(req, res) {
  const me = requirePerm(req, res, 'user.disable');
  if (!me) return;
  const b = await readBody(req);
  const email = String(b.email || '').trim().toLowerCase();
  if (email === me.email) return json(res, 400, { error: 'cannot_change_self' });
  const u = store.getUser(email);
  if (!u) return json(res, 404, { error: 'no_user' });

  if (b.trusted !== undefined) u.trusted = !!b.trusted;
  if (b.watch !== undefined) u.watch = !!b.watch;
  /* 拉白名单就顺手清掉观察标记，两个状态叠着没意义 */
  if (u.trusted) u.watch = false;
  store.save();
  json(res, 200, { ok: true, user: publicUser(u) });
}

/* ---------------- 下载统计（后台） ----------------
   不返回逐条明细，只返回「谁 · 哪个资源 · 几次 · 最后一次什么时候」。
   资源标题现取自资源表 —— 记录里不再冗余存一份。
   资源被删了也能显示（标题留空，只剩 id），不会因为 join 不上就消失。 */
function handleDownloadStats(req, res) {
  if (!requirePerm(req, res, 'user.list')) return;
  const q = req._url.searchParams;
  const limit = Math.min(500, Number(q.get('limit') || 200));
  const onlyEmail = String(q.get('email') || '').toLowerCase();

  const byKey = {};
  Object.keys(store.data.userdata || {}).forEach(function (email) {
    if (onlyEmail && email !== onlyEmail) return;
    const bag = store.data.userdata[email] || {};
    (bag.downloads || []).forEach(function (d) {
      if (!d || !d.id) return;
      const key = email + '|' + d.id;
      const rec = byKey[key] || (byKey[key] = {
        email: email,
        id: d.id,
        count: 0,
        firstAt: d.at || 0,
        lastAt: 0
      });
      rec.count++;
      const t = d.at || 0;
      if (t > rec.lastAt) rec.lastAt = t;
      if (t && (!rec.firstAt || t < rec.firstAt)) rec.firstAt = t;
    });
  });

  const rows = Object.keys(byKey).map(function (k) {
    const r = byKey[k];
    const a = store.getAsset(r.id);
    return {
      email: r.email,
      name: displayNameOf(r.email),
      avh: avHash(r.email),
      id: r.id,
      title: a ? a.title : '（资源已删除）',
      module: a ? (a.module || 'other') : '',
      count: r.count,
      firstAt: r.firstAt,
      lastAt: r.lastAt,
      alive: !!a
    };
  });

  /* 最近有下载的排前面 */
  rows.sort(function (a, b) { return (b.lastAt || 0) - (a.lastAt || 0); });

  const totalDownloads = rows.reduce(function (n, r) { return n + r.count; }, 0);
  const userSet = {};
  rows.forEach(function (r) { userSet[r.email] = 1; });

  json(res, 200, {
    rows: rows.slice(0, limit),
    totals: {
      downloads: totalDownloads,
      assets: Object.keys(byKey).length,
      users: Object.keys(userSet).length
    }
  });
}

/* ---------------- 子类型库 ----------------
   比标签轻：一串有顺序的名字，用来给资源再分一层。
   读是公开的（前台详情页要显示），写要 asset.upload（编辑也能维护）。
   删除时把资源上的引用一起清空 —— 否则详情页会显示一个已经不存在的子类型。 */
function handleSubtypes(req, res) {
  const list = (store.data.subtypes || []).map(function (s) {
    return {
      name: s.name,
      desc: s.desc || '',
      usage: store.subtypeUsage(s.name),
      createdAt: s.createdAt || 0
    };
  });
  json(res, 200, { subtypes: list, total: list.length });
}

async function handleSubtypeSave(req, res) {
  const u = requirePerm(req, res, 'asset.upload');
  if (!u) return;
  const b = await readBody(req);
  const action = String(b.action || 'add');
  const name = String(b.name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) return json(res, 400, { error: 'bad_name' });

  if (action === 'add') {
    if (store.getSubtype(name)) return json(res, 409, { error: 'exists' });
    store.putSubtype({
      name: name,
      desc: String(b.desc || '').slice(0, 120),
      createdAt: now(),
      createdBy: u.email
    });
    store.save();
    return json(res, 200, { ok: true, name: name });
  }

  const rec = store.getSubtype(name);
  if (!rec) return json(res, 404, { error: 'no_subtype' });

  if (action === 'rename') {
    const nn = String(b.newName || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!nn) return json(res, 400, { error: 'bad_name' });
    if (nn !== name && store.getSubtype(nn)) return json(res, 409, { error: 'exists' });
    if (typeof b.desc === 'string') rec.desc = b.desc.slice(0, 120);
    if (nn !== name) {
      store.renameSubtypeRefs(name, nn);   /* 资源上的引用一起搬 */
      store.delSubtype(name);
      rec.name = nn;
    }
    store.putSubtype(rec);
    store.save();
    return json(res, 200, { ok: true, name: rec.name });
  }

  if (action === 'delete') {
    const cleared = store.renameSubtypeRefs(name, '');
    store.delSubtype(name);
    store.save();
    return json(res, 200, { ok: true, cleared: cleared });
  }

  return json(res, 400, { error: 'bad_action' });
}

/* ---------------- 联系方式（交流区右栏） ----------------
   以前是写死在 HTML 里的三个值，改一次要动代码。现在落库，超管在页面上直接改。
   读公开（前台要显示），写要 config.edit。 */
const CONTACT_DEFAULT = {
  bilibili: '',
  wechat: 'your-wechat',
  email: 'contact@example.com',
  note: '加微信请备注「插画」，合作优先走微信。消息可能回得慢，但都会看。'
};

/* 没设置过（undefined/null）才用默认值；
   显式存成空字符串是有意义的 —— 那是「我不想公开这一项」，不能又给填回去。 */
function contactOf() {
  const c = store.data.contact || {};
  const pick = function (v, def) {
    return (v === undefined || v === null) ? def : String(v);
  };
  return {
    bilibili: pick(c.bilibili, CONTACT_DEFAULT.bilibili),
    wechat: pick(c.wechat, CONTACT_DEFAULT.wechat),
    email: pick(c.email, CONTACT_DEFAULT.email),
    note: pick(c.note, CONTACT_DEFAULT.note)
  };
}

function handleContact(req, res) {
  json(res, 200, { contact: contactOf() }, { 'Cache-Control': 'private, max-age=10' });
}

async function handleContactSave(req, res) {
  const u = requirePerm(req, res, 'config.edit');
  if (!u) return;
  const b = await readBody(req);

  const next = contactOf();
  if (typeof b.bilibili === 'string') next.bilibili = b.bilibili.trim().slice(0, 120);
  if (typeof b.wechat === 'string')   next.wechat = b.wechat.trim().slice(0, 60);
  if (typeof b.email === 'string')    next.email = b.email.trim().slice(0, 120);
  if (typeof b.note === 'string')     next.note = b.note.trim().slice(0, 300);

  /* 邮箱留空是允许的（有人不想公开），但格式得像回事 */
  if (next.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.email)) {
    return json(res, 400, { error: 'bad_email' });
  }

  store.data.contact = next;
  store.save();
  json(res, 200, { ok: true, contact: next });
}

/* ---------------- 标签库 ---------------- */
/* 标签有两个来源：
   1. 资源上实际用到的（自动聚合，count > 0）
   2. 在后台手动建的（可能还没被任何资源使用，count = 0）
   两者合并输出，前端按 count 排序。 */
function handleTags(req, res) {
  const counts = {};
  store.listAssets().forEach(function (a) {
    (a.tags || []).forEach(function (t) {
      counts[t] = (counts[t] || 0) + 1;
    });
  });

  const out = [];
  Object.keys(counts).forEach(function (n) {
    const rec = store.getTag(n);
    out.push({
      name: n,
      group: (rec && rec.group) || TAG_NO_GROUP,
      count: counts[n],
      manual: !!rec
    });
  });
  Object.keys(store.data.tags).forEach(function (n) {
    if (counts[n] === undefined) {
      const rec = store.data.tags[n];
      out.push({ name: n, group: rec.group || TAG_NO_GROUP, count: 0, manual: true });
    }
  });

  /* 组内按用量降序，组间按 TAG_GROUPS 的固定顺序（未分组垫底） */
  const rank = function (g) {
    const i = TAG_GROUPS.indexOf(g);
    return i < 0 ? TAG_GROUPS.length : i;
  };
  out.sort(function (a, b) {
    return (rank(a.group) - rank(b.group)) || (b.count - a.count) || a.name.localeCompare(b.name);
  });

  /* 顺带给出分组统计，前端左侧栏直接用 */
  const groups = {};
  out.forEach(function (t) {
    groups[t.group] = (groups[t.group] || 0) + 1;
  });

  json(res, 200, {
    tags: out,
    groups: groups,
    groupList: TAG_GROUPS,          /* 合法属性，建标签时给下拉框用 */
    order: TAG_GROUPS.concat([TAG_NO_GROUP]),
    total: out.length
  });
}

async function handleTagCreate(req, res) {
  const u = requirePerm(req, res, 'tag.manage');
  if (!u) return;
  const b = await readBody(req);
  const name = String(b.name || '').trim().replace(/\s+/g, ' ').slice(0, 20);
  if (!name) return json(res, 400, { error: 'bad_name' });
  if (store.getTag(name)) return json(res, 409, { error: 'exists' });

  /* 属性必须是 TAG_GROUPS 里的一个，空着归到「未分组」 */
  const raw = String(b.group || '').trim();
  const g = normGroup(raw);
  if (g === null) return json(res, 400, { error: 'bad_group', groupList: TAG_GROUPS });
  const group = g || TAG_NO_GROUP;

  store.putTag({ name: name, group: group, createdAt: now(), createdBy: u.email });
  store.save();
  json(res, 200, { ok: true, tag: { name: name, group: group, count: 0, manual: true } });
}

/* 改标签属性（批量整理历史标签时用） */
async function handleTagGroup(req, res) {
  const u = requirePerm(req, res, 'tag.manage');
  if (!u) return;
  const b = await readBody(req);
  const name = String(b.name || '').trim();
  if (!name) return json(res, 400, { error: 'bad_name' });

  const g = normGroup(String(b.group || '').trim());
  if (g === null) return json(res, 400, { error: 'bad_group', groupList: TAG_GROUPS });
  const group = g || TAG_NO_GROUP;

  const rec = store.getTag(name);
  if (rec) {
    rec.group = group;
    rec.updatedAt = now();
    rec.updatedBy = u.email;
  } else {
    store.putTag({ name: name, group: group, createdAt: now(), createdBy: u.email });
  }
  store.save();
  json(res, 200, { ok: true, tag: { name: name, group: group, count: store.tagUsage(name) } });
}

async function handleTagDelete(req, res) {
  if (!requirePerm(req, res, 'tag.manage')) return;
  const b = await readBody(req);
  const name = String(b.name || '');

  /* 还有资源在用就先别删 —— 删了资源上会留下一个孤立的标签词 */
  const used = store.tagUsage(name);
  if (used > 0) return json(res, 409, { error: 'in_use', count: used });

  store.delTag(name);
  store.save();
  json(res, 200, { ok: true });
}

function handleHealth(req, res) {
  json(res, 200, {
    ok: true,
    uptime: Math.floor(process.uptime()),
    users: Object.keys(store.data.users).length,
    sessions: Object.keys(store.data.sessions).length,
    assets: Object.keys(store.data.assets).length,
    mail: CFG.mail.provider,
    mailConfigured: CFG.mail.provider === 'console'
      ? false
      : CFG.mail.provider === 'resend' ? !!CFG.mail.key : !!(CFG.mail.host && CFG.mail.user),
    storageReady: storage.ready(OSS),
    bucket: OSS.bucket || '',
    alertsOpen: (store.data.alerts || []).filter(function (a) { return a.status === 'new'; }).length
  });
}

/* ---------------- 系列库 ---------------- */
function seriesPack(rec, assets, managed) {
  const tags = {};
  const mods = {};
  assets.forEach(function (a) {
    (a.tags || []).forEach(function (t) { tags[t] = (tags[t] || 0) + 1; });
    mods[a.module] = (mods[a.module] || 0) + 1;
  });
  const topTags = Object.keys(tags).sort(function (a, b) { return tags[b] - tags[a]; }).slice(0, 3);
  const topMod = Object.keys(mods).sort(function (a, b) { return mods[b] - mods[a]; })[0] || '';

  /* 封面：优先用合集编辑里手选的那张（coverAssetId），
     没选或选中的图已经不在合集里，就退回「最新一条资源」。 */
  const picked = (rec.coverAssetId
    ? assets.filter(function (a) { return a.id === rec.coverAssetId; })[0]
    : null)
    || assets.slice().sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); })[0];
  const pickedPub = picked ? toPublic(picked) : null;

  return {
    name: rec.name,
    desc: rec.desc || '',
    count: assets.length,
    cover: pickedPub ? pickedPub.web : '',
    /* 列表卡片只需要 600px 的缩略图，别拿原图撑满整页 */
    coverThumb: pickedPub ? (pickedPub.thumb || pickedPub.web) : '',
    coverAssetId: rec.coverAssetId || '',
    module: topMod,
    tags: topTags,
    createdAt: rec.createdAt || 0,
    createdBy: rec.createdBy || '',
    managed: !!managed,
    /* 显式成员表：一张图可以被放进多个合集，这里只存 id，
       不去重复写资源本身，避免两处数据打架。 */
    assetIds: Array.isArray(rec.assetIds) ? rec.assetIds.slice() : []
  };
}

function handleSeriesList(req, res) {
  const byName = {};
  store.listAssets().forEach(function (a) {
    const n = (a.series || '').trim();
    if (!n) return;
    (byName[n] = byName[n] || []).push(a);
  });

  const out = [];
  Object.keys(store.data.series).forEach(function (n) {
    /* 成员按「assetIds ∪ 资源上的 series」算，去重后就是合集件数 */
    out.push(seriesPack(store.data.series[n], store.seriesAssets(n), true));
  });
  /* 资源上直接写的系列名（历史数据）也列出来，标成未纳管 */
  Object.keys(byName).forEach(function (n) {
    if (store.data.series[n]) return;
    out.push(seriesPack({ name: n, desc: '', createdAt: 0, createdBy: '' }, byName[n], false));
  });

  out.sort(function (a, b) { return (b.count - a.count) || a.name.localeCompare(b.name); });
  json(res, 200, { series: out, total: out.length });
}

async function handleSeriesCreate(req, res) {
  const u = requirePerm(req, res, 'asset.upload');
  if (!u) return;
  const b = await readBody(req);
  const name = String(b.name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) return json(res, 400, { error: 'bad_name' });
  if (store.getSeries(name)) return json(res, 409, { error: 'exists' });

  store.putSeries({
    name: name,
    desc: String(b.desc || '').trim().slice(0, 200),
    createdAt: now(),
    createdBy: u.email
  });
  store.save();
  json(res, 200, { ok: true, series: seriesPack(store.getSeries(name), [], true) });
}

async function handleSeriesUpdate(req, res) {
  const u = requirePerm(req, res, 'asset.upload');
  if (!u) return;
  const b = await readBody(req);
  const name = String(b.name || '').trim();
  if (!name) return json(res, 400, { error: 'bad_name' });

  const newName = b.newName === undefined ? name : String(b.newName || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!newName) return json(res, 400, { error: 'bad_name' });
  if (newName !== name && store.getSeries(newName)) return json(res, 409, { error: 'exists' });

  let rec = store.getSeries(name);
  if (!rec) {
    /* 历史数据：资源上直接写的名字，第一次编辑时补建记录 */
    rec = { name: name, desc: '', createdAt: now(), createdBy: u.email };
    store.putSeries(rec);
  }

  /* 封面校验放在所有改动之前：不通过就直接返回，别把半截修改留在内存里。
     传 id = 用这张；传空串 = 回到「自动取最新一张」。
     只允许选合集自己的成员，否则封面会和合集内容对不上。 */
  let coverId = null;
  if (b.coverAssetId !== undefined) {
    const cid = String(b.coverAssetId || '').trim();
    if (cid && !store.seriesAssets(name).some(function (a) { return a.id === cid; })) {
      return json(res, 400, { error: 'not_member' });
    }
    coverId = cid;
  }

  if (newName !== name) {
    store.renameSeriesRefs(name, newName);   /* 资源上的引用一起搬 */
    store.delSeries(name);
    rec.name = newName;
    store.putSeries(rec);
  }
  if (b.desc !== undefined) rec.desc = String(b.desc || '').trim().slice(0, 200);
  if (coverId !== null) rec.coverAssetId = coverId;
  rec.updatedAt = now();
  rec.updatedBy = u.email;

  store.save();
  /* 成员口径跟列表接口保持一致（assetIds ∪ series），
     否则刚编辑完返回的件数会比列表页少一截 */
  const mine = store.seriesAssets(rec.name);
  json(res, 200, { ok: true, series: seriesPack(rec, mine, true), renamed: newName !== name });
}

/* 删除合集：只删「分组」本身，绝不删资源。
   成员关系有两处来源，两处都要断，否则合集会被「复活」：
     ① 记录上的 assetIds —— 记录删了自然没了
     ② 资源上的 series 字段 —— 不主动清就会被 handleSeriesList 当成
        「资源上直接写的系列名」重新列出来（未纳管），看起来像没删掉
   清 series 会连带影响详情页「同系列作品」，这是删合集的必然代价，
   所以把清掉的条数回给前端，让用户在提示里看到实际影响面。 */
async function handleSeriesDelete(req, res) {
  const u = requirePerm(req, res, 'asset.upload');
  if (!u) return;
  const b = await readBody(req);
  const name = String(b.name || '').trim();
  if (!name) return json(res, 400, { error: 'bad_name' });

  /* 删之前先把成员数记下来：记录删完就查不到了 */
  const members = store.seriesAssets(name).length;

  /* from 为空会误伤所有「没有合集」的资源，所以这里必须有值 */
  const cleared = store.renameSeriesRefs(name, '');
  store.delSeries(name);
  store.save();

  json(res, 200, { ok: true, members: members, cleared: cleared });
}

/* ---------------- 合集成员管理（一张图 ↔ 多个合集） ----------------
   模型：系列/合集的记录上放 assetIds 数组，多对多只在这里维护。
   资源自身的 series 字段保留不动（详情页「同系列作品」还在用），
   两边取并集算成员，所以老数据不会丢。

   去重口径就用资源 id：同一张图在一个合集里最多出现一次。
   判定发生在写入时（Set 去重），不是渲染时补，避免脏数据堆在库里。 */

/* GET /api/collections?asset=<id>
   列出所有合集；带 asset 时额外标注该图是否已在里面，供详情页弹窗勾选。 */
function handleCollectionList(req, res) {
  const assetId = String(req._url.searchParams.get('asset') || '');
  const asset = assetId ? store.getAsset(assetId) : null;

  const out = [];
  Object.keys(store.data.series).forEach(function (name) {
    const rec = store.data.series[name];
    const members = store.seriesAssets(name);          /* 已按 id 去重 */
    /* 复用 seriesPack：封面 / 标签 / 主模块都在那儿算好了，
       不在这里重写一遍，免得两处口径不一致 */
    const pack = seriesPack(rec, members, true);

    const ids = new Set(Array.isArray(rec.assetIds) ? rec.assetIds : []);
    members.forEach(function (a) { ids.add(a.id); });

    pack.ids = Array.from(ids);
    /* 该图是否已在此合集里 —— 前端据此把勾选框标成「已加入」 */
    pack.has = asset ? ids.has(asset.id) : false;
    /* 「只靠 series 字段进来的」不算显式成员，移出时走清 series 的路径，
       前端需要知道这一点，否则会以为点了移除却没生效 */
    pack.viaSeries = asset ? (asset.series || '') === name : false;

    out.push(pack);
  });

  out.sort(function (a, b) { return (b.count - a.count) || a.name.localeCompare(b.name); });
  json(res, 200, { collections: out, total: out.length });
}

/* POST /api/collections/assign
   body: { assetId, names: ['合集A','合集B'] }
   语义：把这张图的合集归属「设成」names（先移除不在名单里的，再加新增的）。
   一次性覆盖比逐个 add/remove 少一半往返，也不会留下半截状态。 */
async function handleCollectionAssign(req, res) {
  const u = requirePerm(req, res, 'collection.assign');
  if (!u) return;

  const b = await readBody(req);
  const assetId = String(b.assetId || '').trim();
  const asset = store.getAsset(assetId);
  if (!asset) return json(res, 404, { error: 'no_asset' });

  const want = new Set(
    (Array.isArray(b.names) ? b.names : [])
      .map(function (n) { return String(n || '').trim(); })
      .filter(Boolean)
  );

  let added = 0, removed = 0, skipped = 0;

  Object.keys(store.data.series).forEach(function (name) {
    const rec = store.data.series[name];
    if (!Array.isArray(rec.assetIds)) rec.assetIds = [];

    const inList = rec.assetIds.indexOf(asset.id) >= 0;
    /* 该图通过 series 字段挂在这个合集下 —— 算成员，但不在 assetIds 里 */
    const legacy = (asset.series || '') === name;
    const shouldBe = want.has(name);

    if (shouldBe) {
      /* 已经是成员就算跳过 —— 不管它是靠 assetIds 还是靠 series 字段进来的。
         这里不把 legacy 成员补写进 assetIds：那只是把同一份关系换个地方存，
         成员数不变，却会让返回的 added 数字虚高，看起来像「加了两条」。 */
      if (inList || legacy) { skipped++; return; }
      rec.assetIds.push(asset.id);
      added++;
    } else if (inList) {
      rec.assetIds = rec.assetIds.filter(function (id) { return id !== asset.id; });
      removed++;
    } else if (legacy) {
      /* 只在 series 字段里、不在 assetIds 里：要从这个合集移除，
         只能清掉资源上的 series。这会连带影响「同系列作品」，
         所以只在该资源确实指向这个系列时才动，且只动一次。 */
      asset.series = '';
      removed++;
    }
  });

  /* 名单里出现了还不存在的合集名 —— 直接建，避免用户先建后加两步走 */
  const created = [];
  want.forEach(function (name) {
    if (store.getSeries(name)) return;
    store.putSeries({
      name: name,
      desc: '',
      assetIds: [asset.id],
      createdAt: now(),
      createdBy: u.email
    });
    created.push(name);
    added++;
  });

  store.save();

  const mine = [];
  Object.keys(store.data.series).forEach(function (name) {
    const rec = store.data.series[name];
    if ((rec.assetIds || []).indexOf(asset.id) >= 0 || (asset.series || '') === name) mine.push(name);
  });

  json(res, 200, { ok: true, added: added, removed: removed, skipped: skipped, created: created, collections: mine });
}

/* ---------------- 路由 ---------------- */
const ROUTES = {
  'POST /api/auth/send': handleSend,
  'POST /api/auth/verify': handleVerify,
  'GET /api/auth/me': handleMe,
  'POST /api/auth/logout': handleLogout,
  'POST /api/auth/profile': handleProfile,

  'GET /api/roles': handleRoles,
  'GET /api/users': handleUsers,
  'POST /api/users/role': handleUserRole,
  'POST /api/users/disable': handleUserDisable,
  'POST /api/users/invite': handleUserInvite,
  'POST /api/users/revoke': handleRevoke,
  'POST /api/users/limit': handleUserLimit,
  'POST /api/users/ban': handleUserBan,
  'POST /api/users/watch': handleUserWatch,

  'GET /api/alerts': handleAlerts,
  'POST /api/alerts/status': handleAlertStatus,
  'POST /api/alerts/purge': handleAlertPurge,

  'GET /api/downloads/stat': handleDownloadStats,

  'GET /api/assets': handleAssets,
  'GET /api/latest': handleLatest,
  'GET /api/similar': handleSimilar,
  'GET /api/stats': handleStats,
  'GET /api/stats/board': handleStatsBoard,
  'GET /api/asset': handleAssetOne,
  'GET /api/img': handleImgProxy,
  'POST /api/assets': handleAssetCreate,
  'POST /api/assets/delete': handleAssetDelete,
  'POST /api/assets/update': handleAssetUpdate,
  'POST /api/assets/review': handleAssetReview,
  'POST /api/upload/sign': handleUploadSign,
  'POST /api/like': handleLike,
  'GET /api/me': handleMy,
  'POST /api/download': handleDownload,

  'GET /api/comments': handleComments,
  'POST /api/comments': handleCommentCreate,
  'POST /api/comments/delete': handleCommentDelete,

  'POST /api/applies': handleApplyCreate,
  'GET /api/applies': handleApplies,
  'POST /api/applies/status': handleApplyStatus,

  'GET /api/site': handleSite,
  'POST /api/site': handleSiteSave,

  'GET /api/series': handleSeriesList,
  'POST /api/series': handleSeriesCreate,
  'POST /api/series/update': handleSeriesUpdate,
  'POST /api/series/delete': handleSeriesDelete,

  'GET /api/collections': handleCollectionList,
  'POST /api/collections/assign': handleCollectionAssign,

  'GET /api/avatar': handleAvatar,

  'GET /api/notice': handleNotice,
  'POST /api/notice': handleNoticeSave,
  'GET /api/board': handleBoard,
  'POST /api/board': handleBoardPost,
  'POST /api/board/delete': handleBoardDelete,
  'POST /api/board/like': handleBoardLike,

  /* 站内消息：count 是顶栏轮询用的轻接口，read 全部/部分标已读 */
  'GET /api/inbox': handleInbox,
  'GET /api/inbox/count': handleInboxCount,
  'POST /api/inbox/read': handleInboxRead,

  'GET /api/tags': handleTags,
  'POST /api/tags': handleTagCreate,
  'POST /api/tags/group': handleTagGroup,
  'POST /api/tags/delete': handleTagDelete,

  'GET /api/subtypes': handleSubtypes,
  'POST /api/subtypes': handleSubtypeSave,

  'GET /api/contact': handleContact,
  'POST /api/contact': handleContactSave,

  'GET /api/health': handleHealth
};

const server = http.createServer(function (req, res) {
  const url = new URL(req.url, 'http://localhost');
  req._url = url;
  const key = req.method + ' ' + url.pathname.replace(/\/+$/, '');

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');

  const fn = ROUTES[key];
  if (!fn) {
    /* 分享落地页：/s/<id>（nginx 把 /s/ 反代到本服务） */
    if (req.method === 'GET' && url.pathname.indexOf('/s/') === 0) {
      return handleSharePage(req, res, url.pathname.slice(3));
    }
    /* 标签落地页：/tag/<标签>（同上，nginx 反代） */
    if (req.method === 'GET' && url.pathname.indexOf('/tag/') === 0) {
      return handleTagPage(req, res, url.pathname.slice(5));
    }
    /* 详情页直链：/work.html?id=xxx（nginx location = /work.html 反代） */
    if (req.method === 'GET' && url.pathname === '/work.html') {
      return handleWorkPage(req, res);
    }
    if (url.pathname.indexOf('/api/') === 0) return json(res, 404, { error: 'not_found' });
    return json(res, 404, { error: 'not_found' });
  }

  Promise.resolve()
    .then(function () { return fn(req, res); })
    .catch(function (e) {
      console.error('[' + key + ']', e.message);
      if (!res.headersSent) json(res, 500, { error: 'server_error' });
    });
});

/* 每小时清理过期会话 / 验证码 / 限流记录 */
setInterval(function () { store.gc(); }, 3600e3);
store.gc();

server.listen(CFG.port, '127.0.0.1', function () {
  const m = CFG.mail;
  const ready = m.provider === 'console' ? 'console（不发信，验证码写日志）'
    : m.provider === 'resend' ? (m.key ? 'resend 已配置' : 'resend 缺 RESEND_KEY')
    : (m.host && m.user ? 'smtp ' + m.host + ':' + m.port : 'smtp 缺 SMTP_HOST / SMTP_USER');
  console.log('July LIB 登录服务已启动');
  console.log('  监听    127.0.0.1:' + CFG.port);
  console.log('  数据    ' + path.join(CFG.dataDir, 'db.json'));
  console.log('  超管    ' + CFG.adminEmails.join(', '));
  console.log('  发信    ' + ready);
  console.log('  风控    ' + (CFG.risk.enabled ? '开' : '关')
    + '，告警收件人 ' + (CFG.alertTo.join(', ') || '（未配置）'));
  console.log('  存储    ' + (storage.ready(OSS)
    ? 'OSS ' + OSS.bucket + '（web 公开前缀 ' + OSS.publicPrefix + '）'
    : '未配置，上传与下载不可用'));
  if (m.provider === 'console') console.log('  提示    先用 curl 发一次，验证码会写进 ' + m.logFile);
});

process.on('SIGTERM', function () { server.close(function () { process.exit(0); }); });
