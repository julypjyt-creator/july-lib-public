/* ============================================================
   recommend.js — 同系列 / 相似作品推荐
   规则（按优先级）：
     1. 同系列（asset.s 相同且非空）—— 这是「同系列作品」的本义
     2. 标签重合 ≥ 2 个：按重合数量 + Jaccard 相似度排序
     3. 同模块（插画/壁纸/服设/OC…）里更热门的
     4. 以上都不足时，用全站热门补位
   排序键 = 层级 → 分数，分数里叠加下载量对数做热度微调。
   每条结果都带 why（可解释），避免出现「为什么推荐这个」说不清的情况。
   ============================================================ */
(function () {
  function tagsOf(a) {
    return (a.tags || []).map(function (t) { return String(t).toLowerCase(); });
  }
  function sharedTags(a, b) {
    var A = tagsOf(a), B = tagsOf(b);
    return (a.tags || []).filter(function (t, i) {
      return B.indexOf(A[i]) >= 0;
    });
  }
  function overlap(a, b) {
    return sharedTags(a, b).length;
  }
  function jaccard(a, b) {
    var A = tagsOf(a), B = tagsOf(b);
    if (!A.length || !B.length) return 0;
    var inter = overlap(a, b);
    var uni = A.length + B.length - inter;
    return uni ? inter / uni : 0;
  }

  function judge(cur, a) {
    var shTags = sharedTags(cur, a);
    var sh = shTags.length;
    var jac = jaccard(cur, a);
    var rank, score, why;

    if (cur.s && a.s === cur.s) {
      rank = 1;
      score = 1000 + sh * 40 + jac * 60;
      why = '同系列';
    } else if (sh >= 2) {
      rank = 2;
      score = sh * 70 + jac * 90;
      why = sh + ' 个标签重合';
    } else if (a.m === cur.m) {
      rank = 3;
      score = 30 + sh * 45 + jac * 60;
      why = '同模块热门';
    } else {
      rank = 4;
      score = 10 + sh * 25;
      why = '全站热门';
    }

    if (a.m === cur.m) score += 25;
    score += Math.log((a.dl || 0) + 1) * 3;

    return { rank: rank, score: score, why: why, shared: sh, sharedTags: shTags };
  }

  function forAsset(id, n) {
    n = n || 4;
    var all = window.LIB_ASSETS || [];
    var cur = window.LibAsset ? LibAsset.of(id) : null;
    if (!cur) cur = all[0];
    if (!cur) return [];

    return all
      .filter(function (a) { return a.id !== cur.id; })
      .map(function (a) {
        var j = judge(cur, a);
        return { a: a, rank: j.rank, score: j.score, why: j.why, shared: j.shared, sharedTags: j.sharedTags };
      })
      .sort(function (x, y) {
        return x.rank - y.rank || y.score - x.score;
      })
      .slice(0, n);
  }

  window.LibRecommend = { for: forAsset, judge: judge, overlap: overlap, jaccard: jaccard };
})();
