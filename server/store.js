'use strict';
/* ============================================================
   store.js — 单文件 JSON 存储
   ------------------------------------------------------------
   为什么不用数据库：这个站点的写入量是「每天几十封验证码 + 偶尔
   改个显示名」，SQLite 要装编译依赖，MySQL 要额外维护进程，
   都不划算。JSON 文件 + 原子写（tmp → rename）+ 串行队列，
   在单进程 Node 下不会写坏。

   规模上限：几千用户 / 几万条 session 都无压力。真要涨到十万级
   再换 SQLite，接口不用改。
   ============================================================ */

const fs = require('fs');
const path = require('path');

function blank() {
  return {
    users: {},
    sessions: {},
    codes: {},
    throttle: {},
    assets: {},     /* 资源库：id → asset */
    tags: {},       /* 标签库：name → { name, group, createdAt, createdBy } */
    series: {},     /* 系列库：name → { name, desc, createdAt, createdBy } */
    comments: [],   /* 评论：[{ id, assetId, email, name, text, at }]，新的排前面 */
    notice: null,   /* 交流区公告：{ text, at, by, name }，只有超管能改 */
    /* 交流区留言板：[{ id, email, name, text, at, parentId, replyTo }]，新的排前面
       parentId 为空 = 主楼；有值 = 楼内回复（指向主楼 id，只做两层，不再往下嵌）
       replyTo 是「回复给谁」的昵称，仅用于展示「回复 @xxx」 */
    board: [],
    /* 站内消息（谁回复了谁）：[{ id, to, from, fromName, kind, targetId, parentId,
       assetId, text, at, readAt }]，新的排前面。
       只记「回复」，不发通知类消息 —— 公告、点赞这些不进这里，否则红点永远清不掉。
       to 是收件人邮箱（小写），readAt 为空 = 未读。
       别人同一条回复里同时回复多个人时，会生成多条（每人一条），各自独立已读。 */
    inbox: [],
    userdata: {},   /* 每个邮箱的收藏与下载：email → { likes: [], downloads: [] } */
    alerts: [],     /* 风控告警：[{ id, at, level, type, email, status, ... }]，新的排前面 */
    subtypes: [],   /* 子类型库：[{ name, desc, createdAt, createdBy }]，顺序即前台展示顺序 */
    contact: null,  /* 交流区的联系方式：{ wechat, bilibili, email, note }，null 表示还没动过 */
    applies: [],    /* 商用授权申请：[{ id, assetId, name, email, use, scale, budget, note, at, status }]，新的排前面 */
    site: null      /* 站点配置：{ name, tagline, desc, icp, contactEmail, ... }，null 表示还没动过 */
  };
}

function Store(file) {
  this.file = file;
  this.data = blank();
  this.chain = Promise.resolve();
  this.load();
}

Store.prototype.load = function () {
  try {
    const raw = fs.readFileSync(this.file, 'utf8');
    const d = JSON.parse(raw);
    this.data = Object.assign(blank(), {
      users: d.users || {},
      sessions: d.sessions || {},
      codes: d.codes || {},
      throttle: d.throttle || {},
      assets: d.assets || {},
      tags: d.tags || {},
      series: d.series || {},
      comments: Array.isArray(d.comments) ? d.comments : [],
      notice: d.notice || null,
      board: Array.isArray(d.board) ? d.board : [],
      inbox: Array.isArray(d.inbox) ? d.inbox : [],
      userdata: d.userdata || {},
      alerts: Array.isArray(d.alerts) ? d.alerts : [],
      subtypes: Array.isArray(d.subtypes) ? d.subtypes : [],
      contact: (d.contact && typeof d.contact === 'object') ? d.contact : null,
      applies: Array.isArray(d.applies) ? d.applies : [],
      site: (d.site && typeof d.site === 'object') ? d.site : null
    });
  } catch (e) {
    if (e.code !== 'ENOENT') {
      // 文件存在但坏了：留个副本，避免静默丢数据
      try { fs.copyFileSync(this.file, this.file + '.corrupt-' + Date.now()); } catch (_) {}
    }
    this.data = blank();
  }
  return this;
};

/* 串行写入，永不并发改同一个文件 */
Store.prototype.save = function () {
  const self = this;
  this.chain = this.chain.then(function () {
    const tmp = self.file + '.tmp';
    return fs.promises.writeFile(tmp, JSON.stringify(self.data), 'utf8')
      .then(function () { return fs.promises.rename(tmp, self.file); });
  }).catch(function (e) {
    console.error('[store] 写入失败:', e.message);
  });
  return this.chain;
};

/* ---------- 用户 ---------- */
Store.prototype.getUser = function (email) {
  return this.data.users[String(email).toLowerCase()] || null;
};

/* 下一个用户编号：现有最大编号 + 1。
   编号是「按注册先后发放、永不复用」的会员号（展示时左侧补零成 6 位，000001）。
   1 号留给超管 —— 老用户的首次编号在 server.js 启动时由 backfillUserNos() 统一发，
   这里只管之后新注册的人接着往后排。 */
Store.prototype.nextUserNo = function () {
  let max = 0;
  const users = this.data.users;
  for (const k in users) {
    const n = Number(users[k].no) || 0;
    if (n > max) max = n;
  }
  return max + 1;
};

Store.prototype.upsertUser = function (email, patch) {
  const k = String(email).toLowerCase();
  const now = Date.now();
  let u = this.data.users[k];
  if (!u) {
    u = {
      id: 'u_' + now.toString(36) + Math.random().toString(36).slice(2, 8),
      email: k,
      /* 昵称留空，不要拿邮箱前缀顶上。
         以前这里写的是 k.split('@')[0]，结果所有没设置昵称的人
         在评论区都顶着一串数字（201339710 这种），看着就是邮箱号。
         留空后由 displayNameOf() 统一给「访客 + 短哈希」。 */
      name: '',
      avatar: '',
      role: 'USER',
      disabled: false,
      /* 会员编号：建档即发放，单调递增，不随角色/改名变化 */
      no: this.nextUserNo(),
      createdAt: now,
      lastLoginAt: now
    };
    this.data.users[k] = u;
  } else {
    u.lastLoginAt = now;
  }
  if (patch) for (const p in patch) u[p] = patch[p];
  return u;
};

/* ---------- 会话 ---------- */
Store.prototype.putSession = function (tokenHash, sess) {
  this.data.sessions[tokenHash] = sess;
};

Store.prototype.getSession = function (tokenHash) {
  return this.data.sessions[tokenHash] || null;
};

Store.prototype.dropSession = function (tokenHash) {
  delete this.data.sessions[tokenHash];
};

Store.prototype.dropUserSessions = function (email) {
  const k = String(email).toLowerCase();
  for (const t in this.data.sessions) {
    if (this.data.sessions[t].email === k) delete this.data.sessions[t];
  }
};

/* ---------- 资源 ---------- */
Store.prototype.getAsset = function (id) {
  return this.data.assets[id] || null;
};

Store.prototype.putAsset = function (a) {
  this.data.assets[a.id] = a;
  return a;
};

Store.prototype.delAsset = function (id) {
  delete this.data.assets[id];
};

Store.prototype.listAssets = function () {
  const self = this;
  return Object.keys(this.data.assets).map(function (k) { return self.data.assets[k]; });
};

/* ---------- 标签库 ---------- */
Store.prototype.getTag = function (name) {
  return this.data.tags[name] || null;
};

Store.prototype.putTag = function (t) {
  this.data.tags[t.name] = t;
  return t;
};

Store.prototype.delTag = function (name) {
  delete this.data.tags[name];
};

/* 某个标签被多少条资源使用 */
Store.prototype.tagUsage = function (name) {
  return this.listAssets().filter(function (a) {
    return (a.tags || []).indexOf(name) >= 0;
  }).length;
};

/* ---------- 系列库 ---------- */
Store.prototype.getSeries = function (name) {
  return this.data.series[name] || null;
};

Store.prototype.putSeries = function (rec) {
  this.data.series[rec.name] = rec;
  return rec;
};

Store.prototype.delSeries = function (name) {
  delete this.data.series[name];
};

/* 某个系列下挂了几条资源。
   成员来源有两处，取并集并按资源 id 去重：
   ① 记录上的 assetIds —— 一张图可以被放进多个合集（多对多）
   ② 资源自身的 series 字段 —— 历史上「一个资源只能属于一个系列」的单值写法
   只算 ① 会让老数据全部消失；只算 ② 又没法支持多对多。 */
Store.prototype.seriesUsage = function (name) {
  const rec = this.data.series[name];
  const set = new Set(Array.isArray(rec && rec.assetIds) ? rec.assetIds : []);
  this.listAssets().forEach(function (a) {
    if ((a.series || '') === name) set.add(a.id);
  });
  return set.size;
};

/* 某个合集的完整成员（资源对象数组，按 id 去重） */
Store.prototype.seriesAssets = function (name) {
  const rec = this.data.series[name];
  const ids = new Set(Array.isArray(rec && rec.assetIds) ? rec.assetIds : []);
  const byId = new Map();
  this.listAssets().forEach(function (a) {
    if ((a.series || '') === name) ids.add(a.id);
    byId.set(a.id, a);
  });
  const out = [];
  ids.forEach(function (id) {
    const a = byId.get(id);
    if (a) out.push(a);
  });
  return out;
};

/* 改系列名时把资源上的引用一起搬过去，否则资源会指向一个不存在的系列 */
Store.prototype.renameSeriesRefs = function (from, to) {
  let n = 0;
  const self = this;
  this.listAssets().forEach(function (a) {
    if ((a.series || '') === from) { a.series = to; n++; }
  });
  return n;
};

/* ---------- 子类型库 ----------
   比标签/系列轻：只是一串有顺序的名字，用来给资源再分一层。
   顺序就是数组顺序，前台按这个顺序展示，不做权重排序。 */
Store.prototype.getSubtype = function (name) {
  const k = String(name || '').trim();
  return (this.data.subtypes || []).filter(function (s) { return s.name === k; })[0] || null;
};

Store.prototype.putSubtype = function (rec) {
  if (!Array.isArray(this.data.subtypes)) this.data.subtypes = [];
  const i = this.data.subtypes.findIndex(function (s) { return s.name === rec.name; });
  if (i >= 0) this.data.subtypes[i] = Object.assign(this.data.subtypes[i], rec);
  else this.data.subtypes.push(rec);
  return rec;
};

Store.prototype.delSubtype = function (name) {
  const k = String(name || '').trim();
  const before = (this.data.subtypes || []).length;
  this.data.subtypes = (this.data.subtypes || []).filter(function (s) { return s.name !== k; });
  return this.data.subtypes.length !== before;
};

/* 用这个子类型的资源有几条 —— 删之前要告诉人 */
Store.prototype.subtypeUsage = function (name) {
  const k = String(name || '').trim();
  return this.listAssets().filter(function (a) { return (a.subtype || '') === k; }).length;
};

/* 改名时把资源上的引用一起搬走，否则那些资源会指向一个不存在的子类型 */
Store.prototype.renameSubtypeRefs = function (from, to) {
  let n = 0;
  this.listAssets().forEach(function (a) {
    if ((a.subtype || '') === from) { a.subtype = to; n++; }
  });
  return n;
};

/* 收藏记录有两种形状，统一读出 id：
   - 老数据是裸 id 字符串（那时还没记收藏时间，对应 at = 0）
   - 新数据是 { id, at }，at 用于按天统计「每天收藏量」
   所有读写点都过这两个函数，避免两套形状各写一遍判空。 */
function likeId(x) {
  if (typeof x === 'string') return x;
  if (x && typeof x === 'object') return String(x.id || '');
  return '';
}
function likeAt(x) {
  return (x && typeof x === 'object' && x.at) ? x.at : 0;
}
Store.likeId = likeId;
Store.likeAt = likeAt;

/* ---------- 个人数据（收藏 / 下载） ---------- */
Store.prototype.userBag = function (email) {
  const k = String(email).toLowerCase();
  if (!this.data.userdata[k]) this.data.userdata[k] = { likes: [], downloads: [] };
  const b = this.data.userdata[k];
  if (!b.likes) b.likes = [];
  if (!b.downloads) b.downloads = [];
  return b;
};

/* ---------- 评论 ---------- */
Store.prototype.listComments = function (assetId) {
  const id = String(assetId || '');
  return (this.data.comments || [])
    .filter(function (c) { return c.assetId === id; })
    .sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
};

Store.prototype.addComment = function (rec) {
  if (!Array.isArray(this.data.comments)) this.data.comments = [];
  this.data.comments.unshift(rec);
  /* 只留最近 5000 条，评论不像下载记录要长期留存 */
  if (this.data.comments.length > 5000) this.data.comments.length = 5000;
  return rec;
};

Store.prototype.getComment = function (id) {
  const key = String(id || '');
  return (this.data.comments || []).filter(function (c) { return c.id === key; })[0] || null;
};

Store.prototype.deleteComment = function (id) {
  const key = String(id || '');
  const before = this.data.comments.length;
  this.data.comments = this.data.comments.filter(function (c) { return c.id !== key; });
  return this.data.comments.length !== before;
};

/* 删掉一条评论连同它这一层楼下的回复。
   回复只有一层（parentId 指向楼 id），所以过滤条件两个就够。
   返回实际删掉的条数，前端用来提示「连同 N 条回复」。 */
Store.prototype.deleteCommentTree = function (id) {
  const key = String(id || '');
  const before = this.data.comments.length;
  this.data.comments = this.data.comments.filter(function (c) {
    return c.id !== key && c.parentId !== key;
  });
  return before - this.data.comments.length;
};

/* ---------- 交流区：公告 + 留言板 ---------- */
Store.prototype.setNotice = function (rec) {
  this.data.notice = rec;
  return rec;
};

Store.prototype.listBoard = function () {
  return (this.data.board || []).slice();
};

Store.prototype.addBoard = function (rec) {
  if (!Array.isArray(this.data.board)) this.data.board = [];
  this.data.board.unshift(rec);
  /* 留言板不做长期归档，超出上限就砍掉最旧的。
     先砍孤儿回复再砍主楼 —— 直接截断可能把主楼砍掉、留下它的回复。 */
  if (this.data.board.length > 500) {
    const ids = {};
    this.data.board.forEach(function (b) { if (!b.parentId) ids[b.id] = 1; });
    this.data.board = this.data.board
      .filter(function (b) { return !b.parentId || ids[b.parentId]; })
      .slice(0, 500);
  }
  return rec;
};

Store.prototype.getBoard = function (id) {
  const key = String(id || '');
  return (this.data.board || []).filter(function (b) { return b.id === key; })[0] || null;
};

/* 删主楼时把楼内所有回复一并删掉，避免留下找不到楼主的孤儿回复。
   用 BFS 收集整棵子树 —— 只删一层 parentId === key 是不够的：
   数据里可能存在「回复的回复」（parentId 指向某条回复），
   那种孙子节点只删一层就会变成孤儿挂在页面上。
   删的是回复本身则照此收掉它自己的子回复。返回被删掉的总条数。 */
Store.prototype.deleteBoard = function (id) {
  const key = String(id || '');
  const before = this.data.board.length;

  const doomed = {};
  doomed[key] = 1;
  let grew = true;
  while (grew) {
    grew = false;
    this.data.board.forEach(function (b) {
      if (!b.parentId || doomed[b.id]) return;
      if (doomed[b.parentId]) { doomed[b.id] = 1; grew = true; }
    });
  }

  this.data.board = this.data.board.filter(function (b) { return !doomed[b.id]; });
  return before - this.data.board.length;
};

/* ---------- 留言点赞 ----------
   点赞人直接记在留言记录自己的 likedBy（邮箱数组）上，不另开一张表：
   留言被删，点赞跟着一起消失，不用再写清理逻辑；老记录没有这个字段，
   一律当空数组处理。

   want 传 null / undefined = toggle（兼容旧调用）；
   传 true / false = 幂等「设置」—— 重复点同一个值不会翻转，
   换设备或多开标签页也不会出现「点了个赞反而被取消」。 */
Store.prototype.boardLikedBy = function (id) {
  const b = this.getBoard(id);
  return b && Array.isArray(b.likedBy) ? b.likedBy : [];
};

Store.prototype.setBoardLike = function (email, id, want) {
  const b = this.getBoard(id);
  if (!b) return null;

  const key = String(email || '').toLowerCase();
  if (!Array.isArray(b.likedBy)) b.likedBy = [];

  const i = b.likedBy.indexOf(key);
  const has = i >= 0;
  let now = has;

  if (want === null || want === undefined) {
    if (has) { b.likedBy.splice(i, 1); now = false; }
    else { b.likedBy.push(key); now = true; }
  } else if (want && !has) {
    b.likedBy.push(key); now = true;
  } else if (!want && has) {
    b.likedBy.splice(i, 1); now = false;
  }

  return { liked: now, likes: b.likedBy.length, changed: now !== has };
};

/* ---------- 站内消息（被回复提醒） ----------
   只在「有人回复你的评论/留言」时写一条。自己回复自己不算。
   每人上限 200 条，超出砍最旧的已读；未读不砍（砍了等于悄悄吞掉提醒）。 */
const INBOX_KEEP = 200;

Store.prototype.addInbox = function (rec) {
  if (!Array.isArray(this.data.inbox)) this.data.inbox = [];
  this.data.inbox.unshift(rec);

  /* 先按人分组，再决定砍谁 —— 直接截断数组会把某人的未读顺手删掉 */
  const mine = this.data.inbox.filter(function (m) { return m.to === rec.to; });
  if (mine.length > INBOX_KEEP) {
    const drop = {};
    mine
      .filter(function (m) { return m.readAt; })          /* 只从已读里挑 */
      .sort(function (a, b) { return (a.at || 0) - (b.at || 0); })
      .slice(0, mine.length - INBOX_KEEP)
      .forEach(function (m) { drop[m.id] = 1; });
    this.data.inbox = this.data.inbox.filter(function (m) { return !drop[m.id]; });
  }
  return rec;
};

Store.prototype.listInbox = function (email, limit) {
  const k = String(email || '').toLowerCase();
  const rows = (this.data.inbox || [])
    .filter(function (m) { return m.to === k; })
    .sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
  const n = Math.max(1, Math.min(200, Number(limit) || 50));
  return { rows: rows.slice(0, n), total: rows.length };
};

Store.prototype.inboxUnread = function (email) {
  const k = String(email || '').toLowerCase();
  return (this.data.inbox || []).filter(function (m) { return m.to === k && !m.readAt; }).length;
};

/* 全部标已读（分页加载过、用户已经看到列表时用）。
   传 ids 则只标这些。返回实际改动的条数。 */
Store.prototype.markInboxRead = function (email, ids) {
  const k = String(email || '').toLowerCase();
  const set = Array.isArray(ids) && ids.length
    ? ids.reduce(function (a, id) { a[String(id)] = 1; return a; }, {})
    : null;
  const now = Date.now();
  let n = 0;
  (this.data.inbox || []).forEach(function (m) {
    if (m.to !== k || m.readAt) return;
    if (set && !set[m.id]) return;
    m.readAt = now;
    n++;
  });
  return n;
};

/* 原帖被删时把指向它的消息一起收掉，否则用户点过去是 404 —— 
   「你以为有人回复你，结果什么都没有」比没提醒更糟。 */
Store.prototype.dropInboxByTarget = function (targetIds) {
  const set = (targetIds || []).reduce(function (a, id) { a[String(id)] = 1; return a; }, {});
  if (!Object.keys(set).length) return 0;
  const before = (this.data.inbox || []).length;
  this.data.inbox = (this.data.inbox || []).filter(function (m) {
    return !set[m.targetId] && !set[m.parentId];
  });
  return before - this.data.inbox.length;
};

Store.prototype.toggleLike = function (email, assetId) {
  const b = this.userBag(email);
  const i = b.likes.findIndex(function (x) { return likeId(x) === assetId; });
  if (i >= 0) {
    b.likes.splice(i, 1);
    return { liked: false, count: b.likes.length };
  }
  b.likes.unshift({ id: assetId, at: Date.now() });
  return { liked: true, count: b.likes.length };
};

/* 幂等设置：want=true 就是「收藏」，false 就是「取消」。
   重复调用不会翻转（toggle 在客户端与服务端状态不同步时会反向，
   用户会看到「点收藏反而取消了」）。
   changed=false 表示本来就一致，调用方据此决定要不要动计数。 */
Store.prototype.setLike = function (email, assetId, want) {
  const b = this.userBag(email);
  const i = b.likes.findIndex(function (x) { return likeId(x) === assetId; });
  const has = i >= 0;
  if (want === has) return { liked: has, changed: false, count: b.likes.length };
  if (want) b.likes.unshift({ id: assetId, at: Date.now() });
  else b.likes.splice(i, 1);
  return { liked: want, changed: true, count: b.likes.length };
};

Store.prototype.addDownload = function (email, rec) {
  const b = this.userBag(email);
  b.downloads.unshift(rec);
  if (b.downloads.length > 1000) b.downloads.length = 1000;  /* 只留最近 1000 条 */
  return b.downloads.length;
};

/* 清过期的会话与验证码，每小时跑一次 */
Store.prototype.gc = function () {
  const now = Date.now();
  let n = 0;
  for (const t in this.data.sessions) {
    if (this.data.sessions[t].exp < now) { delete this.data.sessions[t]; n++; }
  }
  for (const e in this.data.codes) {
    if (this.data.codes[e].exp < now - 3600e3) { delete this.data.codes[e]; n++; }
  }
  for (const k in this.data.throttle) {
    const arr = this.data.throttle[k].filter(function (t) { return now - t < 3600e3; });
    if (arr.length) this.data.throttle[k] = arr; else { delete this.data.throttle[k]; n++; }
  }
  /* 告警：未处理的留 90 天，已处置的留 30 天。
     留着的用处是回看「这个人上个月也被报过」，不是当审计日志用。 */
  if (Array.isArray(this.data.alerts) && this.data.alerts.length) {
    const before = this.data.alerts.length;
    this.data.alerts = this.data.alerts.filter(function (a) {
      const ttl = a.status === 'new' ? 90 * 86400e3 : 30 * 86400e3;
      return now - (a.lastAt || a.at || 0) < ttl;
    });
    n += before - this.data.alerts.length;
  }
  if (n) this.save();
  return n;
};

module.exports = Store;
