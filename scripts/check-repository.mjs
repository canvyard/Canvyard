import { inspectRepositoryIndex } from './repository-index.mjs'

const { files, issues } = inspectRepositoryIndex()
if (issues.length) {
  for (const issue of issues) console.error(issue)
  process.exitCode = 1
} else {
  console.log(`Repository index check passed for ${files.length} staged public files.`)
}
