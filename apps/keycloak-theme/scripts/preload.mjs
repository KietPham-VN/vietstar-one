// Module preload hints for the sign-in page. The theme starts through dynamic imports (the generated kc.gen.ts, then
// the page's own component), so the browser learns each level of chunks only after it has run the level before: about
// six round trips before the form shows. Naming the chunks in the document's head lets it fetch them together.
// `ng build --stats-json` writes the import graph this reads (esbuild's metafile).

/** The source modules the sign-in page loads lazily, in the order it reaches them. */
export const SIGN_IN_MODULES = [
  'node_modules/@keycloakify/angular/fesm2022/keycloakify-angular-login-providers-keycloakify-angular.mjs',
  'src/login/i18n.ts',
  'src/login/i18n/messages_vi.ts',
  'src/login/KcPage.ts',
  'src/login/pages/login/login.component.ts',
]

/**
 * The output files to preload: the chunk of each module in `modules` and every chunk those import statically, without
 * `entry` (the document already loads it). Throws when a module has no chunk of its own, so a renamed or merged module
 * fails the build instead of silently losing its hint.
 */
export function preloadFiles(metafile, entry, modules = SIGN_IN_MODULES) {
  const outputs = metafile.outputs
  const files = new Set()
  const add = (file) => {
    if (file === entry || files.has(file)) return
    files.add(file)
    for (const imported of outputs[file]?.imports ?? []) {
      if (imported.kind === 'import-statement') add(imported.path)
    }
  }
  for (const module of modules) {
    const file = Object.keys(outputs).find((name) => outputs[name].entryPoint === module)
    if (!file) throw new Error(`no chunk starts at ${module}: update SIGN_IN_MODULES in scripts/preload.mjs`)
    add(file)
  }
  return [...files]
}

/** `html` with one `modulepreload` link per file, before the closing head tag. */
export function withPreloads(html, files) {
  if (!html.includes('</head>')) throw new Error('the built index.html has no </head>')
  const links = files.map((file) => `<link rel="modulepreload" href="${file}">`).join('')
  return html.replace('</head>', `${links}</head>`)
}
