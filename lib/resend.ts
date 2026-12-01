import { Resend } from 'resend';
import { normalizeBrandName } from './branding.ts';

const apiKey = process.env.RESEND_API_KEY;
const fromEnv = process.env.RESEND_FROM_EMAIL ?? 'reply@tucsdigital.com';
const brandName = normalizeBrandName(process.env.BRAND_NAME ?? 'BAFT');

export const resend = apiKey ? new Resend(apiKey) : null;

export function normalizeEmailSender(from: string): string {
  return from.replace(/^([^<]*)(<[^>]+>)$/, (_, name: string, address: string) => `${normalizeBrandName(name)}${address}`);
}

export function getFromEmail(branded = true): string {
  const val = String(fromEnv).trim();
  if (!branded) {
    const match = val.match(/<([^>]+)>/);
    return match ? match[1] : val;
  }
  if (val.includes('<') && val.includes('>')) {
    return normalizeEmailSender(val);
  }
  return `${brandName} <${val}>`;
}

export function isResendConfigured(): boolean {
  return Boolean(apiKey);
}
