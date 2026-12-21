import { dropdownControlClassName, dropdownItemClassName, dropdownSelectedItemClassName, dropdownUnselectedItemClassName, dropdownTriggerClassName } from '../../ui/dropdownStyles'
import { useEffect, useId, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { DropdownPopover } from '../../ui/DropdownPopover'
import { useDraggablePopover } from '../../ui/useDraggablePopover'
import { ArrowRightLeft, Check, ChevronDown, GripVertical, Loader2, RefreshCw, X, Zap } from 'lucide-react'
import { stopEventPropagation, useValue } from '../../canvas/engine/index.ts'
import { CLI_PROVIDERS, CLI_PROVIDER_LABELS, EMPTY_EXECUTION_SETTINGS, type AgentExecutionSettings, type AgentSession } from '@canvyard/shared'
import { api } from '../../api/rest'
import { activeWorkspaceAtom, localAgentsAtom, modelCatalogsAtom } from '../../state/appState'
import { HermesProfileField } from './HermesProfileField'
import { CliQuotaPanel } from './CliQuotaPanel'

const effortLabel = (id: string) => id === 'xhigh' ? 'Extra high' : id ? id[0]!.toUpperCase() + id.slice(1) : 'Default'

export function AgentExecutionPicker({ value: primary, fallback = EMPTY_EXECUTION_SETTINGS, active, disabled = false, onChange: onPrimaryChange, onChangeFallback }: {
  value: AgentExecutionSettings; fallback?: AgentExecutionSettings; active?: AgentSession | undefined; disabled?: boolean
  onChange: (settings: AgentExecutionSettings) => void; onChangeFallback?: (settings: AgentExecutionSettings) => void
}) {
  const [mode, setMode] = useState<'primary' | 'fallback'>('primary')
  const value = mode === 'fallback' ? fallback : primary
  const onChange = (settings: AgentExecutionSettings) => mode === 'fallback' ? onChangeFallback?.(settings) : onPrimaryChange(settings)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [custom, setCustom] = useState('')
  const button = useRef<HTMLButtonElement>(null)
  const request = useRef(0)
  const heading = useId()
  const drag = useDraggablePopover('agent-model-picker-position:v1')
  const agents = useValue('installed CLIs', () => localAgentsAtom.get(), [])
  const workspace = useValue('model picker workspace', () => activeWorkspaceAtom.get(), [])
  const profile = value.provider === 'hermes' ? value.hermesProfile || workspace?.hermesProfile || '' : ''
  const key = `${profile}:${workspace?.id}:${workspace?.projectDir ?? ''}:${value.provider}`
  const catalog = useValue('CLI model catalog', () => modelCatalogsAtom.get()[key], [key])
  const selectedModel = catalog?.models.find(model => model.id === value.model || model.reasoningEfforts.some(effort => effort.modelId === value.model))
  const providerName = value.provider ? CLI_PROVIDER_LABELS[value.provider] : 'Choose agent'
  const displayed = active?.usingFallback ? { provider: active.cliProvider as AgentExecutionSettings['provider'], model: active.model ?? '', reasoningEffort: active.reasoningEffort ?? '', hermesProfile:active.hermesProfile ?? '' } : primary
  const displayProfile = displayed.provider === 'hermes' ? displayed.hermesProfile || workspace?.hermesProfile || '' : ''
  const displayKey = `${displayProfile}:${workspace?.id}:${workspace?.projectDir ?? ''}:${displayed.provider}`
  const displayCatalog = useValue('displayed CLI model', () => modelCatalogsAtom.get()[displayKey], [displayKey])
  const displayModel = displayCatalog?.models.find(model => model.id === displayed.model || model.reasoningEfforts.some(effort => effort.modelId === displayed.model))
  const displayProvider = displayed.provider ? CLI_PROVIDER_LABELS[displayed.provider] : 'Choose agent'
  const displayName = displayed.provider === 'hermes' && !displayed.model && workspace?.hermesModel ? workspace.hermesModel : displayed.model ? displayModel?.name ?? displayed.model : displayed.provider ? `${displayProvider} default` : displayProvider
  const duplicate = Boolean(fallback.provider && fallback.provider === primary.provider && fallback.model === primary.model && (fallback.provider !== 'hermes' || (fallback.hermesProfile || workspace?.hermesProfile || '') === (primary.hermesProfile || workspace?.hermesProfile || '')))

  const load = async (refresh = false) => {
    const id = ++request.current
    setError(null)
    if (!workspace || !value.provider) { setLoading(false); return }
    if (!refresh && modelCatalogsAtom.get()[key]) { setLoading(false); return }
    setLoading(true)
    try {
      const result = await api.listModels(workspace.id, value.provider, refresh, profile)
      if (request.current === id) modelCatalogsAtom.update(previous => ({ ...previous, [key]: result }))
    } catch (err) { if (request.current === id) setError(err instanceof Error ? err.message : 'Unable to load models') }
    finally { if (request.current === id) setLoading(false) }
  }

  useEffect(() => {
    if (!open && !value.model) return
    void load()
    setSearch('')
    return () => { request.current++ }
    // The catalog key contains both workspace scope and CLI provider.
  }, [open, key, Boolean(value.model), mode])

  useEffect(() => { if (disabled) setOpen(false) }, [disabled])

  return <Popover.Root open={open} onOpenChange={next => { if (next) setMode('primary'); setOpen(next) }}>
    <Popover.Trigger asChild>
      <button ref={button} type="button" data-testid="agent-model-picker" aria-label={`${active?.usingFallback ? 'Using fallback. ' : ''}Model and reasoning: ${displayName}, ${effortLabel(displayed.reasoningEffort)}`} aria-haspopup="dialog" aria-expanded={open} disabled={disabled || agents === null}
        title={`${active?.usingFallback ? 'Using fallback · ' : ''}${displayProvider} · ${displayName} · ${displayed.reasoningEffort ? effortLabel(displayed.reasoningEffort) : 'CLI default reasoning'}${fallback.provider ? `\nFallback: ${CLI_PROVIDER_LABELS[fallback.provider]} · ${fallback.model || 'CLI default'}` : '\nNo quota fallback configured'}`}
        onPointerDown={stopEventPropagation} onDoubleClick={stopEventPropagation} onKeyDownCapture={stopEventPropagation} onWheelCapture={stopEventPropagation}
        onTouchStart={stopEventPropagation} onTouchEnd={stopEventPropagation}
        onClick={stopEventPropagation}
        className={`${dropdownControlClassName} ${dropdownTriggerClassName} max-w-full`}>
        {fallback.provider ? <ArrowRightLeft className={`h-3 w-3 shrink-0 ${active?.usingFallback ? 'text-amber-600' : 'text-indigo-500'}`} /> : <Zap className="h-3 w-3 shrink-0 fill-current" />}<span className="min-w-0 truncate">{displayed.provider === 'hermes' ? `Hermes${displayProfile ? ` · ${displayProfile}` : ''}` : displayName}</span>{displayed.provider && displayed.provider !== 'hermes' && <span className="shrink-0 border-l border-slate-200 pl-1.5 text-[10px] text-slate-400">{effortLabel(displayed.reasoningEffort)}</span>}<ChevronDown className="h-3 w-3 shrink-0 text-slate-400" />
      </button>
    </Popover.Trigger>
    <DropdownPopover ref={drag.ref} tabIndex={-1} role="dialog" aria-labelledby={heading} data-testid="agent-model-menu"
      onCanvasPointerDownOutside={() => setOpen(false)}
      style={{ maxHeight: 'min(600px, var(--radix-popover-content-available-height))', overflow: 'hidden' }}
      onPointerDown={stopEventPropagation} onDoubleClick={stopEventPropagation} onKeyDown={stopEventPropagation} onWheel={stopEventPropagation}
      onTouchStart={stopEventPropagation} onTouchEnd={stopEventPropagation}
      className="relative flex w-[350px] flex-col">
      <div {...drag.handleProps} data-testid="agent-model-menu-drag-handle" className="flex shrink-0 touch-none cursor-grab select-none items-center gap-2 border-b border-slate-100 px-4 py-3 active:cursor-grabbing">
        <button type="button" data-popover-move aria-label="Move model picker" title="Drag to move, or use arrow keys when focused. Hold Shift for larger steps." className="touch-none cursor-grab rounded p-1 text-slate-400 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-indigo-500 active:cursor-grabbing"><GripVertical aria-hidden="true" className="h-3.5 w-3.5" /></button>
        <h2 id={heading} className="flex-1 text-xs font-semibold text-slate-900">Model & reasoning</h2>
        <button type="button" aria-label="Close model picker" onClick={() => { setOpen(false); button.current?.focus() }} className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-100"><X className="h-3.5 w-3.5" /></button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-2">
      {onChangeFallback && <div role="group" aria-label="Agent configuration" className="mx-3 mt-2 flex shrink-0 gap-1 rounded-lg bg-slate-100 p-1">{(['primary', 'fallback'] as const).map(target => <button key={target} type="button" aria-pressed={mode === target} onClick={() => setMode(target)} className={`flex-1 cursor-pointer rounded-md px-2 py-1 text-[11px] ${mode === target ? 'bg-white font-medium text-indigo-700 shadow-sm' : 'text-slate-500'}`}>{target === 'primary' ? 'Primary agent' : `Quota fallback${fallback.provider ? ' · On' : ' · Off'}`}</button>)}</div>}
      {mode === 'fallback' && <div className="flex shrink-0 items-center gap-2 px-4 pt-2"><p className="flex-1 text-[10px] leading-relaxed text-slate-500">Continue here when quota runs out, with the same context and SOUL.md. Return to primary when its quota recovers, after the current turn.</p>{fallback.provider && <button type="button" onClick={() => onChangeFallback?.(EMPTY_EXECUTION_SETTINGS)} className="cursor-pointer text-[10px] text-rose-600">Disable fallback</button>}</div>}
      {mode === 'fallback' && duplicate && <p role="status" className="mx-4 mt-2 text-[10px] text-amber-700">Choose a different CLI or model. This target is already the primary agent.</p>}
      <div aria-label="CLI provider" className="mx-3 mt-3 flex shrink-0 gap-1 rounded-lg bg-slate-100 p-1">{CLI_PROVIDERS.map(provider => {
        const installed = agents?.some(agent => agent.id === provider && agent.installed)
        return <button type="button" key={provider} aria-pressed={value.provider === provider} disabled={!installed} title={installed ? CLI_PROVIDER_LABELS[provider] : `${CLI_PROVIDER_LABELS[provider]} is not installed`} onClick={() => onChange({ provider, model: '', reasoningEffort: '' })}
          className={`min-w-0 flex-1 cursor-pointer rounded-md px-2 py-1.5 text-[11px] disabled:opacity-40 ${value.provider === provider ? 'bg-white font-semibold text-indigo-700 shadow-sm' : 'text-slate-500'}`}>{provider === 'claude' ? 'Claude' : CLI_PROVIDER_LABELS[provider]}</button>
      })}</div>
      {value.provider === 'hermes' && <div className="mx-4 mt-3"><HermesProfileField value={value.hermesProfile ?? ''} inherited={workspace?.hermesProfile ?? ''} onChange={hermesProfile => onChange({...value,hermesProfile,model:'',reasoningEffort:''})} disabled={disabled} /></div>}
      {value.provider && workspace && <CliQuotaPanel key={key} workspaceId={workspace.id} projectDir={workspace.projectDir} provider={value.provider} />}
      {!value.provider ? <p className="p-4 text-xs text-slate-500">Choose an installed CLI to see its models.</p> : <>
        <div className="flex shrink-0 items-center gap-2 px-3 pt-3"><input aria-label="Search models" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search models…" className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500" /><button type="button" aria-label="Refresh models" disabled={loading} onClick={() => void load(true)} className="cursor-pointer rounded-lg p-2 text-slate-400 hover:bg-slate-100">{loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}</button></div>
        <div className="min-h-12 flex-1 overflow-y-auto py-1" role="group" aria-label="Models">
          <button type="button" aria-pressed={!value.model} onClick={() => onChange({ ...value, model: '', reasoningEffort: '' })} className={`${dropdownItemClassName} ${!value.model ? dropdownSelectedItemClassName : dropdownUnselectedItemClassName}`}><span>{value.provider === 'hermes' ? 'Project / Hermes default' : 'CLI default'}<span className="mt-0.5 block text-[10px] text-slate-400">{value.provider === 'hermes' ? workspace?.hermesModel ? `Project model: ${workspace.hermesModel}` : 'Use the model configured in Hermes' : 'Use your local CLI configuration'}</span></span>{!value.model && <Check className="h-3.5 w-3.5 text-indigo-600" />}</button>
          {catalog?.models.filter(model => `${model.name} ${model.id}`.toLowerCase().includes(search.toLowerCase())).map(model => <button key={model.id} type="button" aria-pressed={selectedModel?.id === model.id} onClick={() => onChange({ ...value, model: model.id, reasoningEffort: '' })} className={`${dropdownItemClassName} ${selectedModel?.id === model.id ? dropdownSelectedItemClassName : dropdownUnselectedItemClassName}`}><span className="min-w-0"><span className="block text-xs font-medium text-slate-800">{model.name}</span>{model.description && <span className="mt-0.5 line-clamp-2 block text-[10px] leading-relaxed text-slate-400">{model.description}</span>}</span>{selectedModel?.id === model.id && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600" />}</button>)}
          {loading && !catalog && <p role="status" className="p-3 text-xs text-slate-400">Reading models from {providerName}…</p>}
        </div>
        {selectedModel && <div className="shrink-0 border-t border-slate-100 px-4 py-3"><p className="mb-2 text-[10px] font-medium text-slate-500">Reasoning effort</p><div role="group" aria-label="Reasoning effort" className="flex flex-wrap gap-1"><button type="button" aria-pressed={!value.reasoningEffort} onClick={() => onChange({ ...value, reasoningEffort: '' })} className={`cursor-pointer rounded-md px-2 py-1 text-[10px] ${!value.reasoningEffort ? 'bg-indigo-100 font-semibold text-indigo-800' : 'bg-slate-50 text-slate-500'}`}>Default</button>{selectedModel.reasoningEfforts.map(effort => <button key={effort.id} type="button" title={effort.description} aria-pressed={value.reasoningEffort === effort.id} onClick={() => onChange({ ...value, model: effort.modelId ?? selectedModel.id, reasoningEffort: effort.id })} className={`cursor-pointer rounded-md px-2 py-1 text-[10px] ${value.reasoningEffort === effort.id ? 'bg-indigo-100 font-semibold text-indigo-800' : 'bg-slate-50 text-slate-500'}`}>{effortLabel(effort.id)}</button>)}</div>{!selectedModel.reasoningEfforts.length && <p className="mt-2 text-[10px] text-slate-400">This model does not advertise configurable reasoning.</p>}</div>}
        <details className="shrink-0 border-t border-slate-100 px-4 py-2"><summary className="cursor-pointer text-[10px] text-slate-400">Custom model ID</summary><div className="mt-2 flex gap-2"><input aria-label="Custom model ID" value={custom} onChange={event => setCustom(event.target.value)} placeholder="Exact CLI model ID" className="min-w-0 flex-1 rounded border border-slate-200 px-2 py-1 text-xs" /><button type="button" disabled={!/^[a-zA-Z0-9][a-zA-Z0-9._:/\[\]-]{0,199}$/.test(custom)} onClick={() => { onChange({ ...value, model: custom, reasoningEffort: '' }); setCustom('') }} className="cursor-pointer text-xs text-indigo-600 disabled:opacity-40">Use</button></div></details>
        {(error || catalog?.warning) && <p role="status" className="shrink-0 border-t border-amber-100 bg-amber-50 px-4 py-2 text-[10px] text-amber-800">{error || catalog?.warning}</p>}
      </>}
      </div>
      <button {...drag.handleProps} type="button" data-popover-resize data-testid="agent-model-menu-resize" aria-label="Resize model picker"
        title="Drag to resize, or use arrow keys when focused. Hold Shift for larger steps."
        className="absolute bottom-0 right-0 z-20 h-5 w-5 touch-none cursor-nwse-resize rounded-br-xl text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500">
        <span aria-hidden="true" className="pointer-events-none absolute bottom-1 right-1 h-2 w-2 rounded-br border-b-2 border-r-2 border-current" />
      </button>
    </DropdownPopover>
  </Popover.Root>
}
