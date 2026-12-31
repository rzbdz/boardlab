/** Confirmation dialog for destructive or hardware-impacting actions. */
import { Button, Dialog } from '../components/index.ts'
import type { ConfirmOptions } from './context.ts'
import { overridable } from '../frontend/overridable.tsx'

export const ConfirmDialog = overridable('ConfirmDialog', function ConfirmDialog({
  options,
  onClose,
  onConfirm,
}: {
  options: ConfirmOptions
  onClose: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog
      title={options.title}
      description={options.body}
      onClose={onClose}
      actions={(
        <>
          <Button onClick={onClose}>取消</Button>
          <Button
            variant={options.danger ? 'danger' : 'primary'}
            onClick={onConfirm}
          >
            {options.action}
          </Button>
        </>
      )}
    />
  )
})
