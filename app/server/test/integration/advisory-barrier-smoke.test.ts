import { randomUUID } from 'node:crypto';

import type { Client } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { openTestClient, startQueued, withAdvisoryBarrier } from '../helpers/advisoryLockBarrier.js';

const WAIT_MS = 5_000;
const TEST_TIMEOUT_MS = 30_000;
const GAMEPLAY_KEY_SQL = "hashtextextended('gameplay:' || $1::text, 0)";

async function backendPid(client: Client): Promise<number> {
	const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
	return rows[0].pid;
}

async function advisoryLocks(client: Client, pids: number[]) {
	const { rows } = await client.query<{ pid: number; granted: boolean }>(
		"SELECT pid, granted FROM pg_locks WHERE locktype = 'advisory' AND pid = ANY($1::int[]) ORDER BY pid",
		[pids]
	);
	return rows;
}

async function openParticipant(clients: Client[]): Promise<Client> {
	const client = await openTestClient();
	clients.push(client);
	await client.query("SET statement_timeout = '5s'");
	await client.query('BEGIN');
	return client;
}

describe('PostgreSQL advisory barrier smoke', () => {
	it(
		'observes each waiter in pg_locks and grants the lock in the confirmed queue order',
		async () => {
			const key = { kind: 'gameplay', userId: randomUUID() } as const;
			const participants: Client[] = [];
			const pending: Promise<unknown>[] = [];

			try {
				const first = await openParticipant(participants);
				const second = await openParticipant(participants);
				const firstPid = await backendPid(first);
				const secondPid = await backendPid(second);
				const acquire = (client: Client) => {
					const result = client.query(`SELECT pg_advisory_xact_lock(${GAMEPLAY_KEY_SQL})`, [key.userId]);
					pending.push(result);
					return result;
				};

				await withAdvisoryBarrier([key], async holder => {
					const holderPid = await backendPid(holder.client);
					const controlPid = await backendPid(holder.control);
					expect(new Set([firstPid, secondPid, holderPid, controlPid]).size).toBe(4);
					expect(await advisoryLocks(holder.control, [holderPid])).toEqual([{ pid: holderPid, granted: true }]);

					const firstWaiter = await startQueued(holder, key, 1, () => acquire(first));
					expect(await advisoryLocks(holder.control, [firstPid])).toEqual([{ pid: firstPid, granted: false }]);
					const secondWaiter = await startQueued(holder, key, 2, () => acquire(second));
					expect(await advisoryLocks(holder.control, [secondPid])).toEqual([{ pid: secondPid, granted: false }]);

					await holder.release();
					await firstWaiter.result;
					expect(await advisoryLocks(first, [firstPid])).toEqual([{ pid: firstPid, granted: true }]);
					expect(await advisoryLocks(first, [secondPid])).toEqual([{ pid: secondPid, granted: false }]);

					await first.query('COMMIT');
					await secondWaiter.result;
					expect(await advisoryLocks(first, [secondPid])).toEqual([{ pid: secondPid, granted: true }]);
					await second.query('COMMIT');
					expect(await advisoryLocks(first, [holderPid, firstPid, secondPid])).toEqual([]);
				});
			} finally {
				await Promise.allSettled(participants.map(client => client.end()));
				await Promise.allSettled(pending);
			}
		},
		TEST_TIMEOUT_MS
	);

	it(
		'rolls back the lock and closes both barrier connections when an assertion fails',
		async () => {
			const key = { kind: 'gameplay', userId: randomUUID() } as const;
			const observer = await openTestClient();
			const barrierPids: number[] = [];
			const assertionMessage = 'intentional failure while holding the advisory lock';
			const canAcquire = async () => {
				const { rows } = await observer.query<{ acquired: boolean }>(
					`SELECT pg_try_advisory_xact_lock(${GAMEPLAY_KEY_SQL}) AS acquired`,
					[key.userId]
				);
				return rows[0]?.acquired;
			};

			try {
				await observer.query("SET statement_timeout = '5s'");
				await expect(
					withAdvisoryBarrier([key], async holder => {
						barrierPids.push(await backendPid(holder.client), await backendPid(holder.control));
						expect(new Set([...barrierPids, await backendPid(observer)]).size).toBe(3);
						expect(await canAcquire()).toBe(false);
						expect.fail(assertionMessage);
					})
				).rejects.toThrow(assertionMessage);

				expect(await canAcquire()).toBe(true);
				await vi.waitFor(
					async () => {
						const { rows } = await observer.query<{ pid: number }>(
							'SELECT pid FROM pg_stat_activity WHERE pid = ANY($1::int[])',
							[barrierPids]
						);
						expect(rows).toEqual([]);
					},
					{ timeout: WAIT_MS, interval: 25 }
				);
			} finally {
				await observer.end();
			}
		},
		TEST_TIMEOUT_MS
	);
});
