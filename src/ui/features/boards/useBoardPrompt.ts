/** The words and the answer of the 拿锁, 排队 and 抢锁 prompts. */
import { useState } from 'react'
import { api } from '../../api.ts'
import { useShell } from '../../app/context.ts'
import { inChinese } from '../../components/index.ts'
import type { BoardPrompt } from './BoardPromptDialog.tsx'
import { holderOn } from './boardState.ts'

/** What a prompt says. */
export interface BoardPromptCopy {
  title: string
  description: string
  /** The field's label: 用途 or 原因. */
  label: string
  placeholder: string
  /** The confirming button. */
  confirmText: string
  /** 抢锁 takes the lock from someone. */
  danger: boolean
}

/** The words of `prompt`, with who holds the board and how many wait. */
export function boardPromptCopy(prompt: BoardPrompt, you: string): BoardPromptCopy {
  const { board } = prompt
  const holder = board.lease ? holderOn(board, board.lease.holder, you) : null
  switch (prompt.kind) {
    case 'lock':
      return {
        title: `拿锁 ${board.name}`,
        description: '锁没有时间限制，用完请放锁；有人排队时会自动交给排在第一位的人。',
        label: '用途',
        placeholder: '例如：调试 U-Boot 网络',
        confirmText: '拿锁',
        danger: false,
      }
    case 'queue':
      return {
        title: `排队 ${board.name}`,
        description: holder
          ? `现在由${inChinese(holder.label)}在用${board.lease?.purpose ? `（${board.lease.purpose}）` : ''}${board.waiters.length ? `，前面还有 ${board.waiters.length} 人` : ''}。轮到你时会自动把锁交给你。`
          : '轮到你时会自动把锁交给你。',
        label: '用途',
        placeholder: '例如：跑一遍启动回归',
        confirmText: '排队',
        danger: false,
      }
    case 'steal':
      return {
        title: `抢锁 ${board.name}`,
        description: holder
          ? `当前由${inChinese(holder.label)}在用${board.lease?.purpose ? `（${board.lease.purpose}）` : ''}。抢锁会记录下来，原使用者会收到通知；排队顺序不变。`
          : '抢锁会记录下来并通知原使用者。',
        label: '原因',
        placeholder: '写明为什么要抢',
        confirmText: '抢锁',
        danger: true,
      }
  }
}

export interface BoardPromptModel {
  copy: BoardPromptCopy
  /** The text typed so far. */
  text: string
  setText: (text: string) => void
  /** Whether there is something to send. */
  canSubmit: boolean
  /** Closes the prompt and sends 拿锁, 排队 or 抢锁 with the text; does nothing while it is empty. */
  submit: () => Promise<void>
}

/** A prompt's view model; call it inside the shell. */
export function useBoardPrompt(prompt: BoardPrompt, onClose: () => void): BoardPromptModel {
  const { run, you } = useShell()
  const [text, setText] = useState('')
  const value = text.trim()
  const { board } = prompt

  const submit = async () => {
    if (!value) return
    onClose()
    if (prompt.kind === 'lock') {
      await run('已拿锁', () => api.lock(board.name, value))
    } else if (prompt.kind === 'queue') {
      await run('已排队', () => api.queue(board.name, value))
    } else {
      await run('已抢锁', () => api.steal(board.name, value))
    }
  }

  return { copy: boardPromptCopy(prompt, you), text, setText, canSubmit: value !== '', submit }
}
