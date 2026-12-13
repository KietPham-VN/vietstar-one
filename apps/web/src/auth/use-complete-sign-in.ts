import { createQueryOptions, useTransport } from '@connectrpc/connect-query'
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { useCallback } from 'react'
import { safeRedirectTarget } from '../lib/public-paths'
import { postLoginTarget } from './post-login-target'

/**
 * Finishes a sign-in, here or in another tab: drops everything cached for the
 * previous user, loads the new user (the shell then uses that response) and
 * goes to the preserved page if that user may open it, replacing /login in the
 * history so Back does not return to the form.
 */
export function useCompleteSignIn(redirect: string | undefined): () => Promise<void> {
  const queryClient = useQueryClient()
  const transport = useTransport()
  const router = useRouter()
  return useCallback(async () => {
    queryClient.clear()
    let target = safeRedirectTarget(redirect)
    try {
      const me = await queryClient.fetchQuery(createQueryOptions(AuthService.method.getCurrentUser, {}, { transport }))
      target = postLoginTarget(router, redirect, me.permissions)
    } catch {
      // The shell on the target page loads the user again and reports the failure.
    }
    await router.navigate({ href: target, replace: true })
  }, [queryClient, transport, router, redirect])
}
