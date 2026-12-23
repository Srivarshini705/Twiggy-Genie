import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('backend auth proxy session cookie', () => {
  it.each(['signup', 'login'])(
    'sets exactly one usable session cookie after %s',
    async (authAction) => {
      const sessionToken = 'test-session-token';
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(JSON.stringify({ token: sessionToken }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          }),
        ),
      );

      const request = new NextRequest(
        `http://localhost:3001/api/backend/api/auth/${authAction}`,
        {
          method: 'POST',
          body: JSON.stringify({ email: 'test@example.test', password: 'not-a-real-password' }),
          headers: { 'content-type': 'application/json' },
        },
      );
      const response = await POST(request, {
        params: Promise.resolve({ segments: ['api', 'auth', authAction] }),
      });

      expect(response.status).toBe(201);
      const setCookie = response.headers.get('set-cookie');
      expect(setCookie).toContain(`twiggy_session=${sessionToken}`);
      expect(setCookie).toMatch(/Max-Age=(\d+)/i);
      expect(Number(setCookie?.match(/Max-Age=(\d+)/i)?.[1])).toBeGreaterThan(0);
      expect(setCookie).toMatch(/Path=\//i);
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Lax/i);
      expect(setCookie).not.toMatch(/;\s*Secure(?:;|$)/i);
      expect(setCookie?.match(/twiggy_session=/g)).toHaveLength(1);
    },
  );
});
