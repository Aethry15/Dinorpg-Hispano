import { prisma } from '../../../src/prisma.js';
import buildServer from '../../../src/server.js';
import { assertTestDatabase } from '../../helpers/assert-test-database.js';

async function main(): Promise<void> {
	if (!process.send || !process.env.M1C_EXPECTED_CLUSTER) throw new Error('This helper requires isolated test IPC');
	await assertTestDatabase();
	const server = await buildServer({ startBackgroundJobs: false });
	if (process.argv[2] === 'drop') {
		server.addHook('onSend', async (request, reply, payload) => {
			if (request.method === 'PUT' && request.url.startsWith('/api/fight/') && reply.statusCode === 200) {
				// The handler already committed. Drop the socket before any response reaches the client.
				reply.hijack();
				reply.raw.destroy();
			}
			return payload;
		});
	}
	const address = await server.listen({ host: '127.0.0.1', port: 0 });
	process.once('message', async () => {
		await server.close();
		await prisma.$disconnect();
		process.disconnect?.();
	});
	process.send(address);
}

main().catch(() => {
	process.exit(1);
});
