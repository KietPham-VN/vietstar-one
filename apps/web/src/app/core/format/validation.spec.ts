import { describe, expect, it } from 'vitest'
import { isContactPhone, phoneError, requiredPhoneError } from './phone'
import { isAccountEmail, isContactEmail, isMapUrl } from './validation'

// Cases mirror the server's unit tests and rules in
// 213da57:crates/modules/identity/src/domain.rs (EmailAddress) and
// 213da57:crates/modules/catalog/src/domain.rs (SiteContact).

describe('isAccountEmail (identity EmailAddress::parse)', () => {
  it('accepts what the server normalizes', () => {
    for (const valid of [' An.Nguyen@Example.COM ', 'a@b.vn', "o'brien+sales@mail.example.com", 'x@xn--vit-nam-9ta.vn', 'a@1.2']) {
      expect(isAccountEmail(valid), valid).toBe(true)
    }
  })

  it('rejects what the server rejects', () => {
    for (const invalid of [
      'a@b',
      '@example.com',
      'a@-x.com',
      'a@x-.com',
      'a b@x.com',
      'a@x..com',
      'nguyễn@x.vn',
      'an@việt.vn',
      'a"b@x.com',
      'a(b)@x.com',
      'a@b@x.com',
      'a@x_y.com',
      `${'a'.repeat(65)}@x.com`,
      `a@${'b'.repeat(64)}.com`,
      `a@${'b.'.repeat(126)}com`,
      // The Kelvin sign lowercases to ASCII "k" with toLowerCase, but not on the server.
      'a@Key.com',
    ]) {
      expect(isAccountEmail(invalid), invalid).toBe(false)
    }
  })
})

describe('isContactEmail (catalog SiteContact::parse)', () => {
  it('accepts empty and ASCII addresses with a dot after the @', () => {
    for (const valid of ['', '   ', 'Sales@Example.VN', 'sales@example.vn', 'a@b_c.com']) {
      expect(isContactEmail(valid), valid).toBe(true)
    }
  })

  it('rejects non-ASCII, whitespace, control characters and missing parts', () => {
    for (const invalid of [
      'no-at-sign',
      '@example.com',
      'a@localhost',
      'nguyễn@x.vn',
      'an@việt.vn',
      'a b@x.vn',
      'a@x.vn\u0007',
      `${'a'.repeat(250)}@x.vn`,
    ]) {
      expect(isContactEmail(invalid), invalid).toBe(false)
    }
  })
})

describe('isContactPhone (catalog SiteContact::parse)', () => {
  it('accepts empty and 8 to 15 digits with + ( ) . - and spaces', () => {
    for (const valid of ['', '  ', '0901 234 567', '+84 (28) 3822-1234', '12345678', '123.456.789.012.345']) {
      expect(isContactPhone(valid), valid).toBe(true)
    }
  })

  it('rejects letters, other symbols and too few or too many digits', () => {
    for (const invalid of ['1234567', '1234567890123456', '0901 234 56x', '0901/234/567', '０９０１２３４５６７']) {
      expect(isContactPhone(invalid), invalid).toBe(false)
    }
  })
})

describe('phoneError and requiredPhoneError (catalog PhoneNumbers)', () => {
  it('accepts an empty optional number but not an empty required one', () => {
    expect(phoneError('')).toBeUndefined()
    expect(requiredPhoneError('  ')).toBe('Vui lòng nhập số điện thoại.')
  })

  it('explains the rule for malformed numbers', () => {
    for (const invalid of ['0901', '0901 234 567 ext 2', '+84 90 123 4567 890 12']) {
      expect(requiredPhoneError(invalid), invalid).toContain('Số điện thoại gồm 8–15 chữ số')
    }
    expect(requiredPhoneError('+84 90 123 4567')).toBeUndefined()
  })

  it('limits the typed form to 40 characters', () => {
    expect(phoneError(`0901234567${' '.repeat(31)}8`)).toBe('Số điện thoại tối đa 40 ký tự.')
  })
})

describe('isMapUrl (catalog SiteContact::parse)', () => {
  it('accepts empty and https links without whitespace', () => {
    for (const valid of ['', 'https://maps.example.com/?q=vietstar', ' https://maps.app.goo.gl/abc ']) {
      expect(isMapUrl(valid), valid).toBe(true)
    }
  })

  it('rejects other schemes, inner whitespace and over-long links', () => {
    for (const invalid of [
      'javascript:alert(1)',
      'http://maps.example.com',
      'https://maps.example.com/?q=viet star',
      'https://maps.example.com/ x',
      `https://${'a'.repeat(493)}`,
    ]) {
      expect(isMapUrl(invalid), invalid).toBe(false)
    }
  })
})
