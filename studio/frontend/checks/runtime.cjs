const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const root = path.resolve(__dirname, '../../..')
const venv = path.join(root, 'studio/backend/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const python = process.env.LA_PYTHON || (fs.existsSync(venv) ? venv : process.platform === 'win32' ? 'python' : 'python3')
const artifact = path.resolve(root, process.env.LA_PORTABLE_FILE ||
  'portable_demo/life-archive-demo-v' + require('../package.json').version + '.html')
const chromium = require(process.env.LA_PLAYWRIGHT || 'playwright').chromium
const executablePath = process.env.LA_TEST_BROWSER || undefined

function workspace() {
  const base = fs.realpathSync(os.tmpdir())
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base,'la-checks-')))
  if (path.dirname(dir) !== base) throw Error('Unexpected test root')
  return dir
}
module.exports = {root, python, artifact, chromium, executablePath, workspace}
