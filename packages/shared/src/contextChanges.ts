import type { EffectiveContext } from './domain.ts'

export interface ContextDiffChunk {
  kind: 'unchanged' | 'added' | 'removed' | 'omitted'
  lines: string[]
  oldLine: number | null
  newLine: number | null
  omitted: number
}
export interface ContextSourceChange {
  id: string
  scope: 'project' | 'pane' | 'role' | 'requirements' | 'combined'
  label: string
  previousLabel: string | null
  previousPath: string | null
  currentPath: string | null
  kind: 'added' | 'removed' | 'changed'
  addedLines: number
  removedLines: number
  formattingOnly: boolean
  coarse: boolean
  chunks: ContextDiffChunk[]
}
export interface ContextChanges {
  sources: ContextSourceChange[]
  metadata: { label: string; before: string; after: string }[]
  addedLines: number
  removedLines: number
  combinedMarkdownChanged: boolean
}

const linesOf = (text: string): string[] => {
  if (!text) return []
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** Unique common lines anchor large documents; small gaps use bounded LCS. */
export function diffContextLines(before: string, after: string): { chunks: ContextDiffChunk[]; coarse: boolean } {
  const oldLines = linesOf(before), newLines = linesOf(after)
  const chunks: ContextDiffChunk[] = []
  let oldLine = 1, newLine = 1, coarse = false
  const push = (kind: 'unchanged' | 'added' | 'removed', line: string) => {
    const last = chunks.at(-1)
    if (last?.kind === kind) last.lines.push(line)
    else chunks.push({ kind, lines: [line], oldLine: kind === 'added' ? null : oldLine, newLine: kind === 'removed' ? null : newLine, omitted: 0 })
    if (kind !== 'added') oldLine++
    if (kind !== 'removed') newLine++
  }
  const range = (a: number, endA: number, b: number, endB: number, depth: number): void => {
    while (a < endA && b < endB && oldLines[a] === newLines[b]) { push('unchanged', oldLines[a++]!); b++ }
    let tail = 0
    while (a < endA && b < endB && oldLines[endA - 1] === newLines[endB - 1]) { endA--; endB--; tail++ }
    const n = endA - a, m = endB - b
    if (!n) for (let j = b; j < endB; j++) push('added', newLines[j]!)
    else if (!m) for (let i = a; i < endA; i++) push('removed', oldLines[i]!)
    else if (n * m <= 250_000) {
      const width = m + 1, table = new Uint32Array((n + 1) * width)
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
        table[i * width + j] = oldLines[a + i] === newLines[b + j]
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!)
      }
      let i = 0, j = 0
      while (i < n || j < m) {
        if (i < n && j < m && oldLines[a + i] === newLines[b + j]) { push('unchanged', oldLines[a + i++]!); j++ }
        else if (i < n && (j === m || table[(i + 1) * width + j]! >= table[i * width + j + 1]!)) push('removed', oldLines[a + i++]!)
        else push('added', newLines[b + j++]!)
      }
    } else {
      const occurrences = (lines: string[], start: number, end: number) => {
        const found = new Map<string, number>()
        for (let i = start; i < end; i++) found.set(lines[i]!, found.has(lines[i]!) ? -1 : i)
        return found
      }
      const left = occurrences(oldLines, a, endA), right = occurrences(newLines, b, endB)
      const candidates = [...left].flatMap(([line, i]) => { const j = right.get(line); return i >= 0 && j !== undefined && j >= 0 ? [{ a: i, b: j }] : [] })
      const tails: number[] = [], previous = new Int32Array(candidates.length).fill(-1)
      candidates.forEach((point, index) => {
        let low = 0, high = tails.length
        while (low < high) { const mid = (low + high) >>> 1; if (candidates[tails[mid]!]!.b < point.b) low = mid + 1; else high = mid }
        if (low) previous[index] = tails[low - 1]!
        tails[low] = index
      })
      const anchors: { a: number; b: number }[] = []
      for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]!) anchors.push(candidates[i]!)
      anchors.reverse()
      if (!anchors.length || depth >= 32) {
        // Exact old/new blocks, with an explicit coarse flag; never allocate an unbounded matrix.
        coarse = true
        for (let i = a; i < endA; i++) push('removed', oldLines[i]!)
        for (let j = b; j < endB; j++) push('added', newLines[j]!)
      } else {
        let i = a, j = b
        for (const point of anchors) { range(i, point.a, j, point.b, depth + 1); push('unchanged', oldLines[point.a]!); i = point.a + 1; j = point.b + 1 }
        range(i, endA, j, endB, depth + 1)
      }
    }
    for (let i = endA; i < endA + tail; i++) push('unchanged', oldLines[i]!)
  }
  range(0, oldLines.length, 0, newLines.length, 0)
  return { chunks, coarse }
}

function showChangedRegions(chunks: ContextDiffChunk[]): ContextDiffChunk[] {
  if (!chunks.some(chunk => chunk.kind !== 'unchanged')) return []
  return chunks.flatMap((chunk, index) => {
    if (chunk.kind !== 'unchanged' || chunk.lines.length <= 6) return [chunk]
    const leading = index === 0, trailing = index === chunks.length - 1
    const head = leading ? 0 : 3, tail = trailing ? 0 : 3
    const omitted: ContextDiffChunk = {kind:'omitted',lines:[],oldLine:null,newLine:null,omitted:chunk.lines.length-head-tail}
    return [
      ...(head ? [{...chunk,lines:chunk.lines.slice(0,head)}] : []), omitted,
      ...(tail ? [{...chunk,lines:chunk.lines.slice(-tail),oldLine:chunk.oldLine!+chunk.lines.length-tail,newLine:chunk.newLine!+chunk.lines.length-tail}] : []),
    ]
  })
}

interface Source { label: string; path: string | null; content: string }
export function compareAgentContext(before: EffectiveContext, after: EffectiveContext): ContextChanges {
  const sources: ContextSourceChange[] = [], metadata: ContextChanges['metadata'] = []
  const compare = (id: string, scope: ContextSourceChange['scope'], old: Source | null, current: Source | null) => {
    if (!old && !current || old && current && old.label === current.label && old.path === current.path && old.content === current.content) return
    const diff = diffContextLines(old?.content ?? '', current?.content ?? '')
    const addedLines = diff.chunks.filter(chunk => chunk.kind === 'added').reduce((sum, chunk) => sum + chunk.lines.length, 0)
    const removedLines = diff.chunks.filter(chunk => chunk.kind === 'removed').reduce((sum, chunk) => sum + chunk.lines.length, 0)
    sources.push({ id, scope, label: (current ?? old)!.label, previousLabel: old?.label ?? null,
      previousPath: old?.path ?? null, currentPath: current?.path ?? null, kind: !old ? 'added' : !current ? 'removed' : 'changed',
      addedLines, removedLines, coarse: diff.coarse, formattingOnly: Boolean(old && current && old.content !== current.content && !addedLines && !removedLines), chunks: showChangedRegions(diff.chunks) })
  }
  const projectFiles = (context: EffectiveContext) => context.projectSources ?? [{ name: 'CONTEXT.md', path: context.workspaceContextPath, content: context.workspaceContext }]
  const oldFiles = new Map(projectFiles(before).map(file => [file.name, file])), newFiles = new Map(projectFiles(after).map(file => [file.name, file]))
  for (const name of new Set([...oldFiles.keys(), ...newFiles.keys()])) {
    const old = oldFiles.get(name), current = newFiles.get(name)
    compare(`project:${name}`, 'project', old ? { label: name, path: old.path, content: old.content } : null, current ? { label: name, path: current.path, content: current.content } : null)
  }
  const oldOrder = [...oldFiles.keys()].filter(name => newFiles.has(name)), newOrder = [...newFiles.keys()].filter(name => oldFiles.has(name))
  if (oldOrder.join('\n') !== newOrder.join('\n')) metadata.push({ label: 'Project source order', before: oldOrder.join(' → '), after: newOrder.join(' → ') })
  const pane = (context: EffectiveContext): Source | null => context.frameId ? { label: context.frameName ?? 'Pane', path: context.subcontextPath, content: context.subcontext ?? '' } : null
  if (before.frameId === after.frameId) compare('pane', 'pane', pane(before), pane(after))
  else { compare('pane:previous', 'pane', pane(before), null); compare('pane:current', 'pane', null, pane(after)) }
  const role = (context: EffectiveContext): Source | null => context.rolePreset ? { label: context.rolePreset.name, path: null, content: context.rolePreset.instructions } : null
  compare('role', 'role', role(before), role(after))
  if (before.rolePreset?.id !== after.rolePreset?.id) metadata.push({ label: 'Role preset', before: before.rolePreset?.name ?? '', after: after.rolePreset?.name ?? '' })
  else if (before.rolePreset && after.rolePreset && before.rolePreset.revision !== after.rolePreset.revision) metadata.push({ label: 'Role revision', before: String(before.rolePreset.revision), after: String(after.rolePreset.revision) })
  compare('requirements', 'requirements', before.agentRequirements ? { label: 'SOUL.md', path: before.agentSoulPath ?? null, content: before.agentRequirements } : null, after.agentRequirements ? { label: 'SOUL.md', path: after.agentSoulPath ?? null, content: after.agentRequirements } : null)
  if (before.workspaceDir !== after.workspaceDir) metadata.push({ label: 'Working folder', before: before.workspaceDir, after: after.workspaceDir })
  if (before.agentName !== after.agentName) metadata.push({ label: 'Agent name', before: before.agentName, after: after.agentName })
  if (before.combinedMarkdown !== after.combinedMarkdown && !sources.some(source => source.addedLines || source.removedLines)) {
    compare('combined', 'combined', {label:'Generated combined Markdown',path:null,content:before.combinedMarkdown}, {label:'Generated combined Markdown',path:null,content:after.combinedMarkdown})
  }
  return { sources, metadata, addedLines: sources.reduce((sum, source) => sum + source.addedLines, 0), removedLines: sources.reduce((sum, source) => sum + source.removedLines, 0), combinedMarkdownChanged: before.combinedMarkdown !== after.combinedMarkdown }
}
