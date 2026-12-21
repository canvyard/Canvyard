import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const policyFile = '.private/release-privacy.json'
const policyVariable = 'CANVYARD_RELEASE_PRIVACY_POLICY'
const normalize = (value) => value.normalize('NFKC').toLowerCase()

function parsePolicy(source) {
  if (Buffer.byteLength(source) > 256_000) throw new Error('Invalid privacy policy')
  const policy = JSON.parse(source)
  if (policy?.version !== 1 || !Array.isArray(policy.forbiddenLiterals) || !policy.forbiddenLiterals.length
    || policy.forbiddenLiterals.some((value) => typeof value !== 'string' || value.trim() !== value
      || value.length < 4 || value.length > 512 || /[\r\n\0]/.test(value))) {
    throw new Error('Invalid privacy policy')
  }
  return policy.forbiddenLiterals.map(normalize)
}

/** Local identifiers stay in an ignored file or a CI secret, never in public rules. */
export function auditPrivacy(root, files, environment = process.env, readSource = file => readFileSync(join(root, file))) {
  const issues = [], literals = []
  const local = join(root, policyFile)
  if (existsSync(local)) {
    try { literals.push(...parsePolicy(readFileSync(local, 'utf8'))) }
    catch { issues.push('Release privacy policy: invalid local policy (details withheld)') }
  } else if (existsSync(join(root, '.private'))) {
    issues.push('Release privacy policy: missing local policy for this private checkout')
  }
  const ciPolicy = environment[policyVariable] ?? environment.AGENTBOX_RELEASE_PRIVACY_POLICY ?? environment.TILEFLOCK_RELEASE_PRIVACY_POLICY
  if (ciPolicy !== undefined) {
    try { literals.push(...parsePolicy(ciPolicy)) }
    catch { issues.push('Release privacy policy: invalid CI policy (details withheld)') }
  }
  // Avoid scanning with only part of an intended policy.
  if (issues.length) return issues

  const protectedValues = [...new Set(literals)].sort((a, b) => b.length - a.length)
  const hasPrivateLiteral = (text) => {
    const normalized = normalize(text)
    return protectedValues.some((value) => normalized.includes(value))
  }
  for (const [fileIndex, relative] of files.entries()) {
    // A filename can itself contain an identifier. Use inventory positions in
    // diagnostics so neither filenames nor matched data leak into CI output.
    const location = `Release file #${fileIndex + 1}`
    if (hasPrivateLiteral(relative)) issues.push(`${location}: private deployment reference in filename`)
    const source = readSource(relative).toString('utf8')
    for (const [index, line] of source.split('\n').entries()) {
      const categories = new Set()
      if (hasPrivateLiteral(line)) categories.add('private deployment reference')
      for (const [, username] of line.matchAll(/\/(?:Users|home)\/([^/\s"'`<>]+)/g)) {
        if (!/^(?:USER|USERNAME|YOUR_USER|<[^>]+>|\$\{?\w+\}?|example)$/i.test(username)) categories.add('personal home path')
      }
      for (const [host] of line.matchAll(/\b(?:[a-z0-9-]+\.)+[a-z0-9-]+\.ts\.net\b/gi)) {
        if (!host.toLowerCase().endsWith('.example.ts.net') && host.toLowerCase() !== 'your-vps.your-tailnet.ts.net') categories.add('personal tailnet hostname')
      }
      for (const [, second] of line.matchAll(/\b100\.(\d{1,3})\.\d{1,3}\.\d{1,3}\b/g)) {
        if (Number(second) >= 64 && Number(second) <= 127) categories.add('tailnet IP address')
      }
      for (const category of categories) issues.push(`${location}:${index + 1}: ${category} (content withheld)`)
    }
  }
  return issues
}
