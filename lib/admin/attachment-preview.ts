type AttachmentMetadata = { url: string; name?: string; type?: string };

export function attachmentPreviewInfo(attachment: AttachmentMetadata) {
  let url: URL | undefined;
  try {
    const parsed = new URL(attachment.url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') url = parsed;
  } catch { /* No preview or link for an invalid URL. */ }

  const type = attachment.type?.trim().toLowerCase() ?? '';
  const extension = [attachment.name, url?.pathname]
    .map((value) => value?.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase())
    .find(Boolean);
  if (type === 'application/pdf' || (!type || type === 'application/octet-stream') && extension === 'pdf') {
    return { href: url?.href, kind: 'pdf', label: 'PDF' } as const;
  }
  if (type.startsWith('image/') || (!type || type === 'application/octet-stream') && /^(jpg|jpeg|png|gif|webp|avif|svg|bmp|ico)$/.test(extension ?? '')) {
    return { href: url?.href, kind: 'image', label: extension?.toUpperCase() || 'Imagen' } as const;
  }
  return { href: url?.href, kind: 'file', label: extension?.toUpperCase() || 'Archivo' } as const;
}
