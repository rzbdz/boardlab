/** How often boardd lists its labs' boards again, which also refreshes whether their consoles are up. */
const LAB_SYNC_MS = 60_000

/** `boards serve`: wire the real Home Assistant, serial-mux, USB adapters and remote labs into the service. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_PORT, socketPathFor } from '../shared/client.ts'
import { openDatabase } from './db.ts'
import { homeAssistant } from './ha.ts'
import { fastbootTool, listSerialAdapters, listUsb, scriptRunner } from './hardware.ts'
import { serve } from './http.ts'
import { SerialMux, startAlias, stopAlias, stopAll } from './serial-mux.ts'
import { BoardService } from './service.ts'
import { createGitUpdateDriver } from './updates.ts'

export async function startBoardd(options: { stateDir: string, port?: number, hosts?: string[], origin?: string, basePath?: string, uiDir?: string | null, frontend?: string, modulesDir?: string | null }) {
  const db = openDatabase(join(options.stateDir, 'boards.sqlite'))
  const mux = new SerialMux()
  const socketPath = socketPathFor(options.stateDir)
  const service = new BoardService({
    db, ha: homeAssistant,
    mux: { open: (alias, token) => mux.open(alias, { token }), gate: (alias, gate) => mux.gate(alias, gate), online: alias => mux.daemons().some(daemon => daemon.alias === alias && !!daemon.device), stopAll: () => stopAll(mux), start: (adapter, alias) => startAlias(mux, adapter, alias), stop: alias => stopAlias(mux, alias) },
    hardware: { usb: () => listUsb(), serialAdapters: () => listSerialAdapters(), fastboot: fastbootTool, scripts: scriptRunner },
    modulesDir: options.modulesDir === undefined ? (process.env.BOARDS_MODULES_DIR || null) : options.modulesDir,
    managedModulesDir: join(options.stateDir, 'modules'),
    stateDir: options.stateDir,
    socketPath,
    updateDriver: createGitUpdateDriver(),
    labs: {},
  })
  // Pick up controller changes made in HA while boardd was down (only when HA module is enabled).
  if (service.haModuleEnabled() && service.haSettings().hasToken) void service.syncSlots().catch(() => {})
  // Boards keep their consoles across reboots and scans boardd did not live to finish.
  void service.restoreConsoles().catch(() => {})
  void service.syncLabs()
  void service.checkBoardlabUpdateQuiet()
  const labSync = setInterval(() => void service.syncLabs(), LAB_SYNC_MS)
  labSync.unref()
  service.startModuleAutoSync()
  const port = options.port ?? DEFAULT_PORT
  const uiDir = options.uiDir === undefined ? null : options.uiDir
  const mcpToken = process.env.BOARDS_MCP_TOKEN?.trim() || undefined
  const server = await serve(service, { port, hosts: options.hosts, origin: options.origin, basePath: options.basePath, socketPath, frontend: options.frontend, uiDir: uiDir && existsSync(uiDir) ? uiDir : null, mcpToken })
  service.modulesManager.setSocketPath(socketPath)
  return {
    service, port, hosts: ['127.0.0.1', ...(options.hosts ?? [])],
    async close() { clearInterval(labSync); service.stopModuleAutoSync(); service.modulesManager.stopAll(); await server.close(); db.close() },
  }
}
