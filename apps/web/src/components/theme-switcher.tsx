import { ThemeSelect } from '@vietstar/ui'

/** The theme choice used by every layout (public website, sign-in pages, staff shell). */
export function ThemeSwitcher({ id }: { id?: string }) {
  return <ThemeSelect id={id} labels={{ label: 'Giao diện', light: 'Sáng', dark: 'Tối', system: 'Theo hệ thống' }} />
}
