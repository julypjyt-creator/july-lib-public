<div align="center">

# July LIB

**Personal art asset library — built as a real product, open-sourced end to end.**

插画 / 壁纸 / 服设 / OC 资产库 · 1200+ 件 · 五档授权 · 全栈开源

[🌐 在线站点](https://julycreator.com/?utm_source=github&utm_medium=readme&utm_campaign=site)
· [📖 素材授权说明](docs/LICENSE-TIERS.md)
· [🏗 架构文档](docs/ARCHITECTURE.md)
· [🚀 部署指南](docs/DEPLOY.md)
· [🐛 报 Bug](../../issues/new?template=bug_report.yml)

</div>

---

## 这是什么

不是 demo，是一个跑在生产环境里的个人素材站：

- 1200+ 件美术素材（插画、壁纸、服设、OC 设定）
- 邮箱验证码登录 + 会话 + 角色（超管 / 普通用户）
- 公开 WebP 缩略图 + 私有原图签名下载
- 每人每日下载额度、IP 维度限流、异常行为风控告警
- 管理后台上传素材、审核、查看统计
- 评论、留言、收藏、消息、标签筛选、取色检索

**代码全部开源（MIT）；素材不开源**，那是作者的个人作品，授权条款见 [docs/LICENSE-TIERS.md](docs/LICENSE-TIERS.md)，下载入口只在官网。

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | 原生 HTML / CSS / JavaScript，无框架、无构建工具链 |
| 后端 | Node.js 原生 `http` 模块，零第三方依赖 |
| 存储 | 单个 JSON 文件（`db.json`）+ 定时备份到对象存储 |
| 对象存储 | 阿里云 OSS 私有桶：公开 WebP 前缀 + 私有原图前缀，服务端签名访问 |
| 反向代理 | nginx + systemd |

## 三个值得一看的设计

1. **双前缀存储** —— `public/web/` 放压缩 WebP 供卡片直接引用；`private/original/` 放原图，只能通过有时效的签名 URL 访问。同一份素材两种访问级别，互不越界。
2. **五档授权体系** —— 商用、二创、AI 训练是三个独立开关，而不是一根"版权松紧轴"。前端按档位展示条款，下载链路按档位校验。
3. **单文件 JSON 数据库** —— 一千多条数据和几百个用户不需要 Postgres。写入串行化 + 定期备份，运维成本几乎为零。

## 快速开始（本地运行）

先跑后端 API（零依赖）与构建静态站：

前置：Node.js 20+（无需数据库、无需对象存储即可跑通登录与浏览）。

```bash
git clone https://github.com/julypjyt-creator/july-lib-public.git
cd july-lib
cp server/.env.example server/.env
# 至少把 MAIL_PROVIDER 设为 console，验证码会打到 server/data/codes.log
node server/server.js
# 打开 http://127.0.0.1:8790/api/health 确认服务已启动

# 另开终端构建前端静态站（产物在 dist/）
python3 scripts/build-dist.py
```

说明：

- 未配置 OSS 时，静态页面与登录可用；上传、下载签名会返回未配置提示，属预期行为。
- 需要接对象存储、域名与 HTTPS 时，见 [docs/DEPLOY.md](docs/DEPLOY.md)。
- 自建站点时设置 `SITE_URL=https://你的域名` 再构建，页面内指向官方站点的品牌链接会统一替换成你的域名。
- 环境变量全部在 `server/.env.example` 有注释，逐项按需填写。

## 目录结构

```
july-lib/
├── README.md
├── LICENSE                  # MIT（仅覆盖代码）
├── AI-TRAINING-POLICY.md    # 全库通用的使用政策（不构成许可条款）
├── CONTRIBUTING.md
├── SECURITY.md
├── CODE_OF_CONDUCT.md
├── ROADMAP.md
├── src/                     # 前端页面与静态资源
├── server/                  # Node 后端（server.js / store.js / risk.js / mailer.js / storage.js ...）
│   └── .env.example
├── deploy/                  # 部署脚本模板、nginx 与 systemd 配置模板
├── scripts/                 # 构建与辅助脚本（含 secret-scan.sh）
├── catalog/                 # 素材授权目录（元数据 + JSON Schema），不含原图
├── docs/                    # 架构、授权、部署文档
└── .github/                 # issue 模板、secret-scan CI
```

## 素材授权

站内素材**不适用 MIT**。五档体系：

| 档位 | 含义 | 协议参考 |
|---|---|---|
| A | 开放共享 | CC0 1.0 |
| B | 署名共享 | CC BY 4.0（另受 AI 训练政策约束） |
| C | 非商用共创 | CC BY-NC-SA 4.0（另受 AI 训练政策约束） |
| D | 个人欣赏 | 保留所有权利 |
| E | 商业授权 | 单独签约 |

完整条款见 [docs/LICENSE-TIERS.md](docs/LICENSE-TIERS.md)。需要商用或 AI 训练授权，请到[官网](https://julycreator.com/?utm_source=github&utm_medium=readme&utm_campaign=license)联系作者。

## 贡献

欢迎提 issue 和 PR，先看 [CONTRIBUTING.md](CONTRIBUTING.md)。**不接受素材投稿**。

## License

代码遵循 [MIT](LICENSE) · 素材与图片授权见 [docs/LICENSE-TIERS.md](docs/LICENSE-TIERS.md)
