/**
 * TEMPORARY (Dec 1, 2026): a function with no imports, to time Netlify's own
 * cold start against the casino's functions. Removed before the test night.
 */
export default async () => new Response('tiny', { headers: { 'cache-control': 'no-store' } })

export const config = { path: ['/api/discord-probe/tiny'] }
