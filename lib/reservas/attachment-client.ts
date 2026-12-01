export async function attachReservationFile(endpoint: string, token: string, file: File) {
  const body = new FormData();
  body.set('file', file);
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body,
  }).catch(() => { throw new Error('Se perdió la conexión. Podés reintentar sin duplicar el archivo.'); });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.ok !== true) {
    const message = response.status === 413 ? 'El adjunto no puede superar 4 MB.' : result?.error || 'No se pudo adjuntar el archivo.';
    const reference = result?.reference ? ` Referencia: ${result.reference}.` : '';
    throw new Error(`${message}${reference}`);
  }
}
