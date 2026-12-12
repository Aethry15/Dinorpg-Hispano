import type { RuntimeDialog } from '@dinorpg/core/models/dialogs/dialogRuntime.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { updateAdminUserScenario } from '../../src/Admin/Controller/adminUser.controller.js';
import { updateAdminUserScenarioSchema } from '../../src/Admin/Schema/admin.schema.js';
import type { DialogContext } from '../../src/Dialog/Controller/dialog.context.js';
import { applyDialogPhaseEffects } from '../../src/Dialog/Controller/dialog.effects.js';
import { validateDialogs } from '../../src/Dialog/Controller/dialog.validation.js';

const { userScenarioUpsert, setProgression, incrementProgression } = vi.hoisted(() => ({
	userScenarioUpsert: vi.fn(),
	setProgression: vi.fn(),
	incrementProgression: vi.fn()
}));

vi.mock('../../src/prisma.js', () => ({ prisma: { userScenario: { upsert: userScenarioUpsert } } }));
vi.mock('../../src/Scenario/Controller/scenarioProgress.controller.js', () => ({
	setUserScenarioProgression: setProgression,
	incrementUserScenarioProgression: incrementProgression
}));

const managedKeys = ['mbegin', 'monisl'] as const;

function makeDialog(effect: Record<string, unknown>, inject: string[] = []): RuntimeDialog {
	return {
		id: 'managed-scenario-test',
		name: 'Test NPC',
		first: 'begin',
		pnj: { name: 'Test NPC', gfx: 'test' },
		inject,
		phases: {
			begin: {
				id: 'begin',
				name: 'begin',
				text: 'Test',
				next: [],
				special: [],
				effects: [effect],
				needCheck: false
			}
		},
		links: {}
	} as unknown as RuntimeDialog;
}

describe('generic scenario progression protections', () => {
	beforeEach(() => {
		userScenarioUpsert.mockReset().mockResolvedValue({});
		setProgression.mockReset().mockResolvedValue({});
		incrementProgression.mockReset().mockResolvedValue({});
	});

	it.each(managedKeys)('rejects administrative writes for %s before persistence', async scenarioKey => {
		await expect(
			updateAdminUserScenario('user-1', { scenarioKey: scenarioKey as never, progression: 1, tracking: 0 })
		).rejects.toBeInstanceOf(ExpectedError);
		await expect(
			updateAdminUserScenario('user-1', { scenarioKey: scenarioKey as never, progression: 1, tracking: 0 })
		).rejects.toMatchObject({ code: 'scenario.progressionManaged', statusCode: 409, params: { scenarioKey } });
		expect(userScenarioUpsert).not.toHaveBeenCalled();
	});

	it('parses monisl at the route boundary so its domain guard can return HTTP 409', () => {
		expect(
			updateAdminUserScenarioSchema.safeParse({ scenarioKey: 'monisl', progression: 2, tracking: 0 }).success
		).toBe(true);
	});

	it('preserves generic administration for ordinary registered scenarios', async () => {
		await updateAdminUserScenario('user-1', { scenarioKey: 'intro', progression: 1, tracking: 0 });
		expect(userScenarioUpsert).toHaveBeenCalledOnce();
	});

	it.each(
		managedKeys.flatMap(scenario => [
			{ scenario, effect: { type: 'scenario', scenario, phase: 1 } },
			{ scenario, effect: { type: 'scenarioDelta', scenario, delta: 1 } }
		])
	)('rejects $effect.type for $scenario during dialog-definition validation, including injections', ({ effect }) => {
		expect(() => validateDialogs([makeDialog(effect, ['injected'])])).toThrow(/service-managed scenario/);
	});

	it('accepts ordinary scenario effects during validation', () => {
		expect(() => validateDialogs([makeDialog({ type: 'scenario', scenario: 'intro', phase: 1 })])).not.toThrow();
	});

	it.each(
		managedKeys.flatMap(scenario => [
			{ scenario, effect: { type: 'scenario', scenario, phase: 1 } },
			{ scenario, effect: { type: 'scenarioDelta', scenario, delta: 1 } }
		])
	)('blocks $effect.type for $scenario at execution even without relying on startup validation', async ({ effect }) => {
		const dialog = makeDialog(effect);
		const phase = dialog.phases.begin;
		await expect(
			applyDialogPhaseEffects({} as never, {
				context: { user: { id: 'user-1' }, dinoz: { id: 7 } } as DialogContext,
				dialog,
				phase
			})
		).rejects.toMatchObject({ code: 'scenario.progressionManaged', statusCode: 409 });
		expect(setProgression).not.toHaveBeenCalled();
		expect(incrementProgression).not.toHaveBeenCalled();
	});

	it('preserves runtime writes for ordinary scenario effects', async () => {
		const dialog = makeDialog({ type: 'scenario', scenario: 'intro', phase: 2 });
		await applyDialogPhaseEffects({} as never, {
			context: { user: { id: 'user-1' }, dinoz: { id: 7 } } as DialogContext,
			dialog,
			phase: dialog.phases.begin
		});
		expect(setProgression).toHaveBeenCalledWith({}, { userId: 'user-1', scenarioKey: 'intro', progression: 2 });
	});
});
