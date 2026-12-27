/** Etsy remains a manual-only source until platform permission is confirmed in writing. */
export function createEtsyAdapter() {
  const locked = () => {
    const error = new Error('Etsy chỉ hỗ trợ dữ liệu do nhân viên nhập hoặc được phép sử dụng; app không gọi Etsy API và không scrape.');
    error.code = 'ETSY_PLATFORM_LOCKED';
    return error;
  };
  return {
    status() {
      return {
        service: 'Etsy',
        configured: false,
        connected: false,
        mode: 'manual',
        capabilities: ['manual entry', 'local draft', 'XLSX export'],
        message: 'Hỗ trợ thủ công · Etsy API, scrape và UI automation đang khóa.'
      };
    },
    search() { throw locked(); }
  };
}
