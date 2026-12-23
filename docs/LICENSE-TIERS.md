# 素材授权档位说明

> 本文件是 julycreator.com 素材授权体系的公开说明。代码的 MIT 许可不适用于素材。

## 总览

每件素材在站内标注一个档位（A–E），分别控制三个彼此独立的维度：

- **商用**：能否用于商业项目
- **二创**：能否修改、衍生
- **AI 训练**：能否用于模型训练

| 档位 | 站内名称 | 协议参考 | 商用 | 二创 | 需署名 | 需同协议 | AI 训练 | 登记在 catalog |
|---|---|---|---|---|---|---|---|---|
| A | 开放共享 | CC0 1.0 | ✅ | ✅ | 否 | 否 | 否（见政策） | ✅ |
| B | 署名共享 | CC BY 4.0 | ✅ | ✅ | ✅ | 否 | ❌ 需授权 | ✅ |
| C | 非商用共创 | CC BY-NC-SA 4.0 | ❌ | ✅ | ✅ | ✅ | ❌ 需授权 | ✅ |
| D | 个人欣赏 | 保留所有权利 | ❌ | ❌ | — | — | ❌ | 仅登记档位 |
| E | 商业授权 | 单独签约 | 按合同 | 按合同 | 按合同 | 按合同 | 按合同 | ❌ |

标准协议全文：

- CC0 1.0 — https://creativecommons.org/publicdomain/zero/1.0/
- CC BY 4.0 — https://creativecommons.org/licenses/by/4.0/
- CC BY-NC-SA 4.0 — https://creativecommons.org/licenses/by-nc-sa/4.0/

## 使用说明

- **B 档**：使用时请保留署名，推荐格式：`作品标题 © July (julycreator.com)`。具体每件作品的署名文本见 `catalog/index.json` 的 `attributionText` 字段。
- **C 档**：仅限非商业用途；二创作品须以相同协议发布。
- **D 档**：仅供个人欣赏，任何形式的再发布、商用、二创均未授权。
- **E 档**：商业授权为逐案签约，请联系作者。
- **AI 训练**：所有档位默认受 [AI-TRAINING-POLICY.md](../AI-TRAINING-POLICY.md) 约束，需要单独取得授权。

## catalog 字段含义

`catalog/index.json` 每项包含：

| 字段 | 说明 |
|---|---|
| `id` / `slug` | 站内标识 |
| `title` | 作品标题 |
| `module` | 所属模块：outfit / oc / illust / wall / arch / other |
| `license` | 档位 A–E |
| `spdx` | 对应的标准协议标识（D 档为 `LicenseRef-ARR`） |
| `sourceType` | 来源：`ORIGINAL` 原创 / `DERIVATIVE` 二创 / `COMMISSION` 委托 / `AI` AI 辅助 |
| `sourceWork` | 二创作品的原作名（原创为 `null`） |
| `attributionText` | 建议署名文本 |
| `downloadUrl` | 指回官网的页面地址，不是原图直链 |
| `thumbUrl` | 缩略图地址，指向站点公开资源，不存放在本仓库 |

catalog **只登记元数据**，不包含原图、不提供下载直链。需要下载请前往官网对应页面。
