import { Button, EmptyState } from '../components/index.ts'

export function RefreshError({ message, onRetry }: { message: string, onRetry: () => void }) {
  return <EmptyState title="工作台暂时不可用" description={message} action={<Button variant="primary" onClick={onRetry}>重试</Button>} />
}
