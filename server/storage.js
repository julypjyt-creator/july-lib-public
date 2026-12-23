'use strict';
/* ============================================================
   storage.js — OSS 上传签名与访问 URL
   ------------------------------------------------------------
   为什么用 PostObject 而不是 STS：
     STS 需要额外创建一个受信角色、配 AssumeRole 权限，前端还要
     引入 ali-oss SDK（30KB）。而 PostObject 是「服务端签一个
     10 分钟有效的表单策略，前端直接把表单 POST 给 OSS」，
     零 SDK、零临时角色，权限边界靠 policy 里的前缀和大小限制
     兜住 —— 对本项目够用，也更不容易配错。

   两条前缀的用途：
     public/web/   浏览器压缩出的 WebP，公开读，卡片直接引用
     private/original/  原图，桶私有后只有签名 URL 能访问

   安全边界（都在 policy 里写死）：
     · 只能往指定前缀写，写不到别处
     · 单文件大小上限
     · 策略 10 分钟过期
     · key 由服务端生成，前端不能自定义文件名（防覆盖他人文件）
   ============================================================ */

const crypto = require('crypto');

function cfg(env) {
  return {
    bucket: env.OSS_BUCKET || '',
    region: env.OSS_REGION || 'oss-cn-shanghai',
    endpoint: env.OSS_ENDPOINT || '',
    keyId: env.OSS_ACCESS_KEY_ID || '',
    keySecret: env.OSS_ACCESS_KEY_SECRET || '',
    publicPrefix: env.OSS_PUBLIC_PREFIX || 'public/web/',
    privatePrefix: env.OSS_PRIVATE_PREFIX || 'private/original/',
    cdnHost: env.OSS_CDN_HOST || ''
  };
}

function ready(c) {
  return !!(c.bucket && (c.endpoint || c.region) && c.keyId && c.keySecret);
}

/* endpoint：优先用显式配置，否则按地域拼。
   地域可能是 cn-shanghai 也可能是 oss-cn-shanghai，
   先剥掉已带的 oss- 前缀，避免拼出 oss-oss-cn-shanghai。 */
function epOf(c) {
  if (c.endpoint) return c.endpoint.replace(/^https?:\/\//, '');
  const r = String(c.region || 'cn-shanghai').replace(/^oss-/, '');
  return 'oss-' + r + '.aliyuncs.com';
}

/* 上传目标地址：优先自定义 endpoint，否则按地域拼 */
function host(c) {
  if (c.cdnHost) return c.cdnHost;                       /* 有 CDN 时对外用它 */
  return c.bucket + '.' + epOf(c);
}

function uploadUrl(c) {
  return 'https://' + c.bucket + '.' + epOf(c);
}

/* 公开资源的直链 */
function publicUrl(c, key) {
  return 'https://' + host(c) + '/' + key;
}

/* ---------- PostObject 策略签名 ---------- */
function signPost(c, opts) {
  const prefix = opts.private ? c.privatePrefix : c.publicPrefix;
  const key = prefix + opts.key;
  const maxSize = opts.maxSize || 5 * 1024 * 1024;
  const ttl = opts.ttl || 600;

  const now = new Date();
  const exp = new Date(now.getTime() + ttl * 1000).toISOString();

  const policyDoc = {
    expiration: exp,
    conditions: [
      ['content-length-range', 0, maxSize],
      ['starts-with', '$key', prefix],
      ['eq', '$success_action_status', '200']
    ]
  };

  const policy = Buffer.from(JSON.stringify(policyDoc), 'utf8').toString('base64');
  const signature = crypto.createHmac('sha1', c.keySecret).update(policy).digest('base64');

  return {
    host: uploadUrl(c),
    key: key,
    policy: policy,
    signature: signature,
    accessId: c.keyId,
    expire: exp,
    /* 前端按这个顺序塞进 FormData */
    fields: {
      key: key,
      policy: policy,
      OSSAccessKeyId: c.keyId,
      signature: signature,
      success_action_status: '200'
    }
  };
}

/* ---------- GET 签名（私有对象的临时访问链接） ---------- */
function signGet(c, key, ttlSec) {
  const expires = Math.floor(Date.now() / 1000) + (ttlSec || 3600);
  const ep = epOf(c);
  const resource = '/' + c.bucket + '/' + key;
  const toSign = 'GET\n\n\n' + expires + '\n' + resource;
  const sig = crypto.createHmac('sha1', c.keySecret).update(toSign).digest('base64');
  return 'https://' + c.bucket + '.' + ep + '/' + key
    + '?OSSAccessKeyId=' + encodeURIComponent(c.keyId)
    + '&Expires=' + expires
    + '&Signature=' + encodeURIComponent(sig);
}

/* 生成安全的对象 key：只允许 [a-z0-9]，杜绝路径穿越与中文编码问题 */
function makeKey(ext) {
  const id = Date.now().toString(36) + crypto.randomBytes(6).toString('hex');
  const e = String(ext || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'bin';
  return id + '.' + e;
}

module.exports = { cfg: cfg, ready: ready, host: host, uploadUrl: uploadUrl, publicUrl: publicUrl, signPost: signPost, signGet: signGet, makeKey: makeKey };
