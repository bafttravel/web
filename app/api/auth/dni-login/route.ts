import { NextResponse } from 'next/server';

export function POST() {
  return NextResponse.json({ error: 'El ingreso con DNI ya no está disponible. Usá tu correo y contraseña.' },
    { status: 410, headers: { 'Cache-Control': 'no-store' } });
}
