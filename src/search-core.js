/* ============================================================
   search-core.js — 纯前端检索内核（可原样搬到 Node / 云函数）
   设计要点：
   1. 多字段加权：标题 100 > 标签 80 > 别名 70 > 拼音 55 > 系列 40 > 描述 26
   2. 多词 AND 优先，但保留 OR 结果做兜底，命中词数越多排越前
   3. 中文按子串匹配（无需分词），英文/拼音按前缀匹配
   4. 命中来源可解释（标题/标签/别名/拼音/描述），结果页显示「为什么这条被搜出来」
   ============================================================ */
(function () {
  var FIELDS = { title: 100, tag: 80, alias: 70, py: 55, series: 40, desc: 26, module: 20 };
  var WHY = {
    title: '标题命中', tag: '标签命中', alias: '别名命中',
    py: '拼音命中', series: '系列命中', desc: '描述命中', module: '分类命中'
  };

  /* 全角转半角 + 小写 + 去多余空格 */
  function norm(s) {
    return String(s || '')
      .replace(/[\uFF01-\uFF5E]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/\u3000/g, ' ')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  /* 高亮：只处理纯文本，先转义再包裹，避免 XSS */
  function hl(text, tokens) {
    var out = esc(text);
    if (!tokens || !tokens.length) return out;
    var uniq = tokens.filter(function (t, i) { return t && tokens.indexOf(t) === i; })
      .sort(function (a, b) { return b.length - a.length; });
    uniq.forEach(function (tk) {
      var safe = esc(tk).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(safe, 'gi'), function (m) { return '\u0001' + m + '\u0002'; });
    });
    return out.replace(/\u0001/g, '<mark>').replace(/\u0002/g, '</mark>');
  }

  function moduleName(k) {
    var m = (window.LIB_MODULES || []).filter(function (x) { return x.k === k; })[0];
    return m ? m.n : k;
  }

  function toIndex(assets) {
    return assets.map(function (a) {
      return {
        a: a,
        _t: norm(a.t),
        _tags: (a.tags || []).map(norm),
        _al: (a.al || []).map(norm),
        _py: (a.py || []).map(norm),
        _s: norm(a.s || ''),
        _d: norm(a.d || ''),
        _m: norm(moduleName(a.m))
      };
    });
  }

  /* 单个词在单条素材上的最佳命中 */
  function hit(rec, tok) {
    var best = null;
    function take(score, field) {
      if (!best || score > best.score) best = { score: score, field: field };
    }

    var i = rec._t.indexOf(tok);
    if (i >= 0) take(FIELDS.title + (i === 0 ? 30 : 0) + (rec._t === tok ? 80 : 0), 'title');

    rec._tags.forEach(function (tag) {
      if (tag === tok) take(FIELDS.tag + 20, 'tag');
      else if (tag.indexOf(tok) >= 0) take(FIELDS.tag, 'tag');
    });

    rec._al.forEach(function (al) {
      if (al === tok) take(FIELDS.alias + 18, 'alias');
      else if (al.indexOf(tok) >= 0) take(FIELDS.alias, 'alias');
    });

    /* 拼音：全等 > 前缀 > 包含（baimao / bai / mao 都能命中） */
    rec._py.forEach(function (p) {
      if (p === tok) take(FIELDS.py + 12, 'py');
      else if (p.indexOf(tok) === 0) take(FIELDS.py, 'py');
      else if (p.indexOf(tok) > 0) take(FIELDS.py - 14, 'py');
    });

    if (rec._s && rec._s.indexOf(tok) >= 0) take(FIELDS.series, 'series');
    if (rec._d.indexOf(tok) >= 0) take(FIELDS.desc, 'desc');
    if (rec._m.indexOf(tok) >= 0) take(FIELDS.module, 'module');

    return best;
  }

  /* 描述摘要：截取命中位置附近的一段 */
  function snippet(rec, tokens) {
    var d = rec.a.d || '';
    if (!d) return '';
    var low = norm(d), at = -1, hitTok = '';
    for (var i = 0; i < tokens.length; i++) {
      var p = low.indexOf(tokens[i]);
      if (p >= 0 && (at < 0 || p < at)) { at = p; hitTok = tokens[i]; }
    }
    if (at < 0) return d.length > 72 ? d.slice(0, 72) + '…' : d;
    var start = Math.max(0, at - 26);
    var end = Math.min(d.length, at + hitTok.length + 42);
    return (start > 0 ? '…' : '') + d.slice(start, end) + (end < d.length ? '…' : '');
  }

  var IDX = [];

  function index(assets) { IDX = toIndex(assets || []); return IDX.length; }

  function tokenize(q) {
    var n = norm(q);
    if (!n) return [];
    return n.split(' ').filter(Boolean);
  }

  function query(q, opt) {
    opt = opt || {};
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    var tokens = tokenize(q);
    var rows = [];

    if (!tokens.length) {
      rows = IDX.map(function (rec) { return { rec: rec, a: rec.a, score: 0, why: '', field: '' }; });
    } else {
      IDX.forEach(function (rec) {
        var hits = [], score = 0, bestField = '', bestScore = 0;
        tokens.forEach(function (tk) {
          var h = hit(rec, tk);
          if (h) {
            hits.push(tk);
            score += h.score;
            if (h.score > bestScore) { bestScore = h.score; bestField = h.field; }
          }
        });
        if (!hits.length) return;
        /* 命中词数越多越靠前；全命中额外加成 */
        score += (hits.length - 1) * 30;
        if (hits.length === tokens.length && tokens.length > 1) score += 45;
        /* 热度微调：下载量取对数，避免大数字主导 */
        score += Math.log((rec.a.dl || 0) + 1) * 2.2;
        rows.push({ rec: rec, a: rec.a, score: score, why: WHY[bestField] || '', field: bestField });
      });
    }

    /* 分面：每个维度统计时忽略自身筛选，尊重其它维度（标准 facet 语义） */
    function pass(r, skip) {
      if (skip !== 'm' && opt.m && r.a.m !== opt.m) return false;
      if (skip !== 'l' && opt.lic && r.a.lic !== opt.lic) return false;
      if (skip !== 't' && opt.tag && (r.a.tags || []).indexOf(opt.tag) < 0) return false;
      return true;
    }
    var list = rows.filter(function (r) { return pass(r, ''); });
    var forM = rows.filter(function (r) { return pass(r, 'm'); });
    var forL = rows.filter(function (r) { return pass(r, 'l'); });
    var forT = rows.filter(function (r) { return pass(r, 't'); });

    var facets = { m: {}, lic: {}, tag: {}, baseM: forM.length, baseL: forL.length, baseT: forT.length };
    forM.forEach(function (r) { facets.m[r.a.m] = (facets.m[r.a.m] || 0) + 1; });
    forL.forEach(function (r) { facets.lic[r.a.lic] = (facets.lic[r.a.lic] || 0) + 1; });
    forT.forEach(function (r) {
      (r.a.tags || []).forEach(function (t) { facets.tag[t] = (facets.tag[t] || 0) + 1; });
    });

    var sort = opt.sort || 'rel';
    if (sort === 'new') list.sort(function (x, y) { return (y.a.date || '').localeCompare(x.a.date || ''); });
    else if (sort === 'dl') list.sort(function (x, y) { return (y.a.dl || 0) - (x.a.dl || 0); });
    else if (sort === 'lk') list.sort(function (x, y) { return (y.a.lk || 0) - (x.a.lk || 0); });
    else list.sort(function (x, y) { return y.score - x.score || (y.a.dl || 0) - (x.a.dl || 0); });

    var size = opt.size || 1000, page = opt.page || 1;
    var paged = list.slice((page - 1) * size, page * size);

    var items = paged.map(function (r) {
      return {
        a: r.a, score: r.score, why: r.why, field: r.field,
        titleHTML: hl(r.a.t, tokens),
        descHTML: hl(snippet(r.rec, tokens), tokens),
        tags: r.a.tags || [],
        hitTags: tokens.filter(function (tk) {
          return (r.a.tags || []).some(function (t) { return norm(t).indexOf(tk) >= 0; });
        })
      };
    });

    var t1 = (window.performance && performance.now) ? performance.now() : Date.now();
    return {
      q: q, tokens: tokens, items: items, total: list.length, unfiltered: rows.length,
      facets: facets, ms: Math.max(1, Math.round(t1 - t0)), page: page, size: size
    };
  }

  /* 输入联想：素材 + 标签 + 系列 */
  function suggest(q, limit) {
    limit = limit || 6;
    var tokens = tokenize(q);
    var res = { q: q, assets: [], tags: [], series: [] };
    if (!tokens.length) return res;

    var r = query(q, { size: 40 });
    res.total = r.total;
    res.assets = r.items.slice(0, limit);

    var tagStat = {};
    r.items.forEach(function (it) {
      (it.a.tags || []).forEach(function (t) {
        var n = norm(t);
        if (tokens.some(function (tk) { return n.indexOf(tk) >= 0; })) tagStat[t] = (tagStat[t] || 0) + 1;
      });
    });
    res.tags = Object.keys(tagStat).sort(function (a, b) { return tagStat[b] - tagStat[a]; })
      .slice(0, 4).map(function (t) { return { t: t, n: tagStat[t] }; });

    var ser = {};
    r.items.forEach(function (it) {
      if (it.a.s && norm(it.a.s).indexOf(tokens[0]) >= 0) ser[it.a.s] = (ser[it.a.s] || 0) + 1;
    });
    res.series = Object.keys(ser).slice(0, 3).map(function (s) { return { s: s, n: ser[s] }; });
    return res;
  }

  window.LibSearch = { index: index, query: query, suggest: suggest, hl: hl, norm: norm, moduleName: moduleName, tokenize: tokenize };
  window.LibSearch.WHY = WHY;

  if (window.LIB_ASSETS) index(window.LIB_ASSETS);
})();
