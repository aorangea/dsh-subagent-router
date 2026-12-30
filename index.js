/**
 * dsh-subagent-router — 按任务复杂度为 subagent 选择性价比合适的模型。
 *
 * 五个任务档位：简单信息处理 / 简单代码文档测试 / 中等开发 / 复杂推理调试 / 旗舰。
 * 四个运行模式 + 自定义：
 *  - economy  极致省钱：尽量用免费或低价模型，中等以上任务逐级升级
 *  - balanced 智能均衡：按五档推荐映射
 *  - quality  质量优先：每档提升一级能力
 *  - max      全力旗舰：全部使用旗舰模型
 *  - custom   自定义：为每个任务档位单独指定白名单模型
 *
 * 执行方式（config.mode，与运行模式独立）：
 *  - deny（默认，兼容 auto-review）：未显式选路且命中档位时拒绝并附带建议路由
 *  - rewrite：直接改写参数（与 auto-review 完整性检查冲突，默认不用）
 *  - off：只输出提示词指南，不拦截
 *
 * 首选模型不在子代理白名单时，按“先向更高能力、再向更低能力”的相邻档位回落。
 * 模型已显式传 provider 或 model 时尊重调用方选择；subagent_fork 不介入。
 */

import { randomUUID } from 'node:crypto'

export const name = 'dsh-subagent-router'
export const inject = ['tools', 'systemPrompt', 'connection']

const API_BASE = '/api/subagent-router'
const MAX_BODY = 64 * 1024

const DEFAULT_ROUTES = [
  {
    id: 'simple',
    label: '简单信息处理',
    description: '搜索、读取、提取、分类、整理、总结',
    provider: 'opencode',
    model: 'deepseek-v4.1-flash-free',
    keywords: ['搜索', '检索', '查找', '查询', '读取', '收集', '汇总', '总结', '摘要', '整理', '提取', '抽取', '分类', '翻译', '转写', '校对', '格式化', '排版', '列出', '清单', '筛选', '去重', 'search', 'lookup', 'read file', 'extract', 'classify', 'summarize', 'organize', 'translate', 'format', 'gather', 'list'],
  },
  {
    id: 'simple-code',
    label: '简单代码 / 文档 / 测试',
    description: '简单代码修改、文档编写、测试编写',
    provider: 'opencode-go',
    model: 'deepseek-v4.1-flash',
    keywords: ['简单代码', '简单修改', '简单实现', '简单修复', '小改', '改文案', '修改文案', '文档编写', '写文档', '写测试', '测试编写', '编写测试', '单元测试', '写注释', '写函数', '改配置', '改样式', '写脚本', 'simple code', 'small fix', 'simple change', 'write docs', 'write tests', 'unit test', 'add comment'],
  },
  {
    id: 'standard-dev',
    label: '中等复杂度开发',
    description: '功能实现、重构、模块级调试',
    provider: 'opencode-go',
    model: 'glm-5.3',
    keywords: ['实现', '功能', '开发', '编码', '写代码', '编程', '重构', '模块', '接口', '修复', '调试', '排查', '脚本', '测试', '代码审查', '代码实现', '中等复杂度', 'implement', 'develop', 'feature', 'refactor', 'module', 'debug', 'fix bug', 'code review', 'programming'],
  },
  {
    id: 'complex',
    label: '复杂推理 / 跨模块调试',
    description: '复杂推理、跨模块调试、根因分析、架构设计',
    provider: 'opencode-go',
    model: 'kimi-k3.1-pro',
    keywords: ['复杂推理', '跨模块', '深度分析', '深入分析', '根因', '架构设计', '设计方案', '技术选型', '性能瓶颈', '并发', '分布式', '安全审计', '多模块', '复杂调试', '疑难', 'deep analysis', 'cross-module', 'root cause', 'architecture', 'concurrency', 'distributed', 'performance profile'],
  },
  {
    id: 'flagship',
    label: '旗舰任务',
    description: '关键决策、大型重构、高难度疑难问题',
    provider: 'gpt',
    model: 'gpt-6.3-astra',
    keywords: ['旗舰', '最高难度', '最复杂', '关键决策', '核心架构', '系统设计', '从零设计', '大型重构', '高难度', 'critical decision', 'flagship', 'hardest', 'system architecture'],
  },
]

const TASK_IDS = DEFAULT_ROUTES.map((r) => r.id)

const RUNTIME_MODES = [
  { id: 'economy', label: '极致省钱', description: '尽量用免费或低价模型；中等以上任务逐级升级，首选不可用时再向上回落。', map: [0, 0, 1, 2, 3] },
  { id: 'balanced', label: '智能均衡', description: '按五档推荐模型匹配任务复杂度，性价比优先。', map: [0, 1, 2, 3, 4] },
  { id: 'quality', label: '质量优先', description: '每档提升一级能力，简单任务也不使用免费模型。', map: [1, 2, 3, 4, 4] },
  { id: 'max', label: '全力旗舰', description: '所有子任务优先交给旗舰模型，不考虑成本。', map: [4, 4, 4, 4, 4] },
  { id: 'custom', label: '自定义', description: '为每个任务档位单独指定白名单模型；未指定时使用推荐模型。', map: null },
]
const RUNTIME_MODE_IDS = RUNTIME_MODES.map((m) => m.id)
const ENFORCE_MODES = ['deny', 'rewrite', 'off']

const DEFAULT_CONFIG = {
  enabled: true,
  mode: 'deny',
  runtimeMode: 'balanced',
  toolName: 'subagent',
  annotateResults: true,
  routes: DEFAULT_ROUTES,
  customRoutes: {},
}

function str(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function cloneRoutes(routes) {
  return routes.map((r) => ({
    id: r.id,
    label: r.label,
    description: r.description,
    provider: r.provider,
    model: r.model,
    keywords: [...r.keywords],
  }))
}

function mergeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const srcRoutes = Array.isArray(src.routes) ? src.routes : []
  // 旧版三类别配置（coding/heavy/light）或缺失 routes 时直接迁移到新五档默认值。
  const hasNewShape = TASK_IDS.every((id) => srcRoutes.some((r) => r && r.id === id))
  const routes = hasNewShape
    ? TASK_IDS.map((id, index) => {
        const def = DEFAULT_ROUTES[index]
        const r = srcRoutes.find((x) => x && x.id === id) || {}
        return {
          id,
          label: def.label,
          description: def.description,
          provider: str(r.provider) || def.provider,
          model: str(r.model) || def.model,
          keywords: Array.isArray(r.keywords) && r.keywords.length
            ? r.keywords.map((k) => String(k).trim()).filter(Boolean)
            : [...def.keywords],
        }
      })
    : cloneRoutes(DEFAULT_ROUTES)

  const customRoutes = {}
  const srcCustom = src.customRoutes && typeof src.customRoutes === 'object' ? src.customRoutes : {}
  for (const id of TASK_IDS) {
    const item = srcCustom[id]
    customRoutes[id] = {
      provider: str(item?.provider),
      model: str(item?.model),
    }
  }

  return {
    enabled: src.enabled !== false,
    mode: ENFORCE_MODES.includes(src.mode) ? src.mode : 'deny',
    runtimeMode: RUNTIME_MODE_IDS.includes(src.runtimeMode) ? src.runtimeMode : 'balanced',
    toolName: str(src.toolName) || 'subagent',
    annotateResults: src.annotateResults !== false,
    routes,
    customRoutes,
  }
}

function modeMeta(id) {
  return RUNTIME_MODES.find((m) => m.id === id) || RUNTIME_MODES[1]
}

function fallbackChain(index) {
  const out = [index]
  for (let d = 1; d < TASK_IDS.length; d++) {
    if (index + d < TASK_IDS.length) out.push(index + d)
    if (index - d >= 0) out.push(index - d)
  }
  return out
}

function isUsable(whitelist, provider, model) {
  return whitelist.service === 'ok' && whitelist.allowed.some((a) => a.provider === provider && a.model === model)
}

/** 为每个任务档位解析出当前运行模式下实际会用的模型（含白名单校验与回落）。 */
function resolveTasks(cfg, whitelist) {
  const meta = modeMeta(cfg.runtimeMode)
  const hasWhitelist = whitelist.service === 'ok' && whitelist.allowed.length > 0
  return cfg.routes.map((task, index) => {
    const attempts = []
    if (cfg.runtimeMode === 'custom') {
      const c = cfg.customRoutes[task.id]
      if (c?.provider && c?.model) {
        attempts.push({ provider: c.provider, model: c.model, source: 'custom', requestedTierId: 'custom' })
      }
    }
    const targetIndex = meta.map ? meta.map[index] : index
    fallbackChain(targetIndex).forEach((idx, order) => {
      const t = cfg.routes[idx]
      attempts.push({
        provider: t.provider,
        model: t.model,
        source: order === 0 ? (meta.map ? 'mode' : 'tier') : 'fallback',
        requestedTierId: t.id,
      })
    })
    const first = attempts[0]
    const base = { ...task }
    if (!hasWhitelist) {
      return {
        ...base,
        provider: first.provider,
        model: first.model,
        usable: false,
        source: whitelist.service !== 'ok' ? 'no-whitelist' : 'empty-whitelist',
        requestedTierId: first.requestedTierId,
        fellBack: false,
      }
    }
    const chosen = attempts.find((a) => isUsable(whitelist, a.provider, a.model))
    if (chosen) {
      return {
        ...base,
        provider: chosen.provider,
        model: chosen.model,
        usable: true,
        source: chosen.source,
        requestedTierId: first.requestedTierId,
        fellBack: chosen !== first,
      }
    }
    return {
      ...base,
      provider: first.provider,
      model: first.model,
      usable: false,
      source: 'not-in-whitelist',
      requestedTierId: first.requestedTierId,
      fellBack: true,
    }
  })
}

/** 关键词打分分类；无命中返回 null（由调用方决定走默认路由）。 */
function classifyTask(text, tasks) {
  const hay = String(text ?? '').toLowerCase()
  let best = null
  for (let index = 0; index < tasks.length; index++) {
    const task = tasks[index]
    let score = 0
    for (const keyword of task.keywords) {
      const k = String(keyword ?? '').toLowerCase()
      if (!k) continue
      if (hay.includes(k)) score += Math.max(1, Math.min(4, k.length / 2))
    }
    if (score > 0 && (!best || score > best.score || (score === best.score && index > best.index))) {
      best = { task, index, score }
    }
  }
  return best ? best.task : null
}

function makeAnnotationMessage(text) {
  const summary = text.length <= 120 ? text : `${text.slice(0, 119)}…`
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'dsh-subagent-router', form: 'notice', summary },
  }
}

function jsonResponse(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

async function readJson(request) {
  const text = await request.text()
  if (text.length > MAX_BODY) {
    const error = new Error('配置请求过大')
    error.status = 413
    throw error
  }
  try {
    const value = JSON.parse(text || '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not object')
    return value
  } catch {
    const error = new Error('请求体不是有效的 JSON 对象')
    error.status = 400
    throw error
  }
}

export function apply(ctx, rawConfig) {
  const cfg = mergeConfig(rawConfig)
  const state = { rewrites: [], denies: [], lastError: '' }
  const rewrites = new WeakMap()
  const log = (...args) => {
    try { ctx.logger?.warn?.('[dsh-subagent-router]', ...args) } catch { /* ignore */ }
  }
  const pushRing = (ring, entry) => {
    ring.push(entry)
    if (ring.length > 50) ring.splice(0, ring.length - 50)
  }

  // —— 白名单实时采样（每次分发/状态查询时重取） ——
  function sampleWhitelist() {
    try {
      const svc = ctx.get('subagentModelSelection')
      if (!svc) return { service: 'missing', allowed: [], def: null, lastError: '' }
      const allowed = svc.allowedRoutes()
      const def = svc.defaultRoute() ?? null
      const okList = Array.isArray(allowed) ? allowed : []
      return { service: 'ok', allowed: okList, def, lastError: '' }
    } catch (err) {
      state.lastError = String(err?.message ?? err)
      return { service: 'error', allowed: [], def: null, lastError: state.lastError }
    }
  }

  function snapshot() {
    const whitelist = sampleWhitelist()
    return { whitelist, tasks: resolveTasks(cfg, whitelist), meta: modeMeta(cfg.runtimeMode) }
  }

  function matchedTask(exec) {
    if (!cfg.enabled) return null
    const args = exec?.arguments
    if (!args || typeof args !== 'object') return null
    if (args.provider !== undefined || args.model !== undefined) return null // 显式选路：尊重调用方
    const description = typeof args.description === 'string' ? args.description : ''
    const prompt = typeof args.prompt === 'string' ? args.prompt : ''
    const { tasks } = snapshot()
    const task = classifyTask(`${description}\n${prompt}`, tasks)
    return task && task.usable ? task : null
  }

  function callerName(exec) {
    try { return (exec?.agent && exec.agent.name) || (exec?.agent ? 'subagent' : 'root') } catch { return 'unknown' }
  }

  function denyFor(exec, task) {
    const description = typeof exec.arguments.description === 'string' ? exec.arguments.description.slice(0, 120) : ''
    pushRing(state.denies, {
      time: new Date().toISOString(),
      caller: callerName(exec),
      description,
      runtimeMode: cfg.runtimeMode,
      classId: task.id,
      label: task.label,
      provider: task.provider,
      model: task.model,
      source: task.source,
    })
    return {
      kind: 'deny',
      reason: `dsh-subagent-router：本次 ${cfg.toolName} 调用未显式选择子代理模型，已按任务档位「${task.label}」（运行模式：${modeMeta(cfg.runtimeMode).label}）拦截。请用相同的任务参数重试，并显式传入 provider="${task.provider}"、model="${task.model}"（白名单路由）。其他档位可调用 list_subagent_models 查询，或查看 subagent_router_status。`,
    }
  }

  function maybeRoute(exec) {
    const task = matchedTask(exec)
    if (!task) return
    const args = exec.arguments
    const description = typeof args.description === 'string' ? args.description.slice(0, 120) : ''
    exec.arguments = { ...args, provider: task.provider, model: task.model }
    const record = {
      time: new Date().toISOString(),
      caller: callerName(exec),
      description,
      runtimeMode: cfg.runtimeMode,
      classId: task.id,
      label: task.label,
      provider: task.provider,
      model: task.model,
      source: task.source,
    }
    rewrites.set(exec, record)
    pushRing(state.rewrites, record)
  }

  // —— 提示词层：动态选路指南 ——
  function renderGuide() {
    if (!cfg.enabled) return '子智能体选路：dsh-subagent-router 当前已停用，分发时按默认行为执行。'
    const { whitelist: w, tasks, meta } = snapshot()
    const usable = tasks.filter((t) => t.usable)
    if (!usable.length) {
      return w.service === 'ok' && w.allowed.length === 0
        ? '子智能体选路：当前子代理白名单为空，分发时按系统默认路由执行。'
        : '子智能体选路：子代理模型白名单当前不可用（未配置或配置损坏），dsh-subagent-router 暂不介入选路；白名单修复后本节自动恢复。'
    }
    const lines = tasks.map((t) => {
      const suffix = t.fellBack ? '（首选不可用，已回落）' : ''
      return `- ${t.label}：${t.description} → ${t.provider}/${t.model}${suffix}`
    })
    const enforcement = cfg.mode === 'off'
      ? '当前为仅提示词模式，不会拦截或改写调用。'
      : cfg.mode === 'deny'
        ? '调用 subagent 时必须显式传 provider+model（成对，只能用上面列出的白名单路由）；未显式选路且命中档位时，路由器会拒绝本次调用并要求补上路由重试。'
        : '当前为自动改写模式：未显式选路的调用会由路由器注入 provider+model。'
    return [
      `子智能体选路（dsh-subagent-router）— 运行模式：${meta.label}（${meta.description}）。分发 subagent 时按任务档位选模型，不要默认继承主模型；主智能体模型不受影响。`,
      ...lines,
      `- 未命中任何关键词的调用不拦截，按系统默认子代理路由执行；可用自定义模式覆盖各档位模型。`,
      `- ${enforcement}`,
      '- 首选模型不可用时自动按“先更强、后更弱”的相邻档位回落；结果里的状态可调用 subagent_router_status 查询。',
      '- subagent_fork 不支持选模型（固定继承父上下文与父模型）；上下文自包含且要控制成本的任务请改用 subagent。',
      '- 需要查看全部允许路由时可调用 list_subagent_models。',
    ].join('\n')
  }

  ctx.effect(() => {
    let order = 400
    try { order = ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION') + 1 } catch { /* 回落顺序 */ }
    return ctx.systemPrompt.context({
      name: 'subagent-router:guide',
      order,
      required: true,
      interpolate: false,
      text: () => renderGuide(),
    })
  }, 'subagent-router:guide')

  // —— pre-execute：deny 决策或 rewrite 改写 ——
  ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      if (cfg.enabled && exec?.name === cfg.toolName && cfg.mode !== 'off') {
        const task = matchedTask(exec)
        if (task && cfg.mode === 'deny') return denyFor(exec, task)
        if (task && cfg.mode === 'rewrite') maybeRoute(exec)
      }
    } catch (err) { log('pre-execute failed:', err) }
    return next()
  }, { global: true, prepend: true }), 'subagent-router:pre-execute')

  // —— post-execute：rewrite 模式的结果注解 ——
  ctx.effect(() => ctx.on('tools/post-execute', async (exec, _result, next) => {
    const noted = cfg.annotateResults && cfg.mode === 'rewrite' && exec?.name === cfg.toolName ? rewrites.get(exec) : undefined
    const decision = await next()
    try {
      if (noted && decision && decision.kind === 'accept') {
        const note = makeAnnotationMessage(
          `[dsh-subagent-router] 任务档位「${noted.label}」→ 已自动选路 ${noted.provider}/${noted.model}；下次可显式传 provider+model 固定该选择。`,
        )
        return { ...decision, additionalContexts: [...(decision.additionalContexts ?? []), note] }
      }
    } catch (err) { log('post-execute annotate failed:', err) }
    return decision
  }, { global: true, prepend: true }), 'subagent-router:post-execute')

  // —— UI 状态与配置 API ——
  function publicConfig() {
    return {
      enabled: cfg.enabled,
      mode: cfg.mode,
      runtimeMode: cfg.runtimeMode,
      toolName: cfg.toolName,
      annotateResults: cfg.annotateResults,
      routes: cloneRoutes(cfg.routes),
      customRoutes: Object.fromEntries(TASK_IDS.map((id) => [id, { ...cfg.customRoutes[id] }])),
    }
  }

  function buildState() {
    const { whitelist: w, tasks, meta } = snapshot()
    return {
      ok: true,
      config: publicConfig(),
      defaultConfig: mergeConfig(DEFAULT_CONFIG),
      modes: RUNTIME_MODES.map(({ id, label, description }) => ({ id, label, description })),
      enforcementModes: [
        { id: 'deny', label: '拒绝并提示重试（推荐）', description: '未显式选路且命中档位时拒绝调用，附带建议 provider/model；与 auto-review 兼容。' },
        { id: 'rewrite', label: '自动改写调用参数', description: '直接注入 provider/model；会与 auto-review 的完整性检查冲突，一般不要选。' },
        { id: 'off', label: '仅提示词（不拦截）', description: '只在系统提示中给出选路指南，不介入实际调用。' },
      ],
      resolved: tasks.map((t) => ({
        id: t.id,
        label: t.label,
        description: t.description,
        provider: t.provider,
        model: t.model,
        usable: t.usable,
        source: t.source,
        requestedTierId: t.requestedTierId,
        fellBack: t.fellBack,
      })),
      whitelist: {
        service: w.service,
        allowed: w.allowed.map((a) => ({ provider: a.provider, model: a.model })),
        defaultRoute: w.def,
        lastError: w.lastError || '',
      },
      recentDenies: state.denies.slice(-5).reverse(),
      recentRewrites: state.rewrites.slice(-5).reverse(),
    }
  }

  async function handleConfigChange(body) {
    const whitelist = sampleWhitelist()
    const checkPair = (provider, model, what) => {
      if (!provider || !model) {
        const error = new Error(`${what}：provider 和 model 都不能为空`)
        error.status = 400
        throw error
      }
      if (whitelist.service === 'ok' && whitelist.allowed.length > 0 && !isUsable(whitelist, provider, model)) {
        const error = new Error(`${what}：${provider}/${model} 不在子智能体白名单中`)
        error.status = 400
        throw error
      }
    }

    const nextRuntime = body.runtimeMode === undefined ? cfg.runtimeMode : String(body.runtimeMode)
    if (!RUNTIME_MODE_IDS.includes(nextRuntime)) {
      const error = new Error('无效的运行模式')
      error.status = 400
      throw error
    }
    const nextMode = body.mode === undefined ? cfg.mode : String(body.mode)
    if (!ENFORCE_MODES.includes(nextMode)) {
      const error = new Error('无效的执行方式')
      error.status = 400
      throw error
    }
    const nextEnabled = body.enabled === undefined ? cfg.enabled : Boolean(body.enabled)

    const incomingRoutes = Array.isArray(body.routes) ? body.routes : []
    const nextRoutes = cfg.routes.map((route) => {
      const incoming = incomingRoutes.find((x) => x && x.id === route.id)
      let provider = route.provider
      let model = route.model
      if (incoming) {
        provider = str(incoming.provider) || provider
        model = str(incoming.model) || model
        checkPair(provider, model, `档位「${route.label}」`)
      }
      return { ...route, keywords: [...route.keywords], provider, model }
    })

    const nextCustom = Object.fromEntries(TASK_IDS.map((id) => [id, { ...cfg.customRoutes[id] }]))
    if (body.customRoutes && typeof body.customRoutes === 'object' && !Array.isArray(body.customRoutes)) {
      for (const id of TASK_IDS) {
        if (!Object.prototype.hasOwnProperty.call(body.customRoutes, id)) continue
        const item = body.customRoutes[id] || {}
        const provider = str(item.provider)
        const model = str(item.model)
        if (!provider && !model) {
          nextCustom[id] = { provider: '', model: '' } // 空 = 跟随推荐档位
          continue
        }
        checkPair(provider, model, `自定义档位「${cfg.routes.find((r) => r.id === id)?.label ?? id}」`)
        nextCustom[id] = { provider, model }
      }
    }

    return {
      enabled: nextEnabled,
      mode: nextMode,
      runtimeMode: nextRuntime,
      toolName: cfg.toolName,
      annotateResults: cfg.annotateResults,
      routes: nextRoutes.map((r) => ({
        id: r.id,
        label: r.label,
        description: r.description,
        provider: r.provider,
        model: r.model,
        keywords: [...r.keywords],
      })),
      customRoutes: nextCustom,
    }
  }

  function withErrors(task) {
    return Promise.resolve()
      .then(task)
      .catch((error) => {
        const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500
        const message = status === 500 ? `子智能体路由服务错误：${String(error?.message ?? error)}` : String(error?.message || '请求失败')
        if (status === 500) log('route handler failed:', error)
        return jsonResponse(status, { ok: false, error: message })
      })
  }

  if (ctx.connection?.fetch?.register) {
    const routes = [
      {
        name: 'state',
        route: {
          path: `${API_BASE}/state`,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: () => withErrors(() => jsonResponse(200, buildState())),
        },
      },
      {
        name: 'config',
        route: {
          path: `${API_BASE}/config`,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: (request) => withErrors(async () => {
            const body = await readJson(request)
            const next = await handleConfigChange(body)
            const editor = ctx.get('configEditor')
            const entry = ctx.fiber?.entry
            if (!editor?.edit || !entry) {
              const error = new Error('配置编辑器不可用，无法保存')
              error.status = 503
              throw error
            }
            await editor.edit(entry, (current) => ({ ...current, ...next }))
            return jsonResponse(200, { ok: true, saved: true })
          }),
        },
      },
    ]
    ctx.effect(() => {
      const disposers = routes.map(({ route }) => ctx.connection.fetch.register(route))
      return () => {
        for (const dispose of disposers.reverse()) {
          try { dispose?.() } catch { /* Connection may be tearing down */ }
        }
      }
    }, 'subagent-router:routes')
  }

  // —— 状态诊断工具 ——
  ctx.effect(() => {
    if (typeof ctx.tools?.register !== 'function') return () => {}
    return ctx.tools.register({
      name: 'subagent_router_status',
      description: 'Show dsh-subagent-router state: runtime mode, resolved tier models, whitelist sampling, and recent deny/rewrite decisions. 中文：查看子代理路由器状态（运行模式、五档任务解析结果、白名单采样、最近拦截/改写记录）。',
      parameters: {
        type: 'object',
        properties: {
          recent: { type: 'integer', description: 'How many recent decisions to return (max 50 per ring). 返回最近记录条数，每个环最多 50。' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      execute: async (args) => {
        const recent = Math.min(Math.max(Number(args?.recent) || 10, 0), 50)
        const { whitelist: w, tasks, meta } = snapshot()
        return {
          enabled: cfg.enabled,
          runtimeMode: { id: cfg.runtimeMode, label: meta.label, description: meta.description },
          enforcementMode: cfg.mode,
          toolName: cfg.toolName,
          annotateResults: cfg.annotateResults,
          whitelist: {
            service: w.service,
            allowedCount: w.allowed.length,
            allowed: w.allowed,
            defaultRoute: w.def,
            lastError: w.lastError || '',
          },
          resolvedTasks: tasks.map((t) => ({
            id: t.id,
            label: t.label,
            description: t.description,
            requestedProvider: t.provider,
            requestedModel: t.model,
            usable: t.usable,
            source: t.source,
            requestedTierId: t.requestedTierId,
            fellBack: t.fellBack,
            custom: cfg.runtimeMode === 'custom' ? cfg.customRoutes[t.id] : undefined,
          })),
          availableModes: RUNTIME_MODES.map(({ id, label, description }) => ({ id, label, description })),
          recentDenies: state.denies.slice(-recent).reverse(),
          recentRewrites: state.rewrites.slice(-recent).reverse(),
          notes: [
            '运行模式：economy 极致省钱 / balanced 智能均衡 / quality 质量优先 / max 全力旗舰 / custom 自定义。',
            'deny 执行方式只拒绝未显式选路且命中档位的调用；rewrite 与 auto-review 完整性检查冲突。',
            '首选模型不在白名单时按“先更强、后更弱”的相邻档位回落；subagent_fork 不介入。',
          ],
        }
      },
    })
  }, 'subagent-router:status')
}

export const __internals = { DEFAULT_ROUTES, RUNTIME_MODES, mergeConfig, resolveTasks, classifyTask }
