/** Merge report.<suite>.json files of a run into report.json + report.md; exit code follows exitCode(). */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RUN_DIR } from '../lib/config.ts'
import { exitCode, mergeReports, renderMarkdown, type RunReport } from '../lib/report.ts'

const dir = process.argv[2] ?? RUN_DIR
const files = readdirSync(dir).filter((f) => /^report\..+\.json$/.test(f))
if (!files.length) { console.error(`no per-suite reports in ${dir}`); process.exit(2) }
const merged = mergeReports(files.map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as RunReport))
writeFileSync(join(dir, 'report.json'), JSON.stringify(merged, null, 2))
writeFileSync(join(dir, 'report.md'), renderMarkdown(merged))
console.log(renderMarkdown(merged))
process.exit(exitCode(merged))
