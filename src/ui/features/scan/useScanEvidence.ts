/** The raw evidence of a finished scan, loaded the first time it is opened. */
import { useEffect, useState } from 'react'
import { api } from '../../api.ts'

export interface ScanEvidenceItem {
  /** The slot it belongs to; null for the scan as a whole. */
  slot: number | null
  kind: string
  label: string
  /** The raw text: command output, serial log. */
  body: string
  at: string
}

export interface ScanEvidenceView {
  /** The evidence once loaded; empty when there is none or it could not be read; null before. */
  items: ScanEvidenceItem[] | null
  loading: boolean
  /** Call when the evidence is shown or hidden; it loads the first time it is shown. */
  onToggle: (open: boolean) => void
}

export function useScanEvidence(scanId: string | undefined): ScanEvidenceView {
  const [items, setItems] = useState<ScanEvidenceItem[] | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    setItems(null)
    setLoading(false)
  }, [scanId])

  const load = async (open: boolean) => {
    if (!open || !scanId || items !== null || loading) return
    setLoading(true)
    try {
      setItems(await api.evidence(scanId))
    } catch {
      setItems([])
    } finally {
      setLoading(false)
    }
  }

  return { items, loading, onToggle: open => void load(open) }
}
