import { randomBytes } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { config } from '../../src/config/config.js';
import type { DialogContext } from '../../src/Dialog/Controller/dialog.context.js';

vi.mock('dotenv', () => ({ config: vi.fn() }));
vi.mock('../../src/Scenario/Service/monislScenarioState.service.js', () => ({
	patchMonislScenarioStateTx: vi.fn(),
	readMonislScenarioState: vi.fn()
}));
vi.mock('../../src/utils/conditions/checkDialogCondition.js', () => ({ checkDialogCondition: vi.fn() }));

const issuedAt = new Date('2026-12-06T12:00:00Z');
const phase = 'available';
const action = 'accept';

function context(overrides: { userId?: string; dinozId?: number; dialogue?: string; now?: Date } = {}): DialogContext {
	// The signing functions read only these fields. Gameplay context is covered by the route tests.
	return {
		user: { id: overrides.userId ?? 'fixture-owner' },
		dinoz: { id: overrides.dinozId ?? 17 },
		dialog: { id: overrides.dialogue ?? 'fixture-dialogue' },
		now: overrides.now ?? issuedAt
	} as DialogContext;
}

async function loadInstance(key: string) {
	vi.resetModules();
	const instance = config({ NODE_ENV: 'test', DINORPG_SECRET_KEY_JWT: key });
	vi.doMock('../../src/context.js', () => ({ GLOBAL: { config: instance } }));
	const [offer, guards] = await Promise.all([
		import('../../src/Dialog/Service/mbeginOfferProof.js'),
		import('../../src/Dialog/Service/monislGuards.service.js')
	]);
	return {
		Filou: { create: offer.createMbeginOfferLinkProof, verify: offer.assertMbeginOfferLinkProof },
		Végétox: { create: guards.createVegetoxLinkProof, verify: guards.assertVegetoxLinkProof }
	};
}

const createTestKey = () => randomBytes(32).toString('hex');

afterEach(() => {
	vi.doUnmock('../../src/context.js');
	vi.resetModules();
});

describe.each(['Filou', 'Végétox'] as const)('%s dialogue signatures', consumer => {
	it('verifies across independent module instances until the exact 15-minute deadline', async () => {
		const key = createTestKey();
		const signer = (await loadInstance(key))[consumer];
		const proof = signer.create(context(), phase, action);
		const verifier = (await loadInstance(key))[consumer];
		const deadline = issuedAt.getTime() + 15 * 60_000;

		expect(verifier.verify).not.toBe(signer.verify);
		expect(() => verifier.verify(context({ now: new Date(deadline - 1) }), phase, action, proof)).not.toThrow();
		expect(() => verifier.verify(context({ now: new Date(deadline) }), phase, action, proof)).toThrow();
	});

	it('rejects an otherwise valid proof when the verifying instance has a different key', async () => {
		const signer = (await loadInstance(createTestKey()))[consumer];
		const proof = signer.create(context(), phase, action);
		const verifier = (await loadInstance(createTestKey()))[consumer];

		expect(() => verifier.verify(context(), phase, action, proof)).toThrow();
	});

	it('rejects an altered proof and one from the other signature consumer', async () => {
		const signatures = await loadInstance(createTestKey());
		const signer = signatures[consumer];
		const other = signatures[consumer === 'Filou' ? 'Végétox' : 'Filou'];
		const proof = signer.create(context(), phase, action);
		const altered = proof.slice(0, -1) + (proof.endsWith('A') ? 'B' : 'A');

		expect(() => signer.verify(context(), phase, action, altered)).toThrow();
		expect(() => signer.verify(context(), phase, action, other.create(context(), phase, action))).toThrow();
	});

	it('rejects use with a different account, Dinoz, dialogue, phase or action', async () => {
		const signer = (await loadInstance(createTestKey()))[consumer];
		const proof = signer.create(context(), phase, action);

		for (const overrides of [{ userId: 'other-owner' }, { dinozId: 18 }, { dialogue: 'different-dialogue' }]) {
			expect(() => signer.verify(context(overrides), phase, action, proof)).toThrow();
		}
		expect(() => signer.verify(context(), 'different-phase', action, proof)).toThrow();
		expect(() => signer.verify(context(), phase, 'different-action', proof)).toThrow();
	});
});
