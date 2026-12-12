export const FIGHT_RECEIPT_HASH_PREFIX = '#fight-receipt=';

export function hasFightReceiptFragment(hash: string): boolean {
	if (hash.startsWith(FIGHT_RECEIPT_HASH_PREFIX)) return true;
	try {
		return decodeURIComponent(hash).startsWith(FIGHT_RECEIPT_HASH_PREFIX);
	} catch {
		return false;
	}
}

/** A receipt reference belongs in the fragment, including when a redirect builds a return URL. */
export function withoutFightReceiptFragment(fullPath: string, hash: string): string {
	const fragmentIndex = fullPath.indexOf('#');
	return fragmentIndex !== -1 && hasFightReceiptFragment(hash) ? fullPath.slice(0, fragmentIndex) : fullPath;
}
