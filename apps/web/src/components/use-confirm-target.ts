import { useCallback, useState } from 'react'

/**
 * What a confirmation is about: `null` while closed. `open` and `close`
 * keep their identity across renders.
 */
export function useConfirmTarget<T>() {
  const [target, setTarget] = useState<T | null>(null)
  const open = useCallback((next: T) => setTarget(() => next), [])
  const close = useCallback(() => setTarget(null), [])
  return { target, open, close }
}
