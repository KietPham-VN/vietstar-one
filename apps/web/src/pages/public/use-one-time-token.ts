import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'

/**
 * Reads a one-time token from the query string once, then replaces the
 * history entry without it so the token does not linger in the address bar,
 * browser history or Referer headers.
 */
export function useOneTimeToken(from: '/reset-password' | '/activate', tokenFromUrl: string | undefined): string {
  const [token] = useState(() => tokenFromUrl ?? '')
  const navigate = useNavigate()

  useEffect(() => {
    if (tokenFromUrl !== undefined) {
      void navigate({ to: from, search: {}, replace: true })
    }
  }, [from, navigate, tokenFromUrl])

  return token
}
