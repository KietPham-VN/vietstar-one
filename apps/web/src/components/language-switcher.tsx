import { NativeSelect } from '@vietstar/ui'
import { Languages } from 'lucide-react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { changeLanguage, isLanguage } from '../i18n'
import { LANGUAGES } from '../i18n/types'

/** Interface language picker; the choice is a local display preference. */
export function LanguageSwitcher({ showLabel = false, id: idProp }: { showLabel?: boolean; id?: string }) {
  const { t, i18n } = useTranslation()
  const generated = useId()
  const id = idProp ?? generated
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className={showLabel ? 'text-label-md text-foreground' : 'sr-only'}>
        {t('language.label')}
      </label>
      {!showLabel && <Languages aria-hidden className="size-4 text-muted" strokeWidth={1.75} />}
      <NativeSelect
        id={id}
        className={showLabel ? undefined : 'h-8 w-auto'}
        value={i18n.resolvedLanguage ?? i18n.language}
        onChange={(e) => {
          if (isLanguage(e.target.value)) void changeLanguage(e.target.value)
        }}
      >
        {LANGUAGES.map((lang) => (
          <option key={lang} value={lang}>
            {t(`language.${lang}`)}
          </option>
        ))}
      </NativeSelect>
    </div>
  )
}
