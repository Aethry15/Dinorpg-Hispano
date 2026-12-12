import { createHmac } from 'node:crypto';

import type { Prisma } from '../../../prisma/index.js';

const WINDOW_MS = 15 * 60 * 1000;

export type StaffAttemptPurpose = 'login' | 'enrollment' | 'recovery' | 'reauth';

export async function lockAttemptBudget(
	tx: Prisma.TransactionClient,
	attemptKey: Uint8Array,
	identity: string,
	purpose: StaffAttemptPurpose,
	trustedOrigin: string | undefined
) {
	const buckets = [{ kind: 'identity', value: identity, max: 5 }];
	if (trustedOrigin) buckets.push({ kind: 'origin', value: trustedOrigin, max: 30 });
	const records: {
		key: { subject: string; purpose: StaffAttemptPurpose; kind: string };
		max: number;
		failures: Date[];
	}[] = [];
	for (const bucket of buckets) {
		const subject = createHmac('sha256', attemptKey)
			.update(JSON.stringify([bucket.kind, bucket.value]))
			.digest('hex');
		const key = { subject, purpose, kind: bucket.kind };
		await tx.$executeRaw`INSERT INTO "StaffAttemptWindow" ("subject", "purpose", "kind", "failuresAt")
			VALUES (${subject}, ${purpose}, ${bucket.kind}, ARRAY[]::timestamptz[]) ON CONFLICT DO NOTHING`;
		const [record] = await tx.$queryRaw<{ failuresAt: Date[] }[]>`
			SELECT "failuresAt" FROM "StaffAttemptWindow"
			WHERE "subject" = ${subject} AND "purpose" = ${purpose} AND "kind" = ${bucket.kind} FOR UPDATE`;
		records.push({ key, max: bucket.max, failures: record.failuresAt });
	}
	return {
		blocked(now: Date) {
			return records.some(record => recent(record.failures, now).length >= record.max);
		},
		async failure(now: Date) {
			for (const record of records) {
				await tx.staffAttemptWindow.update({
					where: { subject_purpose_kind: record.key },
					data: { failuresAt: [...recent(record.failures, now), now].slice(-record.max) }
				});
			}
		}
	};
}

function recent(failures: Date[], now: Date) {
	return failures.filter(at => at.getTime() > now.getTime() - WINDOW_MS);
}
