import { waitForPendingGameLogs } from '../../src/Gamelog/Controller/gamelog.controller.js';
import { prisma } from '../../src/prisma.js';
import { assertTestDatabase } from './assert-test-database.js';

type PostgreSQLTable = {
	tablename: string;
};

function quoteIdentifier(identifier: string): string {
	return `"${identifier.replaceAll('"', '""')}"`;
}

export async function cleanDatabase(): Promise<void> {
	await assertTestDatabase();
	/**
	 * Certains GameLogs sont volontairement créés
	 * en arrière-plan.
	 *
	 * On attend leur terminaison avant de TRUNCATE
	 * afin d'éviter un deadlock PostgreSQL entre
	 * une insertion encore en cours et le nettoyage.
	 */
	await waitForPendingGameLogs();
	const tables = await prisma.$queryRaw<PostgreSQLTable[]>`
		WITH RECURSIVE retained(oid) AS (
			SELECT tgrelid FROM pg_trigger WHERE NOT tgisinternal AND (tgtype & 32) <> 0
			UNION
			SELECT c.confrelid FROM pg_constraint c JOIN retained r ON r.oid = c.conrelid
			WHERE c.contype = 'f'
		)
		SELECT c.relname AS tablename
		FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'
		  AND NOT EXISTS (SELECT FROM retained r WHERE r.oid = c.oid)
	`;
	if (tables.length === 0) {
		return;
	}
	const tableNames = tables.map(table => quoteIdentifier(table.tablename)).join(', ');
	await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tableNames} RESTART IDENTITY CASCADE`);
	// The isolated game fixtures have no admission or audit history. Clean their player rows
	// with ordinary referential actions so the live append-only triggers stay in force.
	await prisma.$transaction([
		prisma.$executeRaw`DELETE FROM public."Clan"`,
		prisma.$executeRaw`DELETE FROM public."User"`
	]);
}
