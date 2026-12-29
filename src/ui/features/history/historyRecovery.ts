export function historyLoadErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return '无法加载历史记录。'
}

export function nextHistoryLimit(limit: number, step = 50): number {
  return limit + step
}
