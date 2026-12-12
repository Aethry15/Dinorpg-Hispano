import { pathToFileURL } from 'node:url';

import { executeS3Campaign } from './cuzcusCampaign.js';
import { assertNoSeedCollisions, createS3CampaignConfig, planS3Fights } from './cuzcusExperiment.js';
import { exportS3Campaign, S3_DEFAULT_OUTPUT_DIRECTORY } from './cuzcusExport.js';
import type { ProfileId } from './syntheticProfiles.js';

interface CliOptions {
	run: boolean;
	profiles?: string[];
	compositions?: string[];
	seeds: number;
	seedIndex: number;
	maxCombats?: number;
	maxDurationMs?: number;
	outputDirectory: string;
	help: boolean;
}

const positiveInteger = (raw: string, name: string, allowZero = false): number => {
	if (!/^(0|[1-9]\d*)$/.test(raw)) throw new Error(`${name} must be an integer.`);
	const number = Number(raw);
	if (!Number.isSafeInteger(number) || (allowZero ? number < 0 : number < 1))
		throw new Error(`${name} is out of range.`);
	return number;
};

export const parseS3CliArgs = (args: readonly string[]): CliOptions => {
	const options: CliOptions = {
		run: false,
		seeds: 1,
		seedIndex: 0,
		outputDirectory: S3_DEFAULT_OUTPUT_DIRECTORY,
		help: false
	};
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === '--run') options.run = true;
		else if (arg === '--help' || arg === '-h') options.help = true;
		else if (
			arg === '--profiles' ||
			arg === '--compositions' ||
			arg === '--seeds' ||
			arg === '--seed-index' ||
			arg === '--max-combats' ||
			arg === '--max-duration-ms' ||
			arg === '--out'
		) {
			const value = args[++index];
			if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value.`);
			switch (arg) {
				case '--profiles':
					options.profiles = value.split(',');
					break;
				case '--compositions':
					options.compositions = value.split(',');
					break;
				case '--seeds':
					options.seeds = positiveInteger(value, arg);
					break;
				case '--seed-index':
					options.seedIndex = positiveInteger(value, arg, true);
					break;
				case '--max-combats':
					options.maxCombats = positiveInteger(value, arg);
					break;
				case '--max-duration-ms':
					options.maxDurationMs = positiveInteger(value, arg);
					break;
				case '--out':
					options.outputDirectory = value;
					break;
			}
		} else throw new Error(`Unknown argument: ${arg}`);
	}
	if (options.seeds > 5) throw new Error('S3a CLI permits at most 5 seeds per combination.');
	return options;
};

export const S3_CLI_HELP = `Cuzcús S3a simulation (safe default: inspect only)

PowerShell, from app/server:
  node --import tsx tools/sim/s3.cli.ts
  node --import tsx tools/sim/s3.cli.ts --compositions C6 --profiles P1 --seeds 1
  node --import tsx tools/sim/s3.cli.ts --run --compositions C6 --profiles P1 --seeds 1

Options:
  --run                     Execute fights; without it, only inspect the plan
  --profiles P1,P2           Select S1 profile IDs
  --compositions C1,C6       Select experiment composition IDs
  --seeds N                  Seeds per combination (1-5 in S3a; default 1)
  --seed-index N             First zero-based seed index (default 0)
  --max-combats N            Campaign cap (default 5)
  --max-duration-ms N        Check the wall limit between synchronous fights
  --out PATH                 Export base directory outside the repository
  --help                     Show this text

The default export directory is a sibling of the repository named DinoRPG-Hispano-simulations.
The synchronous combat engine cannot be interrupted during an active fight.`;

export const runS3Cli = async (args: readonly string[]): Promise<number> => {
	const options = parseS3CliArgs(args);
	if (options.help) {
		process.stdout.write(`${S3_CLI_HELP}\n`);
		return 0;
	}
	const config = createS3CampaignConfig({
		profiles: options.profiles as ProfileId[] | undefined,
		compositions: options.compositions,
		seedsPerCombination: options.seeds,
		seedIndexStart: options.seedIndex,
		maxCombats: options.maxCombats ?? 5,
		maxDurationMs: options.maxDurationMs ?? null
	});
	const planned = planS3Fights(config);
	assertNoSeedCollisions(planned);
	if (!options.run) {
		process.stdout.write(
			`${JSON.stringify({ mode: 'inspect-only', configuration: config, plannedFights: planned.length, willExecute: false }, null, 2)}\n`
		);
		return 0;
	}
	let interrupted = false;
	const signalHandler = () => {
		interrupted = true;
	};
	process.once('SIGINT', signalHandler);
	try {
		let lastProgress = 0;
		const campaign = executeS3Campaign({
			config,
			shouldStop: () => interrupted,
			onProgress: (completed, total) => {
				if (completed === total || completed - lastProgress >= 10) {
					lastProgress = completed;
					process.stderr.write(`\rCombats ${completed}/${total}`);
				}
			}
		});
		process.stderr.write('\n');
		const exported = await exportS3Campaign(campaign, options.outputDirectory);
		process.stdout.write(
			`${JSON.stringify({ status: campaign.completed ? 'complete' : 'partial', reason: campaign.stopReason, ...exported }, null, 2)}\n`
		);
		return campaign.failures.length === 0 ? 0 : 2;
	} finally {
		process.removeListener('SIGINT', signalHandler);
	}
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	runS3Cli(process.argv.slice(2))
		.then(code => {
			process.exitCode = code;
		})
		.catch(error => {
			process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${S3_CLI_HELP}\n`);
			process.exitCode = 1;
		});
}
