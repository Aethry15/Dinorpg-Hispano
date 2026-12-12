import { FastifyInstance } from 'fastify';

import { getAdmissionStatus as readAdmissionState, type OfficialAdmissionPolicy } from '../../Admission/admission.js';
import { acceptGameRules } from '../Controller/acceptGameRules.controller.js';
import { getAdmissionStatus, rejectClosedRegistration } from '../Controller/createUser.controller.js';
import { deleteUser } from '../Controller/deleteUser.controller.js';
import { loginUser } from '../Controller/loginUser.controller.js';
import { logoutAllUser, logoutUser } from '../Controller/logoutUser.controller.js';
import { meUser } from '../Controller/meUser.controller.js';
import { resetUser } from '../Controller/resetUser.controller.js';
import { searchUsersByName } from '../Controller/searchUsersByName.controller.js';
import { userToolTip } from '../Controller/toolTipInfosUser.controller.js';
import {
	getOwnProfileController,
	getUserProfileController,
	updateProfileController,
	uploadAvatarController
} from '../Controller/userProfile.controller.js';
import {
	acceptGameRulesSchema,
	changeUserPasswordSchema,
	confirmActionSchema,
	loginResponseSchema,
	loginSchema,
	updateUserProfileResponseSchema,
	updateUserProfileSchema,
	userIdParamSchema,
	userNameParamSchema
} from '../Schema/user.schema.js';
import type { AccountMail } from '../Service/accountRecovery.service.js';
import { changeUserPassword } from '../Service/changeUserPassword.service.js';
import { accountRecoveryRoutes } from './accountRecovery.routes.js';

export async function userRoutes(
	app: FastifyInstance,
	options: { accountMail?: AccountMail; admission?: boolean; publicBeta?: boolean; official?: OfficialAdmissionPolicy }
) {
	accountRecoveryRoutes(app, options.accountMail);
	// Routes GET
	// Me infos
	app.get(
		'/me',
		{
			preHandler: [app.authenticate],
			schema: {
				tags: ['Users']
			}
		},
		(req, reply) => meUser(req, reply, Boolean(options.official))
	);
	app.post(
		'/me/rules/accept',
		{
			preHandler: [app.authenticate],
			schema: {
				tags: ['Users'],
				body: acceptGameRulesSchema
			}
		},
		acceptGameRules
	);
	// Me profile
	app.get(
		'/me/profile',
		{
			preHandler: [app.authenticate],
			schema: {
				tags: ['Users']
			}
		},
		getOwnProfileController
	);
	app.patch(
		'/me/password',
		{
			preHandler: [app.authenticate],
			schema: {
				tags: ['Users'],
				body: changeUserPasswordSchema
			}
		},
		changeUserPassword
	);
	app.delete(
		'/me/delete',
		{
			preHandler: [app.authenticate],
			schema: {
				tags: ['Users'],
				body: confirmActionSchema
			}
		},
		deleteUser
	);
	app.post(
		'/me/reset',
		{
			preHandler: [app.authenticate],
			schema: {
				tags: ['Users'],
				body: confirmActionSchema
			}
		},
		resetUser
	);
	app.get('/registration-status', { schema: { tags: ['Users'] } }, async (req, reply) => {
		if (!options.admission && !options.official) return getAdmissionStatus(req, reply);
		const state = await readAdmissionState(options.official);
		return reply.header('Cache-Control', 'no-store').send(options.publicBeta ? state : { open: state.open });
	});
	// The legacy account-creation endpoints remain closed until verified admission replaces them.
	app.get(
		'/check-name/:name',
		{
			schema: {
				tags: ['Users'],
				params: userNameParamSchema
			}
		},
		rejectClosedRegistration
	);
	// Search name of ranking
	app.get(
		'/search/:name',
		{
			schema: {
				tags: ['Users'],
				params: userNameParamSchema
			}
		},
		async (req, reply) => {
			const name = (req.params as any).name;
			const users = await searchUsersByName(name);
			reply.send(users);
		}
	);
	// UserCard
	app.get(
		'/tooltip/:id',
		{
			schema: {
				tags: ['Users'],
				params: userIdParamSchema
			}
		},
		async (req, reply) => {
			const res = await userToolTip(req);
			reply.send(res);
		}
	);
	app.get(
		'/:id/profile',
		{
			preHandler: [app.authenticate],
			schema: { tags: ['Users'], params: userIdParamSchema }
		},
		getUserProfileController
	);
	// Routes POST/PUT/PATCH
	app.post(
		'/register',
		{
			config: {
				rateLimit: {
					max: 5,
					timeWindow: '1 hour'
				}
			},
			schema: { tags: ['Users'] }
		},
		rejectClosedRegistration
	);
	app.post(
		'/login',
		{
			config: {
				rateLimit: {
					max: 5,
					timeWindow: '5 minutes'
				}
			},
			schema: {
				tags: ['Users'],
				body: loginSchema,
				response: {
					200: loginResponseSchema
				}
			}
		},
		loginUser
	);
	app.put(
		'/me/profile',
		{
			preHandler: [app.authenticate],
			schema: {
				tags: ['Users'],
				body: updateUserProfileSchema,
				response: {
					200: updateUserProfileResponseSchema
				}
			}
		},
		updateProfileController
	);
	app.post('/me/avatar', { preHandler: [app.authenticate], schema: { tags: ['Users'] } }, uploadAvatarController);
	// Routes DELETE
	app.delete('/logout', { schema: { tags: ['Users'] } }, logoutUser);
	app.delete('/logout/all', { schema: { tags: ['Users'] } }, logoutAllUser);
}
