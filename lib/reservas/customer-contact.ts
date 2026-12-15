import { reservationWhatsAppRecipient } from './whatsapp-message.ts';

export function isCorporateEmail(email: string) {
  return /@(?:[\w-]+\.)*baftravel\.com$/i.test(email.trim());
}

export function emailRequestUrl(contact: { customerPhone?: string | null; customerCountry?: string | null }) {
  const phone = reservationWhatsAppRecipient(contact);
  const text = '¡Hola! Somos de BAFT. ¿Nos compartís tu correo electrónico para enviarte la confirmación y el voucher de tu excursión? ¡Gracias!';
  return phone ? `https://wa.me/${phone}?text=${encodeURIComponent(text)}` : null;
}

export function whatsappOnlyError(contact: {
  whatsappOnly?: boolean; customerEmail?: string; customerPhone?: string | null; customerCountry?: string | null;
}) {
  if (!contact.whatsappOnly) return null;
  if (contact.customerEmail?.trim()) return 'Para gestionar solo por WhatsApp, dejá el email vacío.';
  if (!reservationWhatsAppRecipient(contact)) return 'Completá el número de WhatsApp con código de país.';
  return null;
}
