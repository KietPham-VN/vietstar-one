import { useMutation } from '@connectrpc/connect-query'
import { Link } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { Avatar, Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@vietstar/ui'
import { ChevronDown, LogOut, MonitorSmartphone, UserRound } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useSignOutLocally } from '../../auth/use-sign-out-locally'

export function UserMenu({ name, username }: { name: string; username: string }) {
  const { t } = useTranslation()
  const signOutLocally = useSignOutLocally()
  const logout = useMutation(AuthService.method.logout)

  async function signOut() {
    try {
      await logout.mutateAsync({})
    } catch {
      // Local state is dropped regardless; the server session may already be gone.
    }
    await signOutLocally()
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* Named by its content, so the visible display name is part of it (WCAG 2.5.3). */}
        <Button variant="ghost" size="sm" className="gap-2 pr-2 pl-1">
          <span aria-hidden>
            <Avatar name={name} className="size-6 text-label-sm" />
          </span>
          <span className="hidden max-w-40 truncate md:inline">{name}</span>
          <span className="sr-only">{t('nav.userMenu')}</span>
          <ChevronDown aria-hidden className="text-muted" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-60">
        <DropdownMenuLabel>
          <span className="block truncate text-label-lg text-foreground">{name}</span>
          <span className="block truncate font-mono text-mono-sm">{username}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/profile">
            <UserRound aria-hidden />
            {t('nav.profile')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/sessions">
            <MonitorSmartphone aria-hidden />
            {t('nav.sessions')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={logout.isPending}
          onSelect={(event) => {
            event.preventDefault()
            void signOut()
          }}
        >
          <LogOut aria-hidden />
          {logout.isPending ? t('nav.loggingOut') : t('nav.logout')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
