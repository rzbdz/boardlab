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
      expect(unit).toContain('--frontend modern-workbench')
      expect(unit).toContain('UMask=0077')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  it('allows an explicit SimpleUI default for deployments that opt out of Modern', () => {
    const root = mkdtempSync(join(tmpdir(), 'boardlab-deploy-'))
    try {
      const output = join(root, 'boardlab.service')
      execFileSync(process.execPath, ['scripts/render-boardlab-service.mjs', '--output', output, '--frontend', 'simple-ui'], { cwd: process.cwd() })
      const unit = readFileSync(output, 'utf8')
      expect(unit).toContain('--frontend simple-ui')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})
