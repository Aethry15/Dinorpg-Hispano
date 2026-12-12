export const MT_DUNGEON_VIEW_SIZE = 360;

export function mtDungeonResolution(cssWidth: number, devicePixelRatio: number, zoom = 1): number {
	const width = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : MT_DUNGEON_VIEW_SIZE;
	const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
	const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
	const pixels = Math.round(Math.min(MT_DUNGEON_VIEW_SIZE * 4, Math.max(MT_DUNGEON_VIEW_SIZE, width * dpr * scale)));
	return pixels / MT_DUNGEON_VIEW_SIZE;
}
