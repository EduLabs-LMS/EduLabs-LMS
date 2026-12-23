const buf = require('buffer');
if (!buf.SlowBuffer) {
	buf.SlowBuffer = buf.Buffer;
}

// Response headers for every app page and route (audit A9-05). They live here, not in Caddy: staging builds from the Dockerfile behind a
// Cloudflare Tunnel and has no Caddy. Next evaluates headers() at BUILD time, so every value below comes from the build's environment.
const httpsOrigin = value => { try { const u = new URL(value || ''); return u.protocol === 'https:' && !u.username && !u.password ? u.origin : null; } catch { return null; } };
/** The Jitsi server, with the same rule as server/services/live-class-provider.ts liveClassConfig (an https host name, no path, port or IP). */
function jitsiOrigin(env) {
	if (env.LIVE_CLASS_PROVIDER !== 'jitsi') return null;
	try {
		const u = new URL(env.LIVE_CLASS_URL || '');
		if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || u.port || !['', '/'].includes(u.pathname)) return null;
		return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]([a-z0-9-]*[a-z0-9])?$/.test(u.hostname) ? u.origin : null;
	} catch { return null; }
}
/**
 * REPORT-ONLY: a browser enforces nothing from it, it only reports (to the console; there is no report endpoint). Each source is what the code
 * loads: Next's own inline bootstrap and inline styles; Firebase Auth (frontend/lib/firebase.ts: apis.google.com for the sign-in helper, the auth
 * domain's iframe, the Identity Toolkit and Secure Token APIs); the Supabase project (signed uploads, Storage images and video); Google account
 * photos (shared/contracts/account.ts providerPhoto); the lesson video embeds (shared/contracts/lessons.ts lessonPlayback and shared/video-embed.ts:
 * YouTube, YouTube no-cookie, Vimeo, Google Drive); an uploaded or linked https MP4/WebM (any https host, lessonPlayback); the PDF and push
 * workers; and the live class's Jitsi server (iframe and external_api.js), when LIVE_CLASS_URL is set for the build.
 */
function contentSecurityPolicy(env) {
	const supabase = httpsOrigin(env.NEXT_PUBLIC_SUPABASE_URL), jitsi = jitsiOrigin(env);
	// Signed downloads from R2 while R2 storage is on (docs/ai/R2-STORAGE.md). R2_ENDPOINT must be set when the app is built.
	const r2 = env.R2_STORAGE_MODE && env.R2_STORAGE_MODE !== 'off' ? httpsOrigin(env.R2_ENDPOINT) : null;
	const authDomain = /^[a-z0-9.-]+$/i.test(env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || '') ? 'https://' + env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN : null;
	const list = (...items) => items.filter(Boolean).join(' ');
	// The video platform (docs/ai/VIDEO-PASSES.md): hls.js and Shaka fetch from it, Safari plays from it. VIDEO_GATEWAY_URL at build time.
	const video = httpsOrigin(env.VIDEO_GATEWAY_URL);
	return [
		"default-src 'self'",
		'script-src ' + list("'self'", "'unsafe-inline'", 'https://apis.google.com', jitsi),
		"style-src 'self' 'unsafe-inline'",
		'img-src ' + list("'self'", 'data:', 'blob:', supabase, r2, 'https://*.googleusercontent.com', 'https://images.unsplash.com'),
		'media-src ' + list("'self'", 'blob:', supabase, 'https:'),
		"font-src 'self' data:",
		'connect-src ' + list("'self'", supabase, r2, video, 'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com', 'https://www.googleapis.com', 'https://apis.google.com', jitsi),
		'frame-src ' + list("'self'", authDomain, 'https://www.youtube-nocookie.com', 'https://www.youtube.com', 'https://player.vimeo.com', 'https://drive.google.com', jitsi),
		"worker-src 'self' blob:",
		"object-src 'none'",
		"base-uri 'self'",
		"form-action 'self'",
		"frame-ancestors 'self'",
	].join('; ');
}
/**
 * Only what the app never uses is turned off. camera, microphone, display-capture, fullscreen and autoplay are NOT named: the live class's Jitsi
 * iframe needs them (its allow attribute grants them), and a wrong value here would silently break every class.
 */
const permissionsPolicy = 'geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=(), midi=(), browsing-topics=()';
function securityHeaders(env = process.env) {
	return [
		{ key: 'Strict-Transport-Security', value: 'max-age=15552000' },
		{ key: 'X-Content-Type-Options', value: 'nosniff' },
		{ key: 'Permissions-Policy', value: permissionsPolicy },
		{ key: 'Content-Security-Policy-Report-Only', value: contentSecurityPolicy(env) },
	];
}

/** @type {import('next').NextConfig} */
const nextConfig = {
	poweredByHeader: false,
  ...(process.env.EDULABS_STANDALONE === '1' ? { output: 'standalone', experimental: { cpus: 2 } } : {}),
	...(process.env.EDULABS_DIST_DIR ? { distDir: process.env.EDULABS_DIST_DIR } : {}),
	// The email logo: public, no sign-in, cached for a day by browsers and by the mail clients' image proxies. Nothing else lives under /email-assets.
	// Next keeps a header set here and DROPS a route's own value for the same name. So X-Frame-Options is not sent under /t/: the public
	// website pages (app/t/_render.tsx) send their own X-Frame-Options: DENY and an enforced Content-Security-Policy (a different header from the
	// report-only one here, so both apply). Referrer-Policy and Cache-Control are left to middleware and the routes.
	async headers() {
		return [
			{ source: '/:path*', headers: securityHeaders() },
			{ source: '/((?!t/|t$).*)', headers: [{ key: 'X-Frame-Options', value: 'SAMEORIGIN' }] },
			{ source: '/email-assets/:path*', headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }] },
		];
	},
	images: {
		domains: ['utfs.io', 'images.unsplash.com', 'img.clerk.com'],
	},
};

module.exports = nextConfig;
module.exports.securityHeaders = securityHeaders;
