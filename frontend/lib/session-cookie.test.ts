import { describe, expect, it } from 'vitest';
import { isSecureRequest } from './session-cookie';

describe('session cookie transport security', () => {
  it('does not require Secure for HTTP localhost', () => {
    expect(isSecureRequest(new Request('http://localhost:3001/api/backend/api/auth/signup'))).toBe(false);
  });

  it('requires Secure for HTTPS requests', () => {
    expect(isSecureRequest(new Request('https://example.test/api/backend/api/auth/login'))).toBe(true);
  });
});
