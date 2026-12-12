import { prisma } from '../../src/prisma.js';

export const EXPECTED_TEST_DATABASE = 'dinorpg_test';

type CurrentDatabaseResult = {
	databaseName: string;
};

type M1cDatabaseIdentity = CurrentDatabaseResult & {
	clusterName: string | null;
	sessionRole: string;
	currentRole: string;
	isSuperuser: boolean | null;
	isTcp: boolean;
};

const M1C_ROLE = 'm1c_test';

function refuseM1cDatabase(reason: string): never {
	throw new Error('[test-db] M1.C safety check failed: ' + reason + '. No database cleanup has been performed.');
}

function assertM1cEndpoint(): void {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) refuseM1cDatabase('DATABASE_URL is missing');

	let url: URL;
	try {
		url = new URL(databaseUrl);
	} catch {
		refuseM1cDatabase('DATABASE_URL is invalid');
	}

	if (
		(url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') ||
		url.hostname !== '127.0.0.1' ||
		url.port !== '55432' ||
		url.pathname !== '/dinorpg_test' ||
		url.username !== M1C_ROLE ||
		url.hash
	) {
		refuseM1cDatabase('expected m1c_test on 127.0.0.1:55432/dinorpg_test');
	}

	// pg can use connection-string query parameters in preference to URL components.
	for (const [key, value] of url.searchParams) {
		if (key !== 'schema' || value !== 'public') {
			refuseM1cDatabase('only the schema=public connection option is allowed');
		}
	}
}

async function assertM1cDatabase(expectedCluster: string): Promise<void> {
	if (expectedCluster.trim() === '') refuseM1cDatabase('M1C_EXPECTED_CLUSTER is empty');
	assertM1cEndpoint();

	let result: M1cDatabaseIdentity[];
	try {
		result = await prisma.$queryRaw<M1cDatabaseIdentity[]>`
			SELECT
				current_database() AS "databaseName",
				current_setting('cluster_name', true) AS "clusterName",
				session_user::text AS "sessionRole",
				current_user::text AS "currentRole",
				(SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user) AS "isSuperuser",
				(inet_server_addr() IS NOT NULL AND inet_server_port() IS NOT NULL) AS "isTcp"
		`;
	} catch {
		refuseM1cDatabase('could not read the connected database identity');
	}

	const identity = result[0];
	if (
		result.length !== 1 ||
		identity?.databaseName !== EXPECTED_TEST_DATABASE ||
		identity.clusterName !== expectedCluster ||
		identity.sessionRole !== M1C_ROLE ||
		identity.currentRole !== M1C_ROLE ||
		identity.isSuperuser !== false ||
		identity.isTcp !== true
	) {
		refuseM1cDatabase('the connected database, cluster marker, TCP transport or role does not match');
	}
}

export async function assertTestDatabase(): Promise<void> {
	const expectedCluster = process.env.M1C_EXPECTED_CLUSTER;
	if (expectedCluster !== undefined) {
		await assertM1cDatabase(expectedCluster);
		return;
	}

	const result = await prisma.$queryRaw<CurrentDatabaseResult[]>`
			SELECT current_database()
				AS "databaseName"
		`;
	const databaseName = result[0]?.databaseName;
	if (!databaseName) {
		throw new Error('[test-db] Unable to determine the connected PostgreSQL database.');
	}
	if (databaseName !== EXPECTED_TEST_DATABASE) {
		throw new Error(
			[
				'',
				'============================================================',
				'🚨 TEST DATABASE SAFETY CHECK FAILED',
				'============================================================',
				'',
				`Connected database: "${databaseName}"`,
				`Expected database:  "${EXPECTED_TEST_DATABASE}"`,
				'',
				'Integration tests are refusing to continue.',
				'No database cleanup has been performed.',
				'',
				'Check app/server/.env.test and DATABASE_URL.',
				'============================================================'
			].join('\n')
		);
	}
}
