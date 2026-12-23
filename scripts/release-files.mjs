import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { auditPrivacy } from './release-privacy.mjs'

export const repositoryRoot = fileURLToPath(new URL('../', import.meta.url))
export const requiredDocuments = ['README.md', 'LICENSE', 'CONTRIBUTING.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md']
export const manifests = ['package.json', 'apps/daemon/package.json', 'apps/web/package.json', 'packages/shared/package.json']

const roots = [
  ...requiredDocuments, ...manifests, '.gitattributes', '.gitignore', '.node-version', '.nvmrc',
  'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json', '.github/workflows/ci.yml', '.github/workflows/release.yml',
  '.githooks/pre-commit',
  'apps/daemon/src', 'apps/daemon/tsconfig.json', 'apps/web/src', 'apps/web/test',
  'apps/web/index.html', 'apps/web/tsconfig.json', 'apps/web/vite.config.ts',
  'apps/web/tailwind.config.cjs', 'apps/web/tailwind-colors.cjs', 'apps/web/postcss.config.cjs',
  'packages/shared/src', 'packages/shared/tsconfig.json', 'scripts',
  'integrations/hermes', 'docs/hermes-bridge.md', 'docs/vps-deployment.md', 'docs/releases-and-updates.md',
  'docs/agent-activity.md', 'docs/agent-communication.md', 'docs/agent-prompts.md',
  'docs/agent-soul.md', 'docs/chat-commands.md', 'docs/desktop-notifications.md', 'docs/project-chat.md',
  'docs/roles-and-tasks.md', 'docs/subagents.md', 'docs/widgets.md', 'docs/project-files.md', 'docs/brand/README.md',
  'docs/brand/canvyard-logo.png', 'apps/web/public/brand/canvyard-icon-512.png',
  'docs/images/agentboxes.jpg', 'docs/images/dashboard.jpg',
  'apps/web/public/brand/canvyard-logo-96.png', 'apps/web/public/brand/apple-touch-icon.png',
  'apps/web/public/brand/favicon-32.png',
  'apps/web/public/fonts/ShantellSans.ttf', 'apps/web/public/fonts/OFL.txt',
]

const sourceExtension = /\.(?:[cm]?js|tsx?|css|html|json|md|ya?ml|py)$/
const privateDirectory = /^(?:node_modules|dist|coverage|artifacts?|qa|screenshots?|backups?)$/i
const privateFilename = /(?:^|[._-])(?:backup|private|secret|log|snapshot|screenshot)(?:[._-]|$)/i

export function releaseFiles(root = repositoryRoot) {
  const files = new Set()

  function visit(relative, explicit) {
    const absolute = join(root, relative)
    let stat
    try {
      stat = lstatSync(absolute)
    } catch (error) {
      if (error.code === 'ENOENT') return
      throw error
    }
    if (stat.isSymbolicLink()) return
    if (stat.isDirectory()) {
      for (const entry of readdirSync(absolute)) {
        if (entry.startsWith('.') || privateDirectory.test(entry) || privateFilename.test(entry)) continue
        visit(`${relative}/${entry}`, false)
      }
    } else if (stat.isFile() && (explicit || sourceExtension.test(relative))) {
      files.add(relative)
    }
  }

  for (const relative of roots) {
    // Every explicit path also needs real directory ancestors.
    const directories = relative.split('/').slice(0, -1)
    let ancestor = root
    if (directories.every((part) => {
      ancestor = join(ancestor, part)
      return lstatSync(ancestor, { throwIfNoEntry: false })?.isDirectory()
    })) visit(relative, true)
  }
  return [...files].sort()
}

const secretTypes = [
  [/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/, 'private key'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/, 'AWS access key ID'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/, 'GitHub token'],
  [/\b(?:sk-ant-api\d{2}-|sk-(?:proj|svcacct)-)[A-Za-z0-9_-]{24,}\b/, 'provider API key'],
  [/\bxox[baprs]-[A-Za-z0-9-]{20,}\b/, 'Slack token'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{20,}\b/, 'signed JWT'],
]

export function auditRelease(root = repositoryRoot, files = releaseFiles(root), readSource = file => readFileSync(join(root, file))) {
  // Run privacy first so later diagnostics cannot expose a protected filename.
  // Explicit private paths are rejected below, without reading their contents.
  const publicFiles = files.filter((relative) => !relative.split('/').includes('.private'))
  const privacyIssues = auditPrivacy(root, publicFiles, process.env, readSource)
  if (privacyIssues.length) return privacyIssues
  const issues = []
  const included = new Set(files)
  for (const relative of [...requiredDocuments, ...manifests, 'pnpm-lock.yaml']) {
    if (!included.has(relative)) issues.push(`${relative}: missing required release file`)
  }
  for (const [fileIndex, relative] of files.entries()) {
    if (relative.split('/').includes('.private')) {
      issues.push(`Release file #${fileIndex + 1}: private deployment files cannot be released (path withheld)`)
      continue
    }
    const filenameSecret = secretTypes.find(([pattern]) => pattern.test(relative))
    if (filenameSecret) {
      issues.push(`Release file #${fileIndex + 1}: possible ${filenameSecret[1]} in filename (details withheld)`)
      continue
    }
    if (relative.endsWith('.png')) continue
    const source = readSource(relative).toString('utf8')
    if (manifests.includes(relative)) {
      try {
        if (JSON.parse(source).license !== 'MIT') issues.push(`${relative}: expected MIT license`)
      } catch {
        issues.push(`${relative}: invalid JSON`)
      }
    }
    for (const [index, line] of source.split('\n').entries()) {
      if (relative === 'pnpm-lock.yaml' && /^  ['"]?(?:@tldraw\/[^@\s]+|tldraw|lightningcss(?:-[^@\s]+)?|graceful-fs)@/.test(line)) {
        issues.push(`${relative}:${index + 1}: excluded dependency`)
      }
      for (const [pattern, description] of secretTypes) {
        if (pattern.test(line)) issues.push(`${JSON.stringify(relative)}:${index + 1}: possible ${description}`)
      }
    }
  }
  return issues
}
