const encoder = new TextEncoder();

/** Constant-time string comparison (Workers' crypto.subtle.timingSafeEqual). */
export function timingSafeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  if (left.byteLength !== right.byteLength) return false;
  return crypto.subtle.timingSafeEqual(left, right);
}
