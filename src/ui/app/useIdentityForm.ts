/** The name form of 换个名字: the text, whether it is a valid name, and saving it. */
import { useState } from 'react'
import { identity, NAME_PATTERN } from '../api.ts'

export interface IdentityFormModel {
  /** The name typed, starting with the one in use. */
  text: string
  setText: (text: string) => void
  /** Whether it may be saved: empty (the user boardd runs as) or a valid name. */
  valid: boolean
  /** Saves it in this browser, closes the dialog and reports the name saved. */
  submit: () => void
}

export function useIdentityForm(onClose: () => void, onSaved: (name: string) => void): IdentityFormModel {
  const [text, setText] = useState(() => identity.get())
  const value = text.trim()
  const valid = value === '' || NAME_PATTERN.test(value)

  const submit = () => {
    if (!valid) return
    identity.set(value)
    onClose()
    onSaved(value)
  }

  return { text, setText, valid, submit }
}
