/** `boards requests`: list, answer and cancel pending module requests as a person. */
import type { BoardsClient } from '../shared/client.ts'
import { describeHolder } from '../shared/holder.ts'
import type { ModuleRequest } from '../shared/types.ts'

/** Who asked, relative to the CLI's own holder `you`: 「你的 claude 提问」, or nothing when the module asked on its own. */
function askerText(request: ModuleRequest, you?: string): string {
  if (!request.requester) return ''
  const label = describeHolder(request.requester, you).label
  return `  ${label}${/[A-Za-z0-9]$/.test(label) ? ' ' : ''}提问`
}

export function printRequests(requests: ModuleRequest[], you?: string) {
  if (!requests.length) return console.log('没有待回答的模块请求')
  for (const request of requests) {
    const choices = request.choices.length ? `可选：${request.choices.map((choice, index) => `${index + 1}. ${choice}`).join('；')}` : '填写回答'
    // The prompt can span several lines; indent each under its request so the next request still stands out.
    const prompt = request.prompt.split(/\r?\n/).map(line => `  ${line}`).join('\n')
    console.log(`${request.id}  ${request.moduleId}${askerText(request, you)}  到期 ${request.expiresAt}\n${prompt}\n  ${choices}`)
  }
}

function pickChoice(request: ModuleRequest, raw: string): string {
  const index = Number(raw)
  if (Number.isInteger(index) && index >= 1 && index <= request.choices.length) return request.choices[index - 1]!
  const label = request.choices.find(choice => choice === raw)
  if (label !== undefined) return label
  throw new Error(`没有这个选项：${raw}（可选：${request.choices.join('、')}）`)
}

function resolveRequest(requests: ModuleRequest[], id: string): ModuleRequest {
  const exact = requests.find(item => item.id === id)
  if (exact) return exact
  const matches = requests.filter(item => item.id.startsWith(id))
  if (matches.length === 1) return matches[0]!
  if (matches.length > 1) throw new Error(`请求编号不唯一：${id}（共 ${matches.length} 条），请写完整编号`)
  throw new Error(`找不到待处理的请求：${id}`)
}

export async function runRequests(
  client: BoardsClient,
  rest: string[],
  flag: (name: string) => string | undefined,
  json: boolean,
): Promise<void> {
  const out = (value: unknown, text: () => void) => json ? console.log(JSON.stringify(value, null, 2)) : text()
  const sub = rest[0] ?? 'list'
  if (sub === 'list') {
    const res = await client.moduleRequests()
    return out(res, () => printRequests(res.requests, client.holder))
  }
  if (sub === 'answer') {
    const id = rest[1]
    if (!id) throw new Error('用法：boards requests answer <id> [回答] [--choice <序号|选项>]')
    const { requests } = await client.moduleRequests()
    const request = resolveRequest(requests, id)
    const choice = flag('choice')
    const positional = rest.slice(2).join(' ').trim()
    let answer: string | undefined
    if (choice !== undefined) answer = pickChoice(request, choice)
    else if (positional) answer = positional
    else if (request.choices.length === 1) answer = request.choices[0]
    if (answer === undefined) {
      throw new Error(request.choices.length ? `请用 --choice 选择回答：${request.choices.map((item, index) => `${index + 1}. ${item}`).join('；')}` : '请写出回答内容')
    }
    const result = await client.answerModuleRequest(request.id, answer)
    return out(result, () => console.log(`已回答 ${result.moduleId} 的请求 ${result.id.slice(0, 8)}：${result.answer ?? ''}`))
  }
  if (sub === 'cancel') {
    const id = rest[1]
    if (!id) throw new Error('用法：boards requests cancel <id>')
    const { requests } = await client.moduleRequests()
    const request = resolveRequest(requests, id)
    const result = await client.cancelModuleRequest(request.id)
    return out(result, () => console.log(`已取消 ${result.moduleId} 的请求 ${result.id.slice(0, 8)}`))
  }
  throw new Error('用法：boards requests [list] | requests answer <id> [回答] [--choice <序号|选项>] | requests cancel <id>')
}
