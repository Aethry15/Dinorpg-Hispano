import { GameEvent } from '@dinorpg/core/models/game/gameEvents.js';
import type { MonsterFiche } from '@dinorpg/core/models/monster/monsterFiche.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { describe, expect, it } from 'vitest';

import { cloneFiche } from '../../tools/sim/cuzcusExperiment.js';

function makeFiche(events?: GameEvent[]): MonsterFiche {
	const fiche = { ...monsterList[Monster.GOUPIGNON] };
	if (events === undefined) {
		delete fiche.events;
	} else {
		fiche.events = events;
	}
	return fiche;
}

describe('cloneFiche event copying', () => {
	it('retains exact primitive event values', () => {
		const clone = cloneFiche(makeFiche([GameEvent.CHRISTMAS]));
		expect(clone.events?.[0]).toBe(GameEvent.CHRISTMAS);
	});

	it('retains event order', () => {
		const events = [GameEvent.VALENTINE, GameEvent.CHRISTMAS, GameEvent.EASTER];
		expect(cloneFiche(makeFiche(events)).events).toEqual(events);
	});

	it('retains duplicate events', () => {
		const events = [GameEvent.CHRISTMAS, GameEvent.EASTER, GameEvent.CHRISTMAS];
		expect(cloneFiche(makeFiche(events)).events).toEqual(events);
	});

	it('uses a separate event array', () => {
		const events = [GameEvent.CHRISTMAS];
		expect(cloneFiche(makeFiche(events)).events).not.toBe(events);
	});

	it('leaves the source unchanged when the clone is modified', () => {
		const source = makeFiche([GameEvent.CHRISTMAS]);
		const clone = cloneFiche(source);
		expect(clone.events?.push(GameEvent.EASTER)).toBe(2);
		expect(source.events).toEqual([GameEvent.CHRISTMAS]);
	});

	it('preserves an empty array and respects an absent value', () => {
		const events: GameEvent[] = [];
		const clone = cloneFiche(makeFiche(events));
		expect(clone.events).toEqual([]);
		expect(clone.events).not.toBe(events);
		expect(cloneFiche(makeFiche()).events).toBeUndefined();
		expect(cloneFiche({ ...makeFiche(), events: undefined }).events).toBeUndefined();
	});
});
