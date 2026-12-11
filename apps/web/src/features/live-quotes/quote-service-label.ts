export function quoteServiceLabel(code: string) {
  if (code === 'JT_EXPRESS') return 'Chuyển phát nhanh J&T';
  if (code === 'VTP_VCN') return 'Chuyển phát nhanh';
  if (code === 'VTP_VHT') return 'Hỏa tốc';
  return code.startsWith('VTP_') ? 'Dịch vụ Viettel Post' : code;
}
