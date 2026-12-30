#!/usr/bin/env node
/**
 * HTTP smoke check for a running boardd, such as `pnpm run preview` or a boardd behind a reverse proxy.
 *
 * Usage: node scripts/preview-check.mjs [<url>] [<base path>]
 *   node scripts/preview-check.mjs http://127.0.0.1:38128
 *   node scripts/preview-check.mjs http://127.0.0.1:38127 /boardlab
 *
 * Fetches the page, every relative asset its index.html links to, /api/state and /api/frontends below the base
 * path. Prints one line per path and exits with 1 when any of them fails or the server cannot be reached.
 */
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const DEFAULT_URL = 'http://127.0.0.1:38128'

export function normalizeBasePath(basePath = '') {
  const trimmed = basePath.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`
}

/** Relative `src` and `href` targets in an HTML page; absolute URLs, data URLs and anchors are not the page's own files. */
export function pageAssets(html) {
  const assets = new Set()
  for (const match of html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
    const ref = match[1].trim()
    if (!ref || ref === '.' || ref === './' || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) continue
    assets.add(ref)
  }
  return [...assets]
}

async function get(url) {
  try {
    const response = await fetch(url)
    return { status: response.status, body: await response.text(), url: new URL(response.url || url), error: null }
  } catch (error) {
    const cause = error?.cause
    return { status: null, body: '', url, error: cause?.code ?? cause?.message ?? error?.message ?? String(error) }
  }
}

/** Returns one entry per checked path; `ok` is false with a reason in `problem` when the path fails. */
export async function checkPreview(baseUrl = DEFAULT_URL, basePath = '') {
  const origin = new URL(baseUrl)
  const prefix = normalizeBasePath(basePath)
  const pageUrl = new URL(`${prefix}/`, origin)
  const results = []
  const record = (url, response, validate) => {
    const path = url.pathname
    let problem = null
    if (response.error) problem = `无法连接：${response.error}`
    else if (response.status !== 200) problem = `返回 ${response.status}`
    else if (validate) problem = validate(response.body)
    results.push({ path, status: response.status, ok: !problem, problem })
    return !problem
  }

  const page = await get(pageUrl)
  if (!record(pageUrl, page, body => /<(?:!doctype\s+)?html/i.test(body) ? null : '返回的不是 HTML 页面')) {
    return results
  }
  // A boardd started with --frontend redirects the page to the module's entry; its assets are relative to that.
  for (const asset of pageAssets(page.body)) {
    const url = new URL(asset, page.url)
    record(url, await get(url))
  }
  const json = key => body => {
    try {
      return Array.isArray(JSON.parse(body)[key]) ? null : `返回的 JSON 缺少 ${key} 数组`
    } catch {
      return '返回的不是 JSON'
    }
  }
  const state = new URL('api/state', pageUrl)
  record(state, await get(state), json('boards'))
  const frontends = new URL('api/frontends', pageUrl)
  record(frontends, await get(frontends), json('frontends'))
  return results
}

async function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('用法：node scripts/preview-check.mjs [<地址>] [<基础路径>]')
    return 0
  }
  const [url = DEFAULT_URL, basePath = ''] = argv
  let target
  try {
    target = new URL(url)
  } catch {
    console.error(`地址不合法：${url}`)
    return 1
  }
  const results = await checkPreview(target.href, basePath)
  for (const item of results) {
    const line = `${item.ok ? '正常' : '失败'} ${item.path}${item.problem ? `：${item.problem}` : ''}`
    if (item.ok) console.log(line)
    else console.error(line)
  }
  const failed = results.filter(item => !item.ok).length
  if (failed) {
    console.error(`检查未通过：${failed} 个地址失败（${target.origin}${normalizeBasePath(basePath) || ''}）。`)
    return 1
  }
  console.log(`检查通过：${results.length} 个地址正常。`)
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2)).catch(error => {
    console.error(`检查失败：${error?.message ?? String(error)}`)
    return 1
  })
}
