import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

describe('mainline systemd deployment template', () => {
  it('renders an isolated unit with default mainline paths and overridable origin', () => {
    const root = mkdtempSync(join(tmpdir(), 'boardlab-deploy-'))
    try {
      const output = join(root, 'boardlab-mainline.service')
      execFileSync(process.execPath, ['scripts/render-boardlab-service.mjs', '--output', output, '--origin', 'https://sw1.example.test'], { cwd: process.cwd() })
      const unit = readFileSync(output, 'utf8')
      expect(unit).toContain('User=boardlab')
      expect(unit).toContain('WorkingDirectory=/opt/boardlab-mainline/current')
      expect(unit).toContain('BOARDS_STATE_DIR=/var/lib/boardlab-mainline')
      expect(unit).toContain('--port 38128')
      expect(unit).toContain('--origin https://sw1.example.test')
      expect(unit).toContain('--base-path /boardlab-mainline')
      expect(unit).toContain('UMask=0077')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('renders explicit deployment base path and origin together', () => {
    const root = mkdtempSync(join(tmpdir(), 'boardlab-deploy-'))
    try {
      const output = join(root, 'boardlab-mainline.service')
      execFileSync(process.execPath, ['scripts/render-boardlab-service.mjs', '--output', output, '--origin', 'http://sw1.dc.com', '--base-path', '/boardlab-mainline'], { cwd: process.cwd() })
      const unit = readFileSync(output, 'utf8')
      expect(unit).toContain('--origin http://sw1.dc.com')
      expect(unit).toContain('--base-path /boardlab-mainline')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})
