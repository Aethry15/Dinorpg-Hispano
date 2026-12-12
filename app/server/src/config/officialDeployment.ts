import { prisma } from '../prisma.js';

export async function verifyOfficialDeployment(origin: string) {
	const target = new URL(process.env.DATABASE_URL ?? '');
	const marker = process.env.DINOLEGADO_PROD_MARKER;
	if (process.env.NODE_ENV !== 'production' || origin !== 'https://www.dinolegado.com' ||
		target.hostname !== '127.0.0.1' || target.pathname !== '/dinolegado_prod' || target.username !== 'prod_app' ||
		!/^dinolegado_prod_[a-f0-9]{12}$/u.test(marker ?? '')) throw new Error('Invalid official deployment');
	const [result] = await prisma.$queryRaw<{ valid: boolean }[]>`
		SELECT current_database() = 'dinolegado_prod' AND host(inet_server_addr()) = '127.0.0.1'
			AND inet_server_port() = ${Number(target.port || 5432)} AND current_user = 'prod_app' AND session_user = current_user
			AND current_setting('server_version_num')::int BETWEEN 160000 AND 169999
			AND (SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = current_database()) = ${marker}
			AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
			AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = current_user))
			AND EXISTS (SELECT FROM pg_roles WHERE rolname = current_user AND NOT rolsuper AND NOT rolcreatedb
				AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls) AS valid`;
	if (!result?.valid) throw new Error('Invalid official database identity');
}
