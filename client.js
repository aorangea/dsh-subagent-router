window.__ModuleLoader__.load({
  id: 'dsh-subagent-router',
  factory(require) {
    const module = { exports: {} }
    const React = require('react')
    const h = React.createElement
    const API_BASE = '/api/subagent-router'

    async function requestJson(suffix, options = {}) {
      const response = await window.fetch(`${API_BASE}${suffix}`, {
        credentials: 'same-origin',
        ...options,
      })
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || `请求失败（${response.status}）`)
      }
      return payload
    }

    function pairKey(provider, model) {
      return `${provider || ''}\u0000${model || ''}`
    }

    function parsePair(value) {
      const index = String(value || '').indexOf('\u0000')
      if (index < 0) return { provider: '', model: '' }
      return { provider: value.slice(0, index), model: value.slice(index + 1) }
    }

    function draftFromConfig(config) {
      const routes = Array.isArray(config?.routes) ? config.routes : []
      return {
        enabled: config?.enabled !== false,
        mode: config?.mode || 'deny',
        runtimeMode: config?.runtimeMode || 'balanced',
        routes: routes.map((r) => ({ id: r.id, provider: r.provider, model: r.model })),
        customRoutes: Object.fromEntries(
          routes.map((r) => {
            const c = config?.customRoutes?.[r.id] || {}
            return [r.id, { provider: c.provider || '', model: c.model || '' }]
          }),
        ),
      }
    }

    function serializeDraft(draft) {
      return {
        enabled: Boolean(draft.enabled),
        mode: draft.mode,
        runtimeMode: draft.runtimeMode,
        routes: draft.routes.map((r) => ({ id: r.id, provider: r.provider, model: r.model })),
        customRoutes: draft.customRoutes,
      }
    }

    function ModelSelect({ value, options, allowEmpty, label, onChange, disabled }) {
      const current = value || ''
      const list = Array.isArray(options) ? options.slice() : []
      let hasCurrent = !current || list.some((o) => pairKey(o.provider, o.model) === current)
      const children = []
      if (allowEmpty) {
        children.push(h('option', { key: '__empty', value: '' }, '跟随推荐档位'))
      }
      if (current && !hasCurrent) {
        const pair = parsePair(current)
        children.push(h('option', { key: '__current', value: current }, `${pair.provider}/${pair.model}（不在白名单）`))
      }
      for (const option of list) {
        const key = pairKey(option.provider, option.model)
        children.push(h('option', { key, value: key }, `${option.provider}/${option.model}`))
      }
      return h(
        'select',
        {
          'aria-label': label,
          value: current,
          disabled,
          onChange: (event) => onChange(event.target.value),
          style: selectStyle,
        },
        children,
      )
    }

    const pageStyle = {
      maxWidth: 880,
      padding: '4px 0 28px',
      display: 'flex',
      flexDirection: 'column',
      gap: 16,
      color: 'inherit',
      fontSize: 14,
    }
    const cardStyle = {
      border: '1px solid rgba(128,128,128,0.28)',
      borderRadius: 12,
      padding: 16,
      display: 'flex',
      flexDirection: 'column',
      gap: 12,
      background: 'rgba(128,128,128,0.06)',
    }
    const mutedStyle = { fontSize: 12.5, lineHeight: 1.65, opacity: 0.72, margin: 0 }
    const tinyStyle = { fontSize: 11.5, lineHeight: 1.6, opacity: 0.62, margin: 0 }
    const selectStyle = {
      width: '100%',
      maxWidth: 360,
      borderRadius: 8,
      padding: '7px 9px',
      border: '1px solid rgba(128,128,128,0.4)',
      background: 'rgba(128,128,128,0.08)',
      color: 'inherit',
      fontSize: 13,
      fontFamily: 'inherit',
    }

    function buttonStyle(primary, disabled) {
      return {
        border: primary ? '1px solid transparent' : '1px solid rgba(128,128,128,0.4)',
        borderRadius: 8,
        padding: '8px 14px',
        background: primary ? 'var(--dsh-accent-color, #4f7cff)' : 'transparent',
        color: primary ? '#fff' : 'inherit',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.55 : 1,
        fontSize: 13,
        lineHeight: 1.2,
        fontFamily: 'inherit',
        whiteSpace: 'nowrap',
      }
    }

    function modeCardStyle(selected) {
      return {
        textAlign: 'left',
        border: selected
          ? '1px solid var(--dsh-accent-color, #4f7cff)'
          : '1px solid rgba(128,128,128,0.28)',
        borderRadius: 10,
        padding: '10px 12px',
        background: selected ? 'rgba(79,124,255,0.12)' : 'rgba(128,128,128,0.04)',
        color: 'inherit',
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
        fontFamily: 'inherit',
        fontSize: 13,
      }
    }

    function RouterSettingsSection() {
      const [data, setData] = React.useState(null)
      const [draft, setDraft] = React.useState(null)
      const [loading, setLoading] = React.useState(true)
      const [saving, setSaving] = React.useState(false)
      const [notice, setNotice] = React.useState(null)

      const applyServerState = React.useCallback((payload) => {
        setData(payload)
        setDraft(draftFromConfig(payload.config))
      }, [])

      const load = React.useCallback(async (showNotice) => {
        setLoading(true)
        try {
          const payload = await requestJson('/state')
          applyServerState(payload)
          if (showNotice) setNotice({ kind: 'ok', text: '已从 Host 重新读取配置' })
        } catch (error) {
          setNotice({ kind: 'error', text: `读取配置失败：${error.message}` })
        } finally {
          setLoading(false)
        }
      }, [applyServerState])

      React.useEffect(() => {
        let active = true
        requestJson('/state')
          .then((payload) => {
            if (!active) return
            applyServerState(payload)
          })
          .catch((error) => {
            if (active) setNotice({ kind: 'error', text: `读取配置失败：${error.message}` })
          })
          .finally(() => {
            if (active) setLoading(false)
          })
        return () => { active = false }
      }, [applyServerState])

      const updateDraft = (patch) => setDraft((prev) => ({ ...prev, ...patch }))

      const setRouteModel = (id, value) => {
        const pair = parsePair(value)
        setDraft((prev) => ({
          ...prev,
          routes: prev.routes.map((r) => (r.id === id ? { ...r, provider: pair.provider, model: pair.model } : r)),
        }))
      }

      const setCustomModel = (id, value) => {
        const pair = value ? parsePair(value) : { provider: '', model: '' }
        setDraft((prev) => ({
          ...prev,
          customRoutes: { ...prev.customRoutes, [id]: pair },
        }))
      }

      const save = async () => {
        if (!draft || saving) return
        setSaving(true)
        setNotice(null)
        try {
          await requestJson('/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(serializeDraft(draft)),
          })
          await new Promise((resolve) => setTimeout(resolve, 150))
          let payload
          try {
            payload = await requestJson('/state')
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 350))
            payload = await requestJson('/state')
          }
          applyServerState(payload)
          setNotice({ kind: 'ok', text: '已保存并生效。新的 subagent 分发会按新配置选路；已经运行的子智能体不受影响。' })
        } catch (error) {
          setNotice({ kind: 'error', text: `保存失败：${error.message}` })
        } finally {
          setSaving(false)
        }
      }

      const noticeNode = notice
        ? h(
            'div',
            {
              role: notice.kind === 'error' ? 'alert' : 'status',
              style: {
                padding: '9px 12px',
                borderRadius: 8,
                background: notice.kind === 'error' ? 'rgba(200,50,50,0.12)' : 'rgba(70,150,110,0.12)',
                border: notice.kind === 'error' ? '1px solid rgba(200,50,50,0.3)' : '1px solid rgba(70,150,110,0.3)',
                fontSize: 13,
                lineHeight: 1.6,
              },
            },
            notice.text,
          )
        : null

      const header = h(
        'header',
        null,
        h('h2', { style: { margin: 0, fontSize: 20, fontWeight: 600 } }, '子智能体路由'),
        h(
          'p',
          { style: { ...mutedStyle, marginTop: 6 } },
          '按任务复杂度给 subagent 选择性价比合适的模型，避免所有子任务都继承主智能体的高成本模型。主智能体自身的模型不受影响；subagent_fork 固定继承父模型，不在此处路由。',
        ),
      )

      if (loading && !data) {
        return h('section', { style: pageStyle, 'data-dsh-subagent-router-settings': 'true' }, header, noticeNode, h('p', { style: mutedStyle }, '正在读取路由配置…'))
      }

      if (!data || !draft) {
        return h(
          'section',
          { style: pageStyle, 'data-dsh-subagent-router-settings': 'true' },
          header,
          noticeNode,
          h('button', { type: 'button', style: buttonStyle(true, false), onClick: () => load(false) }, '重试'),
        )
      }

      const allowed = data.whitelist?.allowed ?? []
      const resolvedById = Object.fromEntries((data.resolved || []).map((r) => [r.id, r]))
      const routes = data.config.routes || []
      const modes = data.modes || []
      const enforcementModes = data.enforcementModes || []
      const whitelistOk = data.whitelist?.service === 'ok' && allowed.length > 0
      const activeMode = modes.find((m) => m.id === draft.runtimeMode)

      const modeCards = modes.map((mode) => {
        const selected = draft.runtimeMode === mode.id
        return h(
          'button',
          {
            key: mode.id,
            type: 'button',
            role: 'radio',
            'aria-checked': selected,
            onClick: () => updateDraft({ runtimeMode: mode.id }),
            style: modeCardStyle(selected),
          },
          h('strong', { style: { fontSize: 13.5 } }, mode.label),
          h('span', { style: { ...tinyStyle, opacity: selected ? 0.82 : 0.64 } }, mode.description),
        )
      })

      const routeRows = routes.map((route) => {
        const current = draft.routes.find((r) => r.id === route.id) || { provider: route.provider, model: route.model }
        const resolved = resolvedById[route.id]
        const resolvedText = resolved
          ? `已保存配置当前生效：${resolved.provider}/${resolved.model}${resolved.fellBack ? '（首选不可用，已回落）' : ''}${resolved.usable ? '' : '（当前不可用）'}`
          : '已保存配置当前无解析结果'
        return h(
          'div',
          {
            key: route.id,
            style: {
              borderTop: '1px solid rgba(128,128,128,0.18)',
              paddingTop: 12,
              display: 'flex',
              gap: 12,
              alignItems: 'center',
              flexWrap: 'wrap',
            },
          },
          h(
            'div',
            { style: { flex: '1 1 280px', minWidth: 0 } },
            h('strong', { style: { fontSize: 13.5 } }, route.label),
            h('div', { style: { ...mutedStyle, fontSize: 12 } }, route.description),
            h('div', { style: tinyStyle }, resolvedText),
          ),
          h(
            'div',
            { style: { flex: '0 1 340px', minWidth: 220, maxWidth: 360 } },
            h(ModelSelect, {
              value: pairKey(current.provider, current.model),
              options: allowed,
              allowEmpty: false,
              label: `${route.label} 档位模型`,
              onChange: (value) => setRouteModel(route.id, value),
              disabled: saving,
            }),
          ),
        )
      })

      const customRows = routes.map((route) => {
        const current = draft.customRoutes?.[route.id] || { provider: '', model: '' }
        return h(
          'div',
          {
            key: route.id,
            style: {
              borderTop: '1px solid rgba(128,128,128,0.18)',
              paddingTop: 10,
              display: 'flex',
              gap: 12,
              alignItems: 'center',
              flexWrap: 'wrap',
            },
          },
          h(
            'div',
            { style: { flex: '1 1 260px', minWidth: 0 } },
            h('strong', { style: { fontSize: 13 } }, route.label),
            h('div', { style: tinyStyle }, route.description),
          ),
          h(
            'div',
            { style: { flex: '0 1 340px', minWidth: 220, maxWidth: 360 } },
            h(ModelSelect, {
              value: current.provider && current.model ? pairKey(current.provider, current.model) : '',
              options: allowed,
              allowEmpty: true,
              label: `${route.label} 自定义模型`,
              onChange: (value) => setCustomModel(route.id, value),
              disabled: saving,
            }),
          ),
        )
      })

      const enforcementRows = enforcementModes.map((item) => {
        const checked = draft.mode === item.id
        return h(
          'label',
          {
            key: item.id,
            style: {
              display: 'flex',
              alignItems: 'flex-start',
              gap: 9,
              padding: '8px 10px',
              borderRadius: 8,
              border: checked ? '1px solid var(--dsh-accent-color, #4f7cff)' : '1px solid rgba(128,128,128,0.22)',
              background: checked ? 'rgba(79,124,255,0.10)' : 'transparent',
              cursor: 'pointer',
            },
          },
          h('input', {
            type: 'radio',
            name: 'subagent-router-enforcement',
            checked,
            disabled: saving,
            onChange: () => updateDraft({ mode: item.id }),
            style: { marginTop: 3 },
          }),
          h(
            'span',
            null,
            h('strong', { style: { display: 'block', fontSize: 13 } }, item.label),
            h('span', { style: { ...tinyStyle, display: 'block' } }, item.description),
          ),
        )
      })

      return h(
        'section',
        { style: pageStyle, 'data-dsh-subagent-router-settings': 'true' },
        header,
        noticeNode,
        h(
          'div',
          { style: { ...mutedStyle, fontSize: 12.5 } },
          whitelistOk
            ? `子代理模型白名单：${allowed.length} 个可选路由。所有下拉选项都来自当前白名单；首选模型不在白名单时，路由器会按“先更强、后更弱”的相邻档位自动回落。`
            : `子代理模型白名单当前不可用（service=${data.whitelist?.service || 'unknown'}），路由器不会拦截调用；修复白名单后自动恢复。`,
        ),
        h(
          'div',
          { style: cardStyle },
          h('div', null, h('strong', { style: { fontSize: 14.5 } }, '运行模式'), h('p', { style: { ...mutedStyle, marginTop: 4 } }, activeMode ? activeMode.description : '选择成本与质量的取舍策略。')),
          h('div', { role: 'radiogroup', 'aria-label': '运行模式', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 } }, modeCards),
        ),
        h(
          'div',
          { style: cardStyle },
          h('div', null, h('strong', { style: { fontSize: 14.5 } }, '五档任务与推荐模型'), h('p', { style: { ...mutedStyle, marginTop: 4 } }, '这五档是所有运行模式共用的模型阶梯。智能均衡直接按此映射；极致省钱向下取档，质量优先向上取档，全力旗舰全部使用第 5 档。')),
          routeRows,
        ),
        draft.runtimeMode === 'custom'
          ? h(
              'div',
              { style: cardStyle },
              h('div', null, h('strong', { style: { fontSize: 14.5 } }, '自定义映射'), h('p', { style: { ...mutedStyle, marginTop: 4 } }, '仅在“自定义”运行模式下生效：为每个任务档位指定具体模型。选择“跟随推荐档位”则使用上方该档位的模型；未指定或模型不可用时按相邻档位回落。')),
              customRows,
            )
          : null,
        h(
          'div',
          { style: cardStyle },
          h('div', null, h('strong', { style: { fontSize: 14.5 } }, '执行方式')),
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13.5 } },
            h('input', {
              type: 'checkbox',
              checked: draft.enabled,
              disabled: saving,
              onChange: (event) => updateDraft({ enabled: event.target.checked }),
            }),
            h('span', null, '启用子智能体路由（关闭后只保留本设置页，不再提示或拦截分发）'),
          ),
          h('div', { role: 'radiogroup', 'aria-label': '执行方式', style: { display: 'flex', flexDirection: 'column', gap: 8 } }, enforcementRows),
          h('p', { style: { ...mutedStyle, margin: 0 } }, '若调用方已经显式传入 provider 或 model，路由器一律尊重；未命中任何关键词的调用也不拦截，交给系统默认子代理路由。'),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', paddingTop: 2 } },
          h('button', { type: 'button', style: buttonStyle(true, saving || loading), disabled: saving || loading, onClick: save }, saving ? '保存并生效中…' : '保存并生效'),
          h('button', { type: 'button', style: buttonStyle(false, saving || loading), disabled: saving || loading, onClick: () => { setDraft(draftFromConfig(data.config)); setNotice({ kind: 'ok', text: '已撤销未保存的更改' }) } }, '撤销未保存更改'),
          h('button', { type: 'button', style: buttonStyle(false, saving || loading), disabled: saving || loading, onClick: () => { setDraft(draftFromConfig(data.defaultConfig)); setNotice({ kind: 'ok', text: '已填入推荐默认值（智能均衡、拒绝并提示、五档推荐模型）；点击“保存并生效”后生效' }) } }, '恢复推荐默认'),
          h('button', { type: 'button', style: buttonStyle(false, loading), disabled: loading, onClick: () => load(true) }, '重新读取'),
        ),
        h(
          'p',
          { style: { ...tinyStyle, margin: 0 } },
          '保存会通过 DSH 配置编辑器写入当前 profile 并热重载插件；配置已自动保存为快照，改错了可用快照回退。',
        ),
      )
    }

    // 插件详情页「设置」里的附加设置只属于本插件；其它插件的详情页不渲染本组件。
    function RouterBundleSettings({ subject }) {
      if (!subject || subject.kind !== 'bundle' || subject.pkg?.name !== 'dsh-subagent-router') return null
      return h(RouterSettingsSection)
    }

    function apply(ctx) {
      if (!ctx?.slots?.inject) return
      ctx.slots.inject('plugins.bundle.settings', () =>
        ctx.slots.register(
          {
            name: 'plugins.bundle.settings',
            id: 'subagent-router',
            order: 10,
            label: '子智能体路由',
          },
          RouterBundleSettings,
        ),
      )
    }

    module.exports.apply = apply
    module.exports.inject = ['slots']
    return module.exports
  },
})
