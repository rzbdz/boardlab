/** State and operations of the source form: name, address, token and TLS check, saved and synced once. */
import { useState } from 'react'
import type { ModuleSource } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'

export interface SourceFormModel {
  name: string
  setName: (name: string) => void
  url: string
  setUrl: (url: string) => void
  /** The token typed in this form; a stored token never reaches the page (`source.hasToken` says whether there is one). */
  token: string
  setToken: (token: string) => void
  insecureTls: boolean
  setInsecureTls: (insecure: boolean) => void
  /** Whether name and address are filled in and nothing else runs. */
  canSubmit: boolean
  /** Saves the source, syncs it once, and calls `onSaved`; an empty token keeps the stored one. */
  submit: () => Promise<void>
}

export function useSourceForm(source: ModuleSource | null, onSaved: () => Promise<void>): SourceFormModel {
  const { busy, run } = useShell()
  const [name, setName] = useState(source?.name ?? '')
  const [url, setUrl] = useState(source?.url ?? '')
  const [token, setToken] = useState('')
  const [insecureTls, setInsecureTls] = useState(source?.insecureTls ?? false)

  const canSubmit = Boolean(name.trim() && url.trim()) && !busy

  const submit = async () => {
    if (!canSubmit) return
    const trimmedName = name.trim()
    await run(source ? `已保存 ${trimmedName}` : `已添加 ${trimmedName}`, async () => {
      const saved = await api.saveModuleSource({
        id: source?.id,
        name: trimmedName,
        url: url.trim(),
        token: token.trim() ? token.trim() : undefined,
        insecureTls,
      })
      try {
        await api.syncModuleSources(saved.id)
      } catch {
        // Keep the saved source even if initial sync fails; the row shows lastError.
      }
      await onSaved()
    })
  }

  return { name, setName, url, setUrl, token, setToken, insecureTls, setInsecureTls, canSubmit, submit }
}
