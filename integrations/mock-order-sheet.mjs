import { buildOrderSheetPreview } from './order-sheet-preview.mjs';

export function createMockOrderSheetAdapter({ mapRowByHeader } = {}) {
  let writeAttempts = 0;
  return {
    mode: 'mock-dry-run',
    async preview(input = {}) {
      return buildOrderSheetPreview({ ...input, mapRowByHeader });
    },
    async appendRows() {
      writeAttempts++;
      const error = new Error('Mock Sheet adapter không hỗ trợ ghi; dry-run không được tạo side effect.');
      error.code = 'DRY_RUN_WRITE_BLOCKED';
      throw error;
    },
    stats() { return { mode: 'mock-dry-run', writeAttempts }; }
  };
}
