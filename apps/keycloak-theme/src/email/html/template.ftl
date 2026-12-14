<#--
  Vietstar One email layout for every HTML email of Keycloak's base templates
  (verify email, password reset, required actions, email update, lockout and
  event notifications). Plain, accessible HTML: one column, real text, no
  images or remote resources. Email clients do not support CSS custom
  properties, so the colors are inline copies of the design tokens
  (src/tokens.css): background #f5f6f7, surface #ffffff, border #e2e5e7,
  foreground #24282b, muted #5b5f62, primary #183d32.
-->
<#macro emailLayout>
<!DOCTYPE html>
<html lang="${locale.language}" dir="${(ltr)?then('ltr','rtl')}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${realmName!"Vietstar One"}</title>
<style>
  body { margin: 0; padding: 0; background: #f5f6f7; }
  .vs-content p { margin: 0 0 16px; }
  .vs-content p:last-child { margin-bottom: 0; }
  .vs-content a { color: #183d32; font-weight: 600; text-decoration: underline; }
</style>
</head>
<body style="margin: 0; padding: 0; background: #f5f6f7; color: #24282b; font-family: 'Be Vietnam Pro', 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14px; line-height: 22px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background: #f5f6f7;">
  <tr>
    <td align="center" style="padding: 24px 12px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width: 560px; background: #ffffff; border: 1px solid #e2e5e7; border-radius: 8px;">
        <tr>
          <td style="padding: 16px 24px; border-bottom: 1px solid #e2e5e7;">
            <span aria-hidden="true" style="display: inline-block; width: 28px; height: 28px; line-height: 28px; text-align: center; vertical-align: middle; background: #183d32; color: #ffffff; border-radius: 6px; font-family: 'Source Code Pro', Consolas, monospace; font-size: 12px; font-weight: 600;">V1</span>
            <span style="vertical-align: middle; margin-left: 8px; font-size: 15px; font-weight: 600; color: #24282b;">Vietstar One</span>
          </td>
        </tr>
        <tr>
          <td class="vs-content" style="padding: 24px; color: #24282b;">
            <#nested>
          </td>
        </tr>
        <tr>
          <td style="padding: 16px 24px; border-top: 1px solid #e2e5e7; color: #5b5f62; font-size: 12px; line-height: 18px;">
            ${msg("vsEmailFooter")}
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>
</#macro>
