export type ReservationMessage = {
  brand: string;
  title: string;
  intro?: string[];
  status?: string;
  details: string[];
  outro?: string[];
  action?: { label: string; url: string };
  support?: { email: string; whatsapp: string };
};

export function reservationSummary(data: {
  experienceTitle: string;
  dateFormatted: string;
  customerName: string;
  paymentLabel: string;
  pickupTime?: string;
  departureTime?: string;
  pickupHotel?: string;
  pickupAddress?: string;
}) {
  const pickup = [data.pickupHotel, data.pickupAddress].filter(Boolean).join(' — ');
  const time = data.pickupTime || data.departureTime || 'A confirmar';
  const departure = data.pickupTime && data.departureTime && data.pickupTime !== data.departureTime
    ? ` (salida: ${data.departureTime})`
    : '';
  return [
    `Excursión: ${data.experienceTitle}`,
    `Fecha: ${data.dateFormatted || 'A coordinar'}`,
    `A partir de: ${time}${departure}`,
    `Punto de encuentro: ${pickup || 'A confirmar'}`,
    `A nombre de: ${data.customerName || 'Sin informar'}`,
    `Pago: ${data.paymentLabel}`,
  ];
}

function escape(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
}

function linkUrl(link?: { url: string }) {
  try {
    const url = new URL(link?.url ?? '');
    return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

export function reservationMessageText(message: ReservationMessage) {
  const action = linkUrl(message.action);
  const { email, whatsapp } = supportLinks(message.support);
  return [
    [message.brand, message.title].join('\n'),
    [...(message.intro ?? []), message.status].filter(Boolean).join('\n\n'),
    message.details.join('\n'),
    message.outro?.join('\n'),
    action ? `${message.action!.label}: ${action}` : '',
    email || whatsapp ? `Si necesitás ayuda, escribinos por ${[
      whatsapp ? `WhatsApp (${whatsapp})` : '', email ? `correo a ${email}` : '',
    ].filter(Boolean).join(' o por ')}.` : '',
  ].filter(Boolean).join('\n\n');
}

function supportLinks(support: ReservationMessage['support']) {
  const address = support?.email?.trim() ?? '';
  const phone = support?.whatsapp?.replace(/\D/g, '') ?? '';
  return {
    email: /^[^\s@<>"'?#:]+@[^\s@<>"'?#:]+\.[a-z]{2,}$/i.test(address) ? address : '',
    whatsapp: phone ? `https://wa.me/${phone}` : '',
  };
}

export function reservationMessageHtml(message: ReservationMessage) {
  const action = linkUrl(message.action);
  const { email, whatsapp } = supportLinks(message.support);
  const paragraphs = (lines: string[]) => lines.map((line) => escape(line).replace(/\r?\n/g, '<br>')).join('<br>');
  const details = message.details.map(line => {
    const safe = paragraphs([line]);
    return /^(Reserva|Excursión|Fecha|A partir de|Punto de encuentro):/.test(line) ? `<strong>${safe}</strong>` : safe;
  }).join('<br>');
  const link = (label: string, url: string) => `<a href="${escape(url)}" style="color:#174c3c;font-weight:600;text-decoration:underline">${escape(label)}</a>`;
  const contact = [whatsapp ? link('WhatsApp', whatsapp) : '', email ? `correo a ${link(email, `mailto:${email}`)}` : ''].filter(Boolean).join(' o por ');
  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(message.title)}</title>
</head>
<body style="margin:0;background-color:#eef3ef;color:#202420;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.55">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#eef3ef" style="background-color:#eef3ef">
    <tr>
      <td align="center" style="padding:28px 16px">
        <!--[if mso]><table role="presentation" width="520" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#ffffff" style="max-width:520px;background-color:#fff;border:1px solid #d9e2db;border-top:5px solid #174c3c;border-radius:12px">
          <tr>
            <td align="left" style="padding:26px 24px;color:#202420;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.55;overflow-wrap:anywhere">
              <p style="margin:0 0 12px;color:#174c3c;font-size:13px;font-weight:700;letter-spacing:1px">${escape(message.brand)}</p>
              <h1 style="margin:0 0 20px;font-size:28px;line-height:1.2">${escape(message.title)}</h1>
              ${(message.intro ?? []).map((line) => `<p style="margin:0 0 14px">${escape(line)}</p>`).join('\n              ')}
              ${message.status ? `<p style="margin:0 0 14px;color:#174c3c;font-weight:700">${escape(message.status)}</p>` : ''}
              <p style="margin:0${action || contact || message.outro?.length ? ' 0 22px' : ''}">${details}</p>
              ${message.outro?.length ? `<p style="margin:0${action || contact ? ' 0 22px' : ''}">${paragraphs(message.outro)}</p>` : ''}
              ${action ? `<p style="margin:0${contact ? ' 0 22px' : ''}"><a href="${escape(action)}" style="display:inline-block;background-color:#174c3c;border:1px solid #174c3c;border-radius:6px;color:#fff;padding:10px 18px;mso-padding-alt:0;font-weight:700;text-decoration:none"><!--[if mso]><i style="mso-font-width:150%;mso-text-raise:18pt" hidden>&emsp;</i><![endif]--><span style="mso-text-raise:9pt">${escape(message.action!.label)}</span><!--[if mso]><i style="mso-font-width:150%" hidden>&emsp;&#8203;</i><![endif]--></a></p>` : ''}
              ${contact ? `<p style="margin:0;color:#535b54;font-size:14px">Si necesitás ayuda, escribinos por ${contact}.</p>` : ''}
            </td>
          </tr>
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;
}
