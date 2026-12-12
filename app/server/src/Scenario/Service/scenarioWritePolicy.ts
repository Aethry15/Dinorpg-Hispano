import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

/** Progressions owned by dedicated services and never writable through generic paths. */
export const SERVICE_MANAGED_SCENARIO_KEYS = ['mbegin', 'monisl'] as const;

export function isServiceManagedScenarioKey(scenarioKey: string): boolean {
	return (SERVICE_MANAGED_SCENARIO_KEYS as readonly string[]).includes(scenarioKey);
}

export function assertGenericScenarioWriteAllowed(scenarioKey: string): void {
	if (!isServiceManagedScenarioKey(scenarioKey)) return;
	throw new ExpectedError('scenario.progressionManaged', {
		statusCode: 409,
		params: { scenarioKey }
	});
}
