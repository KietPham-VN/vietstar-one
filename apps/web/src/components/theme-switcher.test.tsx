import { act, fireEvent, render, screen } from '@testing-library/react'
import { readThemePreference, resolveTheme, THEME_STORAGE_KEY, ThemeProvider } from '@vietstar/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { vi as viText } from '../i18n/vi'
import { ThemeSwitcher } from './theme-switcher'

let systemDark = false
const listeners = new Set<() => void>()

function stubSystem(dark: boolean) {
  systemDark = dark
  for (const listener of listeners) listener()
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.className = ''
  document.documentElement.style.colorScheme = ''
  systemDark = false
  listeners.clear()
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      get matches() {
        return query === '(prefers-color-scheme: dark)' && systemDark
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    })),
  )
})

afterEach(() => vi.unstubAllGlobals())

const isDark = () => document.documentElement.classList.contains('dark')

function renderSwitcher() {
  return render(
    <ThemeProvider>
      <ThemeSwitcher />
    </ThemeProvider>,
  )
}

const control = () => screen.getByRole('combobox', { name: viText.ui.theme.label })

function choose(option: 'light' | 'dark' | 'system') {
  fireEvent.change(control(), { target: { value: option } })
}

describe('theme preference', () => {
  it('defaults to Light when nothing valid is saved', () => {
    expect(readThemePreference(localStorage)).toBe('light')
    for (const stored of ['', 'auto', 'DARK', 'null']) {
      localStorage.setItem(THEME_STORAGE_KEY, stored)
      expect(readThemePreference(localStorage)).toBe('light')
    }
    expect(readThemePreference(undefined)).toBe('light')
    const throwing = { getItem: () => { throw new Error('denied') } }
    expect(readThemePreference(throwing)).toBe('light')
  })

  it('keeps explicit Light, Dark and System choices', () => {
    for (const stored of ['light', 'dark', 'system'] as const) {
      localStorage.setItem(THEME_STORAGE_KEY, stored)
      expect(readThemePreference(localStorage)).toBe(stored)
    }
  })

  it('follows the operating system only for System', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })
})

describe('ThemeSwitcher', () => {
  it('opens in Light even when the operating system is dark', () => {
    stubSystem(true)
    renderSwitcher()
    expect(isDark()).toBe(false)
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(control()).toHaveValue('light')
    expect(screen.getByRole('option', { name: viText.ui.theme.light, selected: true })).toBeInTheDocument()
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
  })

  it('saves an explicit Dark choice', () => {
    renderSwitcher()
    choose('dark')
    expect(isDark()).toBe(true)
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it('tracks the operating system while System is chosen', () => {
    renderSwitcher()
    choose('system')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('system')
    expect(isDark()).toBe(false)
    act(() => stubSystem(true))
    expect(isDark()).toBe(true)
    act(() => stubSystem(false))
    expect(isDark()).toBe(false)
  })

  it('restores a saved Dark choice', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    renderSwitcher()
    expect(isDark()).toBe(true)
    expect(control()).toHaveValue('dark')
  })
})
