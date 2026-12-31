/** Prompt dialog for 拿锁 (用途), 排队 (用途), and 抢锁 (原因). */
import type { Board } from '../../../shared/types.ts'
import { Button, Dialog, Field } from '../../components/index.ts'
import { overridable } from '../../frontend/overridable.tsx'
import { useBoardPrompt } from './useBoardPrompt.ts'

export type BoardPrompt =
  | { kind: 'lock', board: Board }
  | { kind: 'queue', board: Board }
  | { kind: 'steal', board: Board }

export interface BoardPromptDialogProps {
  prompt: BoardPrompt
  onClose: () => void
}

export const BoardPromptDialog = overridable('BoardPromptDialog', function BoardPromptDialog({ prompt, onClose }: BoardPromptDialogProps) {
  const { copy: meta, text, setText, canSubmit, submit } = useBoardPrompt(prompt, onClose)

  return (
    <Dialog
      title={meta.title}
      description={meta.description}
      onClose={onClose}
      actions={(
        <>
          <Button onClick={onClose}>取消</Button>
          <Button
            variant={meta.danger ? 'danger' : 'primary'}
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {meta.confirmText}
          </Button>
        </>
      )}
    >
      <form
        onSubmit={event => {
          event.preventDefault()
          void submit()
        }}
      >
        <Field label={meta.label} htmlFor="board-prompt-input">
          <input
            id="board-prompt-input"
            className="input"
            autoFocus
            value={text}
            onChange={event => setText(event.target.value)}
            placeholder={meta.placeholder}
          />
        </Field>
      </form>
    </Dialog>
  )
})
