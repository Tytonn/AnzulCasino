/**
 * Ships the Discord function as one file on Netlify, so the bot's first call
 * after a quiet spell starts in about a second instead of four. It runs as
 * npm's postbuild, right after `npm run build`.
 *
 * Netlify packages every function with nft, which copies each module the
 * function imports into its zip: about 500 files for this one, which Node
 * then reads one by one when a new instance starts. esbuild makes them one
 * file, and the `nodeBundler: 'none'` added to its config tells Netlify to
 * ship that file as it is.
 *
 * It does this only on Netlify's own build, whose checkout is thrown away
 * afterwards: it writes netlify/functions/discord-api.mjs and deletes the
 * discord-api.ts it came from, so Netlify finds one function by that name.
 * Anywhere else it does nothing, and local builds, CI and `npm run dev` keep
 * the .ts. If bundling fails, Netlify packages the .ts as before.
 *
 *   node scripts/discord/bundle-function.ts               on Netlify, from npm's postbuild
 *   node scripts/discord/bundle-function.ts --out <dir>   anywhere, to look at the bundle
 */
import { existsSync } from 'node:fs'
import { readFile, rename, rm } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { build, type Plugin } from 'esbuild'

const ROOT = join(import.meta.dirname, '..', '..')
export const FUNCTION_SOURCE = join(ROOT, 'netlify', 'functions', 'discord-api.ts')
const FUNCTION_BUNDLE = join(ROOT, 'netlify', 'functions', 'discord-api.mjs')

/** The start of the function's config, where the bundle adds its own setting. */
const CONFIG_START = /export const config: Config = \{/g

/**
 * The bundle's config gains `nodeBundler: 'none'`. It has to be written in
 * the file itself, because Netlify reads a function's config from its source
 * without running it.
 */
const shipAsIs: Plugin = {
  name: 'ship-as-is',
  setup(build) {
    build.onLoad({ filter: /[\\/]netlify[\\/]functions[\\/]discord-api\.ts$/ }, async (args) => {
      const source = await readFile(args.path, 'utf8')
      const found = source.match(CONFIG_START)?.length ?? 0
      if (found !== 1) {
        throw new Error(
          `Expected one "export const config: Config = {" in ${args.path}, found ${found}.`,
        )
      }
      return {
        contents: source.replace(CONFIG_START, "$&\n  nodeBundler: 'none',"),
        loader: 'ts',
      }
    })
  },
}

const BUILTINS = new Set(builtinModules)

/**
 * Native add-ons that ws and pg try to load and do without: each require
 * sits in a try/catch (pg-native only when pg.native is asked for, which the
 * site never does). The bundle leaves them out, as nft did.
 */
export const OPTIONAL_ADDONS = new Set(['bufferutil', 'utf-8-validate', 'pg-native'])

/** True for what the bundle may still import: Node's own modules and the optional add-ons. */
export function mayStayExternal(path: string): boolean {
  return (
    path.startsWith('node:') ||
    BUILTINS.has(path) ||
    BUILTINS.has(path.split('/')[0] ?? '') ||
    OPTIONAL_ADDONS.has(path)
  )
}

export interface Bundle {
  outfile: string
  bytes: number
  /** How many source files went into it. */
  modules: number
  /** Everything the bundle still imports at run time. */
  externals: string[]
}

/**
 * Bundles the Discord function, with every dependency, into one ES module.
 * `entry` is for tests, to build a file that re-exports the function.
 */
export async function bundleFunction(outfile: string, entry = FUNCTION_SOURCE): Promise<Bundle> {
  const result = await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    // CommonJS dependencies call require(), which an ES module has to make.
    banner: {
      js: "import { createRequire as __bundleRequire } from 'node:module'; const require = __bundleRequire(import.meta.url);",
    },
    plugins: [shipAsIs],
    metafile: true,
    logLevel: 'warning',
  })
  const output = Object.values(result.metafile.outputs)[0]
  if (!output) throw new Error('esbuild wrote no bundle.')
  const externals = [
    ...new Set(output.imports.filter((entry) => entry.external).map((entry) => entry.path)),
  ].sort()
  const foreign = externals.filter((path) => !mayStayExternal(path))
  if (foreign.length) {
    throw new Error(`The bundle still needs packages it should hold: ${foreign.join(', ')}.`)
  }
  return {
    outfile,
    bytes: output.bytes,
    modules: Object.keys(result.metafile.inputs).length,
    externals,
  }
}

/** Netlify's own build: not a local `netlify build`, CI or a dev machine. */
export function onNetlifyBuild(env: NodeJS.ProcessEnv): boolean {
  return env.NETLIFY === 'true' && !env.NETLIFY_LOCAL
}

function describe(bundle: Bundle): string {
  const megabytes = (bundle.bytes / 1_000_000).toFixed(1)
  return `${bundle.modules} files in one, ${megabytes} MB`
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { out: { type: 'string' } } })
  if (values.out) {
    const bundle = await bundleFunction(resolve(values.out, 'discord-api.mjs'))
    console.info(`Bundled the Discord function into ${bundle.outfile}: ${describe(bundle)}.`)
    return
  }
  if (!onNetlifyBuild(process.env)) {
    console.info('Not on Netlify: the Discord function stays as it is.')
    return
  }

  if (!existsSync(FUNCTION_SOURCE)) {
    // Only a bundle left from an earlier build: it would ship stale code.
    if (existsSync(FUNCTION_BUNDLE)) {
      throw new Error(
        `${FUNCTION_SOURCE} is missing beside an old bundle. Clear Netlify's build cache and deploy again.`,
      )
    }
    console.info('There is no Discord function to bundle.')
    return
  }
  // Write under another name first, and swap only once the bundle is whole,
  // so a failure leaves just the .ts for Netlify to package as before.
  const pending = `${FUNCTION_BUNDLE}.pending`
  try {
    const bundle = await bundleFunction(pending)
    await rename(pending, FUNCTION_BUNDLE)
    await rm(FUNCTION_SOURCE)
    console.info(`Shipping the Discord function as one file: ${describe(bundle)}.`)
  } catch (error) {
    await rm(pending, { force: true })
    await rm(FUNCTION_BUNDLE, { force: true })
    console.warn('Could not bundle the Discord function; Netlify will package it as before.')
    console.warn(error)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
