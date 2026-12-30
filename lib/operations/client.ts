'use client';
import { getAuthInstance } from '@/lib/firebase';
import { invalidateAdminData } from '@/lib/admin/session-cache';
import { fileSizeLabel, RECEIPT_MAX_SIZE } from '@/lib/admin/files';

export async function operationsFetch<T>(path: string, options: RequestInit = {}, getToken?: () => Promise<string>): Promise<T> {
  if (!getToken && !getAuthInstance().currentUser) await getAuthInstance().authStateReady();
  const token = getToken ? await getToken() : await getAuthInstance().currentUser?.getIdToken();
  if (!token) throw new Error('Iniciá sesión para continuar');
  const response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...options.headers }, cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'No se pudo completar la operación');
  if (options.method && options.method !== 'GET') invalidateAdminData();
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

export async function uploadFinanceReceipt(file: File, onProgress?: (percent: number) => void): Promise<string> {
  const token = await getAuthInstance().currentUser?.getIdToken();
  if (!token) throw new Error('Iniciá sesión para adjuntar el comprobante.');
  const body = new FormData();
  body.set('file', file);
  const { status, result } = await new Promise<{ status: number; result: { url?: string; error?: string } | null }>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', '/api/admin/comprobantes');
    request.setRequestHeader('Authorization', `Bearer ${token}`);
    request.responseType = 'json';
    request.timeout = 120000;
    request.upload.onprogress = ({ loaded, total, lengthComputable }) => {
      if (lengthComputable && total) onProgress?.(Math.floor(loaded * 100 / total));
    };
    request.onload = () => resolve({ status: request.status, result: request.response });
    request.onerror = request.onabort = request.ontimeout = () => reject(new Error('No se pudo subir el comprobante. Intentá de nuevo.'));
    request.send(body);
  });
  if (status === 413) throw new Error(`El comprobante no puede superar ${fileSizeLabel(RECEIPT_MAX_SIZE)}.`);
  if (status < 200 || status >= 300) throw new Error(result?.error ?? 'No se pudo adjuntar el comprobante.');
  if (typeof result?.url !== 'string' || !result.url.startsWith('https://')) throw new Error('No se pudo adjuntar el comprobante.');
  return result.url;
}
