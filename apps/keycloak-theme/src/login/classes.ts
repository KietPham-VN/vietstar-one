import type { ClassKey } from 'keycloakify/login'

/**
 * Keycloak class keys mapped to the theme's classes (src/styles.css). The
 * Vietstar pages use these classes directly; the Keycloakify default pages
 * kept for the less common flows (passkey, profile update, registration, ...)
 * receive them through `kcClass`, so they share the same look. PatternFly and
 * Keycloak's own CSS are not loaded (`doUseDefaultCss = false`).
 */
export const classes = {
  kcHtmlClass: 'vs-html',
  kcBodyClass: 'vs-body',
  kcFormClass: 'vs-form',
  kcFormGroupClass: 'vs-field',
  kcFormGroupHeader: 'vs-field__header',
  kcLabelClass: 'vs-label',
  kcInputClass: 'vs-input',
  kcInputErrorMessageClass: 'vs-field-error',
  kcInputHelperTextBeforeClass: 'vs-hint',
  kcInputHelperTextAfterClass: 'vs-hint',
  kcInputGroup: 'vs-input-group',
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- Keycloak class key mapped to a CSS class name, not a credential
  kcFormPasswordVisibilityButtonClass: 'vs-input-group__toggle',
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- Keycloak class key mapped to a CSS class name, not a credential
  kcFormPasswordVisibilityIconShow: 'vs-icon-eye',
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- Keycloak class key mapped to a CSS class name, not a credential
  kcFormPasswordVisibilityIconHide: 'vs-icon-eye-off',
  kcFormOptionsClass: 'vs-options',
  kcFormButtonsClass: 'vs-actions',
  kcFormSettingClass: 'vs-settings',
  kcButtonClass: 'vs-btn',
  kcButtonPrimaryClass: 'vs-btn--primary',
  kcButtonDefaultClass: 'vs-btn--secondary',
  kcButtonBlockClass: 'vs-btn--block',
  kcAlertClass: 'vs-alert',
  kcAlertTitleClass: 'vs-alert__text',
  kcSelectAuthListClass: 'vs-choice-list',
  kcSelectAuthListItemClass: 'vs-choice',
  kcSelectAuthListItemIconClass: 'vs-choice__icon',
  kcSelectAuthListItemBodyClass: 'vs-choice__body',
  kcSelectAuthListItemHeadingClass: 'vs-choice__title',
  kcSelectAuthListItemDescriptionClass: 'vs-choice__description',
  kcSelectAuthListItemTitle: 'vs-subheading',
  kcRecoveryCodesList: 'vs-code-list',
  kcRecoveryCodesWarning: 'vs-alert vs-alert--warning',
  kcCheckboxInputClass: 'vs-checkbox',
  kcTextareaClass: 'vs-input vs-textarea',
  kcButtonSecondaryClass: 'vs-btn--secondary',
  kcSrOnlyClass: 'vs-sr-only',
  kcFormGroupErrorClass: 'vs-field--error',
  kcInputClassCheckbox: 'vs-check',
  kcInputClassCheckboxInput: 'vs-checkbox',
  kcInputClassCheckboxLabel: 'vs-check__label',
  kcInputClassRadio: 'vs-check',
  kcInputClassRadioInput: 'vs-radio',
  kcInputClassRadioLabel: 'vs-check__label',
  kcFormSocialAccountListClass: 'vs-choice-list',
  kcFormSocialAccountListButtonClass: 'vs-btn vs-btn--secondary vs-btn--block',
} satisfies Partial<Record<ClassKey, string>>
