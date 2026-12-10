import { NextResponse } from 'next/server';

export function POST() {
  return NextResponse.json({ error: 'Este enlace ya no está disponible. Solicitá uno nuevo con el email de tu cuenta.' },
    { status: 410, headers: { 'Cache-Control': 'no-store' } });
}
