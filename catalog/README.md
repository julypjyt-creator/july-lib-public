# catalog — 素材授权目录

本目录记录站内每件素材的授权元数据。**只放元数据，不放原图、不放下载直链、不放缩略图文件。**

## 文件

- `index.json`：全量条目
- `schema.json`：`index.json` 的 JSON Schema，CI 可据此校验

## 字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 站内素材 id |
| `slug` | string | 语义化短名 |
| `title` | string | 作品标题 |
| `module` | string | `outfit` / `oc` / `illust` / `wall` / `arch` / `other` |
| `license` | string | 档位 `A`–`E` |
| `spdx` | string | 对应协议标识，D 档为 `LicenseRef-ARR` |
| `sourceType` | string | `ORIGINAL` / `DERIVATIVE` / `COMMISSION` / `AI` |
| `sourceWork` | string \| null | 二创原作名；原创为 `null` |
| `aiAssisted` | boolean | 是否使用 AI 辅助工具 |
| `attributionRequired` | boolean | 是否需要署名 |
| `attributionText` | string | 建议署名文本 |
| `tags` | string[] | 标签 |
| `width` / `height` | number \| null | 原图尺寸 |
| `thumbUrl` | string | 缩略图地址，指向站点公开资源（可选） |
| `downloadUrl` | string | 站点素材页地址，不是原图直链 |
| `publishedAt` | string | 发布日期 |

## 生成规则

- 仅收录已发布素材。
- `sourceType` 为空或 `DERIVATIVE` 但 `sourceWork` 为空的条目**不生成**（并打印告警）。
- D 档只登记档位，不提供下载入口；E 档不进入目录。
- `downloadUrl` 一律指向站点页面，禁止写对象存储地址。

生成命令（数据补齐后执行）：

```bash
python3 scripts/build-catalog.py server/data/db.json
```

脚本会跳过未发布、来源为空、二创与 E 档条目并打印告警；当前仓库里的 `index.json` 为空数组，等素材补齐 `sourceType` 后生成。
