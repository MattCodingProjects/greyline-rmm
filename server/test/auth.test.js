import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword, createSession, getSession, destroySession } from '../auth.js';

describe('password hashing', () => {
  it('hashes and verifies a correct password', async () => {
    const hash = await hashPassword('hunter2');
    expect(await verifyPassword('hunter2', hash)).toBe(true);
  });
  it('rejects a wrong password', async () => {
    const hash = await hashPassword('hunter2');
    expect(await verifyPassword('wrong', hash)).toBe(false);
  });
});

describe('session store', () => {
  it('creates a session and retrieves it by id', () => {
    const { sessionId } = createSession('user-123');
    const s = getSession(sessionId);
    expect(s.userId).toBe('user-123');
    expect(s.expiresAt).toBeGreaterThan(Date.now());
  });
  it('destroySession invalidates it', () => {
    const { sessionId } = createSession('u');
    destroySession(sessionId);
    expect(getSession(sessionId)).toBeUndefined();
  });
  it('expired sessions are not returned', () => {
    const { sessionId } = createSession('u', -1000);
    expect(getSession(sessionId)).toBeUndefined();
  });
});
