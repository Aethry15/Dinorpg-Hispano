import vue from '@vitejs/plugin-vue';
import { defineConfig, loadEnv } from 'vite';
import VueDevTools from 'vite-plugin-vue-devtools';
import { stripAnimationFonts } from './build/stripAnimationFonts.ts';

const STATIC_DIR = 'public';

export default defineConfig(({ mode }) => {
	const env = loadEnv(mode, process.cwd());
	return {
		plugins: [stripAnimationFonts(), vue(), VueDevTools()],
		publicDir: STATIC_DIR,
		server: {
			port: 8080,
			host: '0.0.0.0',
			strictPort: true,
			// Permite abrir el juego desde un túnel (ej. Cloudflare) para que otros jugadores lo prueben
			allowedHosts: true,
			// Las peticiones a /api se reenvían al servidor del juego, así todo funciona con una sola dirección
			proxy: {
				'/api': {
					target: 'http://127.0.0.1:8081',
					changeOrigin: true,
					xfwd: true
				}
			}
		},
		build: {
			assetsInlineLimit: 0
		},
		optimizeDeps: {
			// Workaround Vite/Rolldown: vue-i18n can generate
			// "init_runtime_dom_esm_bundler is not defined" when pre-bundled.
			exclude: ['vue-i18n', '@eternaltwin/dinorpg_animations'],
			include: ['@eternaltwin/dinorpg_animations > lz-string']
		},
		define: {
			// API en la misma dirección que la página (pasa por el proxy de arriba)
			['import.meta.env.VITE_API_URL']: JSON.stringify(''),
			['import.meta.env.VITE_APP_VERSION']: JSON.stringify(require('../../package.json').version),
			['import.meta.env.VITE_DINOLEGADO_VERSION']: JSON.stringify(env.VITE_DINOLEGADO_VERSION || '1.0.0'),
			['import.meta.env.VITE_API_RELEASE_COMMIT']: JSON.stringify(env.VITE_API_RELEASE_COMMIT),
			['import.meta.env.VITE_API_RELEASE_CHANNEL']: JSON.stringify(env.VITE_API_RELEASE_CHANNEL)
		},
		assetsInclude: '**/*.swf'
	};
});
