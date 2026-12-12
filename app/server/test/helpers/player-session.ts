import type { FastifyInstance } from 'fastify';

import { ACCESS_TOKEN_COOKIE } from '../../src/config/cookie.js';
import { prisma } from '../../src/prisma.js';
import { createAccountSessionTx, lockAccount } from '../../src/User/Service/accountSession.service.js';
import { TEST_USER_PASSWORD } from './factories/user.factory.js';

export async function startPlayerSession(server: FastifyInstance, name: string) {
	const response = await server.inject({
		method: 'POST',
		url: '/api/users/login',
		payload: { name, password: TEST_USER_PASSWORD }
	});
	const cookie = response.cookies.find(cookie => cookie.name === ACCESS_TOKEN_COOKIE);
	if (response.statusCode !== 200 || !cookie) {
		throw new Error(`Synthetic session failed with HTTP ${response.statusCode}`);
	}
	return `${ACCESS_TOKEN_COOKIE}=${cookie.value}`;
}

export async function createFixturePlayerSession(userId: string) {
	const token = await prisma.$transaction(async tx => {
		if (!(await lockAccount(tx, userId))) throw new Error('Unknown fixture account');
		return createAccountSessionTx(tx, userId);
	});
	return `${ACCESS_TOKEN_COOKIE}=${token}`;
}
