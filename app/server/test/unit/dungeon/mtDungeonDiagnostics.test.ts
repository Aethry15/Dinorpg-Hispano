import { createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';

import { mtDungeonRoutes } from '../../../src/Dungeon/Routes/mtDungeon.routes.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';

const mocks = vi.hoisted(() => ({ evidence: vi.fn(), load: vi.fn() }));

vi.mock('../../../src/Dungeon/Service/mtDungeonOriginalEvidence.service.js', () => ({
	getMtDungeonOriginalPendingEvidence: mocks.evidence
}));
vi.mock('../../../src/Dungeon/Service/mtDungeonRuntime.service.js', async original => ({
	...(await original<typeof import('../../../src/Dungeon/Service/mtDungeonRuntime.service.js')>()),
	mtDungeonDependencies: () => ({ repository: { load: mocks.load } })
}));

let app: FastifyInstance | undefined;
async function open(environment: string) {
	vi.stubEnv('NODE_ENV', environment);
	app = Fastify();
	app.decorate('authenticate', async (request: FastifyRequest, reply: FastifyReply) => {
		if (request.headers.authorization !== 'test-owner') return reply.code(401).send({ code: 'unauthorized' });
		Object.assign(request, { user: { id: 'test-owner' } });
	});
	await app.register(mtDungeonRoutes);
	return app;
}
afterEach(async () => {
	await app?.close();
	app = undefined;
	vi.unstubAllEnvs();
	vi.clearAllMocks();
});

const evidenceUrl = '/123/encounter/original-evidence';
const headers = { authorization: 'test-owner' };

it.each(['production', 'test'])(
	'keeps the route absent in %s even with a debugging header and query',
	async environment => {
		const server = await open(environment);
		const response = await server.inject({ url: evidenceUrl + '?debug=1', headers: { ...headers, 'x-debug': 'true' } });
		expect(response.statusCode).toBe(404);
		expect(mocks.evidence).not.toHaveBeenCalled();
	}
);

it('keeps authenticated owner-scoped diagnostics and gold-weight redaction in development', async () => {
	const server = await open('development');
	expect((await server.inject({ url: evidenceUrl })).statusCode).toBe(401);
	expect(mocks.evidence).not.toHaveBeenCalled();
	mocks.evidence.mockResolvedValue({ kind: 'gold', mapId: 'mbegin_0', suspended: true, rawMapValue: 99 });
	const response = await server.inject({ url: evidenceUrl, headers });
	expect(response.statusCode).toBe(200);
	expect(response.json()).toEqual({ kind: 'gold', mapId: 'mbegin_0', suspended: true });
	expect(mocks.evidence).toHaveBeenCalledWith({ userId: 'test-owner', leaderDinozId: 123 });
});

it('includes limitations only in development while keeping the public scene identical', async () => {
	const cfg = getMtDungeonArchive().configuration('mbegin_0');
	mocks.load.mockResolvedValue(createMtDungeonSession(cfg));
	const server = await open('development');
	const dev = await server.inject({ url: '/123/view', headers });
	expect(dev.statusCode).toBe(200);
	const { limitations, ...publicView } = dev.json();
	expect(limitations).toEqual(['approximate-terrain-noise', 'flash-actor-not-yet-ported']);
	vi.stubEnv('NODE_ENV', 'production');
	const prod = await server.inject({ url: '/123/view', headers });
	expect(prod.statusCode).toBe(200);
	expect(prod.json()).toEqual(publicView);
});
