export function getSafeHttpUrl(value?: string): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;

  try {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

export function getTrustedOpenAccessPdfUrl(value?: string): string | undefined {
  return getSafeHttpUrl(value);
}
