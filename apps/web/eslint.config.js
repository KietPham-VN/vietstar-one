// @ts-check
import js from '@eslint/js'
import angular from 'angular-eslint'
import sonarjs from 'eslint-plugin-sonarjs'
import tseslint from 'typescript-eslint'

const FEATURES = ['site', 'auth', 'errors', 'shell', 'identity', 'catalog', 'operations', 'pos']

/** UI libraries the owner ruled out: NG-ZORRO is the only component library. */
const BANNED_LIBRARIES = [
  { group: ['@angular/material', '@angular/material/*'], message: 'NG-ZORRO is the only component library.' },
  { group: ['primeng', 'primeng/*', '@taiga-ui/*', '@spartan-ng/*'], message: 'NG-ZORRO is the only component library.' },
  { group: ['@tanstack/*table*', 'ag-grid*', '@ag-grid-community/*'], message: 'Use nz-table with cursor pagination.' },
  { group: ['@ngrx/*'], message: 'State lives in signals and the query layer (core/query).' },
]

/** Components whose `title` is an input for their heading; each drops the attribute (the TypeScript rule below). */
const TITLED = 'vs-(page-header|panel|empty-state|error-state|dialog|confirm-dialog|product-shelf)'
const NATIVE_TITLE =
  'The browser shows a native title only to a resting mouse, over everything inside the element. Use vsHint (shared/ui/hint.ts) for an icon or a cut text; write anything else on the page.'

/** no-restricted-imports patterns: the banned libraries plus `extra`. */
const restricted = (...extra) => ['error', { patterns: [...BANNED_LIBRARIES, ...extra] }]

export default tseslint.config(
  { ignores: ['dist/**', 'out-tsc/**', '.angular/**', 'e2e/screenshots/**', 'test-results/**', 'playwright-report/**', 'coverage/**'] },
  {
    files: ['**/*.ts'],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.strictTypeChecked,
      ...tseslint.configs.stylisticTypeChecked,
      ...angular.configs.tsRecommended,
      // SonarJS's recommended rules: the same checks SonarQube for IDE shows.
      sonarjs.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.app.json', './tsconfig.spec.json', './tsconfig.e2e.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    processor: angular.processInlineTemplates,
    rules: {
      '@angular-eslint/directive-selector': ['error', { type: 'attribute', prefix: 'vs', style: 'camelCase' }],
      '@angular-eslint/component-selector': ['error', { type: 'element', prefix: 'vs', style: 'kebab-case' }],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      // Options, not exemptions: numbers read naturally in messages (bigints still
      // need an explicit toString), `||` deliberately treats an empty string as
      // missing, and Angular classes carry their behaviour in decorators.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/prefer-nullish-coalescing': ['error', { ignorePrimitives: { string: true, boolean: true } }],
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
      'no-restricted-imports': restricted(),
      // A title set by code (`element.title`, setAttribute, @HostBinding) and an SVG <title> are left to review.
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'ClassDeclaration:has(PropertyDefinition[key.name="title"]:matches(:has(> CallExpression:matches([callee.name=/^(input|model)$/], [callee.object.name=/^(input|model)$/])), :has(> Decorator > CallExpression[callee.name="Input"]))):not(:has(Decorator Property[key.value="[attr.title]"]))',
          message:
            "Angular also writes a literal title on the element, where the browser shows it as a hint: add '[attr.title]': 'null' to the host, and the selector to TITLED in eslint.config.js.",
        },
        { selector: 'Decorator Property[key.value="[attr.title]"]:not([value.value="null"])', message: NATIVE_TITLE },
        {
          selector: 'Decorator Property[key.name="host"] Property:matches([key.name="title"], [key.value=/^\\[?title\\]?$/])',
          message: NATIVE_TITLE,
        },
      ],
    },
  },
  {
    files: ['**/*.html'],
    extends: [...angular.configs.templateRecommended, ...angular.configs.templateAccessibility],
    rules: {
      // NG-ZORRO's label[nz-checkbox] renders its own <input> inside the label.
      '@angular-eslint/template/label-has-associated-control': [
        'error',
        { labelComponents: [{ selector: 'label', inputs: ['for', 'htmlFor', 'nz-checkbox'] }] },
      ],
      // An iframe's title is its accessible name, and the browser shows none over its document.
      'no-restricted-syntax': [
        'error',
        {
          selector: `Element:not([name=/^(${TITLED}|iframe)$/]) > :matches(TextAttribute, BoundAttribute)[name="title"]`,
          message: NATIVE_TITLE,
        },
        { selector: 'BoundAttribute[name="title"][__originalType=1]', message: NATIVE_TITLE },
      ],
    },
  },
  // Layering: core is the foundation and never reaches into features.
  {
    files: ['src/app/core/**/*.ts'],
    rules: {
      'no-restricted-imports': restricted({ regex: String.raw`(^|/)features(/|$)`, message: 'core/ must not import features.' }),
    },
  },
  // Shared UI is presentation only: data comes in through inputs, never from the API client.
  {
    files: ['src/app/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': restricted(
        { regex: String.raw`(^|/)features(/|$)`, message: 'shared/ must not import features.' },
        { group: ['@vietstar/api-client', '@vietstar/api-client/*'], message: 'Shared UI must not import the API client.' },
      ),
    },
  },
  // Features import another feature only through its public index.
  ...FEATURES.map((feature) => {
    const others = FEATURES.filter((other) => other !== feature).join('|')
    return {
      files: [`src/app/features/${feature}/**/*.ts`],
      rules: {
        'no-restricted-imports': restricted({
          regex: String.raw`^(\.\./)+(${others})/.+`,
          message: 'Import another feature through its public index (features/<name>/index.ts).',
        }),
      },
    }
  }),
)
