import { createInterface } from 'node:readline'

createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'lab.power@1/reset') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { message: 'fake reset' } }) + '\n')
  } else if (message.method === 'lab.power@1/enter-download') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'fake download failure' } }) + '\n')
  }
})
