const buf = require('buffer');
if (!buf.SlowBuffer) {
	buf.SlowBuffer = buf.Buffer;
}

// Response headers for every app page and route (audit A9-05). They live here, not in Caddy: staging builds from the Dockerfile behind a
// Cloudflare Tunnel and has no Caddy. Next evaluates headers() at BUILD time, so every value below comes from the build's environment.
/**
 * Only what the app never uses is turned off. camera, microphone, display-capture, fullscreen and autoplay are NOT named: the live class's Jitsi
 * iframe needs them (its allow attribute grants them), and a wrong value here would silently break every class.
 */
const permissionsPolicy = 'geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=(), midi=(), browsing-topics=()';
// The Content-Security-Policy is NOT here: headers() is fixed at build time and the live class's server is a runtime setting, so middleware.ts sends it.
function securityHeaders() {
	return [
		{ key: 'Strict-Transport-Security', value: 'max-age=15552000' },
		{ key: 'X-Content-Type-Options', value: 'nosniff' },
		{ key: 'Permissions-Policy', value: permissionsPolicy },
	];
}

// The player of protected lesson videos (docs/ai/LESSON-VIDEOS.md): Shaka Player's HLS-only file, copied from the installed package to
// public/vendor (not in Git), where frontend/lib/protected-playback.ts loads it only when someone opens such a video. Without the package
// everything else works, and a protected video says that the browser cannot play it.
function copyPlayerLibrary() {
	const fs = require('fs'), path = require('path');
	const from = path.join(__dirname, 'node_modules/shaka-player/dist/shaka-player.hls.js'), to = path.join(__dirname, 'public/vendor/shaka-player.hls.js');
	try {
		if (!fs.existsSync(from) || (fs.existsSync(to) && fs.statSync(from).size === fs.statSync(to).size)) return;
		fs.mkdirSync(path.dirname(to), { recursive: true });
		fs.copyFileSync(from, to);
	} catch (error) { console.warn('The video player library was not copied.', error.code); }
}
copyPlayerLibrary();

/** @type {import('next').NextConfig} */
const nextConfig = {
	poweredByHeader: false,
  ...(process.env.EDULABS_STANDALONE === '1' ? { output: 'standalone', experimental: { cpus: 2 } } : {}),
	...(process.env.EDULABS_DIST_DIR ? { distDir: process.env.EDULABS_DIST_DIR } : {}),
	// The email logo: public, no sign-in, cached for a day by browsers and by the mail clients' image proxies. Nothing else lives under /email-assets.
	// Next keeps a header set here and DROPS a route's own value for the same name. So X-Frame-Options is not sent under /t/: the public
	// website pages (app/t/_render.tsx) send their own X-Frame-Options: DENY and Content-Security-Policy (middleware.ts sends none under /t/). Referrer-Policy and Cache-Control are left to middleware and the routes.
	async headers() {
		return [
			{ source: '/:path*', headers: securityHeaders() },
			{ source: '/((?!t/|t$).*)', headers: [{ key: 'X-Frame-Options', value: 'SAMEORIGIN' }] },
			{ source: '/email-assets/:path*', headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }] },
		];
	},
	images: {
		domains: ['utfs.io', 'images.unsplash.com'],
	},
};

module.exports = nextConfig;
module.exports.securityHeaders = securityHeaders;
