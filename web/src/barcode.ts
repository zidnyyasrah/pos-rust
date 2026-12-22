// Barcodes as strings of 1 (bar) and 0 (space), one character per module.
const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const SIDE = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];
const flip = (s: string) => s.replace(/./g, (c) => (c === "1" ? "0" : "1"));
const back = (s: string) => [...s].reverse().join("");

/** EAN-8, UPC-A or EAN-13 with a correct check digit. */
export const isEan = (s: string) => /^(\d{8}|\d{12,13})$/.test(s) && [...s].reverse().reduce((a, d, i) => a + +d * (i % 2 ? 3 : 1), 0) % 10 === 0;
export const isEan13 = (s: string) => s.length === 13 && isEan(s);

function ean13(s: string) {
  const left = [...s.slice(1, 7)].map((d, i) => (SIDE[+s[0]][i] === "L" ? L[+d] : back(flip(L[+d])))).join("");
  const right = [...s.slice(7)].map((d) => flip(L[+d])).join("");
  return `101${left}01010${right}101`;
}

// Code 128 set B: widths of bar, space, bar, ... for values 0 to 106.
const W = ("212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 " +
  "223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 " +
  "112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 " +
  "311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 " +
  "122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 " +
  "214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112").split(" ");

function code128(s: string) {
  const v = [...s].map((c) => c.charCodeAt(0) - 32);
  const sum = v.reduce((a, x, i) => a + x * (i + 1), 104) % 103;
  return [104, ...v, sum, 106].map((x) => [...W[x]].map((n, i) => (i % 2 ? "0" : "1").repeat(+n)).join("")).join("");
}

/** null when the text cannot be printed as a barcode. */
export function bars(s: string | null): string | null {
  if (!s) return null;
  if (isEan13(s)) return ean13(s);
  return /^[ -~]{1,20}$/.test(s) ? code128(s) : null;
}
