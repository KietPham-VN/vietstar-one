/**
 * Removes font preloads a Vietnamese or English page does not need. Angular's critical-CSS step preloads every font
 * file the inlined `@font-face` rules name, whatever their `unicode-range`: with three weights that is nine files, of
 * which the three Latin Extended ones (about 40 KB) serve characters such as ā or ł that the pages do not contain.
 * A preload downloads the file at once; without it the browser still downloads the subset, but only when the page
 * shows a character in its range. The `@font-face` rules themselves stay, so nothing loses its font.
 */
export function withoutUnusedFontPreloads(html: string): string {
  return html.replace(/<link\b[^>]*>/gi, (link) => (isFontPreload(link) && /-latin-ext-/i.test(link) ? '' : link))
}

function isFontPreload(link: string): boolean {
  return /\brel\s*=\s*["']?preload\b/i.test(link) && /\bas\s*=\s*["']?font\b/i.test(link)
}
