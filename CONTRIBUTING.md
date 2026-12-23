# 贡献指南

感谢愿意改进这个项目。为了少走弯路，请先看下面三条。

## 1. 先开 issue 对齐方向，再提 PR

较大的改动（新增功能、改数据结构、调整接口）请先开 issue 说明场景和思路，确认方向后再动手，避免写完不被合并。

## 2. 代码风格

- 前端与后端都是**原生 JavaScript**，不引入前端框架、打包器或后端依赖。
- 后端只用 Node 内置模块；保持零第三方依赖是硬约束。
- 缩进 2 个空格，保持现有文件的风格与注释习惯。
- 改动涉及数据字段时，同步更新 `docs/ARCHITECTURE.md`。

## 3. 不接受素材投稿

这里是作者的个人作品库。代码可以开放讨论，**但不接收任何美术素材、图片投稿或图包 PR**。涉及素材的 issue 会被关闭。

## 开发流程

```bash
cp server/.env.example server/.env
node server/server.js
```

- 本地调试用 `MAIL_PROVIDER=console`，验证码写入 `server/data/codes.log`。
- 提交前运行 `bash scripts/secret-scan.sh`，确保没有把密钥、真实邮箱、服务器地址带进仓库。
- 不要提交 `.env`、`data/`、`db.json` 或任何图片素材。

## 提交信息

用一句话说清改了什么，例如：

- `fix: 修复下载额度在跨天时未重置`
- `feat: 素材详情页支持按标签筛选`
- `docs: 补充 OSS 双前缀权限说明`
