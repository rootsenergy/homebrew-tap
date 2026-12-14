#!/usr/bin/env node
// Public Mac starter. Production is the default target; `--staging` chooses Staging for one call (Gerald 2026-12-14).
import { spawn, execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const STARTER_VERSION = '0.2.0'
const at = (name, label, app, open) =>
  Object.freeze({ name, label, open, app, identity: `${app}me`, manifest: `${app}cli/manifest`, download: `${app}cli/download` })
// Production opens for the CLI only with its own approval (plan slice 3); until then the starter says so before any sign-in.
export const TARGETS = Object.freeze({
  production: at('production', 'Production', 'https://sole.energy/estimate/api/', false),
  staging: at('staging', 'Staging', 'https://staging.sole.energy/estimate/api/', true),
})
export const ADDRESSES = TARGETS.staging
const FILE = 'roots-estimate.mjs'

const RECORD = 'roots-estimate.checked'
export const LOG_FILE = join(tmpdir(), 'roots-starter-last-run.log')
let place = 'Staging'
const accountHelp = () => `Bitte den Roots-Admin um ein Roots-Konto und die Freischaltung für Estimate auf ${place}.`
const grantHelp = () => `Bitte den Roots-Admin um die Freischaltung für Estimate auf ${place}.`
let trace = () => {}

export class StarterError extends Error {
  constructor(code, message, exit, next) { super(message); this.code = code; this.exit = exit; this.next = next }
}
const failure = (...args) => new StarterError(...args)
const accessError = (reason = accountHelp(), code = 'LOGIN_REQUIRED') =>
  failure(code, reason, 3, { action: 'check-access', reason })
const START = { action: 'run', argv: ['roots', 'start'], reason: 'Mit roots start anmelden.' }

const runProgram = (file, args, { timeout = 20000 } = {}) => new Promise((resolve, reject) => {
  // stderr is dropped: cloudflared can name the token's file there. The trace names the step, never its output.
  const began = Date.now()
  execFile(file, args, { timeout, maxBuffer: 64 * 1024 }, (error, stdout) => {
    const step = `${file} ${args.slice(0, 2).join(' ')}`
    trace(`${step}: ${error ? `failed (${error.code ?? error.signal ?? 'error'}${error.killed ? ', timeout' : ''})` : 'ok'} in ${Date.now() - began} ms`)
    error ? reject(error) : resolve(stdout)
  })
})

function expiry(token) {
  try { return Number(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).exp) || null } catch { return null }
}

async function heldToken(run, now, t) {
  let out
  try { out = await run('cloudflared', ['access', 'token', `-app=${t.app}`]) }
  catch (error) {
    if (error?.code === 'ENOENT') throw failure('CLOUDFLARED_MISSING', 'Installiere cloudflared mit brew install cloudflared.', 3)
    return null
  }
  const token = String(out ?? '').trim().split(/\s+/).find(word => /^[\w-]+\.[\w-]+\.[\w-]+$/.test(word))
  if (!token) { trace('sign-in: no token held'); return null }
  const exp = expiry(token)
  trace(`sign-in: token held, ${exp === null ? 'expiry unknown' : `expires in ${Math.round((exp - now) / 60)} min`}`)
  return exp !== null && exp <= now + 30 ? null : token
}

async function signInNow(run, now, t) {
  process.stderr.write('Melde dich binnen drei Minuten im Browser mit deinem Roots-Konto an.\n')
  const cancelled = () => accessError(`Anmeldung abgebrochen. ${accountHelp()}`)
  try { await run('cloudflared', ['access', 'login', '--quiet', t.app], { timeout: 180000 }) } catch { throw cancelled() }
  const held = await heldToken(run, now, t)
  if (!held) throw cancelled()
  return held
}

async function token({ run, now, signIn, t }) {
  const held = await heldToken(run, now, t)
  if (held) return { held, fresh: false }
  if (!signIn) throw failure('LOGIN_REQUIRED', 'Nicht angemeldet. Starte die Anmeldung mit: roots start', 3, START)
  return { held: await signInNow(run, now, t), fresh: true }
}

async function request(fetchImpl, url, held, t) {
  let response
  const began = Date.now()
  try { response = await fetchImpl(url, { headers: { 'cf-access-token': held }, redirect: 'manual', signal: AbortSignal.timeout(60000) }) }
  catch (error) {
    trace(`GET ${url}: no answer (${error?.cause?.code ?? error?.name ?? 'error'}) after ${Date.now() - began} ms`)
    throw Object.assign(failure('NETWORK', `${t.label} ist nicht erreichbar. Prüfe die Verbindung.`, 6), { unreachable: true })
  }
  const header = name => response.headers?.get?.(name)
  trace(`GET ${url}: ${response.status} in ${Date.now() - began} ms${header('cf-ray') ? `, cf-ray ${header('cf-ray')}` : ''}${header('location') ? `, location ${String(header('location')).split('?')[0]}` : ''}`)
  if (response.status === 200) return response
  if (url !== t.identity && (response.status === 404 || response.status === 503)) throw failure('NOT_PUBLISHED', `Die CLI ist auf ${t.label} noch nicht veröffentlicht.`, 6)
  const code = response.status === 403 ? await response.json().then(body => body?.code, () => null) : null
  if (code === 'APP_GRANT_MISSING') throw accessError(grantHelp(), code)

  const stale = [301, 302, 401].includes(response.status)
  if (stale || response.status === 403) throw Object.assign(accessError(), { stale })
  throw failure('NETWORK', `${t.label} antwortet mit ${response.status}. Versuche es später erneut.`, 6)
}

const read = (file, encoding) => readFile(file, encoding).catch(error => {
  if (error.code === 'ENOENT') return null
  throw failure('FILE', 'CLI-Cache nicht lesbar.', 7)
})
const sha256 = bytes => bytes && createHash('sha256').update(bytes).digest('hex')

async function put(home, name, bytes, version) {
  const temporary = join(home, `.${name}.${randomBytes(8).toString('hex')}.${version ? 'mjs' : 'tmp'}`)
  try {
    await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' })

    if (version) await verifyVersion(temporary, version)
    await rename(temporary, join(home, name))
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

async function verifyVersion(path, version) {
  let answer
  try { answer = JSON.parse(await runProgram(process.execPath, [path, '--version', '--json'])) } catch { /* invalid CLI */ }
  if (answer?.ok !== true || answer.data?.version !== version) {
    throw failure('VERSION_MISMATCH', 'Die CLI-Version weicht vom Manifest ab.', 7)
  }
}

function manifestOf(value) {
  const ok = value && typeof value.version === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value.version) && /^[0-9a-f]{64}$/.test(value.sha256 ?? '')
    && Number.isInteger(value.size) && value.size > 0 && value.size <= 32 * 1024 * 1024 && value.file === FILE
  if (!ok) throw failure('INVALID_RESPONSE', 'Ungültiges Manifest.', 7)
  if (value.version.localeCompare('0.32.0', 'en', { numeric: true }) < 0) {
    throw failure('INCOMPATIBLE', 'CLI 0.32.0 oder neuer erforderlich.', 7)
  }
  return value
}

// Use the last checked file offline only if the manifest host is unreachable.
export async function ensure({ home, own = false, run = runProgram, fetchImpl = fetch, now = Math.floor(Date.now() / 1000), signIn = false, confirm = false, upgrade = false, checkOnly = false, target: t = TARGETS.staging }) {
  place = t.label
  const path = join(home, FILE)
  const cached = await read(path)
  const kept = sha256(cached)
  const receipt = () => read(join(home, RECORD), 'utf8')
  const before = await receipt()
  if (before !== null && !/^[a-f0-9]{64}(\n\d+\.\d+\.\d+)?\n?$/.test(before)) throw failure('FILE', 'Ungültiger Prüfeintrag.', 7)
  const [checked, installed = null] = (before ?? '').trim().split('\n')
  trace(`cache: ${kept ? `file ${kept.slice(0, 12)}…` : 'no file'}, receipt ${checked ? `${checked.slice(0, 12)}… ${installed ?? ''}` : 'none'}`)
  let { held, fresh } = await token({ run, now, signIn, t })
  if (confirm) {
    const person = async () => {
      const identity = await request(fetchImpl, t.identity, held, t).then(r => r.json()).catch(error => { if (error instanceof StarterError) throw error; return null })
      if (typeof identity?.email !== 'string' || !identity.email.trim() || identity.impersonating) throw accessError()
    }
    try { await person() } catch (error) {
      if (!error.stale || fresh || !signIn) throw error
      held = await signInNow(run, now, t)
      await person()
    }
  }
  let manifest
  try {
    const answer = await request(fetchImpl, t.manifest, held, t)
    manifest = manifestOf(await answer.json().catch(() => null))
    trace(`manifest: version ${manifest.version}, ${manifest.size} bytes, ${manifest.sha256.slice(0, 12)}…`)
  } catch (error) {
    if (error.unreachable && !upgrade && !confirm && kept && kept === checked) return { path, loaded: false, offline: true }
    throw error
  }
  try {
    const { version, sha256: hash, size } = manifest
    const current = checked === kept ? installed : null
    if (checkOnly) return { available: version, installed: current, updateRequired: kept !== hash }
    if (!upgrade && (installed ? installed.localeCompare(version, 'en', { numeric: true }) > 0 : checked && checked !== hash)) {
      throw failure('DOWNGRADE', 'Wechsel mit roots upgrade --check prüfen und mit roots upgrade bestätigen.', 7)
    }
    const loaded = kept !== hash
    let bytes = cached
    if (loaded) {
      const answer = await request(fetchImpl, t.download, held, t)
      bytes = Buffer.from(await answer.arrayBuffer().catch(() => { throw failure('NETWORK', 'Download abgebrochen. Versuche es erneut.', 6) }))
    }
    trace(`file: ${bytes.length} bytes, ${sha256(bytes).slice(0, 12)}…${loaded ? ' (downloaded)' : ' (cached)'}`)
    if (bytes.length !== size || sha256(bytes) !== hash) {
      throw failure('CHECKSUM_MISMATCH', 'Dateigröße oder Prüfsumme weicht vom Manifest ab.', 7)
    }
    if (!loaded && current === version) return { path, loaded, version }
    await mkdir(home, { recursive: true, mode: 0o700 })
    if (own) await chmod(home, 0o700)
    // Both files matter. The first read may fall between their two renames.
    const lock = join(home, '.update')
    const busy = () => failure('UPDATE_CONFLICT', 'Paralleles CLI-Update. Versuche es danach erneut.', 7)
    try { await writeFile(lock, String(process.pid), { flag: 'wx' }) }
    catch (e) { if (e.code === 'EEXIST') throw busy(); throw e }
    try {
      if (await receipt() !== before || sha256(await read(path)) !== kept) throw busy()
      if (loaded) await put(home, FILE, bytes, version)
      else await verifyVersion(path, version)
      try { await put(home, RECORD, `${hash}\n${version}\n`) }
      catch (e) { if (loaded && checked === kept) await put(home, FILE, cached); throw e }
    } finally { await rm(lock) }
    return { path, loaded, version }
  } catch (error) {
    if (error instanceof StarterError) throw error
    trace(`save: ${error?.code ?? error?.name ?? 'error'}`)
    throw failure('FILE', `Die CLI konnte nicht in ${home} gespeichert werden.`, 7)
  }
}

const execCli = (path, args, target = 'staging') => new Promise(resolve => {
  const child = spawn(process.execPath, [path, ...args], {
    stdio: 'inherit',
    env: { ...process.env, ROOTS_ESTIMATE_TARGET: target, ROOTS_CLI_INVOCATION: 'roots' },
  })
  child.on('error', () => resolve(7))
  child.on('exit', (code, signal) => resolve(signal ? 143 : code ?? 7))
})

/** The target of one call: `--staging` or `--target <name>` in the words, else ROOTS_ESTIMATE_TARGET, else Production. */
export function chooseTarget(argv, env = process.env) {
  const words = []
  let name = null
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]
    if (word === '--staging' || word === '--production') name = word.slice(2)
    else if (word === '--target') name = argv[++i] ?? ''
    else if (word.startsWith('--target=')) name = word.slice(9)
    else if (word !== '--debug') words.push(word)
  }
  name = String(name ?? env.ROOTS_ESTIMATE_TARGET ?? 'production').trim().toLowerCase()
  if (name === 'live') name = 'production'
  return { target: Object.hasOwn(TARGETS, name) ? TARGETS[name] : null, name, words, debug: argv.includes('--debug') || env.ROOTS_DEBUG === '1' }
}

export async function main(argv, deps = {}) {
  const out = deps.out ?? (text => process.stdout.write(text))
  const err = deps.err ?? (text => process.stderr.write(text))
  const exec = deps.exec ?? execCli
  const { target, name, words, debug } = chooseTarget(argv, deps.env ?? process.env)
  const base = deps.home ?? (process.env.ROOTS_CLI_HOME || null)
  // Staging keeps the folder it always had; Production gets its own, so the two CLI versions never replace each other.
  const root = base ?? join(homedir(), '.roots', 'cli')
  const home = target?.name === 'production' ? join(root, 'production') : root
  const meta = { starter: STARTER_VERSION, command: words[0] ?? 'help', target: target?.name ?? name }
  const lines = []
  trace = line => { const entry = `${new Date().toISOString().slice(11, 23)} ${line}`; lines.push(entry); if (debug) err(`[roots] ${entry}\n`) }
  trace(`roots ${STARTER_VERSION}, node ${process.version}, ${process.platform}-${process.arch}, target ${meta.target}, home ${home}`)
  trace(`words: ${words.map(w => (w.length > 40 ? `${w.slice(0, 40)}…` : w)).join(' ') || '(none)'}`)
  const report = async () => {
    const file = deps.logFile ?? LOG_FILE
    let tool = 'unknown'
    // Only a version line passes; anything else could carry what cloudflared holds.
    try { const line = String(await (deps.run ?? runProgram)('cloudflared', ['--version'], { timeout: 5000 })).trim().split('\n')[0]; tool = /^cloudflared version [\w.:\- ()]{1,80}$/.test(line) ? line : 'unrecognised answer' } catch (e) { tool = e?.code === 'ENOENT' ? 'not installed' : 'no answer' }
    const text = [...lines, `cloudflared: ${tool}`].join('\n') + '\n'
    try { await writeFile(file, text, { mode: 0o600 }) } catch { /* the terminal copy is enough */ }
    err(`\n--- roots: Diagnose (ohne Zugangsdaten) ---\n${debug ? '' : text}Protokoll: ${file}\nMehr Ablauf: denselben Befehl mit --debug wiederholen.\n`)
  }
  if (words[0] === 'starter') {
    out(JSON.stringify({ ok: true, data: { version: STARTER_VERSION, home, host: new URL((target ?? TARGETS.production).app).host, target: meta.target, targets: Object.keys(TARGETS), start: 'roots start', staging: 'roots start --staging', log: deps.logFile ?? LOG_FILE }, meta }) + '\n')
    return 0
  }
  const start = words[0] === 'start'
  const signInOnly = start && words[1] === '--sign-in-only'
  const upgrade = words[0] === 'upgrade'
  const checkOnly = upgrade && words.includes('--check')
  try {
    if ((start && words.length !== (signInOnly ? 2 : 1)) || (upgrade && words.length !== (checkOnly ? 2 : 1))) {
      throw failure('USAGE', 'Verwende roots start [--sign-in-only] [--staging], roots upgrade oder roots upgrade --check.', 2)
    }
    if (!target) throw failure('TARGET_UNKNOWN', `Unbekanntes Ziel „${name.slice(0, 40)}“. Bekannt: production, staging.`, 2)
    if (words.some(word => /^--base-url(=|$)/.test(word)) || process.env.ROOTS_ESTIMATE_URL) {
      throw failure('TARGET_MISMATCH', 'Der Starter arbeitet nur mit production oder staging. Entferne ROOTS_ESTIMATE_URL und --base-url.', 2)
    }
    if (!target.open) {
      throw failure('TARGET_CLOSED', `${target.label} ist für die CLI noch nicht freigegeben. Zum Testen: roots ${[...words, '--staging'].join(' ') || 'start --staging'}`, 2,
        { action: 'run', argv: ['roots', ...(words.length ? words : ['start']), '--staging'], reason: 'Auf Staging testen.' })
    }
    const cli = await ensure({ home, own: !base, run: deps.run, fetchImpl: deps.fetchImpl, now: deps.now, signIn: start, confirm: start || upgrade, upgrade, checkOnly, target })
    trace(`cli: ${cli.path}${cli.offline ? ' (offline, last checked file)' : ''}`)
    if (upgrade) {
      out(JSON.stringify({ ok: true, data: checkOnly ? cli : { installed: cli.version, updated: cli.loaded }, meta }) + '\n')
      return 0
    }
    const status = await exec(cli.path, start ? ['doctor', ...(signInOnly ? [] : ['--first-read']), '--json'] : words.length ? words : ['help'], target.name)
    trace(`cli exit: ${status}`)
    if (status !== 0 && !deps.quiet) await report()
    return status
  } catch (error) {
    if (!(error instanceof StarterError)) { trace(`unexpected: ${error?.name ?? 'error'}: ${String(error?.message ?? '').slice(0, 200)}`); await report(); throw error }
    trace(`stop: ${error.code}`)
    out(JSON.stringify({ ok: false, error: { code: error.code, message: error.message, ...(error.next ? { next: error.next } : {}) }, meta }) + '\n')
    if (!deps.quiet) await report()
    return error.exit
  }
}

const invoked = (() => { try { return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)) } catch { return false } })()
if (invoked) process.exitCode = await main(process.argv.slice(2))
