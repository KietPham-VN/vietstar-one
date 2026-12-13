import english from 'keycloakify/login/i18n/messages_defaultSet/en'
import { describe, expect, it } from 'vitest'
import vietnamese from './i18n/messages_vi'

/** Values that are the same in both languages: product names, technical terms and placeholders. */
const sameInBothLanguages = new Set([
  '{0}',
  'Email',
  'OTP',
  'FreeOTP',
  'Google Authenticator',
  'Microsoft Authenticator',
  'Passkey',
  'Kerberos',
  'SAML',
  'IDP',
  'URL',
  'ID',
  'USB',
  'NFC',
  'Bluetooth',
  'Admin CLI',
])

describe('Vietnamese message bundle', () => {
  it('translates every key of the Keycloakify default set', () => {
    const missing = Object.keys(english).filter((key) => !(key in vietnamese))
    expect(missing).toEqual([])
  })

  it('has no English left untranslated', () => {
    const untranslated = Object.entries(english as Record<string, string>)
      .filter(([key, value]) => (vietnamese as Record<string, string>)[key] === value && !sameInBothLanguages.has(value))
      .map(([key]) => key)
    expect(untranslated).toEqual([])
  })

  it('keeps every placeholder of the English message', () => {
    const placeholders = (value: string) => [...new Set(value.match(/\{\d+\}/g) ?? [])].sort()
    const broken = Object.entries(english as Record<string, string>)
      .filter(([key, value]) => placeholders(value).join() !== placeholders((vietnamese as Record<string, string>)[key] ?? '').join())
      .map(([key]) => key)
    expect(broken).toEqual([])
  })
})
