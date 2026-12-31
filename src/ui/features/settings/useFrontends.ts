/** The workbench frontends 设置 → 工作台外观 offers, read again whenever a module could add or remove one. */
import { useEffect, useState } from 'react'
import { api, workbenchRoot } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { frontendChoices, frontendsKey, type Frontend, type FrontendChoice } from './frontends.ts'

export interface FrontendOption extends FrontendChoice {
  /** The address that opens the workbench with this frontend. */
  href: string
}

/** The address that opens the workbench with the frontend `id`, for this visit only. */
export function frontendHref(id: string): string {
  return `${workbenchRoot()}?frontend=${encodeURIComponent(id)}`
}

/** The frontends to offer, the one in use marked `current`; null while there is nothing to choose. */
export function useFrontends(): FrontendOption[] | null {
  const { modules, frontend: active } = useShell()
  const key = frontendsKey(modules)
  const [list, setList] = useState<Frontend[] | null>(null)

  useEffect(() => {
    let active = true
    // A failed read leaves the last list in place; with none, there is nothing to offer and the section stays hidden.
    void api.frontends().then(
      result => { if (active) setList(result.frontends) },
      () => {},
    )
    return () => { active = false }
  }, [key])

  const choices = frontendChoices(list, active ?? null)
  return choices ? choices.map(choice => ({ ...choice, href: frontendHref(choice.id) })) : null
}
