'use strict';
/* ============================================================
   risk.js — 异常行为检测与告警
   ------------------------------------------------------------
   设计取向：
   1. 判定用的证据全部来自已落盘的数据（下载记录 / 评论 / 留言板），
      不额外维护一套计数器。好处是进程重启后判定结果不变，
      也不会出现"记录删了但计数没减"的对不上账。
      IP 维度的多账号检测是唯一的内存态，重启清零，可以接受。
   2. 命中规则不直接处置用户，只产生一条告警。封禁/限流是人的决定，
      自动化只负责把可疑的事推到后台。
   3. 同一用户同一类型 30 分钟内只留一条告警，累加命中次数。
      否则一次批量抓取会灌满整个告警列表，反而看不见别的问题。

   对外只有三个入口：
     checkDownload(ctx)  下载后调用
     checkPost(ctx)      发评论 / 留言后调用
     ipAccounts()        只读，给后台展示用
   ============================================================ */

const crypto = require('crypto');

/* ---------------- 阈值 ----------------
   全部可用 .env 覆盖。数字是我按"正常用户手点"的节奏定的：
   一个人看一张图、想一下、再点下一张，5 分钟很难超过 10 次；
   15 次基本已经是脚本或者连续右键保存。
   觉得太吵就调大，觉得漏了就调小，改完重启服务生效。 */
function thresholds(E) {
  const n = function (k, d) {
    const v = Number(E[k]);
    return isFinite(v) && v > 0 ? v : d;
  };
  return {
    enabled: E.RISK_ENABLED !== '0',
    burst5m: n('RISK_BURST_5M', 15),          /* 5 分钟内下载次数 */
    burst1h: n('RISK_BURST_1H', 40),          /* 1 小时内下载次数 */
    fireGap: n('RISK_FIRE_GAP', 1500),        /* 相邻两次下载间隔小于此值算「连拍」 */
    firePairs: n('RISK_FIRE_PAIRS', 5),       /* 连续多少个连拍算机器特征 */
    repeatAsset: n('RISK_REPEAT_ASSET', 3),   /* 同一素材 24h 内重复下载 */
    newUserHours: n('RISK_NEW_USER_HOURS', 2),
    newUserDl: n('RISK_NEW_USER_DL', 20),
    ipAccounts: n('RISK_IP_ACCOUNTS', 3),     /* 同一 IP 当天几个账号在下载 */
    quotaWarnPct: n('RISK_QUOTA_PCT', 90),    /* 当日额度用到几成提示 */
    comment10m: n('RISK_COMMENT_10M', 8),
    board1h: n('RISK_BOARD_1H', 10),
    mailOnCrit: E.RISK_MAIL_ON_CRIT !== '0',
    keep: n('RISK_KEEP_ALERTS', 400)
  };
}

const MIN = 60e3;
const HOUR = 3600e3;
const DAY = 86400e3;
const CN_OFFSET = 8 * HOUR;

function cnDayStart(ts) {
  const t = ts || Date.now();
  return Math.floor((t + CN_OFFSET) / DAY) * DAY - CN_OFFSET;
}

/* ---------------- 证据收集 ---------------- */
function downloadsSince(store, email, since) {
  const bag = store.userBag(email);
  return (bag.downloads || []).filter(function (d) { return (d.at || 0) >= since; });
}

/* 连拍：相邻两次间隔都很短，且连着发生若干次。
   人手动点击做不到「每 1.5 秒一次、连续 5 次以上」，
   但脚本的 for 循环可以。这是比总次数更硬的机器特征。 */
function firePairs(list) {
  const arr = list.slice(0, 12).map(function (d) { return d.at || 0; }).sort(function (a, b) { return a - b; });
  let run = 0, best = 0;
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] - arr[i - 1] < 1500) { run++; if (run > best) best = run; }
    else run = 0;
  }
  return best;
}

/* ---------------- 告警落库 ---------------- */
function newId() {
  return 'al_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

function pushAlert(store, T, a) {
  if (!Array.isArray(store.data.alerts)) store.data.alerts = [];
  const list = store.data.alerts;

  /* 合并窗口：同一个人 + 同一类型，30 分钟内不重复开新条 */
  const dup = list.filter(function (x) {
    return x.email === a.email && x.type === a.type &&
      x.status === 'new' && Date.now() - (x.lastAt || x.at) < 30 * MIN;
  })[0];

  if (dup) {
    dup.count = (dup.count || 1) + 1;
    dup.lastAt = Date.now();
    dup.detail = a.detail;
    /* 升级不退级：先 info 后来变严重，级别要跟着抬上去 */
    if (rank(a.level) > rank(dup.level)) dup.level = a.level;
    trim(store, T);
    return dup;
  }

  const rec = {
    id: newId(),
    at: Date.now(),
    lastAt: Date.now(),
    level: a.level,
    type: a.type,
    label: a.label,
    email: a.email || '',
    ip: a.ip || '',
    ua: a.ua || '',
    count: 1,
    detail: a.detail || {},
    status: 'new',
    note: ''
  };
  list.unshift(rec);
  trim(store, T);
  return rec;
}

function rank(l) { return l === 'crit' ? 3 : l === 'warn' ? 2 : 1; }

/* 超出上限时优先砍已处置的旧告警，未处理的一条都不动 */
function trim(store, T) {
  const list = store.data.alerts;
  if (list.length <= T.keep) return;
  const handled = list.filter(function (x) { return x.status !== 'new'; });
  const open = list.filter(function (x) { return x.status === 'new'; });
  const room = Math.max(0, T.keep - open.length);
  const keptHandled = handled.slice(0, room);
  const alive = {};
  keptHandled.concat(open).forEach(function (x) { alive[x.id] = 1; });
  store.data.alerts = list.filter(function (x) { return alive[x.id]; });
}

/* 命中的规则统一走这里：够级别才建告警。
   观察名单里的人，任何命中都升到严重级 —— 他上次已经被报过一次了，
   这次哪怕只是"额度快用完"，也值得看一眼。 */
function hit(store, T, ctx, rule) {
  const watched = !!(ctx.user && ctx.user.watch);
  return pushAlert(store, T, {
    level: watched && rule.level !== 'crit' ? 'crit' : rule.level,
    type: rule.type,
    label: rule.label,
    email: ctx.email,
    ip: ctx.ip,
    ua: ctx.ua,
    detail: rule.detail
  });
}

/* ---------------- IP → 账号集合（内存态） ---------------- */
const ipMap = new Map();

function noteIp(ip, email) {
  if (!ip) return;
  const key = String(cnDayStart()) + '|' + ip;
  let set = ipMap.get(key);
  if (!set) { set = new Set(); ipMap.set(key, set); }
  set.add(String(email || '').toLowerCase());
  if (ipMap.size > 20000) {
    const day = String(cnDayStart()) + '|';
    for (const k of ipMap.keys()) if (k.indexOf(day) !== 0) ipMap.delete(k);
  }
}

function ipAccounts(ip) {
  const set = ipMap.get(String(cnDayStart()) + '|' + ip);
  return set ? Array.from(set) : [];
}

module.exports = { thresholds, checkDownload, checkPost, ipAccounts, cnDayStart, rank, MIN, HOUR, DAY, noteIp };

/* ============================================================
   下载类判定
   ctx: { store, T, user, email, ip, ua, asset, quota, limit, ipAccounts }
   ============================================================ */
function checkDownload(ctx) {
  const T = ctx.T;
  if (!T.enabled) return [];

  const user = ctx.user || {};
  /* 超管自己怎么下都不告警；观察名单里的人一切都按最高级报 */
  if (user.role === 'ADMIN') return [];
  if (user.trusted) return [];

  const email = ctx.email;
  const out = [];
  const t = Date.now();

  const d5 = downloadsSince(ctx.store, email, t - 5 * MIN);
  const d1h = downloadsSince(ctx.store, email, t - HOUR);
  const d24 = downloadsSince(ctx.store, email, t - DAY);

  /* 1. 5 分钟突发 */
  if (d5.length >= T.burst5m) {
    out.push(hit(ctx.store, T, ctx, {
      type: 'burst_5m', level: 'warn', label: '5 分钟内下载过密',
      detail: { count: d5.length, window: '5m', threshold: T.burst5m, samples: idsOf(d5) }
    }));
  }

  /* 2. 小时级放量 */
  if (d1h.length >= T.burst1h) {
    out.push(hit(ctx.store, T, ctx, {
      type: 'burst_1h', level: 'warn', label: '1 小时内下载量偏高',
      detail: { count: d1h.length, window: '1h', threshold: T.burst1h, samples: idsOf(d1h) }
    }));
  }

  /* 3. 连拍：机器特征，直接最高级 */
  const fp = firePairs(d5);
  if (fp >= T.firePairs) {
    out.push(hit(ctx.store, T, ctx, {
      type: 'fire_pairs', level: 'crit', label: '连续秒级下载（疑似脚本）',
      detail: { pairs: fp, gapMs: T.fireGap, threshold: T.firePairs, samples: idsOf(d5) }
    }));
  }

  /* 4. 同一素材反复拉 */
  if (d24.length) {
    const byId = {};
    d24.forEach(function (d) { byId[d.id] = (byId[d.id] || 0) + 1; });
    const hot = Object.keys(byId).filter(function (id) { return byId[id] >= T.repeatAsset; });
    if (hot.length) {
      out.push(hit(ctx.store, T, ctx, {
        type: 'repeat_asset', level: 'warn', label: '同一素材重复下载',
        detail: { assets: hot.slice(0, 5), max: Math.max.apply(null, hot.map(function (id) { return byId[id]; })) }
      }));
    }
  }

  /* 5. 新号扫货 */
  if (user.createdAt && t - user.createdAt < T.newUserHours * HOUR && d24.length >= T.newUserDl) {
    out.push(hit(ctx.store, T, ctx, {
      type: 'new_account_raid', level: 'warn', label: '新账号短时间大量下载',
      detail: { accountAgeMin: Math.round((t - user.createdAt) / MIN), count: d24.length, threshold: T.newUserDl }
    }));
  }

  /* 6. 额度触顶：不算异常，只是提示「这人今天快用完了」 */
  if (ctx.quota && ctx.limit && ctx.quota.used >= Math.floor(ctx.limit * T.quotaWarnPct / 100)) {
    out.push(hit(ctx.store, T, ctx, {
      type: 'quota_near', level: 'info', label: '当日下载额度即将用尽',
      detail: { used: ctx.quota.used, limit: ctx.limit }
    }));
  }

  /* 7. 同一 IP 多账号（小号池的典型形态） */
  const accounts = ctx.ipAccounts || [];
  if (accounts.length >= T.ipAccounts) {
    out.push(hit(ctx.store, T, ctx, {
      type: 'ip_multi_account', level: 'crit', label: '同一 IP 多账号下载',
      detail: { accounts: accounts.length, threshold: T.ipAccounts, list: accounts.slice(0, 6) }
    }));
  }

  return out.filter(Boolean);
}

function idsOf(list) {
  return list.slice(0, 6).map(function (d) { return d.id; });
}

/* ============================================================
   发言类判定（评论 / 留言板）
   ctx: { store, T, user, email, ip, ua, kind }
   ============================================================ */
function checkPost(ctx) {
  const T = ctx.T;
  if (!T.enabled) return [];
  const user = ctx.user || {};
  if (user.role === 'ADMIN' || user.trusted) return [];

  const email = ctx.email;
  const t = Date.now();
  const out = [];

  if (ctx.kind === 'comment') {
    const recent = (ctx.store.data.comments || []).filter(function (c) {
      return c.email === email && (c.at || 0) >= t - 10 * MIN;
    });
    if (recent.length >= T.comment10m) {
      out.push(hit(ctx.store, T, ctx, {
        type: 'comment_flood', level: 'warn', label: '10 分钟内评论过多',
        detail: { count: recent.length, threshold: T.comment10m }
      }));
    }
  }

  if (ctx.kind === 'board') {
    const recent = (ctx.store.data.board || []).filter(function (b) {
      return b.email === email && (b.at || 0) >= t - HOUR;
    });
    if (recent.length >= T.board1h) {
      out.push(hit(ctx.store, T, ctx, {
        type: 'board_flood', level: 'warn', label: '1 小时内留言过多',
        detail: { count: recent.length, threshold: T.board1h }
      }));
    }
  }

  return out.filter(Boolean);
}
