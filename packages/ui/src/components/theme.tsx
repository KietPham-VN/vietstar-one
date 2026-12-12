import { Monitor, Moon, Sun } from 'lucide-react'
import { createContext, type ReactNode, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react'
import { NativeSelect } from './input'

/** The colors actually shown. */
export type Theme = 'light' | 'dark'
/** What the user chose. Light is the default; System follows the operating system only when chosen. */
export type ThemePreference = Theme | 'system'

export const THEME_STORAGE_KEY = 'vietstar.theme'
const PREFERENCES: readonly ThemePreference[] = ['light', 'dark', 'system']
const DARK_QUERY = '(prefers-color-scheme: dark)'

/**
 * The saved preference, or Light when nothing valid is saved (first visit,
 * storage unavailable, or a value this version does not know). Earlier
 * versions saved only explicit Light or Dark choices, so those are kept.
 */
export function readThemePreference(storage: Pick<Storage, 'getItem'> | undefined): ThemePreference {
  try {
    const stored = storage?.getItem(THEME_STORAGE_KEY)
    return PREFERENCES.find((preference) => preference === stored) ?? 'light'
  } catch {
    return 'light'
  }
}

export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): Theme {
  if (preference === 'system') return systemPrefersDark ? 'dark' : 'light'
  return preference
}

function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.(DARK_QUERY).matches ?? false)
}

function browserStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage
  } catch {
    return undefined
  }
}

interface ThemeContextValue {
  preference: ThemePreference
  theme: Theme
  setPreference: (preference: ThemePreference) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

/**
 * The single place that decides the theme: the `dark` class and
 * `color-scheme` on <html>, and the remembered preference (a display setting,
 * not a secret). index.html applies the same rules before first paint; keep
 * the two in sync.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => readThemePreference(browserStorage()))
  const [systemDark, setSystemDark] = useState(systemPrefersDark)
  const theme = resolveTheme(preference, systemDark)

  useEffect(() => {
    if (preference !== 'system' || typeof window === 'undefined' || !window.matchMedia) return
    const query = window.matchMedia(DARK_QUERY)
    const update = () => setSystemDark(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [preference])

  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', theme === 'dark')
    root.style.colorScheme = theme
  }, [theme])

  // Another tab changed the preference.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY) setPreferenceState(readThemePreference(browserStorage()))
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const setPreference = useCallback((next: ThemePreference) => {
    try {
      browserStorage()?.setItem(THEME_STORAGE_KEY, next)
    } catch {
      // Storage unavailable: the choice still applies to this page.
    }
    setPreferenceState(next)
  }, [])

  const value = useMemo(() => ({ preference, theme, setPreference }), [preference, theme, setPreference])
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext)
  if (!context) throw new Error('useTheme must be used inside ThemeProvider')
  return context
}

export interface ThemeSelectLabels {
  /** Accessible name of the control, e.g. "Theme". */
  label: string
  light: string
  dark: string
  system: string
}

const ICONS = { light: Sun, dark: Moon, system: Monitor } as const

/**
 * Light / Dark / System picker. A native select keeps it keyboard and
 * screen-reader friendly and out of the public website's initial JavaScript.
 */
export function ThemeSelect({ labels, id }: { labels: ThemeSelectLabels; id?: string }) {
  const { preference, setPreference } = useTheme()
  const generated = useId()
  const selectId = id ?? generated
  const Icon = ICONS[preference]
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={selectId} className="sr-only">
        {labels.label}
      </label>
      <Icon aria-hidden className="size-4 text-muted" strokeWidth={1.75} />
      <NativeSelect
        id={selectId}
        className="h-8 w-auto"
        value={preference}
        onChange={(event) => {
          const next = PREFERENCES.find((option) => option === event.target.value)
          if (next) setPreference(next)
        }}
      >
        {PREFERENCES.map((option) => (
          <option key={option} value={option}>
            {labels[option]}
          </option>
        ))}
      </NativeSelect>
    </div>
  )
}
