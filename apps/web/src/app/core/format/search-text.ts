/** `text` for comparison: lower case, without Vietnamese diacritics. */
export function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()
}

/** Whether `text` contains every word typed, anywhere, ignoring case and Vietnamese diacritics ("nhap kho" finds "Nhập kho"). */
export function matchesText(text: string, search: string): boolean {
  const haystack = foldText(text)
  return foldText(search)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word))
}

/** `matchesText` as an `nz-select` filter (`nzFilterOption`), on the option's label. */
export function matchesOption(search: string, option: { nzLabel: string | number | null }): boolean {
  return matchesText(String(option.nzLabel ?? ''), search)
}
