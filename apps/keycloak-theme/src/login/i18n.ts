import { i18nBuilder } from '@keycloakify/angular/login'
import type { ThemeName } from '../kc.gen'

/*
 * Vietnamese is the only language of Vietstar One. Keycloakify 11.16.4 has no
 * Vietnamese in its default message set, so `vi` is added as an extra
 * language with a complete bundle (./i18n/messages_vi.ts).
 *
 * The custom translations below are (1) Keycloak 26.8 server-side message keys
 * that are not part of Keycloakify's default set, so a message Keycloak renders
 * on the server (`message.summary`) is Vietnamese too, and (2) the theme's own
 * `vs*` strings. `keycloakify build` evaluates this object statically and
 * writes it to the theme's messages_vi.properties: keep it a plain literal.
 */
const i18n = i18nBuilder
  .withThemeName<ThemeName>()
  .withExtraLanguages({
    vi: {
      label: 'Tiếng Việt',
      getMessages: () => import('./i18n/messages_vi'),
    },
  })
  .withCustomTranslations({
    vi: {
      // Vietstar One strings.
      vsBrandName: 'Vietstar One',
      vsHome: 'Trang chủ',
      vsSigningIn: 'Đang đăng nhập…',
      vsSubmitting: 'Đang xử lý…',
      vsSignedInAs: 'Tài khoản đăng nhập',
      vsResetPasswordSubmit: 'Gửi hướng dẫn',
      vsUpdatePasswordDescription: 'Mật khẩu mới được dùng cho các lần đăng nhập tiếp theo.',
      vsVerifyEmailResendHint: 'Chưa nhận được email?',
      vsVerifyEmailResend: 'Gửi lại email xác minh',
      vsPageExpiredDescription:
        'Phiên xác thực đã hết hạn do không có thao tác trong thời gian dài hoặc trang đã được mở lại từ lịch sử trình duyệt.',
      vsPageExpiredRestart: 'Đăng nhập lại',
      vsPageExpiredContinue: 'Tiếp tục đăng nhập',
      vsOtpDescription: 'Nhập mã gồm các chữ số do ứng dụng xác thực trên điện thoại hiển thị.',
      vsOtpCredentialLegend: 'Thiết bị xác thực',
      vsTotpSecretLabel: 'Khoá thiết lập',
      vsTotpQrAlt: 'Mã QR để thiết lập ứng dụng xác thực',
      vsTotpSettingsLabel: 'Thông số cấu hình',
      vsSelectAuthenticatorDescription: 'Chọn cách xác minh danh tính để tiếp tục.',
      vsLogoutDescription: 'Phiên làm việc trên thiết bị này sẽ kết thúc.',
      vsErrorDescription: 'Không thể hoàn tất yêu cầu.',
      vsInfoTitle: 'Thông báo',
      vsTermsDescription: 'Vui lòng đọc và đồng ý với điều khoản sử dụng để tiếp tục.',
      vsFrontchannelLogoutDone: 'Đã đăng xuất khỏi các ứng dụng.',
      vsRequiredActions: 'Thao tác cần thực hiện:',

      // Keycloak 26.8 server-side keys outside Keycloakify's default set.
      doSwitchOrganization: 'Chuyển tổ chức',
      codeSuccess: 'Mã thành công',
      did: 'Định danh (DID)',
      userDelegationScopeConsentText: 'Uỷ quyền token cho quản trị viên {0}?',
      clientDelegationScopeConsentText: 'Cho phép {0} thay mặt bạn thực hiện thao tác?',
      emailVerifyInstruction4: 'Để xác minh địa chỉ email, chúng tôi sẽ gửi email hướng dẫn đến {0}.',
      emailVerifyResend: 'Gửi lại email xác minh',
      emailVerifySend: 'Gửi email xác minh',
      emailVerifySendCooldown: 'Vui lòng đợi {0} giây trước khi gửi lại email xác minh.',
      accountPermanentlyDisabledMessage: 'Tài khoản đã bị khoá do đăng nhập sai quá nhiều lần. Vui lòng liên hệ quản trị viên.',
      accountTemporarilyDisabledMessageTotp: 'Mã xác thực không đúng.',
      accountPermanentlyDisabledMessageTotp: 'Mã xác thực không đúng.',
      'error-non-ascii-local-part-email': 'Phần trước ký tự @ của email chỉ được chứa ký tự ASCII.',
      'error-non-ascii-email': 'Địa chỉ email chỉ được chứa ký tự ASCII.',
      accountUpdatedTitle: 'Tài khoản đã được cập nhật',
      identityProviderLinkSuccessHeader: 'Đã xác nhận liên kết tài khoản',
      identityProviderLinkConfirmedAlreadyMessage: 'Liên kết tài khoản của bạn với tài khoản {1} của {0} đã được xác nhận trước đó.',
      identityProviderLinkConfirmedAlreadyMessageHeader: 'Liên kết tài khoản đã được xác nhận',
      identityProviderAlreadyLinkedToCurrentUserMessage: 'Tài khoản của bạn đã được liên kết với nhà cung cấp danh tính {0}.',
      emailVerifiedMessageHeader: 'Địa chỉ email đã được xác minh',
      emailVerifiedAlreadyMessageHeader: 'Địa chỉ email đã được xác minh',
      emailVerificationCancelled: 'Yêu cầu xác minh email này đã bị quản trị viên huỷ.',
      confirmAccountLinkingBody:
        'Nếu liên kết, bạn cũng có thể đăng nhập bằng tài khoản {0} của nhà cung cấp danh tính {1}. Đừng tiếp tục nếu bạn không yêu cầu liên kết hoặc không muốn liên kết tài khoản.',
      confirmEmailAddressVerificationHeader: 'Xác minh địa chỉ email',
      'requiredAction.delete_account': 'Xoá tài khoản',
      'requiredAction.UPDATE_EMAIL': 'Cập nhật email',
      'requiredAction.webauthn-register': 'Đăng ký passkey',
      'requiredAction.VERIFY_PROFILE': 'Xác minh thông tin tài khoản',
      'requiredAction.delete_credential': 'Xoá thông tin xác thực',
      'requiredAction.idp_link': 'Liên kết nhà cung cấp danh tính',
      'requiredAction.update_user_locale': 'Cập nhật ngôn ngữ',
      'recovery-authn-codes-display-name': 'Mã khôi phục',
      'recovery-authn-codes-help-text': 'Nhập một mã khôi phục từ danh sách đã tạo trước đó.',
      'webauthn-error-registration-not-allowed-aaguid':
        'Không cho phép loại khoá bảo mật này (AAGUID {0}). Vui lòng dùng khoá bảo mật khác.',
      'webauthn-error-registration-aaguid-attestation-required':
        "Tổ chức yêu cầu khoá bảo mật đã được xác thực. Định dạng chứng thực 'none' không được chấp nhận; vui lòng dùng khoá có chứng thực.",
      'webauthn-error-registration-attachment-mismatch':
        "Tổ chức yêu cầu loại khoá bảo mật khác (Authenticator Attachment '{0}' không hợp lệ). Vui lòng dùng đúng loại khoá.",
      'webauthn-error-api-not-allowed':
        'Thao tác passkey không được phép hoặc đã hết thời gian. Có thể bạn đã huỷ yêu cầu, phản hồi quá lâu hoặc thao tác không được phép trong ngữ cảnh này. Vui lòng thử lại.',
      'webauthn-error-api-invalid-state': 'Passkey này đã được đăng ký.',
      'webauthn-error-api-security': 'Đã xảy ra lỗi bảo mật khi dùng passkey. Hãy kiểm tra bạn đang ở đúng trang và thử lại.',
      'webauthn-error-duplicated-device': 'Đã có thiết bị trùng tên.',
      'webauthn-error-user-not-present': 'Cần xác nhận có mặt người dùng.',
      'webauthn-error-user-not-verified': 'Cần xác minh người dùng.',
      'webauthn-error-bad-origin': 'Nguồn gốc (origin) của passkey không khớp.',
      'webauthn-error-bad-rpid': 'RP ID của passkey không khớp.',
      'webauthn-error-bad-challenge': 'Challenge của passkey không khớp hoặc đã hết hạn.',
      'webauthn-error-bad-signature': 'Xác minh chữ ký passkey thất bại.',
      credentialOfferTitle: 'Nhận {0} của bạn',
      credentialOfferStep1:
        'Nhận {0} bằng cách quét mã QR sau bằng ví điện tử trên thiết bị khác, hoặc mở trực tiếp Offer URL nếu ví điện tử có trên thiết bị này.',
      credentialOfferStep2: 'Tiếp tục đăng nhập vào ứng dụng sau khi đã nhận {0} vào ví.',
      credentialOfferUri: 'Offer URI',
      naturalPersonScopeConsentText: 'Giấy tờ định danh cá nhân có thể xác minh',
      'identity-provider-login-label-divider': 'hoặc đăng nhập bằng',
      orLabel: 'hoặc',
      signInWithProvider: 'Đăng nhập bằng {0}',
      'code-clipboard-label': 'Hiện nội dung',
      'code-copy-label': 'Sao chép',
      'code-copy-success': 'Đã sao chép mã.',
      'code-copy-failure': 'Không thể sao chép mã.',
      notMemberOfOrganization: 'Người dùng không thuộc tổ chức {0}',
      notMemberOfAnyOrganization: 'Người dùng không thuộc tổ chức nào',
      emailVerificationPending:
        'Email xác minh đã được gửi đến {0}. Gửi lại biểu mẫu không thay đổi để nhận lại email, hoặc nhập địa chỉ email khác.',
      orgMemberAlready: 'Bạn đã là thành viên của tổ chức {1}.',
      orgDisabledMessage: 'Tổ chức hiện không khả dụng và không nhận thành viên mới.',
      staleInviteOrgLink: 'Liên kết không còn hiệu lực. Có thể liên kết đã hết hạn hoặc đã được sử dụng.',
      traceIdSupportMessage: 'Khi liên hệ hỗ trợ, vui lòng cung cấp mã theo dõi sau: {0}',
      oid4vpLoginTitle: 'Đăng nhập bằng ví điện tử',
      oid4vpOpenWalletApp: 'Mở ứng dụng ví',
      oid4vpScanQrCodeTitle: 'Quét mã QR',
      oid4vpScanQrCode: 'Dùng ứng dụng ví trên thiết bị khác để quét mã này',
      oid4vpQrCodeAlt: 'Mã QR để đăng nhập bằng ví trên thiết bị khác',
      oid4vpQrExpired: 'Mã QR không còn hiệu lực. Để bắt đầu lại quá trình đăng nhập',
    },
  })
  .build()

export const { getI18n } = i18n
export type I18n = typeof i18n.ofTypeI18n
