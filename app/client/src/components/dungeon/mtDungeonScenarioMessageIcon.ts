// Only use bundled assets for the explicit message icon returned by the server.
const FILES = new Map([
	['chest', 'item_chest.png'],
	['scroll', 'item_scroll.png'],
	['skel', 'item_skel.png'],
	['gold', 'item_gold.png'],
	['key', 'item_key_01.png']
]);

export function mtDungeonMessageIconUrl(icon: string | null | undefined): string | null {
	const file = icon ? FILES.get(icon) : undefined;
	return file ? '/dungeon/mt/' + file : null;
}
