import { NextRequest, NextResponse } from 'next/server';
import { isSecureRequest } from '../../../../lib/session-cookie';

type RouteContext = { params: Promise<{ segments: string[] }> };

const allowedApis = new Set(['auth', 'profile', 'restaurants', 'cart', 'orders']);
const sessionCookie = 'twiggy_session';
const sessionMaxAge = 60 * 60 * 24 * 60;

async function forward(request: NextRequest, context: RouteContext): Promise<Response> {
  const { segments } = await context.params;
  if (
    segments.length < 2 ||
    segments[0] !== 'api' ||
    !allowedApis.has(segments[1]) ||
    segments.some((segment) => !/^[a-zA-Z0-9_-]+$/.test(segment))
  ) {
    return NextResponse.json({ error: 'API route not found' }, { status: 404 });
  }

  const backendUrl = process.env.BACKEND_API_URL ?? 'http://localhost:3000';
  const url = new URL(`/${segments.map(encodeURIComponent).join('/')}`, backendUrl);
  url.search = request.nextUrl.search;

  const headers = new Headers();
  const contentType = request.headers.get('content-type');
  if (contentType) headers.set('content-type', contentType);
  const accept = request.headers.get('accept');
  if (accept) headers.set('accept', accept);
  const token = request.cookies.get(sessionCookie)?.value;
  if (token) headers.set('authorization', `Bearer ${token}`);

  const body =
    request.method === 'GET' || request.method === 'HEAD'
      ? undefined
      : await request.arrayBuffer();

  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: request.method,
      headers,
      body,
      cache: 'no-store',
    });
  } catch {
    return NextResponse.json({ error: 'Backend service is unavailable' }, { status: 502 });
  }

  const isAuthRequest =
    request.method === 'POST' &&
    segments[0] === 'api' &&
    segments[1] === 'auth' &&
    (segments[2] === 'login' || segments[2] === 'signup');

  if (isAuthRequest && upstream.ok) {
    let payload: unknown;
    try {
      payload = await upstream.json();
    } catch {
      return NextResponse.json({ error: 'Backend returned an invalid login response' }, { status: 502 });
    }
    if (
      typeof payload !== 'object' ||
      payload === null ||
      !('token' in payload) ||
      typeof payload.token !== 'string'
    ) {
      return NextResponse.json({ error: 'Backend returned an invalid login response' }, { status: 502 });
    }

    const response = NextResponse.json({ authenticated: true }, { status: upstream.status });
    response.cookies.set(sessionCookie, payload.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isSecureRequest(request),
      path: '/',
      maxAge: sessionMaxAge,
    });
    return response;
  }

  const responseHeaders = new Headers();
  const upstreamContentType = upstream.headers.get('content-type');
  if (upstreamContentType) responseHeaders.set('content-type', upstreamContentType);
  responseHeaders.set('cache-control', 'no-store');
  const responseBody = await upstream.arrayBuffer();
  return new Response(responseBody.byteLength ? responseBody : null, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

export const GET = forward;
export const POST = forward;
export const PATCH = forward;
export const DELETE = forward;
