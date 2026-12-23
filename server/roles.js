'use strict';
/* ============================================================
   roles.js — 角色与权限矩阵（服务端唯一真相）
   ------------------------------------------------------------
   前端 auth.js 里那份只是缓存，用来决定「按钮要不要显示」。
   真正拦人的地方在这里：每个写接口都必须过 requirePerm()。

   四个角色
     GUEST   未登录，只能看缩略图
     USER    普通用户，邮箱验证码自助注册
     EDITOR  内容编辑，由超管提升，能传素材但不能删、不能发布
     ADMIN   超管，全权

   三条硬规则（写死在代码里，不靠配置）
     1. 任何人都不能修改自己的角色
     2. 不能把最后一个超管降级或禁用
     3. ADMIN_EMAILS 名单是保底：即使数据库被改坏，
        名单里的邮箱登录后依然是超管
   ============================================================ */

const ROLES = {
  GUEST:  { label: '访客',       desc: '未登录，只能浏览缩略图' },
  USER:   { label: '普通用户',   desc: '下载原图、收藏、申请商用授权' },
  EDITOR: { label: '内容编辑',   desc: '上传与编辑素材、整理标签，不能删除与发布' },
  ADMIN:  { label: '超级管理员', desc: '全权，含审核发布与用户管理' }
};

/* 每项能力声明「哪些角色有」。改这里就等于改整个站点的权限。 */
const CAPS = {
  'asset.view':      { label: '浏览资源库',     group: '浏览', roles: ['GUEST', 'USER', 'EDITOR', 'ADMIN'] },
  'asset.preview':   { label: '看大图与详情',   group: '浏览', roles: ['GUEST', 'USER', 'EDITOR', 'ADMIN'] },

  'asset.download':  { label: '下载原图',       group: '个人', roles: ['USER', 'EDITOR', 'ADMIN'] },
  'asset.favorite':  { label: '收藏',           group: '个人', roles: ['USER', 'EDITOR', 'ADMIN'] },
  'asset.comment':   { label: '发表评论',       group: '个人', roles: ['USER', 'EDITOR', 'ADMIN'] },
  'license.apply':   { label: '申请商用授权',   group: '个人', roles: ['USER', 'EDITOR', 'ADMIN'] }
};

/* 内容与管理工作台的能力，逐项补 */
const MORE = {
  'asset.upload':    { label: '上传素材',       group: '内容', roles: ['EDITOR', 'ADMIN'] },
  'asset.edit':      { label: '编辑素材信息',   group: '内容', roles: ['EDITOR', 'ADMIN'] },
  'asset.delete':    { label: '删除素材',       group: '内容', roles: ['ADMIN'] },
  'asset.review':    { label: '审核通过 / 驳回', group: '内容', roles: ['ADMIN'] },
  'asset.publish':   { label: '上线 / 下架',    group: '内容', roles: ['ADMIN'] },
  'tag.manage':      { label: '管理标签',       group: '内容', roles: ['EDITOR', 'ADMIN'] },
  'series.manage':   { label: '管理系列',       group: '内容', roles: ['EDITOR', 'ADMIN'] },
  /* 把素材加入/移出合集：只有超管能动。合集是前台对外呈现的分组，
     编辑随手改会让「合集里到底有什么」变得不可控。 */
  'collection.assign': { label: '把素材加入合集', group: '内容', roles: ['ADMIN'] },
  'oss.upload':      { label: '直传 OSS',       group: '内容', roles: ['EDITOR', 'ADMIN'] },

  'license.review':  { label: '批复授权申请',   group: '运营', roles: ['ADMIN'] },
  'stats.view':      { label: '查看下载与收藏统计', group: '运营', roles: ['EDITOR', 'ADMIN'] },

  'user.list':       { label: '查看用户列表',   group: '管理', roles: ['ADMIN'] },
  'user.role':       { label: '修改用户角色',   group: '管理', roles: ['ADMIN'] },
  'user.disable':    { label: '禁用 / 启用账号', group: '管理', roles: ['ADMIN'] },
  'user.invite':     { label: '邀请编辑',       group: '管理', roles: ['ADMIN'] },
  'admin.enter':     { label: '进入管理后台',   group: '管理', roles: ['EDITOR', 'ADMIN'] },
  'config.edit':     { label: '修改站点配置',   group: '管理', roles: ['ADMIN'] }
};

Object.keys(MORE).forEach(function (k) { CAPS[k] = MORE[k]; });

/* 角色 → 能力点 */
const PERMS = {};
Object.keys(ROLES).forEach(function (r) {
  PERMS[r] = Object.keys(CAPS).filter(function (c) {
    return CAPS[c].roles.indexOf(r) >= 0;
  });
});

function norm(role) {
  const r = String(role || '').toUpperCase();
  return ROLES[r] ? r : 'GUEST';
}

function can(role, perm) {
  const r = norm(role);
  if (r === 'ADMIN') return true;              /* 超管永远全权 */
  return PERMS[r].indexOf(perm) >= 0;
}

function permsOf(role) {
  const r = norm(role);
  return r === 'ADMIN' ? Object.keys(CAPS) : PERMS[r].slice();
}

/* 谁能进后台：有 admin.enter 就够 */
function canEnterAdmin(role) {
  return can(role, 'admin.enter');
}

module.exports = { ROLES, CAPS, PERMS, can, permsOf, norm, canEnterAdmin };
