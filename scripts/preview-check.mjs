#!/usr/bin/env node
/** HTTP smoke checks for the fake-bench preview at root or a reverse-proxy base path. */

export async function checkPreview(baseUrl, basePath = '') {
  const prefix = basePath.replace(/\/$/, '')
  const paths = [`${prefix}/`, `${prefix}/main.js`, `${prefix}/styles/base.css`, `${prefix}/api/state`, `${prefix}/mcp`]
  const results = []
  for (const path of paths) {
    const response = await fetch(new URL(path || '/', baseUrl))
    results.push({ path, status: response.status })
    if (response.status >= 400) throw new Error(`${path} 返回 ${response.status}`)
  }
  return results
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.argv[2] ?? 'http://127.0.0.1:38128'
  const basePath = process.argv[3] ?? ''
  console.log(JSON.stringify(await checkPreview(url, basePath), null, 2))
}
