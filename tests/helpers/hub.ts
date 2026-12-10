import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

export const HUB_DIR = process.env.BOARDS_TEST_HUB
  ? resolve(process.env.BOARDS_TEST_HUB)
  : resolve(REPO_ROOT, '..', 'boardlab-hub')

export function hubModule(relPath: string): string | null {
  const dir = join(HUB_DIR, relPath)
  return existsSync(dir) ? dir : null
}
