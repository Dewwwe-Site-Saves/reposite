import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createSessionToken,
    hashPassword,
    passwordStamp,
    safeNext,
    sessionCookieOptions,
    verifyPassword,
    verifySessionToken,
} from './auth';

const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
    for (const name of ['SESSION_SECRET', 'SESSION_COOKIE_SECURE']) {
        savedEnv[name] = process.env[name];
    }
    process.env.SESSION_SECRET = 'test-secret-'.repeat(4);
});

afterEach(() => {
    vi.unstubAllEnvs();
    for (const [name, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
});

describe('passwords', () => {
    it('verifies the password against its hash and nothing else', async () => {
        const hash = await hashPassword('correct horse battery');
        expect(hash).not.toContain('correct horse');
        expect(await verifyPassword('correct horse battery', hash)).toBe(true);
        expect(await verifyPassword('correct horse batter', hash)).toBe(false);
    });
});

describe('session tokens', () => {
    it('round-trips the user id and role', async () => {
        const token = await createSessionToken({ userId: 42, role: 'admin', stamp: 'abc' });
        expect(await verifySessionToken(token)).toEqual({
            userId: 42,
            role: 'admin',
            stamp: 'abc',
        });
    });

    it('rejects a tampered token', async () => {
        const token = await createSessionToken({ userId: 42, role: 'admin', stamp: 'abc' });
        const [header, payload, signature] = token.split('.');
        const forged = Buffer.from(JSON.stringify({ sub: '1', role: 'admin' })).toString(
            'base64url',
        );
        expect(await verifySessionToken(`${header}.${forged}.${signature}`)).toBeNull();
        expect(await verifySessionToken(`${header}.${payload}.`)).toBeNull();
        expect(await verifySessionToken('garbage')).toBeNull();
    });

    it('rejects a token signed with another secret', async () => {
        const token = await createSessionToken({ userId: 42, role: 'admin', stamp: 'abc' });
        process.env.SESSION_SECRET = 'another-secret-'.repeat(3);
        expect(await verifySessionToken(token)).toBeNull();
    });

    it('rejects an expired token', async () => {
        const token = await createSessionToken({ userId: 42, role: 'admin', stamp: 'abc' }, -60);
        expect(await verifySessionToken(token)).toBeNull();
    });

    it('rejects an unknown role', async () => {
        const token = await createSessionToken({
            userId: 42,
            role: 'root' as 'admin',
            stamp: 'abc',
        });
        expect(await verifySessionToken(token)).toBeNull();
    });

    it('refuses to sign without a secret and verifies nothing', async () => {
        delete process.env.SESSION_SECRET;
        await expect(
            createSessionToken({ userId: 1, role: 'admin', stamp: 'abc' }),
        ).rejects.toThrow('SESSION_SECRET');
        expect(await verifySessionToken('a.b.c')).toBeNull();
    });
});

describe('sessionCookieOptions', () => {
    it('is secure in production unless overridden', () => {
        vi.stubEnv('NODE_ENV', 'production');
        delete process.env.SESSION_COOKIE_SECURE;
        expect(sessionCookieOptions().secure).toBe(true);
        process.env.SESSION_COOKIE_SECURE = 'false';
        expect(sessionCookieOptions().secure).toBe(false);
    });

    it('is not secure in development by default', () => {
        vi.stubEnv('NODE_ENV', 'development');
        delete process.env.SESSION_COOKIE_SECURE;
        expect(sessionCookieOptions()).toMatchObject({
            httpOnly: true,
            sameSite: 'lax',
            secure: false,
            path: '/',
        });
    });
});

describe('safeNext', () => {
    it('keeps a path of this host with its query and fragment', () => {
        expect(safeNext('/sites/3/storage')).toBe('/sites/3/storage');
        expect(safeNext('/history?view=issues&page=2#top')).toBe('/history?view=issues&page=2#top');
    });

    it('falls back to the home page for anything that leaves the host', () => {
        for (const value of [
            undefined,
            '',
            'https://evil.example/',
            '//evil.example',
            '/\\evil.example',
            '/\t/evil.example',
            '/\n/evil.example',
            'sites',
        ]) {
            expect(safeNext(value)).toBe('/');
        }
    });
});

describe('passwordStamp', () => {
    it('is the same for one hash and differs once the password changes', async () => {
        const first = await hashPassword('correct horse battery');
        const second = await hashPassword('correct horse battery');
        expect(await passwordStamp(first)).toBe(await passwordStamp(first));
        // Same password hashed again: another salt, another hash, another stamp.
        expect(await passwordStamp(second)).not.toBe(await passwordStamp(first));
        expect(await passwordStamp(first)).toMatch(/^[A-Za-z0-9_-]{16}$/);
    });

    it('is required in a token: a session from before the stamp existed is not a session', async () => {
        process.env.SESSION_SECRET = 'test-secret';
        const { SignJWT } = await import('jose');
        const legacy = await new SignJWT({ role: 'admin' })
            .setProtectedHeader({ alg: 'HS256' })
            .setSubject('42')
            .setExpirationTime('1h')
            .sign(new TextEncoder().encode('test-secret'));
        expect(await verifySessionToken(legacy)).toBeNull();
    });
});
