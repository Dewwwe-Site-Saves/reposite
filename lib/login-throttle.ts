/**
 * Brake on `POST /api/auth/login`: every attempt costs a bcrypt comparison, so an unauthenticated caller must not get unlimited tries. In memory on purpose (single process, state lost on restart is fine).
 *
 * Two keys are counted for each attempt, the address it came from and the account it names. The address alone is not enough: a route handler never sees the socket, only headers, and on the container port, reachable without the reverse proxy, a caller writes those headers itself. The account key holds whatever the headers say, at the price that five wrong passwords from anyone who knows an email lock that account for the window.
 */

export const MAX_FAILURES = 5;
export const WINDOW_MS = 15 * 60 * 1000;
/** Above this many entries the expired ones are dropped before a new one is added. */
const PRUNE_ABOVE = 10_000;

interface Entry {
    failures: number;
    /** End of the window opened by the first failure. */
    resetAt: number;
}

const globalForThrottle = globalThis as unknown as { loginThrottle?: Map<string, Entry> };
const attempts: Map<string, Entry> = (globalForThrottle.loginThrottle ??= new Map());

/** The keys one login attempt is counted under. */
export function throttleKeys(address: string, email: string): string[] {
    return [`address:${address}`, `account:${email.trim().toLowerCase()}`];
}

/** Milliseconds to wait before another attempt under this key, 0 when allowed. */
export function retryAfterMs(key: string, now = Date.now()): number {
    const entry = attempts.get(key);
    if (!entry) return 0;
    if (entry.resetAt <= now) {
        attempts.delete(key);
        return 0;
    }
    return entry.failures >= MAX_FAILURES ? entry.resetAt - now : 0;
}

export function recordFailure(key: string, now = Date.now()): void {
    const entry = attempts.get(key);
    if (entry && entry.resetAt > now) {
        entry.failures += 1;
        return;
    }
    // Bounded: a flood of addresses or of made-up emails cannot grow the map forever.
    if (attempts.size > PRUNE_ABOVE) {
        for (const [other, value] of attempts) {
            if (value.resetAt <= now) attempts.delete(other);
        }
    }
    attempts.set(key, { failures: 1, resetAt: now + WINDOW_MS });
}

export function recordSuccess(key: string): void {
    attempts.delete(key);
}

/**
 * The address the reverse proxy saw: the last hop of `X-Forwarded-For`, the one the proxy appended itself. Everything before it was sent by the caller, who would otherwise get a fresh counter with each made-up value. With a second proxy in front, the last hop is the first proxy and every caller shares one counter.
 */
export function clientAddress(request: Request): string {
    const hops = (request.headers.get('x-forwarded-for') ?? '')
        .split(',')
        .map((hop) => hop.trim())
        .filter(Boolean);
    return hops.at(-1) ?? request.headers.get('x-real-ip') ?? 'unknown';
}
