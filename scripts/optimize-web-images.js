#!/usr/bin/env node
/* ============================================================
   optimize-web-images.js — 把已上传的 Web 预览图重压成真正的 WebP
   ------------------------------------------------------------
   背景：早期上传时浏览器把 canvas.toBlob('image/webp') 静默回退成了 PNG，
   结果 843 张卡片图每张 2.1–2.6 MB，但文件名都叫 .webp。
   OSS 的图片处理在这个桶上不生效（实测 resize/format 全部返回原图），
   所以只能自己转一遍。

   做的事：
     1. 从 db.json 读出所有 keys.web
     2. 用内网地址下载到 SRC_DIR（可用 JL_WEB_SRC 指定，默认系统临时目录）
     3. ImageMagick 转成 WebP（1600px 上限 / q82），输出到 OUT_DIR（JL_WEB_OUT）
     4. PUT 覆盖回原来的 key，Content-Type 改成 image/webp

   跑完确认没问题再删 SRC_DIR，那是唯一能回滚的东西。

   用法：
     node optimize-web-images.js            # 全量
     node optimize-web-images.js --limit 5  # 先拿 5 张试水
     node optimize-web-images.js --dry      # 只下载和转换，不上传
   ============================================================ */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileP = promisify(execFile);

/* ---------- 参数 ---------- */
const args = process.argv.slice(2);
const LIMIT = (() => {
  const i = args.indexOf('--limit');
  return i >= 0 ? Number(args[i + 1]) || 0 : 0;
})();
const DRY = args.indexOf('--dry') >= 0;
/* --only <file>：只处理文件里列出的 key（每行第一个字段，
   用于失败重试 —— 失败清单本身就是 key\t原因 的格式） */
const ONLY_FILE = (() => {
  const i = args.indexOf('--only');
  return i >= 0 ? args[i + 1] : '';
})();

const OS = require('os');
const SRC_DIR = process.env.JL_WEB_SRC || (OS.tmpdir() + '/jl-web-src');
const OUT_DIR = process.env.JL_WEB_OUT || (OS.tmpdir() + '/jl-web-out');
const FAIL_LOG = process.env.JL_WEB_FAILED || (OS.tmpdir() + '/jl-web-failed.txt');
const CONCURRENCY = 4;        /* 1.6G 内存的机器，4 路并行是安全值 */
const MAX_EDGE = 1600;
const QUALITY = 82;

/* ---------- 读配置 ---------- */
function readEnv(file) {
  const out = {};
  fs.readFileSync(file, 'utf8').split('\n').forEach(function (line) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) return;
    out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  });
  return out;
}

const ENV_FILE = process.env.ENV_FILE || (__dirname + '/../server/.env');
const E = Object.assign({}, readEnv(ENV_FILE), process.env);
const AK = E.OSS_ACCESS_KEY_ID;
const SK = E.OSS_ACCESS_KEY_SECRET;
const BUCKET = E.OSS_BUCKET || '';
const REGION = (E.OSS_REGION || 'cn-shanghai').replace(/^oss-/, '');

if (!AK || !SK || !BUCKET) {
  console.error('✗ 缺少 OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET / OSS_BUCKET（读 server/.env 或环境变量）');
  process.exit(1);
}

/* 内网域名：同区域 ECS 访问不计流量费，且比公网快 */
const INTERNAL = 'https://' + BUCKET + '.oss-' + REGION + '-internal.aliyuncs.com';
const PUBLIC_HOST = BUCKET + '.oss-' + REGION + '.aliyuncs.com';

/* ---------- OSS V1 签名（只用于 PUT Object） ---------- */
function signPut(key, contentType) {
  const date = new Date().toUTCString();
  /* StringToSign = VERB \n Content-MD5 \n Content-Type \n Date \n CanonicalizedOSSHeaders + Resource */
  const sts = 'PUT\n\n' + contentType + '\n' + date + '\n/' + BUCKET + '/' + key;
  const sig = crypto.createHmac('sha1', SK).update(sts, 'utf8').digest('base64');
  return { date: date, auth: 'OSS ' + AK + ':' + sig };
}

/* ---------- 下载 ---------- */
async function download(key, dest) {
  /* 桶是公共读，GET 不需要签名；走内网域名 */
  const url = INTERNAL + '/' + key;
  const r = await fetch(url);
  if (!r.ok) throw new Error('下载失败 HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return buf.length;
}

/* ---------- 转换 ---------- */
async function toWebp(src, dest) {
  await execFileP('convert', [
    src,
    '-strip',                              /* 去掉 EXIF 等元数据，再省一点 */
    '-resize', MAX_EDGE + 'x' + MAX_EDGE + '>',   /* 只缩不放 */
    '-quality', String(QUALITY),
    '-define', 'webp:method=6',            /* 压缩强度，6 是默认最优 */
    dest
  ], { timeout: 120000 });
  return fs.statSync(dest).size;
}

/* ---------- 上传覆盖 ---------- */
async function upload(key, file) {
  const buf = fs.readFileSync(file);
  const contentType = 'image/webp';
  const { date, auth } = signPut(key, contentType);
  const r = await fetch('https://' + PUBLIC_HOST + '/' + key, {
    method: 'PUT',
    headers: {
      'Date': date,
      'Authorization': auth,
      'Content-Type': contentType,
      'Content-Length': String(buf.length)
    },
    body: buf
  });
  if (!r.ok) {
    const t = await r.text();
    throw new Error('上传失败 HTTP ' + r.status + ' ' + t.slice(0, 120));
  }
}

/* ---------- 并发池 ---------- */
async function pool(items, worker, limit) {
  let cursor = 0;
  const runners = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) {
    runners.push((async function () {
      while (cursor < items.length) {
        const idx = cursor++;
        await worker(items[idx], idx);
      }
    })());
  }
  await Promise.all(runners);
}

/* ---------- 主流程 ---------- */
(async function main() {
  const db = JSON.parse(fs.readFileSync(process.env.DB_FILE || (__dirname + '/../server/data/db.json'), 'utf8'));
  const assets = db.assets || {};

  let keys = Object.keys(assets)
    .map(function (id) { return assets[id] && assets[id].keys && assets[id].keys.web; })
    .filter(Boolean);

  /* 去重：同一个 key 理论上不会重复，保险起见 */
  keys = Array.from(new Set(keys));

  if (ONLY_FILE) {
    const only = fs.readFileSync(ONLY_FILE, 'utf8')
      .split('\n')
      .map(function (l) { return l.split('\t')[0].trim(); })
      .filter(Boolean);
    keys = keys.filter(function (k) { return only.indexOf(k) >= 0; });
    console.log('仅处理清单里的 ' + keys.length + ' 张');
  }

  if (LIMIT) keys = keys.slice(0, LIMIT);

  console.log('待处理 ' + keys.length + ' 张' + (DRY ? '（dry 模式，不上传）' : ''));

  fs.mkdirSync(SRC_DIR, { recursive: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(FAIL_LOG, '');

  let done = 0, failed = 0;
  let beforeBytes = 0, afterBytes = 0;
  const t0 = Date.now();

  await pool(keys, async function (key, idx) {
    const base = path.basename(key);
    const src = path.join(SRC_DIR, base);
    const out = path.join(OUT_DIR, base);
    const n = idx + 1;

    try {
      const inSize = await download(key, src);
      const outSize = await toWebp(src, out);
      if (!DRY) await upload(key, out);

      beforeBytes += inSize;
      afterBytes += outSize;
      done++;

      if (n % 20 === 0 || n === keys.length) {
        const pct = Math.round(beforeBytes ? (1 - afterBytes / beforeBytes) * 100 : 0);
        console.log('  [' + n + '/' + keys.length + '] 已压 ' + (beforeBytes / 1048576).toFixed(0)
          + ' MB → ' + (afterBytes / 1048576).toFixed(0) + ' MB（省 ' + pct + '%）');
      }
    } catch (e) {
      failed++;
      fs.appendFileSync(FAIL_LOG, key + '\t' + (e.message || e) + '\n');
      console.log('  ! ' + base + ' 失败: ' + (e.message || e));
    }
  }, CONCURRENCY);

  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  console.log('\n=== 完成 ===');
  console.log('成功 ' + done + ' 张，失败 ' + failed + ' 张，耗时 ' + secs + ' 秒');
  if (beforeBytes) {
    console.log('体积 ' + (beforeBytes / 1048576).toFixed(1) + ' MB → '
      + (afterBytes / 1048576).toFixed(1) + ' MB，压缩到原来的 '
      + Math.round(afterBytes / beforeBytes * 100) + '%');
  }
  if (failed) console.log('失败清单：' + FAIL_LOG);
  console.log('原件备份在 ' + SRC_DIR + '（确认无误后再删）');
})();
