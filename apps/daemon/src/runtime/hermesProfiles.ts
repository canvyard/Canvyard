import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { HermesProfileSchema, type HermesProfileInfo } from '@canvyard/shared'
import { HttpError } from '../errors'

const identityFiles = ['config.yaml', '.env', 'SOUL.md', 'profile.yaml', 'auth.json', 'state.db']
const exists = (file: string) => { try { return fs.statSync(file).isFile() } catch { return false } }
const marker = (file: string) => { try { return fs.lstatSync(file).isSymbolicLink() || exists(file) } catch { return false } }
const directory = (file: string) => { try { return fs.statSync(file).isDirectory() } catch { return false } }
const canonical = (file: string) => { try { return fs.realpathSync(file) } catch { return path.resolve(file) } }
function expand(value: string, environment: NodeJS.ProcessEnv, home: string) {
  return path.resolve(value.replace(/^~(?=[/\\]|$)/, home).replace(/\$\{(\w+)\}|\$(\w+)/g, (_match, braced: string, plain: string) => environment[braced || plain] ?? ''))
}

/** Read directory names and identity-file existence only, never profile credentials or memories. */
export function hermesProfileRegistry(environment: NodeJS.ProcessEnv = process.env, home = os.homedir()) {
  const suffix = environment['HERMES_DATA_DIR_SUFFIX'] ?? ''
  const native = process.platform === 'win32' ? path.join(environment['LOCALAPPDATA'] || path.join(home, 'AppData', 'Local'), `hermes${suffix}`) : path.join(home, `.hermes${suffix}`)
  const configured = environment['HERMES_HOME']?.trim()
  const selectedHome = configured ? expand(configured, environment, home) : native
  const parent = path.dirname(selectedHome), candidateRoot = path.dirname(parent)
  const nested = path.basename(parent) === 'profiles'
  const root = nested ? candidateRoot : selectedHome
  const profilesDir = path.join(root, 'profiles')
  const live = (id: string) => {
    const parsed = HermesProfileSchema.safeParse(id)
    if (!parsed.success || !id) return false
    const target = id === 'default' ? root : path.join(profilesDir, id)
    return directory(target) && (id === 'default' || (!fs.existsSync(path.join(profilesDir, '.deleted', id)) && identityFiles.some(file => marker(path.join(target, file)))))
  }
  let current = nested ? path.basename(selectedHome) : 'default'
  if (!nested) {
    try { current = fs.readFileSync(path.join(root, 'active_profile'), 'utf8').replace(/^\uFEFF/, '').trim().toLowerCase() || 'default' }
    catch { /* No sticky profile: use the default. */ }
  }
  const profiles: HermesProfileInfo[] = directory(root) ? [{id:'default', name:'Default', current:current === 'default'}] : []
  try {
    for (const entry of fs.readdirSync(profilesDir).sort()) if (entry !== 'default' && live(entry)) profiles.push({id:entry, name:entry, current:entry === current})
  } catch { /* Hermes or named profiles are optional. */ }
  return {root, current, profiles, live}
}

export function resolveHermesProfile(requested = '', environment: NodeJS.ProcessEnv = process.env, home = os.homedir()) {
  const registry = hermesProfileRegistry(environment, home)
  const parsed = HermesProfileSchema.safeParse(requested)
  if (!parsed.success) throw new HttpError(400, 'Invalid Hermes profile ID.')
  const id = parsed.data || registry.current
  // A deleted/unknown sticky profile must never fall back to another profile's private state.
  if (!registry.live(id)) throw new HttpError(400, 'The selected Hermes profile is unavailable. Refresh profiles and choose an existing profile.')
  const profileHome = id === 'default' ? registry.root : path.join(registry.root, 'profiles', id)
  const key = createHash('sha256').update(canonical(profileHome)).digest('hex')
  return {id, home:profileHome, key}
}

export function hermesAcpLaunch(scope: {id:string;home:string}) {
  return {args:['--profile', scope.id, 'acp'], env:{HERMES_HOME:scope.home, HERMES_PROFILE:scope.id, HERMES_PROFILE_NAME:scope.id}}
}
