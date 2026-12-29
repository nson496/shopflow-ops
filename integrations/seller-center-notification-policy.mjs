const normalize = value => String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('en');

const HUMAN_VERIFICATION = [
  /captcha|verify (?:that )?you are human|human verification|prove you are human/i,
  /verify your identity|identity verification|security verification|verification required|verify to continue|prove it'?s you|confirm your identity|additional verification|verify your account|security check|re[- ]?enter your password|two[- ]factor|\b2fa\b|one[- ]time (?:password|passcode)|security code/i,
  /sign in again|log in again|login required|re[- ]?authenticate|suspicious activity|unusual activity|account security/i,
  /xác minh (?:danh tính|con người|người dùng|tài khoản|bảo mật)|xác nhận danh tính|xác thực hai lớp|đăng nhập lại|nhập lại mật khẩu|hoạt động (?:đáng ngờ|bất thường)|mã (?:otp|xác thực)/i
];

const UNSAFE_ACTION = [
  /\b(?:buy|purchase|pay|payment|fee|charge|label purchase)\b|mua nhãn|thanh toán|phí vận chuyển/i,
  /\b(?:confirm|ship|shipment|fulfill|cancel|refund|return)\b.{0,50}\b(?:order|shipment|shipping|refund|label|request)?\b|xác nhận.{0,30}(?:vận chuyển|đơn|gửi)|hủy đơn|hoàn tiền/i,
  /\b(?:change|update|edit)\b.{0,40}\b(?:order status|price|inventory|shop setting|shipping address)\b|thay đổi trạng thái đơn|đổi cài đặt shop|đổi giá|tồn kho/i,
  /\b(?:send|submit|share|provide)\b.{0,40}\b(?:information|details|data|document|form|message)\b|gửi (?:thông tin|dữ liệu|tin nhắn)/i,
  /\b(?:accept|agree to|authorize|grant access|new permission|terms and conditions|policy violation|policy warning)\b|chấp nhận điều khoản|cấp quyền|quyền mới|cảnh báo chính sách/i
];

const INFORMATIONAL = [
  /\b(?:new|latest|updated) (?:feature|features|tool|tools)\b/i,
  /\bfeature (?:update|announcement|introduction)\b/i,
  /\bwhat(?:'|’)s new\b/i,
  /\bnon[- ]mandatory product update\b/i,
  /cập nhật tính năng mới|giới thiệu tính năng mới|thông tin về tính năng/i
];

const DISMISS_ACTIONS = new Set(['close', 'dismiss', 'not now', 'đóng', 'bỏ qua', 'để sau']);
const SHIPPING_RATE_NOTICE = /^(?:live )?shipping rate card (?:upgrade|update)\b/i;
const INFORMATION_LINKS = new Set(['view details', 'learn more', 'see details', 'xem chi tiết', 'tìm hiểu thêm']);
const SHIPMENT_INSTRUCTIONS = /^shipment instructions\b/i;
const INSTRUCTION_TOGGLES = new Set(['show more', 'show less']);

export function classifySellerCenterNotice({ role = '', text = '', actions = [], detailInfoCallout = false } = {}) {
  const content = normalize(text);
  const actionNames = (Array.isArray(actions) ? actions : []).map(normalize);
  const base = { safeToDismiss: false, action: '', category: 'unknown_notice' };

  if (HUMAN_VERIFICATION.some(pattern => pattern.test(content))) {
    return { ...base, category: 'human_verification' };
  }
  const inlineNotice = ['alert', 'banner', 'region'].includes(role);
  if (inlineNotice && detailInfoCallout && SHIPMENT_INSTRUCTIONS.test(content)) {
    return actionNames.every(action => INSTRUCTION_TOGGLES.has(action))
      ? { ...base, category: 'shipment_instructions', action: 'none' }
      : { ...base, category: 'unsafe_confirmation' };
  }
  if (inlineNotice && SHIPPING_RATE_NOTICE.test(content)) {
    return actionNames.every(action => INFORMATION_LINKS.has(action) || DISMISS_ACTIONS.has(action))
      ? { ...base, category: 'shipping_rate_banner', action: 'none' }
      : { ...base, category: 'unsafe_confirmation' };
  }
  if (UNSAFE_ACTION.some(pattern => pattern.test(content)) || role === 'alertdialog') {
    return { ...base, category: 'unsafe_confirmation' };
  }
  if (!INFORMATIONAL.some(pattern => pattern.test(content))) {
    return base;
  }

  if (actionNames.length === 0 && (role === 'alert' || role === 'banner' || role === 'region')) {
    return { safeToDismiss: true, action: 'none', category: 'informational_banner' };
  }
  if (actionNames.length !== 1 || !DISMISS_ACTIONS.has(actionNames[0])) {
    return { ...base, category: 'ambiguous_notice' };
  }
  return { safeToDismiss: true, action: actionNames[0], category: 'informational_update' };
}

export function isSellerCenterStaffStop(code) {
  const value = String(code || '');
  return ['SHOP_VERIFICATION_REQUIRED', 'PROFILE_NEEDS_STAFF_LOGIN'].includes(value)
    || (value.startsWith('SELLER_CENTER_') && /STAFF|NOTICE|CHALLENGE|LAYOUT|PAGE_REQUIRED|TAB_AMBIGUOUS/.test(value));
}
