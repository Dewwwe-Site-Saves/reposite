import { describe, expect, it } from 'vitest';
import {
    MAX_FAILURES,
    WINDOW_MS,
    clientAddress,
    recordFailure,
    recordSuccess,
    retryAfterMs,
    throttleKeys,
} from './login-throttle';

describe('login throttle', () => {
    it('locks a key after MAX_FAILURES within the window', () => {
        const now = 1_000_000;
        for (let i = 0; i < MAX_FAILURES - 1; i++) recordFailure('a', now + i);
        expect(retryAfterMs('a', now + 10)).toBe(0);
        recordFailure('a', now + 10);
        expect(retryAfterMs('a', now + 20)).toBe(WINDOW_MS - 20);
        expect(retryAfterMs('a', now + WINDOW_MS)).toBe(0);
    });

    it('forgets a key on success and keeps keys apart', () => {
        const now = 2_000_000;
        for (let i = 0; i < MAX_FAILURES; i++) recordFailure('b', now);
        expect(retryAfterMs('b', now)).toBeGreaterThan(0);
        expect(retryAfterMs('c', now)).toBe(0);
        recordSuccess('b');
        expect(retryAfterMs('b', now)).toBe(0);
    });

    it('opens a new window once the previous one is over', () => {
        const now = 3_000_000;
        for (let i = 0; i < MAX_FAILURES; i++) recordFailure('d', now);
        recordFailure('d', now + WINDOW_MS);
        expect(retryAfterMs('d', now + WINDOW_MS + 1)).toBe(0);
    });

    it('counts an attempt under its address and under its account', () => {
        expect(throttleKeys('203.0.113.9', ' Admin@Example.com ')).toEqual([
            'address:203.0.113.9',
            'account:admin@example.com',
        ]);
    });

    it('locks an account whatever address each attempt claims', () => {
        const now = 4_000_000;
        for (let i = 0; i < MAX_FAILURES; i++) {
            for (const key of throttleKeys(`198.51.100.${i}`, 'admin@example.com')) {
                recordFailure(key, now);
            }
        }
        const [address, account] = throttleKeys('198.51.100.200', 'admin@example.com');
        expect(retryAfterMs(address!, now)).toBe(0);
        expect(retryAfterMs(account!, now)).toBeGreaterThan(0);
    });

    it('reads the address the reverse proxy appended, not the ones the caller sent', () => {
        const forwarded = (value: string) =>
            clientAddress(new Request('http://x', { headers: { 'x-forwarded-for': value } }));
        expect(forwarded('203.0.113.9')).toBe('203.0.113.9');
        expect(forwarded('10.9.9.9, 198.51.100.7,  203.0.113.9 ')).toBe('203.0.113.9');
        expect(
            clientAddress(new Request('http://x', { headers: { 'x-real-ip': '203.0.113.4' } })),
        ).toBe('203.0.113.4');
        expect(clientAddress(new Request('http://x'))).toBe('unknown');
    });
});
