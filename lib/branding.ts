export function normalizeBrandName(name: string): string {
  return name.replace(/\b(?:baft(?:\s+travel\b)?|baftravel)\b/gi, 'BAFT');
}
