/* ---------- The database connection: started, set up, retried; the pool every module uses ---------- */
import pg from 'pg';
import { connectBackups } from '../../backups.mjs';
import { T, columnCache, ensureDatabase, loadConfig, moveTablesOutOfPublic, rowFromRecord, tableColumns, tableDefinitions, takeOldLayoutRows, upsertRow } from './database.mjs';
import { startErrorMonitoring } from '../monitoring/sentry.mjs';
import { moveSettingsIntoTables } from '../settings/settings.mjs';
import { startMirror } from '../sync/mirror.mjs';
import { warn } from 'node:console';

export let pool = null;
export let databaseError = null;
// On the office computer a restart means logging in again: logins from before it no longer count here. (They stay in
// the database, so people using the online system are not affected. Online, Render restarts whenever it has slept,
// so this is off there.)
export let sessionsValidFrom = null;
export async function inTransaction(work) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        throw err;
    } finally {
        client.release();
    }
}
// Changing the tables can collide with something else using them at that moment (the online server, or a page
// saving): PostgreSQL then cancels one side with "deadlock detected". Nothing was changed, so it simply tries again.
const TABLE_UPDATE_TRIES = 5;
export async function setUpTables(client) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await setUpTablesOnce(client);
        } catch (err) {
            if (attempt >= TABLE_UPDATE_TRIES || !['40P01', '40001'].includes(err.code)) throw err;
            console.log(new Date().toLocaleString(), `Updating the tables collided with other work (${err.message}): trying again.`);
            await new Promise(resolve => setTimeout(resolve, attempt * 2000));
        }
    }
}
async function setUpTablesOnce(client) {
    const definitions = await tableDefinitions();
    await client.query('BEGIN');
    try {
        await moveTablesOutOfPublic(client);
        const old = await takeOldLayoutRows(client);
        for (const sql of definitions) await client.query(sql);
        columnCache.clear();
        for (const [table, records] of Object.entries(old)) {
            for (const [position, record] of records.entries()) {
                const values = rowFromRecord(await tableColumns(client, table), record);
                if (table === 'staff') {
                    values.id = String(record.id || record.username);
                    values.position = position;
                }
                await upsertRow(client, table, 'id', values);
            }
        }
        await moveSettingsIntoTables(client);
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        throw err;
    }
}
/* Staying connected: the pool opens connections as they are needed, so after the internet drops or Supabase
   closes an idle connection, the next request simply opens a new one. A connection lost while idle is only
   reported in this window; it never stops the server. */
async function startDatabase() {
    const config = await loadConfig(); // read again on every try, so a corrected password is picked up
    await ensureDatabase(config);
    const newPool = new pg.Pool({
        ...config,
        max: 10,
        connectionTimeoutMillis: 15000, // give up on a connection attempt after 15 seconds
        idleTimeoutMillis: 30000, // close unused connections before the pooler drops them
        keepAlive: true
    });
    newPool.on('error', err => console.log(new Date().toLocaleString(), 'A database connection was lost (a new one opens when needed):', err.message));
    try {
        const client = await newPool.connect();
        try {
            await setUpTables(client);
        } finally {
            client.release();
        }
    } catch (err) {
        await newPool.end().catch(() => { });
        throw err;
    }
    const firstConnection = !pool;
    if (firstConnection && !process.env.PORT) sessionsValidFrom = (await newPool.query('SELECT now() AS at')).rows[0].at;
    pool = newPool;
    databaseError = null;
    console.log(`Connected to PostgreSQL: database "${config.database}" on ${config.host}:${config.port}.`);
    await warnAboutSetup();
    if (firstConnection) {
        startMirror();
        connectBackups();
        startErrorMonitoring();
    }
}

/* Problems to correct in the data, told in the server window each time the system starts (nothing is changed):
   students who share an AdmNo (so the rule "one AdmNo per student" could not be added), and staff whose job title has no
   rights set up in Role Operations (they can only open and read until an administrator sets the role up). */
async function warnAboutSetup() {
    try {
        const same = await pool.query(`SELECT lower(trim(adm_no)) AS adm_no, count(*)::int AS n FROM ${T('students')}
            WHERE coalesce(trim(adm_no), '') <> '' GROUP BY 1 HAVING count(*) > 1 ORDER BY 1`);
        if (same.rowCount) {
            console.log(`*** ATTENTION: ${same.rowCount} AdmNo(s) are used by more than one student: ${same.rows.map(r => `${r.adm_no} (${r.n})`).join(', ')}.`);
            console.log('*** Give each student a different AdmNo; the rule that stops repeats is added on the next start.');
        }
        const roles = await pool.query(`SELECT DISTINCT trim(s.job_title) AS role FROM ${T('staff')} s
            WHERE coalesce(trim(s.job_title), '') <> '' AND coalesce(lower(s.role), '') <> 'administrator'
              AND NOT EXISTS (SELECT 1 FROM ${T('role_operations')} r WHERE r.role = trim(s.job_title) AND r.rights IS NOT NULL)`);
        if (roles.rowCount) {
            console.log(`*** ATTENTION: these job titles have no rights set up and can only open and read: ${roles.rows.map(r => r.role).join(', ')}.`);
            console.log('*** An administrator sets them in Settings > Access Management > Role Operations.');
        }
    } catch (err) {
        console.log('(The setup check could not run: ' + err.message + ')');
    }
}

// Keeps trying every 15 seconds until the database answers (e.g. no internet yet, or the Supabase project
// was paused and is waking up); pages show the reason meanwhile
const RETRY_SECONDS = 15;
export async function connectDatabase() {
    try {
        await startDatabase();
    } catch (err) {
        databaseError = 'The FEWA server could not connect to the database: ' + err.message +
            ` It tries again every ${RETRY_SECONDS} seconds.`;
        console.log(new Date().toLocaleString(), '*** ' + databaseError);
        console.log('*** Check the internet connection, the password in db-config.json, and that the Supabase project is not paused.');
        setTimeout(connectDatabase, RETRY_SECONDS * 1000);
    }
}
