import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stableVersion } from '../packages/shared/src/updates.ts'

export const versionManifests = ['package.json', 'apps/daemon/package.json', 'apps/web/package.json', 'packages/shared/package.json']
export function versionCommand(root, value, check = false) {
  if (!stableVersion(value)) throw new Error('Expected a stable version MAJOR.MINOR.PATCH.')
  const manifests = versionManifests.map(file => ({file, source: JSON.parse(readFileSync(resolve(root, file), 'utf8'))}))
  if (check) {
    if (manifests.some(({source}) => source.version !== value)) throw new Error('Tag and package versions must match.')
  } else {
    for (const {file, source} of manifests) writeFileSync(resolve(root, file), JSON.stringify({...source, version: value}, null, 2) + '\n')
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const check = process.argv[2] === '--check'
    versionCommand(fileURLToPath(new URL('../', import.meta.url)), (process.argv[check ? 3 : 2] ?? '').replace(/^v/, ''), check)
    console.log(check ? 'Release versions match.' : 'Updated application versions; no commit or tag created.')
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
