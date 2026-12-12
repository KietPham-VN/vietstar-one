import { ThemeSelect } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'

/** The theme choice used by every layout (public website, sign-in pages, staff shell). */
export function ThemeSwitcher({ id }: { id?: string }) {
  const { t } = useTranslation()
  return (
    <ThemeSelect
      id={id}
      labels={{ label: t('ui.theme.label'), light: t('ui.theme.light'), dark: t('ui.theme.dark'), system: t('ui.theme.system') }}
    />
  )
}
