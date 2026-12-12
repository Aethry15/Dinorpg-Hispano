/**
 * Deterministic synchronization for market integration scenarios (decision 288B).
 *
 * A "holder" opens an independent PostgreSQL connection, starts a transaction and takes the same
 * advisory locks the services take. Operations started afterwards block on those locks; the
 * control connection observes them in pg_locks (granted = false) before the test proceeds, so the
 * interleaving is proven instead of assumed (Promise.all alone does not prove a race).
 * The holder may write inside its own transaction, playing the concurrent committed writer.
 * Release is guaranteed in finally blocks; every wait is bounded.
 *
 * PREPARED FOR M1.C ONLY. Requires the isolated dinorpg_test database. Never executed in M1.B.2.
 */
import pg from 'pg';

import { EXPECTED_TEST_DATABASE } from './assert-test-database.js';

export type AdvisoryKey =
	/** lockUserGameplayTransaction / lockMarketAccountsTx: hashtextextended('gameplay:' || userId, 0) */
	| { kind: 'gameplay'; userId: string }
	/** lockMarketSellerTx: hashtextextended(userId, 0) */
	| { kind: 'seller'; userId: string }
	/** lockMarketOfferTx: offerId::bigint */
	| { kind: 'offer'; offerId: number };

const DEFAULT_WAIT_MS = 5_000;
const POLL_MS = 25;

function keyExpression(key: AdvisoryKey): { sql: string; value: string | number } {
	switch (key.kind) {
		case 'gameplay':
			return { sql: `hashtextextended('gameplay:' || $1::text, 0)`, value: key.userId };
		case 'seller':
			return { sql: `hashtextextended($1::text, 0)`, value: key.userId };
		case 'offer':
			return { sql: `$1::bigint`, value: key.offerId };
	}
}

function describeKey(key: AdvisoryKey) {
	return key.kind === 'offer' ? `offer:${key.offerId}` : `${key.kind}:${key.userId}`;
}

const M1C_HOST = '127.0.0.1';
const M1C_PORT = 55432;
const M1C_ROLE = 'm1c_test';

type M1cConnectionIdentity = {
	databaseName: string;
	serverAddress: string | null;
	serverPort: number | null;
	clusterName: string | null;
	sessionRole: string;
	currentRole: string;
	isSuperuser: boolean | null;
};

function assertM1cEndpoint(connectionString: string, expectedCluster: string): void {
	if (!expectedCluster.trim()) throw new Error('[advisory-barrier] M1C_EXPECTED_CLUSTER is empty.');

	let url: URL;
	try {
		url = new URL(connectionString);
	} catch {
		throw new Error('[advisory-barrier] DATABASE_URL is invalid.');
	}

	if (
		(url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') ||
		url.hostname !== M1C_HOST ||
		url.port !== String(M1C_PORT) ||
		url.pathname !== `/${EXPECTED_TEST_DATABASE}` ||
		url.username !== M1C_ROLE ||
		url.hash ||
		Array.from(url.searchParams).some(([key, value]) => key !== 'schema' || value !== 'public')
	) {
		throw new Error('[advisory-barrier] Expected the isolated M1.C PostgreSQL endpoint.');
	}
}

async function assertM1cConnection(client: pg.Client, expectedCluster: string): Promise<void> {
	const { rows } = await client.query<M1cConnectionIdentity>(`
		SELECT current_database() AS "databaseName",
		       host(inet_server_addr()) AS "serverAddress",
		       inet_server_port() AS "serverPort",
		       current_setting('cluster_name', true) AS "clusterName",
		       session_user::text AS "sessionRole",
		       current_user::text AS "currentRole",
		       (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user) AS "isSuperuser"
	`);
	const identity = rows[0];
	if (
		rows.length !== 1 ||
		identity?.databaseName !== EXPECTED_TEST_DATABASE ||
		identity.serverAddress !== M1C_HOST ||
		identity.serverPort !== M1C_PORT ||
		identity.clusterName !== expectedCluster ||
		identity.sessionRole !== M1C_ROLE ||
		identity.currentRole !== M1C_ROLE ||
		identity.isSuperuser !== false
	) {
		throw new Error('[advisory-barrier] The auxiliary connection does not match the expected M1.C identity.');
	}
}

/** Validates this connection before it can acquire or observe a lock. */
export async function openTestClient(): Promise<pg.Client> {
	const connectionString = process.env.DATABASE_URL;
	if (!connectionString) throw new Error('[advisory-barrier] DATABASE_URL is not set.');
	const expectedCluster = process.env.M1C_EXPECTED_CLUSTER;
	if (expectedCluster !== undefined) assertM1cEndpoint(connectionString, expectedCluster);

	const client = new pg.Client({
		connectionString,
		application_name: 'market-advisory-barrier',
		...(expectedCluster !== undefined ? { connectionTimeoutMillis: DEFAULT_WAIT_MS } : {})
	});
	try {
		await client.connect();
		if (expectedCluster !== undefined) {
			await assertM1cConnection(client, expectedCluster);
		} else {
			const { rows } = await client.query<{ name: string }>('SELECT current_database() AS name');
			if (rows[0]?.name !== EXPECTED_TEST_DATABASE) {
				throw new Error(
					`[advisory-barrier] Refusing database "${rows[0]?.name}" (expected ${EXPECTED_TEST_DATABASE}).`
				);
			}
		}
	} catch (error) {
		await client.end().catch(() => undefined);
		throw error;
	}
	return client;
}

/** Number of sessions currently waiting (not granted) on the given advisory lock in this database. */
export async function countAdvisoryWaiters(control: pg.Client, key: AdvisoryKey): Promise<number> {
	const { sql, value } = keyExpression(key);
	const { rows } = await control.query<{ waiting: number }>(
		`WITH k AS (SELECT ${sql} AS key)
		 SELECT count(*)::int AS waiting
		 FROM pg_locks l, k
		 WHERE l.locktype = 'advisory'
		   AND NOT l.granted
		   AND l.objsubid = 1
		   AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
		   AND l.classid = ((k.key >> 32) & 4294967295)::oid
		   AND l.objid = (k.key & 4294967295)::oid`,
		[value]
	);
	return rows[0]?.waiting ?? 0;
}

/** Waits (bounded) until at least `count` sessions are blocked on the lock. Throws on timeout. */
export async function waitForAdvisoryWaiters(
	control: pg.Client,
	key: AdvisoryKey,
	count: number,
	timeoutMs = DEFAULT_WAIT_MS
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const waiting = await countAdvisoryWaiters(control, key);
		if (waiting >= count) return;
		if (Date.now() >= deadline) {
			throw new Error(`[advisory-barrier] ${describeKey(key)}: ${waiting}/${count} waiters after ${timeoutMs} ms.`);
		}
		await new Promise(resolve => setTimeout(resolve, POLL_MS));
	}
}

export interface AdvisoryLockHolder {
	/** The holder's connection, inside its open transaction: use it to act as the concurrent writer. */
	readonly client: pg.Client;
	/** Separate connection used only to observe pg_locks. */
	readonly control: pg.Client;
	/** Blocks until `count` operations wait on `key` (defaults to the first held key). */
	waitForWaiters(count: number, key?: AdvisoryKey, timeoutMs?: number): Promise<void>;
	/** Commits (default) or rolls back the holder transaction, releasing the locks. Idempotent. */
	release(outcome?: 'commit' | 'rollback'): Promise<void>;
}

/** Takes the locks in the given order inside a fresh transaction on an independent connection. */
export async function holdAdvisoryLocks(keys: AdvisoryKey[]): Promise<AdvisoryLockHolder> {
	if (keys.length === 0) throw new Error('[advisory-barrier] at least one key is required.');
	const client = await openTestClient();
	let control: pg.Client | null = null;
	let released = false;
	try {
		control = await openTestClient();
		await client.query('BEGIN');
		for (const key of keys) {
			const { sql, value } = keyExpression(key);
			await client.query(`SELECT pg_advisory_xact_lock(${sql})`, [value]);
		}
	} catch (error) {
		await client.query('ROLLBACK').catch(() => undefined);
		await client.end().catch(() => undefined);
		await control?.end().catch(() => undefined);
		throw error;
	}
	const controlClient = control;
	return {
		client,
		control: controlClient,
		waitForWaiters: (count, key = keys[0], timeoutMs) => waitForAdvisoryWaiters(controlClient, key, count, timeoutMs),
		async release(outcome = 'commit') {
			if (released) return;
			released = true;
			try {
				await client.query(outcome === 'commit' ? 'COMMIT' : 'ROLLBACK');
			} finally {
				await client.end().catch(() => undefined);
				await controlClient.end().catch(() => undefined);
			}
		}
	};
}

/**
 * Runs `scenario` while the locks are held and always releases them (rollback if the scenario
 * threw before releasing, so a failing test never leaves a session holding locks).
 */
export async function withAdvisoryBarrier<T>(
	keys: AdvisoryKey[],
	scenario: (holder: AdvisoryLockHolder) => Promise<T>
): Promise<T> {
	const holder = await holdAdvisoryLocks(keys);
	try {
		return await scenario(holder);
	} catch (error) {
		await holder.release('rollback');
		throw error;
	} finally {
		await holder.release('commit');
	}
}

/**
 * Starts an operation and returns its pending promise without awaiting it, after making sure
 * it is queued on `key`. Queue order on one advisory lock is FIFO in PostgreSQL, which lets a
 * scenario fix the order of competing operations; assertions should still check invariants
 * that hold for either order.
 */
export async function startQueued<T>(
	holder: AdvisoryLockHolder,
	key: AdvisoryKey,
	expectedWaiters: number,
	operation: () => Promise<T>
): Promise<{ result: Promise<T> }> {
	const result = operation();
	// Surface rejections only when the caller awaits; avoid unhandled-rejection noise meanwhile.
	result.catch(() => undefined);
	await holder.waitForWaiters(expectedWaiters, key);
	return { result };
}
