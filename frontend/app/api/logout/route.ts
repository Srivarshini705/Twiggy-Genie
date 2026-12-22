import { NextResponse } from 'next/server';

export async function POST() {
  const response = NextResponse.json({ authenticated: false });
  response.cookies.set('twiggy_session', '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/api/backend',
    maxAge: 0,
  });
  return response;
}
