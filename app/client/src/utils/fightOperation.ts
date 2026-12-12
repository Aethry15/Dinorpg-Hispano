export type DirectFightOperation = {
	operationId: string;
	dinozId: number;
	autoReequip: boolean;
};

const operationUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function newDirectFightOperationId(): string {
	if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6]! & 0x0f) | 0x40;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
	return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function directFightOperationKey(userId: string, dinozId: number): string {
	return `direct-fight:v1:${userId}:${dinozId}`;
}

export function readDirectFightOperation(storage: Storage, key: string, dinozId: number): DirectFightOperation | null {
	const stored = storage.getItem(key);
	if (stored === null) return null;
	const value: unknown = JSON.parse(stored);
	if (
		!value ||
		typeof value !== 'object' ||
		!('operationId' in value) ||
		typeof value.operationId !== 'string' ||
		!operationUuid.test(value.operationId) ||
		!('dinozId' in value) ||
		value.dinozId !== dinozId ||
		!('autoReequip' in value) ||
		typeof value.autoReequip !== 'boolean'
	) {
		throw new Error('Invalid pending direct fight');
	}
	return { operationId: value.operationId, dinozId, autoReequip: value.autoReequip };
}

export function startDirectFightOperation(
	storage: Storage,
	key: string,
	dinozId: number,
	autoReequip: boolean,
	newId: () => string
): DirectFightOperation {
	const stored = readDirectFightOperation(storage, key, dinozId);
	if (stored) return stored;
	const operation = { operationId: newId(), dinozId, autoReequip };
	storage.setItem(key, JSON.stringify(operation));
	return operation;
}

export function acknowledgeDirectFightOperation(storage: Storage, key: string, operation: DirectFightOperation): void {
	if (readDirectFightOperation(storage, key, operation.dinozId)?.operationId === operation.operationId)
		storage.removeItem(key);
}
