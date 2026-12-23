import { NextResponse } from 'next/server';
import { isSecureRequest } from '../../../lib/session-cookie';

export async function POST(request: Request) {
  const response = NextResponse.json({ authenticated: false });
  response.cookies.set('twiggy_session', '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(request),
    path: '/',
    maxAge: 0,
  });
  response.cookies.set('twiggy_session', '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(request),
    path: '/api/backend',
    maxAge: 0,
  });
  return response;
}
