/* Runs the automatic checks:  npm test
   1. Needs an EMPTY PostgreSQL server to play with: set TEST_DATABASE_URL, e.g.
        postgresql://postgres:PASSWORD@localhost:5432/fewa_test?sslmode=disable
      The database in that address is DELETED and created again every run. Never point it at the real school database.
   2. Starts the system on port 5611 against that database, runs every tests/NN-*.test.mjs in name order, then stops it. */
import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) {
    console.log('Set TEST_DATABASE_URL to a throw-away PostgreSQL database first (see tests/README.md).');
    process.exit(2);
}
const url = new URL(databaseUrl);
const dbName = decodeURIComponent(url.pathname.slice(1));
if (!/test/i.test(dbName)) {
    console.log(`The database name "${dbName}" must contain the word "test": it is deleted at the start of every run.`);
    process.exit(2);
}
const useSsl = url.searchParams.get('sslmode') !== 'disable';
const admin = new pg.Client({ host: url.hostname, port: Number(url.port || 5432), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    database: 'postgres', ssl: useSsl ? { rejectUnauthorized: false } : false });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
await admin.query(`CREATE DATABASE "${dbName}"`);
await admin.end();

const PORT = '5611';
const server = spawn(process.execPath, ['server.mjs', PORT], { cwd: root, env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', d => { log += d; });
server.stderr.on('data', d => { log += d; });
const stop = () => { try { server.kill(); } catch { /* already stopped */ } };
process.on('exit', stop);

// Wait until the system answers and the database is set up (up to 60 seconds)
let ready = false;
for (let i = 0; i < 120 && !ready; i++) {
    await new Promise(r => setTimeout(r, 500));
    if (server.exitCode !== null) break;
    ready = /Connected to PostgreSQL/.test(log) && await fetch(`http://localhost:${PORT}/api/session`, { headers: { 'X-FEWA-Client': '1', 'X-FEWA-Portal': 'login' } })
        .then(r => r.status < 500).catch(() => false);
}
if (!ready) {
    console.log('The system did not start:\n' + log);
    stop(); process.exit(1);
}

const files = (await readdir(here)).filter(f => /^\d+-.*\.test\.mjs$/.test(f)).sort();
let failed = 0;
for (const file of files) {
    console.log(`\n=== ${file}`);
    const code = await new Promise(resolve => spawn(process.execPath, [path.join(here, file)], { stdio: 'inherit',
        env: { ...process.env, TEST_URL: `http://localhost:${PORT}`, TEST_DATABASE_URL: databaseUrl } }).on('exit', resolve));
    if (code) failed++;
}
stop();
console.log(failed ? `\n${failed} of ${files.length} test file(s) FAILED` : `\nAll ${files.length} test files passed`);
process.exit(failed ? 1 : 0);