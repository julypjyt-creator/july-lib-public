# 部署指南

本项目面向自建部署：一台 Linux 服务器（nginx + Node.js）加一个对象存储桶。所有配置均以环境变量或占位符给出，替换为你的值即可。

## 1. 前置条件

- Node.js 20+
- nginx
- 一个阿里云 OSS 私有桶（也可按 `storage.js` 自行适配其他对象存储）
- 一个可发信的邮箱或邮件服务（本地调试可用 `MAIL_PROVIDER=console`）

## 2. 申请 OSS 配置

1. 创建 Bucket，权限设为**私有**。
2. 创建一个 RAM 用户，授予该 Bucket 的读写权限（不要用主账号 AK）。
3. 确认两个前缀：`public/web/`（公开读）与 `private/original/`（私有）。若 Bucket 私有，`public/web/` 可通过 Bucket 策略放开匿名读，或经 CDN 回源。
4. 如需 CDN，将 `OSS_CDN_HOST` 设为你的 CDN 域名。

## 3. 环境变量

复制模板并填写：

```bash
cp server/.env.example server/.env
```

| 变量 | 必填 | 说明 |
|---|---|---|
| `PORT` | 否 | 监听端口，默认 `8790`，建议保持仅本机监听 |
| `DATA_DIR` | 否 | 数据目录，默认 `server/data`，存 `db.json` |
| `SITE_DIR` | 否 | 静态站点根目录，供动态注入页面使用 |
| `SITE_URL` | 是 | 站点对外地址（如 `https://your-domain`），用于分享落地页与邮件里的后台链接 |
| `SITE_NAME` | 否 | 站点名称 |
| `ADMIN_EMAILS` | 是 | 超管邮箱，逗号分隔 |
| `COOKIE_SECURE` | 生产必填 | `1` 表示仅在 HTTPS 下发送 Cookie |
| `ALLOW_DEV_CODE` | 否 | `1` 时允许开发模式固定验证码，**生产必须关闭** |
| `MAIL_PROVIDER` | 否 | `console` / `smtp` / `resend` |
| `MAIL_FROM` / `MAIL_FROM_NAME` | 否 | 发件地址与显示名 |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS` | 视情况 | SMTP 发信配置 |
| `RESEND_KEY` | 视情况 | Resend API Key |
| `DOWNLOAD_DAILY_LIMIT` | 否 | 单用户每日下载上限 |
| `DOWNLOAD_DAILY_IP_LIMIT` | 否 | 单 IP 每日下载上限 |
| `DOWNLOAD_LINK_TTL` | 否 | 下载签名有效期（秒） |
| `RISK_ENABLED` | 否 | `0` 关闭风控告警（默认开启） |
| `RISK_*` | 否 | 风控各项阈值，默认值见 `server/risk.js` |
| `RISK_ALERT_TO` | 否 | 严重告警收件人，默认同超管 |
| `OSS_BUCKET` / `OSS_REGION` / `OSS_ENDPOINT` | 是 | 对象存储桶、地域、Endpoint |
| `OSS_ACCESS_KEY_ID` / `OSS_ACCESS_KEY_SECRET` | 是 | RAM 用户密钥 |
| `OSS_PUBLIC_PREFIX` / `OSS_PRIVATE_PREFIX` | 否 | 默认 `public/web/`、`private/original/` |
| `OSS_CDN_HOST` | 否 | CDN 域名 |
| `IMG_PROXY_HOST` | 否 | 图片同源代理允许的域名，默认取 OSS 桶域名（或 CDN 域名） |

> 安全提示：`.env` 已在 `.gitignore` 中，切勿提交。不要使用主账号 AccessKey。

## 4. 启动后端

建议用 systemd 托管，服务仅监听本机：

```ini
[Unit]
Description=July LIB API
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/var/www/july-lib-api
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3
User=www-data
Group=www-data
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/www/july-lib-api/data

[Install]
WantedBy=multi-user.target
```

`WorkingDirectory` 与 `ReadWritePaths` 改为你的实际目录。把 `.env` 放在该目录下（服务启动时读取同目录的 `.env`，已设置的环境变量优先）。

## 5. 部署前端

构建产物是一组静态 HTML/CSS/JS 与图片，放到 `SITE_DIR`：

- 构建静态站：`python3 scripts/build-dist.py`，产物在 `dist/`（可用 `SITE_URL` 指定站点地址）。
- 也可以直接手写静态页放到 `SITE_DIR`。上线时用 nginx 指向 `SITE_DIR`，把 `/api/` 反代到 `127.0.0.1:8790`。

nginx 关键片段（按需补全证书与 `server_name`）：

```nginx
server {
    listen 443 ssl http2;
    server_name <your-domain>;

    root <SITE_DIR>;
    index index.html;

    location /api/ {
        proxy_pass http://127.0.0.1:8790;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location / {
        try_files $uri $uri.html $uri/ =404;
    }
}
```

完整模板见 `deploy/nginx.conf.example`。

## 6. 部署脚本

`deploy/deploy.sh.example` 提供了带备份的最小发布脚本。使用前必须设置：

```bash
export DEPLOY_HOST=<你的服务器>
export DEPLOY_USER=<部署用户，建议非 root>
export APP_DIR=<站点目录>
```

脚本不会提供默认主机，未设置 `DEPLOY_HOST` 会立即退出。

## 7. 备份

`DATA_DIR` 下只有 `db.json` 一个关键文件。建议：

- 定时把整文件复制到对象存储或其他主机；
- 覆盖前先留一份带时间戳的副本；
- 定期验证备份可读。

## 8. 上线前检查

- [ ] `ADMIN_EMAILS` 已设为你的邮箱
- [ ] `ALLOW_DEV_CODE` 未开启
- [ ] `COOKIE_SECURE=1` 且站点已启用 HTTPS
- [ ] `.env` 未进入版本控制
- [ ] OSS 桶私有，RAM 用户权限最小化
- [ ] `bash scripts/secret-scan.sh` 通过
