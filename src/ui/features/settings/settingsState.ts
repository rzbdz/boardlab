/** Parse the module source sync interval entered in Settings. */
export function parseSyncInterval(text: string): number | null {
  const trimmed = text.trim()
  if (!/^[0-9]+$/.test(trimmed)) return null
  const minutes = Number(trimmed)
  return minutes >= 1 && minutes <= 43200 ? minutes : null
}
