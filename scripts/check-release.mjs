import { auditRelease, releaseFiles } from './release-files.mjs'

const files = releaseFiles()
const issues = auditRelease(undefined, files)
if (issues.length) {
  for (const issue of issues) console.error(issue)
  process.exitCode = 1
} else {
  console.log(`Release check passed for ${files.length} files.`)
}
