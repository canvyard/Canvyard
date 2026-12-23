import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { versionCommand } from './version.mjs'

export function releaseManifest(root, archive, tag, commit) {
  versionCommand(root, tag.replace(/^v/, ''), true)
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || !/^[a-f0-9]{40}$/.test(commit)) throw new Error('Invalid release tag or commit.')
  if (basename(archive) !== 'Canvyard-source.tar.gz') throw new Error('Unexpected release asset name.')
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
  const manifest = {schemaVersion: 1, version: pkg.version, tag, commit, asset: basename(archive), sha256,
    nodeMajor: 24, packageManager: pkg.packageManager, updaterProtocol: 1, bridgeProtocol: 1}
  writeFileSync(join(dirname(archive), 'canvyard-release.json'), JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'})
  writeFileSync(join(dirname(archive), 'SHA256SUMS'), `${sha256}  ${basename(archive)}\n`, {flag: 'wx'})
  return manifest
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  releaseManifest(fileURLToPath(new URL('../', import.meta.url)), resolve(process.argv[2]), process.env.GITHUB_REF_NAME, process.env.GITHUB_SHA)
}
