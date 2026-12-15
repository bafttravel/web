import { Resend } from 'resend';
import { normalizeBrandName } from './branding.ts';

const apiKey = process.env.RESEND_API_KEY;
const fromEnv = process.env.RESEND_FROM_EMAIL ?? '';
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

export function isValidResendSender(from: string): boolean {
  if (/\p{Cc}/u.test(from)) return false;
  const address = from.match(/^[^<>]+<([^<>]+)>$/)?.[1] ?? from;
  return /^[^\s<>,@]+@[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)+$/i.test(address);
}

export function isResendSenderConfigurationError(message: string): boolean {
  return /\bdomain\b.{0,250}\bnot verified\b|\binvalid\b.{0,40}\bfrom\b|\bfrom\b.{0,40}\binvalid\b/i.test(message);
}

export function isResendConfigured(): boolean {
  return Boolean(apiKey && isValidResendSender(getFromEmail()));
}
