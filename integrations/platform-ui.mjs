export function createPlatformUiAdapter() {
  const blocked = () => {
    const error = new Error('Live UI automation đang khóa. Chỉ hỗ trợ nhân viên thao tác thủ công cho tới khi có chấp thuận bằng văn bản phù hợp của nền tảng.');
    error.code = 'PLATFORM_UI_DISABLED';
    return error;
  };
  return {
    status() {
      return {
        enabled: false,
        mode: 'disabled',
        message: 'Platform UI adapter bị khóa mặc định; ShopFlow không đọc inbox/listing, không scrape và không gửi/đăng/xác nhận thay nhân viên.'
      };
    },
    readPage() { throw blocked(); },
    performAction() { throw blocked(); }
  };
}
