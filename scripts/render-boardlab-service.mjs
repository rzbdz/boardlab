#!/usr/bin/env node
/** Render an independent boardd systemd unit without starting or modifying the service. */
import { readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

const defaults = {
  output: null,
  user: 'boardlab',
  prefix: '/opt/boardlab-mainline',
  stateDir: '/var/lib/boardlab-mainline',
  port: '38128',
  origin: 'http://127.0.0.1:38128',
  basePath: '/boardlab-mainline',
  frontend: 'modern-workbench',
  node: null,
}

function args(argv) {
  const values = { ...defaults }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (!arg.startsWith('--')) throw new Error(`未知参数：${arg}`)
    const key = arg.slice(2).replaceAll('-', '')
    const names = { output: 'output', user: 'user', prefix: 'prefix', statedir: 'stateDir', port: 'port', origin: 'origin', basepath: 'basePath', frontend: 'frontend', node: 'node' }
    const name = names[key]
    if (!name || index + 1 >= argv.length) throw new Error(`参数不完整：${arg}`)
    values[name] = argv[++index]
  }
  return values
}

function validate(values) {
  if (!values.output || !isAbsolute(values.output)) throw new Error('--output 必须是绝对路径')
  for (const name of ['prefix', 'stateDir']) if (!isAbsolute(values[name])) throw new Error(`--${name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)} 必须是绝对路径`)
  if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(values.user)) throw new Error('--user 格式不合法')
  const port = Number(values.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port 必须是 1 到 65535 的整数')
  const origin = new URL(values.origin)
  if (!['http:', 'https:'].includes(origin.protocol) || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('--origin 必须是没有路径的 http 或 https URL')
  if (!values.basePath.startsWith('/') || values.basePath.includes('?') || values.basePath.includes('#')) throw new Error('--base-path 必须是 URL 路径')
  if (!/^[A-Za-z0-9_-]+$/.test(values.frontend)) throw new Error('--frontend 格式不合法')
  if (values.node && !isAbsolute(values.node)) throw new Error('--node 必须是绝对路径')
  values.node ||= join(values.prefix, 'node/bin/node')
  return values
}

const values = validate(args(process.argv.slice(2)))
const template = await readFile(new URL('./boardlab-mainline.service.in', import.meta.url), 'utf8')
const replacements = {
  '@USER@': values.user,
  '@PREFIX@': values.prefix,
  '@STATE_DIR@': values.stateDir,
  '@PORT@': values.port,
  '@ORIGIN@': values.origin,
  '@BASE_PATH@': values.basePath.replace(/\/$/, '') || '/',
  '@FRONTEND@': values.frontend,
  '@NODE@': values.node,
}
let output = template
for (const [needle, replacement] of Object.entries(replacements)) output = output.replaceAll(needle, replacement)
await writeFile(values.output, output, { mode: 0o644 })
