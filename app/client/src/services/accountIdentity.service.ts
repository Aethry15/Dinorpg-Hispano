import { api } from '../utils/http';

export const AccountIdentityService = {
	emailStatus: () => api.get<{ verified: boolean; available: boolean }>('/users/me/email', { silent: true }),
	requestVerification: (email: string, password: string, language: string) =>
		api.post<void>('/users/me/email/request', { email, password, language }, { silent: true }),
	verifyEmail: (token: string) => api.post<void>('/users/me/email/confirm', { token }, { silent: true }),
	requestRecovery: (name: string, language: string) =>
		api.post<void>('/users/access-recovery/request', { name, language }, { silent: true }),
	recover: (token: string, password: string) =>
		api.post<void>('/users/access-recovery/confirm', { token, password }, { silent: true }),
	logoutAll: () => api.delete<void>('/users/logout/all', { silent: true })
};
