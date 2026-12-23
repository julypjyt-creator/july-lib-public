#!/usr/bin/env bash
# ============================================================
# July LIB 登录服务安装（在服务器上以 root 执行）
#
#   1. 上传 july-lib-api.tar.gz
#   2. sudo bash install-api.sh /path/to/july-lib-api.tar.gz
#
# 做的事：
#   · 没有 Node 就装一个（走 npmmirror，国内快）
#   · 代码放 /var/www/july-lib-api（可用 APP_DIR 覆盖），数据放 data/
#   · 生成 $APP_DIR/.env（已存在则不覆盖）
#   · 装 systemd 服务并启动，只监听 127.0.0.1:8790
#   · 自检 /api/health
#
# 重复执行是安全的：不会覆盖 .env，不会清空用户数据。
# ============================================================
set -euo pipefail

TARBALL="${1:-}"
APP_DIR="${APP_DIR:-/var/www/july-lib-api}"
SVC=july-lib-api
NODE_VER=20.18.1

c_ok()   { printf '\033[32m✓\033[0m %s\n' "$*"; }
c_warn() { printf '\033[33m!\033[0m %s\n' "$*"; }
c_err()  { printf '\033[31m✗\033[0m %s\n' "$*"; }

[ "$(id -u)" -eq 0 ] || { c_err "请用 root 或 sudo 执行"; exit 1; }

echo "=== July LIB 登录服务安装 ==="
echo

# ---------- 1. Node ----------
if command -v node >/dev/null 2>&1; then
  NODE_BIN=$(command -v node)
  NODE_MAJOR=$(node -v | sed 's/v\([0-9]*\).*/\1/')
  c_ok "已有 Node $(node -v) → $NODE_BIN"
  if [ "$NODE_MAJOR" -lt 16 ]; then
    c_err "Node 版本太低（需要 16+），请先升级"
    exit 1
  fi
else
  c_warn "没装 Node，开始安装 v$NODE_VER（约 25MB）"
  case "$(uname -m)" in
    x86_64|amd64) ARCH=linux-x64 ;;
    aarch64|arm64) ARCH=linux-arm64 ;;
    *) c_err "不支持的架构 $(uname -m)"; exit 1 ;;
  esac
  PKG=node-v${NODE_VER}-${ARCH}
  URL="https://npmmirror.com/mirrors/node/v${NODE_VER}/${PKG}.tar.xz"
  tmpx=$(mktemp -d)
  if ! curl -fsSL --connect-timeout 15 -o "$tmpx/node.tar.xz" "$URL"; then
    c_err "下载失败：$URL"
    c_warn "可以手动上传 node 压缩包到服务器，再执行："
    echo "  tar -xJf node.tar.xz -C /usr/local --strip-components=1"
    exit 1
  fi
  tar -xJf "$tmpx/node.tar.xz" -C /usr/local --strip-components=1
  rm -rf "$tmpx"
  NODE_BIN=/usr/local/bin/node
  c_ok "Node 安装完成 $(node -v) → $NODE_BIN"
fi

# ---------- 2. 解压代码 ----------
# node 如果装在 nvm 目录或用户主目录下，服务用户（www-data）读不到：
# 那些目录权限是 700，systemd 还有 ProtectHome。复制到系统路径再指过去。
case "$NODE_BIN" in
  /root*|/home*|/Users*)
    c_warn "Node 在 $NODE_BIN，服务用户读不到，复制到 /usr/local/bin"
    cp "$NODE_BIN" /usr/local/bin/node
    chmod 755 /usr/local/bin/node
    NODE_BIN=/usr/local/bin/node
    c_ok "已复制：$(/usr/local/bin/node -v)"
    ;;
esac

mkdir -p "$APP_DIR/data"
if [ -n "$TARBALL" ]; then
  [ -f "$TARBALL" ] || { c_err "找不到 $TARBALL"; exit 1; }
  tar -xzf "$TARBALL" -C /tmp
  # 包里可能是 server/ 目录，也可能是散文件
  if [ -d /tmp/server ]; then
    cp -f /tmp/server/*.js /tmp/server/.env.example "$APP_DIR/" 2>/dev/null || true
    cp -f /tmp/server/july-lib-api.service "$APP_DIR/" 2>/dev/null || true
    rm -rf /tmp/server
  else
    cp -f /tmp/*.js "$APP_DIR/" 2>/dev/null || true
  fi
  c_ok "代码已解压到 $APP_DIR"
else
  c_warn "没传 tar 包，假定 $APP_DIR 里已经有 server.js"
  [ -f "$APP_DIR/server.js" ] || { c_err "$APP_DIR/server.js 不存在"; exit 1; }
fi

# ---------- 3. .env ----------
if [ -f "$APP_DIR/.env" ]; then
  c_ok ".env 已存在，保留不动"
else
  if [ -f "$APP_DIR/.env.example" ]; then
    cp "$APP_DIR/.env.example" "$APP_DIR/.env"
    # 生产环境强制关闭「接口返回开发验证码」
    sed -i 's/^ALLOW_DEV_CODE=.*/ALLOW_DEV_CODE=0/' "$APP_DIR/.env"
    c_ok "已生成 $APP_DIR/.env（默认 console 模式、开发验证码已关闭）"
  else
    c_err "缺少 .env.example"; exit 1
  fi
fi

# ---------- 4. 运行用户 ----------
if id www-data >/dev/null 2>&1; then WEB_USER=www-data
elif id nginx >/dev/null 2>&1; then WEB_USER=nginx
else WEB_USER=nobody; fi
WEB_GROUP=$(id -gn "$WEB_USER")
chown -R "$WEB_USER:$WEB_GROUP" "$APP_DIR/data"
chmod 750 "$APP_DIR/data"
chmod 640 "$APP_DIR/.env"
chown "root:$WEB_GROUP" "$APP_DIR/.env"
c_ok "数据目录归 $WEB_USER，.env 仅 root 与 $WEB_GROUP 可读"

# ---------- 5. systemd ----------
UNIT_SRC="$APP_DIR/july-lib-api.service"
if [ -f "$UNIT_SRC" ]; then
  sed -e "s|__NODE__|$NODE_BIN|" \
      -e "s|__USER__|$WEB_USER|" \
      -e "s|__GROUP__|$WEB_GROUP|" \
      -e "s|__APP_DIR__|$APP_DIR|g" \
      "$UNIT_SRC" > "/etc/systemd/system/$SVC.service"
else
  cat > "/etc/systemd/system/$SVC.service" <<EOF
[Unit]
Description=July LIB auth service
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
ExecStart=$NODE_BIN $APP_DIR/server.js
Restart=always
RestartSec=3
User=$WEB_USER
Group=$WEB_GROUP
Environment=NODE_ENV=production
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$APP_DIR/data

[Install]
WantedBy=multi-user.target
EOF
fi
systemctl daemon-reload
systemctl enable "$SVC" >/dev/null 2>&1
systemctl restart "$SVC"
sleep 1.5
c_ok "服务已启动：systemctl status $SVC"

# ---------- 6. 自检 ----------
echo
PORT=$(grep -E '^PORT=' "$APP_DIR/.env" | cut -d= -f2 | tr -d ' ' || echo 8790)
PORT=${PORT:-8790}
if curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/health" >/tmp/jl-health.json 2>/dev/null; then
  c_ok "服务响应正常"
  cat /tmp/jl-health.json; echo
else
  c_err "服务没响应，看日志："
  echo "  journalctl -u $SVC -n 40 --no-pager"
  exit 1
fi

# ---------- 7. 提示 ----------
MAILP=$(grep -E '^MAIL_PROVIDER=' "$APP_DIR/.env" | cut -d= -f2 | tr -d ' ')
cat <<EOF

=== 装好了，还差两步 ===

1) 配发信（现在还是 console 模式，不会真的发邮件）
   编辑 $APP_DIR/.env，把 MAIL_PROVIDER 从 console 改成 smtp，
   再填 SMTP_HOST / SMTP_USER / SMTP_PASS / MAIL_FROM，然后：
     systemctl restart $SVC

2) nginx 反代 /api/ 到 127.0.0.1:$PORT
   用 deploy/nginx.conf.example，或者手动加：
     location ^~ /api/ { proxy_pass http://127.0.0.1:$PORT; }
     nginx -t && systemctl reload nginx

自测方法（还没配发信时）：
   sed -i 's/^ALLOW_DEV_CODE=0/ALLOW_DEV_CODE=1/' $APP_DIR/.env
   systemctl restart $SVC
   打开登录页，输入邮箱，页面上会直接显示验证码。

当前发信模式：$MAILP
日志：journalctl -u $SVC -f
EOF
