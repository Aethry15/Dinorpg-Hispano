import { type GameConfig, INITIAL_GOLD } from '@dinorpg/core/models/game/gameConfig.js';
import { GameEvent, GameEventSchedule, GameTheme } from '@dinorpg/core/models/game/gameEvents.js';

import { GLOBAL } from '../context.js';

type GameEnv = 'development' | 'production';

const events = [
	{
		event: GameEvent.BIRTHDAY,
		start: {
			month: 6,
			day: 1
		},
		end: {
			month: 6,
			day: 30
		},
		theme: GameTheme.BIRTHDAY
	},
	{
		event: GameEvent.CHRISTMAS,
		start: {
			month: 12,
			day: 1
		},
		end: {
			month: 12,
			day: 25
		},
		theme: GameTheme.CHRISTMAS
	},
	{
		event: GameEvent.EASTER,
		schedule: GameEventSchedule.EASTER,
		theme: GameTheme.EASTER
	},
	{
		event: GameEvent.VALENTINE,
		start: {
			month: 2,
			day: 11
		},
		end: {
			month: 2,
			day: 17
		},
		theme: GameTheme.VALENTINE
	}
] satisfies GameConfig['events'];

const gameConfig: Record<GameEnv, GameConfig> = {
	development: {
		dinoz: {
			maxLevel: 80,
			maxQuantity: 18,
			initialMaxLevel: 50,
			maxKeepSeedReincarnations: 5
		},
		shop: {
			dinozNumber: 30
			//buyableQuetzu: 6
		},
		world: {
			disableSwampMovementBlock: true,
			disableSwampFightRules: false,
			allowNewInterdojoEditions: false,
			activeFeatures: ['starquest', 'dojo', 'intro', 'cavmagnet', 'kabuki', 'clinik', 'katatombs']
		},
		general: {
			initialMoney: INITIAL_GOLD,
			initialTreasureTicket: 500,
			starterPack: [
				{ itemId: 1, quantity: 999 }, // potion irma
				{ itemId: 2, quantity: 10 }, // potion d'ange
				{ itemId: 3, quantity: 10 }, // nuage burger
				{ itemId: 4, quantity: 10 }, // pain chaud
				{ itemId: 5, quantity: 10 }, // tarte
				{ itemId: 997, quantity: 25 } // daily ticket
			],
			gameTimeZone: 'UTC'
		},
		events
	},
	production: {
		dinoz: {
			maxLevel: 80,
			maxQuantity: 18,
			initialMaxLevel: 50,
			maxKeepSeedReincarnations: 5
		},
		shop: {
			dinozNumber: 30
			//buyableQuetzu: 6
		},
		world: {
			disableSwampMovementBlock: false,
			disableSwampFightRules: true,
			allowNewInterdojoEditions: false,
			activeFeatures: ['starquest', 'dojo', 'intro', 'cavmagnet', 'kabuki', 'clinik']
		},
		general: {
			initialMoney: INITIAL_GOLD,
			initialTreasureTicket: 30,
			starterPack: [
				{ itemId: 1, quantity: 20 }, // potion irma
				{ itemId: 2, quantity: 5 }, // potion d'ange
				{ itemId: 3, quantity: 5 }, // nuage burger
				{ itemId: 4, quantity: 1 }, // pain chaud
				{ itemId: 5, quantity: 2 }, // tarte
				{ itemId: 997, quantity: 25 } // daily ticket
			],
			gameTimeZone: 'UTC'
		},
		events
	}
};

const env: GameEnv =
	GLOBAL.config.isProduction || process.env.DINOLEGADO_PUBLIC_BETA === '1' ? 'production' : 'development';

export default gameConfig[env];
