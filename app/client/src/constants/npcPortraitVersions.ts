/**
 * Explicit cache-busting versions for static NPC portraits served from `public/img/pnj/`.
 *
 * Files in `public/` are served as-is (no content hash in the name), so a replaced portrait
 * could stay cached by browsers. When a portrait file is replaced, add or bump its entry here:
 * `{ gfx: 'short-hash-or-version' }` -> `/img/pnj/{gfx}.webp?v=short-hash-or-version`.
 *
 */
export const NPC_PORTRAIT_VERSIONS: Readonly<Record<string, string>> = Object.freeze({
	antraxov: '2afdbaf3e3ba',
	grotox: '080ec5bb361f',
	indiana: '397b27d28a36',
	mayinca: '60ac2cba9ec7',
	sgtpepper: 'c325a2adb6ee'
});
