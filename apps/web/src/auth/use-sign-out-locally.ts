import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useCallback } from 'react'
import { clearCsrfToken } from '../lib/csrf'
import { announceSignOut } from '../lib/session-broadcast'

/**
 * Drops this tab's session state after the server session ended: the CSRF
 * token and every cached query, tells the other tabs, and goes to sign-in.
 */
export function useSignOutLocally(): () => Promise<void> {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  return useCallback(async () => {
    clearCsrfToken()
    queryClient.clear()
    announceSignOut()
    await navigate({ to: '/login', replace: true })
  }, [queryClient, navigate])
}
