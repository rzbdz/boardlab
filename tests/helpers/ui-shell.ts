import type { ModuleInfo, State } from '../../src/shared/types.ts'
import { ShellContext, type ShellContextValue } from '../../src/ui/app/context.ts'
import { createElement, type ReactElement } from 'react'
import { YOU } from './ui-boards.ts'

export function testState(overrides: Partial<State> = {}): State {
  return {
    boards: [],
    slots: [],
    moduleSync: { enabled: false, intervalMinutes: 60, lastAutoSyncAt: null, lastAutoSyncOk: null, lastAutoSyncMessage: null },
    updates: {
      boardlab: {
        channel: 'stable', currentVersion: '0.1.0', currentCommit: null, currentTag: null, runningVersion: '0.1.0',
        runningCommit: null, runningTag: null, builtAt: null, sourceCommit: null, sourceTag: null, latestVersion: null,
        latestCommit: null, latestSummary: null, behindCount: null, status: 'up-to-date', updateAvailable: false,
        ignored: false, ignoredVersion: null, checkedAt: null, error: null, upgrading: false,
      },
      modules: [],
      pendingModuleCount: 0,
      hasBoardlabUpdate: false,
    },
    firmware: [],
    proposals: [],
    scan: null,
    you: YOU,
    now: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

export function shellValue(overrides: Partial<ShellContextValue> = {}): ShellContextValue {
  return {
    state: testState(),
    modules: [] as ModuleInfo[],
    modulesError: null,
    connected: true,
    you: YOU,
    busy: false,
    refreshKey: 0,
    subRoute: '',
    run: async (_label, fn) => { await fn(); return true },
    toast: () => {},
    confirm: () => {},
    navigate: () => {},
    refresh: async () => {},
    ...overrides,
  }
}

/** `element` inside the shell context the page gives every feature. */
export function inShell(element: ReactElement, overrides: Partial<ShellContextValue> = {}): ReactElement {
  return createElement(ShellContext.Provider, { value: shellValue(overrides) }, element)
}
