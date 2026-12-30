# dsh-subagent-router

让 `subagent` 分发按任务复杂度选模型，而不是默认继承主智能体模型；同时提供一个可视化设置页。

## 五档任务与推荐模型

| 档位 | 场景 | 推荐模型 |
|---|---|---|
| simple | 搜索、读取、提取、分类、整理、总结 | `opencode/deepseek-v4.1-flash-free` |
| simple-code | 简单代码修改、文档编写、测试编写 | `opencode-go/deepseek-v4.1-flash` |
| standard-dev | 中等复杂度开发 | `opencode-go/glm-5.3` |
| complex | 复杂推理、跨模块调试 | `opencode-go/kimi-k3.1-pro` |
| flagship | 关键决策、高难度疑难 | `gpt/gpt-6.3-astra` |

五档只是任务阶梯。调用方显式传入 `provider` + `model` 时路由器一律尊重，不改写。

## 运行模式（`runtimeMode`）

每个模式把五个任务档位映射到上表的某一档模型：

| 模式 | 说明 | 五档映射（simple → flagship） |
|---|---|---|
| `economy` | 极致省钱：能省则省，只做免费模型做不了的事才升级 | 0, 0, 1, 2, 3（simple、simple-code → free；standard-dev → flash；complex → glm-5.3；flagship → kimi-k3.1-pro） |
| `balanced` | 智能均衡（默认）：严格按五档推荐 | 0, 1, 2, 3, 4 |
| `quality` | 质量优先：轻任务也往上提一档 | 1, 2, 3, 4, 4 |
| `max` | 全力旗舰：全部使用第 5 档（gpt-6.3-astra） | 4, 4, 4, 4, 4 |
| `custom` | 自定义：为每个任务档位单独选择模型 | `customRoutes[taskId] = { provider, model }`，留空跟随该档推荐 |

`economy` 会把 flagship 从 GPT 降到 kimi-k3.1-pro，因为“省钱”优先。如果你的关键任务不能降档，用 `balanced`、`quality`、`max`，或在 `custom` 里单独固定 flagship。术语区分：`mode` 是执行方式（`deny` / `rewrite` / `off`），`runtimeMode` 才是上面这五种运行模式。

### 执行方式（`mode`）

- `deny`（默认，与 auto-review 兼容）：未显式选路且命中任务档位时拒绝调用，理由里带建议的 `provider`/`model`；补上显式路由重试即可。
- `rewrite`：直接改写调用参数（与 auto-review 等完整性检查插件冲突，一般不要启用）。
- `off`：只注入提示词指南，不拦截。

### 白名单与回落

路由表始终对照 `subagentModelSelection.allowedRoutes()` 实时白名单。目标模型不在白名单时，按“先更强、后更弱”的相邻档位自动回落（例如旗舰不可用先回落到 complex 档的 kimi-k3.1-pro）。白名单服务不可用或为空时，路由器不拦截调用，状态页会提示。

## 可视化配置

DSH Web GUI → 插件列表 → 进入 **子智能体路由（dsh-subagent-router）→ 设置**。页面可修改：

- 五种运行模式（卡片选择）
- 五个任务档位各自的模型（下拉来自实时白名单）
- “自定义”模式下的每档模型（可留空跟随推荐档位）
- 执行方式与总开关

点击“保存并生效”会通过配置编辑器写入当前 profile 并热重载插件，配置变更自动进入快照。主智能体自身模型不受影响；`subagent_fork` 固定继承父模型，不在此处路由。

Host API：

- `GET /api/subagent-router/state`：当前配置、默认配置、模式列表、五档解析结果、白名单采样、最近拦截记录。
- `POST /api/subagent-router/config`：保存 `{ enabled, mode, runtimeMode, routes: [{ id, provider, model }], customRoutes }`；模型必须在白名单内。

## 匹配规则

- 关键词为大小写不敏感的子串匹配，匹配文本为 `description` + `prompt`；按关键词长度打分，同分取更高难度档位。
- 无任何关键词命中时不拦截，交给系统默认子代理路由。
- 插件故障或配置缺失时自动退化为不拦截。

## 手动配置（cordis.patch.yml → config）

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `mode` | `deny` | 执行方式：`deny` / `rewrite` / `off` |
| `runtimeMode` | `balanced` | `economy` / `balanced` / `quality` / `max` / `custom` |
| `routes[]` | 五档 | 每档 `id / label / description / provider / model / keywords` |
| `customRoutes` | `{}` | 自定义模式下每档的 `{ provider, model }` 覆盖 |

`routes` 缺档（例如旧版三档配置）会自动迁移回五档默认。

## 诊断

`subagent_router_status` 工具返回当前运行模式、五档解析后的模型与回落来源、白名单采样状态、最近拦截/改写记录。状态页的“已保存配置当前生效”一行也显示实际解析结果。

## 已知边界

- `subagent_fork` 不支持选模型，固定继承父模型。
- 关键词分类是粗粒度安全网，可能误分档位；误分只影响成本不影响权限。
- 调用方已显式传入 `provider` 或 `model` 时一律放行。
- `rewrite` 与主模型前 `auto-review` 不兼容；默认 `deny` 下安全。

## 安装

### 从 GitHub Release 安装

1. 打开 [Releases](https://github.com/aorangea/dsh-subagent-router/releases/latest)，下载 `dsh-subagent-router-2.0.2.zip`（或最新版本的 zip 包）。
2. 解压后，把其中的 `dsh-subagent-router-2.0.2` 目录复制到 DSH 插件目录，Windows 下通常为：

```text
%USERPROFILE%\.dsh\plugins\dsh-subagent-router
```

3. 在 DSH profile 中启用该本地插件并重启 DSH；打开插件列表，进入“子智能体路由（dsh-subagent-router）→ 设置”即可配置。

开发时也可以直接把仓库目录复制或链接到 `%USERPROFILE%\.dsh\plugins\dsh-subagent-router`。插件运行时依赖 DSH 提供的 `subagentModelSelection` 与 `configEditor` 服务，未提供时不会拦截调用。

## 变更记录

- **v2.0.2**：新增粉紫渐变「分叉路由」矢量图标，`package.json` 增加 `./icon` 导出并在发布包中包含 `icon.svg`。
- **v2.0.1**：“子智能体路由”设置从 DSH 全局设置页迁移到插件详情页的“设置”页签（`plugins.bundle.settings` 槽位），仅在本插件详情页渲染；功能与配置格式保持不变。
