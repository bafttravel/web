'use client';
import { getAuthInstance } from '@/lib/firebase';
import { fileSizeLabel, RECEIPT_MAX_SIZE } from '@/lib/admin/files';

export async function operationsFetch<T>(path: string, options: RequestInit = {}, getToken?: () => Promise<string>): Promise<T> {
  const token = getToken ? await getToken() : await getAuthInstance().currentUser?.getIdToken();
  if (!token) throw new Error('Iniciá sesión para continuar');
  const response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...options.headers }, cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'No se pudo completar la operación');
  return data as T;
}

export async function operationsDownload(path: string): Promise<Blob> {
  const user = getAuthInstance().currentUser;
  if (!user) throw new Error('Iniciá sesión para continuar');
  const response = await fetch(path, { headers: { Authorization: `Bearer ${await user.getIdToken()}` }, cache: 'no-store' });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || 'No se pudo descargar el voucher');
  }
  if (!response.headers.get('content-type')?.includes('application/pdf')) throw new Error('La respuesta no es un PDF válido');
  return response.blob();
}

export async function uploadFinanceReceipt(file: File): Promise<string> {
  const token = await getAuthInstance().currentUser?.getIdToken();
  if (!token) throw new Error('Iniciá sesión para adjuntar el comprobante.');
  const body = new FormData();
  body.set('file', file);
  const response = await fetch('/api/admin/comprobantes', { method: 'POST', body, headers: { Authorization: `Bearer ${token}` } });
  const result = await response.json().catch(() => null);
  if (response.status === 413) throw new Error(`El comprobante no puede superar ${fileSizeLabel(RECEIPT_MAX_SIZE)}.`);
  if (!response.ok) throw new Error(result?.error ?? 'No se pudo adjuntar el comprobante.');
  if (typeof result?.url !== 'string' || !result.url.startsWith('https://')) throw new Error('No se pudo adjuntar el comprobante.');
  return result.url;
}
