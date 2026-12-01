/**
 * What bundle.test.ts bundles: the Discord function exactly as Netlify gets
 * it, plus the bundle's own closeDb, so the test can close the copy's
 * database pool before its database is dropped.
 */
export { config, default } from '../../../netlify/functions/discord-api.ts'
export { closeDb } from '../../../server/lib/db.ts'
