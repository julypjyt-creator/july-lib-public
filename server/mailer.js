'use strict';
/* ============================================================
   mailer.js — 发验证码邮件（零第三方依赖）
   ------------------------------------------------------------
   三种通道，靠环境变量 MAIL_PROVIDER 切换：

     smtp     自己实现的 SMTP 客户端
              支持 465 直连 TLS、587 STARTTLS、25 明文
              能对接：QQ 邮箱、163、腾讯企业邮、阿里云邮箱、
                      飞书邮箱、Gmail、以及绝大多数自建邮局
     resend   Resend 的 HTTP API（一条 POST，最省事）
     console  不发信，只把验证码写进日志——用于先把登录链路跑通

   为什么手写 SMTP：为一个验证码功能装 nodemailer 会带进 8 个
   间接依赖，而服务器上的 Node 是靠 tar 包解压装的，没有 npm 生态
   维护。SMTP 是 1982 年的文本协议，够简单，自己实现反而可控。
   ============================================================ */

const net = require('net');
const tls = require('tls');
const fs = require('fs');
const crypto = require('crypto');

/* ---------- 读 / 写一行应答 ---------- */
function makeIO(socket) {
  let buf = '';
  let waiter = null;

  function onData(d) {
    buf += d.toString('utf8');
    pump();
  }
  function pump() {
    if (!waiter) return;
    const r = extract();
    if (!r) return;
    const w = waiter; waiter = null;
    w.resolve(r);
  }
  /* 多行应答：以 "250-" 续行、"250 " 或 "250" 收尾 */
  function extract() {
    let pos = 0;
    for (;;) {
      const nl = buf.indexOf('\r\n', pos);
      if (nl < 0) return null;
      const line = buf.slice(pos, nl);
      if (!/^\d{3}([ -].*)?$/.test(line)) {
        buf = '';
        return { code: -1, text: '协议异常: ' + line.slice(0, 80) };
      }
      if (line.length === 3 || line.charAt(3) === ' ') {
        const text = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        return { code: Number(line.slice(0, 3)), text: text };
      }
      pos = nl + 2;
    }
  }

  const io = {
    lastText: '',
    attach(s) {
      if (socket) { socket.removeListener('data', onData); }
      socket = s;
      buf = '';
      s.on('data', onData);
    },
    expect(codes) {
      const want = Array.isArray(codes) ? codes : [codes];
      return new Promise(function (resolve, reject) {
        const timer = setTimeout(function () {
          waiter = null;
          reject(new Error('SMTP 应答超时（期望 ' + want.join('/') + '）'));
        }, 20000);
        waiter = {
          resolve(r) {
            clearTimeout(timer);
            io.lastText = r.text;
            if (want.indexOf(r.code) >= 0) resolve(r);
            else reject(new Error('SMTP ' + r.code + ': ' + r.text.split('\n').pop()));
          }
        };
        pump();
      });
    },
    write(s) { socket.write(s); },
    cmd(line, codes) {
      io.write(line + '\r\n');
      return io.expect(codes);
    },
    raw(s, codes) {
      io.write(s);
      return io.expect(codes);
    },
    socket() { return socket; }
  };
  socket.on('data', onData);
  return io;
}

/* ---------- 组装 MIME 邮件 ---------- */
function b64wrap(s) {
  return s.replace(/(.{76})/g, '$1\r\n');
}
function rfc2047(s) {
  return '=?UTF-8?B?' + Buffer.from(String(s), 'utf8').toString('base64') + '?=';
}

function buildMessage(o) {
  const boundary = '--jl_' + crypto.randomBytes(8).toString('hex');
  const html = b64wrap(Buffer.from(o.html, 'utf8').toString('base64'));
  const text = b64wrap(Buffer.from(o.text || '', 'utf8').toString('base64'));
  const head = [
    'From: ' + rfc2047(o.fromName) + ' <' + o.from + '>',
    'To: <' + o.to + '>',
    'Subject: ' + rfc2047(o.subject),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + crypto.randomBytes(12).toString('hex') + '@' + (o.from.split('@')[1] || 'localhost') + '>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="' + boundary + '"',
    '',
    '--' + boundary,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    text,
    '',
    '--' + boundary,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    html,
    '',
    '--' + boundary + '--',
    ''
  ].join('\r\n');
  /* DATA 阶段：行首的 . 要转义成 .. */
  return head.replace(/^\./gm, '..');
}

/* ---------- 通道一：SMTP ---------- */
async function viaSmtp(cfg, msg) {
  const host = cfg.host;
  const port = Number(cfg.port || 465);
  const secure = cfg.secure === undefined ? port === 465 : !!cfg.secure;

  let socket = secure
    ? tls.connect({ host: host, port: port, servername: host, rejectUnauthorized: true })
    : net.connect({ host: host, port: port });

  socket.setTimeout(20000, function () { socket.destroy(new Error('连接超时')); });
  socket.once('error', function () {}); // 由下面的 expect 兜住

  const io = makeIO(socket);

  try {
    await io.expect(220);

    /* EHLO 拿到能力表 */
    let caps = '';
    try {
      const r = await io.cmd('EHLO ' + (cfg.ehloName || 'localhost'), 250);
      caps = r.text;
    } catch (e) {
      await io.cmd('HELO ' + (cfg.ehloName || 'localhost'), 250);
    }

    /* 非 465 时尝试升级到 TLS */
    if (!secure && /STARTTLS/i.test(caps)) {
      await io.cmd('STARTTLS', 220);
      const sec = tls.connect({ socket: socket, servername: host, rejectUnauthorized: true });
      await new Promise(function (res, rej) {
        sec.once('secureConnect', res);
        sec.once('error', rej);
      });
      io.attach(sec);
      socket = sec;
      await io.cmd('EHLO ' + (cfg.ehloName || 'localhost'), 250);
    }

    if (cfg.user && cfg.pass) {
      await io.cmd('AUTH LOGIN', 334);
      await io.cmd(Buffer.from(cfg.user, 'utf8').toString('base64'), 334);
      await io.cmd(Buffer.from(cfg.pass, 'utf8').toString('base64'), 235);
    }

    await io.cmd('MAIL FROM:<' + cfg.from + '>', 250);
    await io.cmd('RCPT TO:<' + msg.to + '>', [250, 251]);
    await io.cmd('DATA', 354);

    const payload = buildMessage(msg) + '\r\n.';
    await io.raw(payload + '\r\n', 250);

    try { await io.cmd('QUIT', 221); } catch (e) {}
  } finally {
    try { socket.destroy(); } catch (e) {}
  }
}

/* ---------- 通道二：Resend HTTP ---------- */
function viaResend(cfg, msg) {
  return new Promise(function (resolve, reject) {
    const body = JSON.stringify({
      from: msg.fromName + ' <' + msg.from + '>',
      to: [msg.to],
      subject: msg.subject,
      html: msg.html,
      text: msg.text
    });
    const req = require('https').request({
      host: 'api.resend.com',
      path: '/emails',
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + cfg.key,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      },
      timeout: 20000
    }, function (res) {
      let d = '';
      res.on('data', function (c) { d += c; });
      res.on('end', function () {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(d);
        else reject(new Error('Resend ' + res.statusCode + ': ' + d.slice(0, 200)));
      });
    });
    req.on('timeout', function () { req.destroy(new Error('Resend 超时')); });
    req.on('error', reject);
    req.end(body);
  });
}

/* ---------- 通道三：console ---------- */
function viaConsole(cfg, msg, code) {
  const line = '[' + new Date().toISOString() + '] to=' + msg.to + ' code=' + code + '\n';
  try { fs.appendFileSync(cfg.logFile || '/var/log/july-lib-api.log', line); } catch (e) {}
  process.stdout.write(line);
  return Promise.resolve('console');
}

/* ---------- 统一入口 ---------- */
async function send(cfg, msg, code) {
  if (cfg.provider === 'console') return viaConsole(cfg, msg, code);
  if (cfg.provider === 'resend') return viaResend(cfg, msg);
  return viaSmtp(cfg, msg);
}

/* 邮件模板：和站点视觉一致，深色卡片 + 橙色验证码 */
function codeMail(code, email, siteName) {
  const subject = code + ' 是你的登录验证码 · ' + siteName;
  const text =
    siteName + ' 登录验证码\n\n' + code + '\n\n十分钟内有效。不是你本人操作请忽略这封邮件。\n';
  const html = [
    '<div style="margin:0;padding:32px 20px;background:#0A0A0C;font-family:-apple-system,BlinkMacSystemFont,\'Helvetica Neue\',Arial,\'PingFang SC\',sans-serif">',
    '<div style="max-width:440px;margin:0 auto;background:#111114;border:1px solid #26262E;border-radius:8px;padding:32px 30px">',
    '<div style="font-size:12px;letter-spacing:.22em;color:#FF5C28;margin-bottom:18px">VISUAL MATERIAL ARCHIVE</div>',
    '<div style="font-size:19px;color:#EDECEA;font-weight:500;margin-bottom:8px">登录验证码</div>',
    '<div style="font-size:13px;color:#8E8D8F;line-height:1.7;margin-bottom:24px">在登录页填入下面这六位数字，十分钟内有效。</div>',
    '<div style="background:#17171C;border:1px solid #33333D;border-radius:6px;padding:20px;text-align:center;',
    'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:34px;letter-spacing:.34em;',
    'color:#FF8A5F;font-weight:600;padding-left:calc(20px + .34em)">', code, '</div>',
    '<div style="font-size:12px;color:#5C5B5E;line-height:1.8;margin-top:22px">',
    '这封邮件发给了 ', email, '。如果你没有请求登录，直接忽略即可，验证码会自行失效。',
    '</div></div>',
    '<div style="max-width:440px;margin:14px auto 0;font-size:11px;color:#5C5B5E;text-align:center">© 2026 July · 保留所有权利</div>',
    '</div>'
  ].join('');
  return { subject: subject, html: html, text: text };
}

module.exports = { send: send, codeMail: codeMail };
