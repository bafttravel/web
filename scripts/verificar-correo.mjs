import { resolveCname, resolveMx, resolveTxt } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';

// Run after importing the zone. No customer data, credentials or test mail in the output.
const domain = 'avisos.baftravel.com';
const zone = await readFile(new URL('../docs/avisos-baftravel.zone', import.meta.url), 'utf8');
const lines = zone.split(/\r?\n/).filter(line => line && !line.startsWith(';'));
const checks = await Promise.all(lines.map(async line => {
  const [host, , , type, ...values] = line.split(' ');
  const expected = values.join(' ').replace(/^"|"$/g, '').replace(/\.$/, '');
  const name = host.replace(/\.$/, '');
  try {
    const records = type === 'MX' ? (await resolveMx(name)).map(r => `${r.priority} ${r.exchange}`)
      : type === 'CNAME' ? await resolveCname(name) : (await resolveTxt(name)).map(parts => parts.join(''));
    const matches = records.includes(expected);
    return { name, type, status: matches ? 'OK' : 'No coincide con el archivo de zona' };
  } catch (error) {
    return { name, type, status: error.code ?? 'Error de consulta' };
  }
}));
for (const check of checks) console.log(check.type, check.name, check.status);
if (checks.length !== 5 || checks.some(check => check.status !== 'OK')) {
  console.error('DNS pendiente. Conservá el remitente actual y revisá Cloudflare.');
  process.exitCode = 1;
} else if (process.env.RESEND_API_KEY) {
  const api = async (path, method = 'GET') => {
    const result = await fetch(`https://api.resend.com/domains${path}`, {
      method, headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(10000),
    });
    if (!result.ok) throw new Error(`Resend respondió ${result.status}. Revisá los permisos de la clave.`);
    return result.json();
  };
  const sender = (await api('')).data.find(entry => entry.name === domain);
  if (!sender) throw new Error(`No se encontró ${domain} en esta cuenta de Resend.`);
  if (sender.status === 'verified') console.log('Dominio verificado. Configurá RESEND_FROM_EMAIL=reservas@avisos.baftravel.com en Vercel.');
  else {
    if (process.argv.includes('--verificar')) await api(`/${sender.id}/verify`, 'POST');
    console.log(`Estado en Resend: ${sender.status}. Esperá a que figure Verified antes de cambiar el remitente.`);
    process.exitCode = 1;
  }
} else console.log('DNS correcto. Confirmá que Resend indique Verified antes de cambiar el remitente.');
