/** `boards serve`: wire the real USB, fastboot and module adapters into the service. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_PORT, socketPathFor } from '../shared/client.ts'
import { openDatabase } from './db.ts'
import { fastbootTool, listSerialAdapters, listUsb } from './hardware.ts'
import { serve } from './http.ts'
import type { BuiltinPageInput } from './frontends.ts'
import { BoardService } from './service.ts'
import { createGitUpdateDriver, type UpdateDriver } from './updates.ts'

/** `updateDriver: null` runs without update checks, which read the checkout's git remote. */
export async function startBoardd(options: { stateDir: string, port?: number, hosts?: string[], origin?: string, basePath?: string, uiDir?: string | null, builtins?: BuiltinPageInput[], frontend?: string, modulesDir?: string | null, updateDriver?: UpdateDriver | null }) {
  const db = openDatabase(join(options.stateDir, 'boards.sqlite'))
  const socketPath = socketPathFor(options.stateDir)
  const service = new BoardService({
    db,
    hardware: { usb: () => listUsb(), serialAdapters: () => listSerialAdapters(), fastboot: fastbootTool },
    modulesDir: options.modulesDir === undefined ? (process.env.BOARDS_MODULES_DIR || null) : options.modulesDir,
    managedModulesDir: join(options.stateDir, 'modules'),
    stateDir: options.stateDir,
    socketPath,
    updateDriver: options.updateDriver === undefined ? createGitUpdateDriver() : options.updateDriver ?? undefined,
  })
  // Pick up controller slot changes made while boardd was down from any enabled control module with a discover action.
  void service.discoverControlSlots('boardd')
  // Boards keep their consoles across reboots and scans boardd did not live to finish.
  void service.restoreConsoles().catch(() => {})
  void service.checkBoardlabUpdateQuiet()
  service.startModuleAutoSync()
  const port = options.port ?? DEFAULT_PORT
  const uiDir = options.uiDir === undefined ? null : options.uiDir
  const mcpToken = process.env.BOARDS_MCP_TOKEN?.trim() || undefined
  const server = await serve(service, { port, hosts: options.hosts, socketPath, origin: options.origin, basePath: options.basePath, frontend: options.frontend, uiDir: uiDir && existsSync(uiDir) ? uiDir : null, builtins: options.builtins?.filter(item => existsSync(join(item.uiDir, 'index.html'))), mcpToken })
  service.modulesManager.setSocketPath(socketPath)
  return {
    service, port, hosts: ['127.0.0.1', ...(options.hosts ?? [])],
    async close() {
      service.stopModuleAutoSync()
      // Every module gets SIGTERM at once and SIGKILL 2 s later, so a module that calls boardd while shutting down
      // cannot hold up the exit; the database stays open until all of them are gone.
      const modulesStopped = service.modulesManager.stopAll()
      await server.close()
      await modulesStopped
      db.close()
    },
  }
}
