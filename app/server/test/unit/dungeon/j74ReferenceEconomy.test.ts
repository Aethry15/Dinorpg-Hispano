import { expect, it } from 'vitest';

import {
	getMonislGoldReserveRange,
	readMonislGoldDefinition
} from '../../../src/Dungeon/Service/monislDungeonGold.service.js';
import { MtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonArchive.service.js';

const archive = new MtDungeonArchive();

it.each([
	[
		'mbegin',
		4,
		'a050b7dfea0731cf0f0d0dc701b338db2ff40d4d83c9a6a4c7270ca33e2b0f10',
		'3689e5617b4e95ae76f1fa85d86eee09eb375351ba6049f33256487e46fb28de'
	],
	[
		'mquetz',
		9,
		'c523693d7360acf3978349585b2022b2cdba2be2c0b3442f95830e1247a2b78e',
		'24b9c7d46312f5c8df4b12491e31fa5b3a3e57922968bae75cdc8d518f1476fa'
	],
	[
		'mcuzco',
		38,
		'4767233581c4f58c2aeef8afa27377d913585947329786c019f7dd88216bdf1c',
		'2ca52df7a74f5df44cd2529d60dd77a6d1cc1782fa2b663aaff3c795ac06ba09'
	]
] as const)('recognizes both approved economic definition hashes for %s', (id, count, hash, previousHash) => {
	const definition = readMonislGoldDefinition(id, archive);
	expect(definition.definitionHash).toBe(hash);
	expect(definition.previous?.definitionHash).toBe(previousHash);
	expect(getMonislGoldReserveRange(definition, hash)).toMatchObject({ min: definition.min, max: definition.max });
	expect(getMonislGoldReserveRange(definition, previousHash)).toEqual(definition.previous);
	expect(getMonislGoldReserveRange(definition, 'a'.repeat(64))).toBeNull();
	expect(definition.deposits).toHaveLength(count);
});
