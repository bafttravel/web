import { NextResponse } from 'next/server';

export function GET(request: Request) {
  // The browser carries over the fragment to a redirect target without one.
  return NextResponse.redirect(new URL('/consultar-reserva/detalle', request.url), {
    headers: {
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}
