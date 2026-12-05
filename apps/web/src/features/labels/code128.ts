/**
 * Code 128 set B (FEAT-LBL-01 D3, D9.5): bar and space widths, in modules, for symbol values
 * 0-106 (ISO/IEC 15417). Every symbol is 11 modules wide; the stop symbol (106) is 13.
 */
// biome-ignore format: the symbol table reads as rows of nine
const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212',
  '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221',
  '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221',
  '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321',
  '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331', '132131',
  '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131',
  '311123', '311321', '331121', '312113', '312311', '332111', '314111', '221411', '431111',
  '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114',
  '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242',
  '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311',
  '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
] as const;

export const CODE128_PATTERNS: readonly string[] = PATTERNS;
const START_B = 104;
const STOP = 106;
/** Quiet zone on each side, in modules (at least 10 by the standard). */
export const QUIET_ZONE = 10;

/** Set B covers ASCII 32-127; a printed tracking code also needs a visible character. */
export const isCode128B = (text: string) => /^[\x20-\x7e]+$/.test(text) && text.trim() !== '';

/**
 * Symbol values for `text`: start B, one value per character (code - 32), the modulo-103 check
 * symbol (start value plus each value times its 1-based position) and stop. Null when set B
 * cannot encode the text.
 */
export function code128Values(text: string): number[] | null {
  if (!isCode128B(text)) return null;
  const data = [...text].map((char) => char.charCodeAt(0) - 32);
  const check = data.reduce((sum, value, index) => sum + value * (index + 1), START_B) % 103;
  return [START_B, ...data, check, STOP];
}

export interface Bar {
  /** Left edge, in modules from the start of the left quiet zone. */
  x: number;
  width: number;
}

/** The dark bars of `text` and the total width in modules (quiet zones included), or null. */
export function code128Bars(text: string): { bars: Bar[]; width: number } | null {
  const values = code128Values(text);
  if (!values) return null;
  const bars: Bar[] = [];
  let x = QUIET_ZONE;
  for (const value of values) {
    [...PATTERNS[value]].forEach((digit, index) => {
      const width = Number(digit);
      // Elements alternate bar, space, bar...; every symbol starts with a bar.
      if (index % 2 === 0) bars.push({ x, width });
      x += width;
    });
  }
  return { bars, width: x + QUIET_ZONE };
}
