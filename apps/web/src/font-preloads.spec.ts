import { withoutUnusedFontPreloads } from './font-preloads'

const preload = (file: string) => `<link rel="preload" as="font" crossorigin="anonymous" href="/media/${file}">`

describe('withoutUnusedFontPreloads', () => {
  it('keeps the Latin and Vietnamese subsets and removes Latin Extended', () => {
    const latin = preload('be-vietnam-pro-latin-400-normal-ABC.woff2')
    const vietnamese = preload('be-vietnam-pro-vietnamese-600-normal-DEF.woff2')
    const extended = preload('be-vietnam-pro-latin-ext-400-normal-GHI.woff2')

    expect(withoutUnusedFontPreloads(`<head>${latin}${extended}${vietnamese}</head>`)).toBe(`<head>${latin}${vietnamese}</head>`)
  })

  it('reads the attributes in any order', () => {
    const extended = '<link href="/media/be-vietnam-pro-latin-ext-500-normal-X.woff2" as=font rel=preload>'

    expect(withoutUnusedFontPreloads(extended)).toBe('')
  })

  it('leaves every other link and the font rules alone', () => {
    const html = [
      '<link rel="stylesheet" href="/styles-latin-ext-1.css">',
      '<link rel="modulepreload" href="/chunk-latin-ext-1.js">',
      '<style>@font-face{src:url(/media/be-vietnam-pro-latin-ext-400-normal-GHI.woff2)}</style>',
    ].join('')

    expect(withoutUnusedFontPreloads(html)).toBe(html)
  })
})
