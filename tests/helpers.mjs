/* Shared by the test files: a small client for the system's API, a pass/fail counter and a direct line to the test database.
   Run everything with:  npm test   (see tests/README.md) */
import { createHash } from 'node:crypto';
import pg from 'pg';

export const BASE = (process.env.TEST_URL || 'http://localhost:5611') + '/api';
export const sha = text => createHash('sha256').update(text).digest('hex');
let pass = 0, fail = 0;
export const ok = (cond, name, extra = '') => { cond ? pass++ : fail++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  ' + extra)); };

// A browser-like client: keeps the cookies of its own login. portal: 'login', 'staff' or 'student' (as the pages send it)
export function client(portal) {
    const cookies = {};
    return async (method, path, body) => {
        const res = await fetch(BASE + path, { method, headers: { 'X-FEWA-Client': '1', 'X-FEWA-Portal': portal, 'Content-Type': 'application/json',
            cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body === undefined ? undefined : JSON.stringify(body) });
        for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); cookies[kv.slice(0, i)] = kv.slice(i + 1); }
        let data = null; try { data = await res.json(); } catch { /* no body */ }
        return { status: res.status, data };
    };
}
export const mk = (id, username, role, jobTitle, pw) => { const salt = 's' + id; return { id, username, firstName: id, lastName: 'T', role, jobTitle, status: 'Active', salt, hash: sha(`${salt}:${pw}`) }; };
export async function login(username, password, portal = 'staff') {
    const c = client(portal);
    const l = await c('POST', '/session/login', { username, password });
    if (l.data.result !== 'ok') throw new Error('login failed for ' + username + ': ' + JSON.stringify(l));
    return c;
}

// Direct SQL on the test database (for setting up what the screens would, e.g. Fee Types)
let db = null;
export async function sql(text, params) {
    if (!db) { db = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await db.connect(); }
    return db.query(text, params);
}
export async function finish() {
    console.log(`\n${pass} passed, ${fail} failed`);
    if (db) await db.end();
    // Let Node close its open connections by itself: process.exit() here crashed Node on Windows now and then
    // ("Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)") after every check had passed
    process.exitCode = fail ? 1 : 0;
}