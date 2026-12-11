export const JT_FEE_PATH = '/spmComCost/getComCost';
export const JT_QUOTE_PRODUCT = 'EXPRESS';
export const JT_QUOTE_GOODS = 'bm000010';

export function readJtFeeTotal(raw: unknown): number | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.hasOwn(raw, 'price')) {
    return null;
  }
  // The table specifies a string; the official success example sends a JSON number.
  const { price } = raw as { price: unknown };
  if (
    typeof price !== 'number' &&
    !(typeof price === 'string' && price.length <= 40 && /^\d+(?:\.0+)?$/.test(price))
  ) {
    return null;
  }
  const vnd = Number(price);
  return Number.isSafeInteger(vnd) && vnd >= 0 ? vnd : null;
}
