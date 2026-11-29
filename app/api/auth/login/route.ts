import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { apiHandler, jsonError, parseBody } from '@/lib/api';
import { hashPassword, verifyPassword } from '@/lib/auth';
import { findUserByEmail, touchLastLogin } from '@/lib/db';
import {
    clientAddress,
    recordFailure,
    recordSuccess,
    retryAfterMs,
    throttleKeys,
} from '@/lib/login-throttle';
import { openSession } from '@/lib/session';
import { loginSchema } from '@/lib/validation';

// An unknown email still costs one bcrypt comparison, so the response time does not tell emails apart.
let decoyHash: Promise<string> | undefined;

export const POST = apiHandler(
    async (request: Request) => {
        const { data, response } = await parseBody(request, loginSchema);
        if (response) return response;

        // Before the comparison: a locked address or account does not get to spend one.
        const keys = throttleKeys(clientAddress(request), data.email);
        const wait = Math.max(...keys.map((key) => retryAfterMs(key)));
        if (wait > 0) {
            return NextResponse.json(
                { error: 'Too many attempts, try again later' },
                { status: 429, headers: { 'Retry-After': String(Math.ceil(wait / 1000)) } },
            );
        }

        const user = await findUserByEmail(data.email);
        const hash =
            user?.passwordHash ??
            (await (decoyHash ??= hashPassword(randomBytes(16).toString('hex'))));
        const valid = await verifyPassword(data.password, hash);
        if (!user || !valid) {
            for (const key of keys) recordFailure(key);
            return jsonError(401, 'Invalid email or password');
        }

        for (const key of keys) recordSuccess(key);
        await openSession(user);
        await touchLastLogin(user.id);
        return NextResponse.json({ user: { id: user.id, email: user.email, role: user.role } });
    },
    { public: true },
);
