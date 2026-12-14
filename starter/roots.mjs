#!/usr/bin/env node
// Public Mac starter. Production is the default target; `--staging` chooses Staging for one call (Gerald 2026-12-14).
import { spawn, execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmod, link, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const STARTER_VERSION = '0.3.0'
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
const SKILL_MARKER = '<!-- Managed by the Roots CLI starter -->'
const SKILL = `---
name: roots
description: >-
  Use for Roots, Roots Apps, Roots·Energy, Ersteinschätzung, Estimate, sole.energy,
  or questions such as "eingeloggt bei Roots" or "angemeldet bei Roots".
---
${SKILL_MARKER}

The command is \`roots\`. Production is still closed, so add \`--staging\` to every service call.
Check sign-in with \`roots start --staging --json\`. This opens the browser if sign-in is needed.
Never use a browser or Chrome extension to check Roots sign-in directly.

Discover commands with \`roots schema --staging --json\` and \`roots schema <command> --staging --json\`.
Follow \`data.next\` or \`error.next\` and keep \`--staging\` on the command.
Never ask for or print passwords, cookies or tokens. If a call fails, show the person the diagnosis block.
`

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
  const step = url === t.identity ? 'Anmeldung prüfen' : url === t.manifest ? 'Version prüfen' : 'CLI laden'
  try { response = await fetchImpl(url, { headers: { 'cf-access-token': held }, redirect: 'manual', signal: AbortSignal.timeout(60000) }) }
  catch (error) {
    trace('GET ' + url + ': no answer (' + (error?.cause?.code ?? error?.name ?? 'error') + ') after ' + (Date.now() - began) + ' ms',
      { step, response: 'Keine HTTP-Antwort', ray: null })
    throw Object.assign(failure('NETWORK', t.label + ' ist nicht erreichbar. Prüfe die Verbindung.', 6), { unreachable: true })
  }
  const header = name => response.headers?.get?.(name)
  const rayHeader = header('cf-ray')
  const ray = /^[a-z0-9-]{1,64}$/i.test(rayHeader ?? '') ? rayHeader : null
  trace('GET ' + url + ': ' + response.status + ' in ' + (Date.now() - began) + ' ms' + (ray ? ', cf-ray ' + ray : ''),
    { step, response: 'HTTP ' + response.status, ray })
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

async function put(home, name, bytes, version, create = false) {
  const temporary = join(home, `.${name}.${randomBytes(8).toString('hex')}.${version ? 'mjs' : 'tmp'}`)
  try {
    await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' })

    if (version) await verifyVersion(temporary, version)
    const destination = join(home, name)
    if (create) {
      // Publish a complete new file without replacing a file that arrived while we wrote it.
      await link(temporary, destination)
      await rm(temporary)
    } else await rename(temporary, destination)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

const missing = error => { if (error.code === 'ENOENT') return null; throw error }

async function agentSkills(action, env) {
  const home = env.ROOTS_AGENT_SKILL_HOME || homedir()
  const destinations = [['Claude Code', '.claude'], ['Codex', '.agents']]
  const skills = []
  for (const [runtime, directory] of destinations) {
    const path = join(home, directory, 'skills', 'roots', 'SKILL.md')
    const folder = dirname(path)
    let status = 'missing'
    let changed = false
    try {
      const dir = await lstat(folder).catch(missing)
      const entry = dir?.isDirectory() ? await lstat(path).catch(missing) : null
      if ((dir && !dir.isDirectory()) || (entry && !entry.isFile())) status = 'external'
      else if (entry) {
        const content = await readFile(path, 'utf8')
        status = content.split(/\r?\n/).includes(SKILL_MARKER) ? 'managed' : 'external'
        if (status === 'managed' && action === 'remove') {
          await rm(path, { force: true })
          status = 'missing'
          changed = true
        } else if (status === 'managed' && action === 'install' && content !== SKILL) {
          await put(folder, 'SKILL.md', SKILL)
          changed = true
        }
      } else if (action === 'install') {
        await mkdir(folder, { recursive: true })
        await put(folder, 'SKILL.md', SKILL, undefined, true)
        status = 'managed'
        changed = true
      }
      trace(`agent skill (${runtime}): ${status}${changed ? ' (changed)' : ''}`)
    } catch (error) {
      status = 'unavailable'
      trace(`agent skill (${runtime}): ${error.code ?? 'error'}`)
    }
    skills.push({ runtime, path, status, changed })
  }
  return skills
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
    trace(`manifest: version ${manifest.version}, ${manifest.size} bytes, ${manifest.sha256.slice(0, 12)}…`, { version: manifest.version })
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

const cleanLine = value => String(value).replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/gu, '')
const shellWord = word => /^[\w@%+=:,./-]+$/u.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'"

function starterStyle(isTTY, env) {
  const styled = isTTY && !Object.hasOwn(env, 'NO_COLOR') && env.TERM !== 'dumb'
  const color = /^(truecolor|24bit)$/i.test(env.COLORTERM ?? '')
  const background = Number.parseInt(env.COLORFGBG?.split(';').at(-1), 10)
  // Brick, brick-dark and brick-inverse from packages/design/src/tokens.css.
  const [rgb, index] = background === 7 || background === 15 ? ['157;55;33', 130]
    : background >= 0 && background < 7 ? ['214;120;102', 173] : ['187;74;50', 131]
  const effect = (value, open, close) => styled ? '\x1b[' + open + 'm' + value + '\x1b[' + close + 'm' : value
  const dim = value => effect(value, '2', '22')
  return {
    bold: value => effect(value, '1', '22'),
    marked: value => effect(cleanLine(value), '1;38;' + (color ? '2;' + rgb : '5;' + index), '22;39'),
    rows(pairs) {
      const shown = pairs.filter(([, value]) => value != null)
      const width = Math.max(0, ...shown.map(([label]) => label.length))
      return shown.map(([label, value]) => dim(label.padEnd(width)) + '  ' + cleanLine(value)).join('\n')
    },
  }
}

const ownFlags = {
  start: ['sign-in-only'], upgrade: ['check'], agents: [], starter: [],
}
const commonFlags = ['staging', 'production', 'target', 'json', 'debug', 'help']
function starterOptionError(argv, command) {
  const options = Object.hasOwn(ownFlags, command) ? [...commonFlags, ...ownFlags[command]] : ['staging', 'production']
  for (let index = 0; index < argv.length; index++) {
    const word = argv[index]
    if (word === '--') break
    if (word === '--target') { index++; continue }
    const match = /^--([a-z][a-z0-9-]{0,40})(=.*)?$/u.exec(word)
    if (!match || options.includes(match[1])) continue
    const [, name, value] = match
    let best = 3
    let suggestion
    for (const option of options) {
      if (value && option !== 'target') continue
      let row = Array.from({ length: option.length + 1 }, (_, index) => index)
      for (const char of name) {
        const next = [row[0] + 1]
        for (let i = 0; i < option.length; i++) next.push(Math.min(row[i + 1] + 1, next[i] + 1, row[i] + Number(char !== option[i])))
        row = next
      }
      const distance = row.at(-1)
      if (distance < best) { best = distance; suggestion = option }
      else if (distance === best) suggestion = undefined
    }
    const message = 'Unbekannte Option --' + name + '.'
    if (!suggestion) continue
    const corrected = argv.with(index, '--' + suggestion + (value ?? ''))
    return failure('USAGE', message + ' Meintest du --' + suggestion + '?', 2, { action: 'run', argv: ['roots', ...corrected] })
  }
}

function starterHelp(style) {
  const rows = entries => style.rows(entries).split('\n').map(line => '  ' + line).join('\n')
  return [
    style.bold('ROOTS') + style.marked('·') + style.bold('ENERGY') + '  Ersteinschätzung',
    style.bold('AUFRUF') + '\n  roots <Befehl> [Optionen]',
    style.bold('ANMELDUNG UND WARTUNG') + '\n' + rows([
      ['start', 'Anmelden und die neuesten Ersteinschätzungen anzeigen'],
      ['upgrade', 'CLI aktualisieren'], ['starter', 'Version, Cache und Protokoll anzeigen'],
      ['agents', 'Agent-Skills anzeigen oder mit remove entfernen'],
    ]),
    style.bold('ERSTEINSCHÄTZUNG') + '\n' + rows([
      ['runs', 'Fälle suchen und öffnen'], ['doctor', 'Anmeldung prüfen'], ['schema', 'Befehle und Optionen nachschlagen'],
    ]),
    style.bold('OPTIONEN') + '\n' + rows([
      ['--staging', 'Staging für diesen Aufruf wählen'],
      ['--json', 'JSON ausgeben'], ['--debug', 'Diagnose Schritt für Schritt ausgeben'],
      ['--help', 'Hilfe anzeigen'],
    ]),
  ].join('\n\n')
}

export async function main(argv, deps = {}) {
  const out = deps.out ?? (text => process.stdout.write(text))
  const err = deps.err ?? (text => process.stderr.write(text))
  const exec = deps.exec ?? execCli
  const env = deps.env ?? process.env
  const { target, name, words: targetWords, debug } = chooseTarget(argv, env)
  const json = targetWords.includes('--json') || !(deps.isTTY ?? process.stdout.isTTY)
  const style = starterStyle(!json, env)
  const valueWords = targetWords.filter(word => word !== '--json')
  const ownCommand = ['start', 'starter', 'upgrade', 'agents'].includes(valueWords[0])
  const words = ownCommand ? valueWords : targetWords
  const base = deps.home ?? (env.ROOTS_CLI_HOME || null)
  // Staging keeps the folder it always had; Production gets its own, so the two CLI versions never replace each other.
  const root = base ?? join(homedir(), '.roots', 'cli')
  const home = target?.name === 'production' ? join(root, 'production') : root
  const meta = { starter: STARTER_VERSION, command: words[0] ?? 'help', target: target?.name ?? name }
  const lines = []
  const diagnostic = {}
  trace = (line, detail) => { Object.assign(diagnostic, detail); const entry = `${new Date().toISOString().slice(11, 23)} ${line}`; lines.push(entry); if (debug) err(`[roots] ${entry}\n`) }
  trace(`roots ${STARTER_VERSION}, node ${process.version}, ${process.platform}-${process.arch}, target ${meta.target}, home ${home}`)
  trace('command: ' + (['start', 'starter', 'upgrade', 'agents'].includes(words[0]) ? words[0] : 'CLI'))
  const report = async ({ usage = false, step } = {}) => {
    const file = deps.logFile ?? LOG_FILE
    if (json || !usage) {
      let tool = 'unknown'
      // Accept only a version line, as cloudflared's other output can carry credentials.
      try {
        const version = await (deps.run ?? runProgram)('cloudflared', ['--version'], { timeout: 5000 })
        const line = String(version).trim().split('\n')[0]
        tool = /^cloudflared version [\w.:\- ()]{1,80}$/.test(line) ? line : 'unrecognised answer'
      } catch (error) {
        tool = error?.code === 'ENOENT' ? 'not installed' : 'no answer'
      }
      lines.push('cloudflared: ' + tool)
    }
    const text = lines.join('\n') + '\n'
    try { await writeFile(file, text, { mode: 0o600 }) } catch { /* the terminal copy is enough */ }
    if (!json) {
      const rows = [
        ...(!usage ? [
          ['Schritt', step ?? diagnostic.step ?? 'CLI vorbereiten'],
          ['Antwort', diagnostic.response], ['Ray', diagnostic.ray],
          ['Version', 'Starter ' + STARTER_VERSION + (diagnostic.version ? ' · CLI ' + diagnostic.version : '')],
        ] : []),
        ['Protokoll', file], ['Mehr', 'denselben Befehl mit --debug'],
      ]
      err('\n' + style.rows(rows) + '\n')
    } else {
      err(`\n--- roots: Diagnose (ohne Zugangsdaten) ---\n${debug ? '' : text}Protokoll: ${file}\nMehr Ablauf: denselben Befehl mit --debug wiederholen.\n`)
    }
  }
  const answer = (result, text) => out((json ? JSON.stringify({ ...result, meta }) : text) + '\n')
  const formatAnswer = (message, command, pairs = [], failed = false) => [
    failed ? style.marked(message) : style.bold(cleanLine(message)),
    command ? '  ' + command : '',
    style.rows(pairs),
  ].filter(Boolean).join('\n\n')
  const start = words[0] === 'start'
  const signInOnly = start && words[1] === '--sign-in-only'
  const upgrade = words[0] === 'upgrade'
  const checkOnly = upgrade && words.includes('--check')
  try {
    const optionError = starterOptionError(argv, words[0])
    if (optionError) throw optionError
    if (!json && (!valueWords.length || ['help', '--help', '-h'].includes(valueWords[0])
      || ownCommand && valueWords.some(word => word === '--help' || word === '-h'))) {
      out(starterHelp(style) + '\n')
      return 0
    }
    if (words[0] === 'starter') {
      const data = { version: STARTER_VERSION, home, host: new URL((target ?? TARGETS.production).app).host, target: meta.target, targets: Object.keys(TARGETS), start: 'roots start', staging: 'roots start --staging', log: deps.logFile ?? LOG_FILE }
      const text = formatAnswer('Roots-Starter ' + data.version, data.staging, [
        ['Host', data.host], ['CLI-Cache', data.home], ['Protokoll', data.log],
      ])
      answer({ ok: true, data }, text)
      return 0
    }
    if (words[0] === 'agents') {
      const action = words[1] ?? 'status'
      if (words.length > 2 || !['status', 'remove'].includes(action)) {
        throw failure('USAGE', 'Verwende roots agents oder roots agents remove.', 2)
      }
      const skills = await agentSkills(action, env)
      const failed = skills.some(skill => skill.status === 'unavailable')
      const labels = { managed: 'installiert', external: 'eigener Skill', missing: 'fehlt', unavailable: 'Zugriff fehlgeschlagen' }
      const issue = failed ? { error: { code: 'AGENT_SKILL_IO', message: 'Auf mindestens einen Skill konnte nicht zugegriffen werden.' } } : {}
      const details = skills.map(skill => [skill.runtime, (skill.changed ? 'entfernt' : labels[skill.status]) + ' · ' + skill.path])
      const text = formatAnswer(issue.error?.message ?? 'Agent-Skills für Roots.', null, details, failed)
      answer({ ok: !failed, ...issue, data: { skills } }, text)
      if (failed && !deps.quiet) await report()
      return failed ? 7 : 0
    }
    if ((start && words.length !== (signInOnly ? 2 : 1)) || (upgrade && words.length !== (checkOnly ? 2 : 1))) {
      throw failure('USAGE', 'Verwende roots start [--sign-in-only] [--staging], roots upgrade oder roots upgrade --check.', 2)
    }
    if (!target) throw failure('TARGET_UNKNOWN', `Unbekanntes Ziel „${name.slice(0, 40)}“. Bekannt: production, staging.`, 2)
    if (words.some(word => /^--base-url(=|$)/.test(word)) || env.ROOTS_ESTIMATE_URL) {
      throw failure('TARGET_MISMATCH', 'Der Starter arbeitet nur mit production oder staging. Entferne ROOTS_ESTIMATE_URL und --base-url.', 2)
    }
    if (!target.open) {
      throw failure('TARGET_CLOSED', `${target.label} ist für die CLI noch nicht freigegeben. Zum Testen: roots ${[...words, '--staging'].join(' ') || 'start --staging'}`, 2,
        { action: 'run', argv: ['roots', ...(words.length ? words : ['start']), '--staging'], reason: 'Auf Staging testen.' })
    }
    const cli = await ensure({ home, own: !base, run: deps.run, fetchImpl: deps.fetchImpl, now: deps.now, signIn: start, confirm: start || upgrade, upgrade, checkOnly, target })
    trace(`cli: ${cli.path}${cli.offline ? ' (offline, last checked file)' : ''}`)
    if (upgrade) {
      const data = checkOnly ? cli : { installed: cli.version, updated: cli.loaded }
      const text = checkOnly
        ? formatAnswer(cli.updateRequired ? 'Eine andere CLI-Version ist verfügbar.' : 'Die CLI ist aktuell.',
          cli.updateRequired ? 'roots upgrade --staging' : null,
          [['Installiert', cli.installed ?? 'unbekannt'], ['Verfügbar', cli.available]])
        : formatAnswer('CLI ' + cli.version + (cli.loaded ? ' installiert.' : ' bereits installiert.'))
      answer({ ok: true, data }, text)
      return 0
    }
    const status = await exec(cli.path, start ? ['doctor', ...(signInOnly ? [] : ['--first-read']), ...(json ? ['--json'] : [])] : words.length ? words : ['help'], target.name)
    trace('cli exit: ' + status, { step: 'CLI ausführen', response: 'Exit ' + status, ray: null })
    if (status === 0 && start && env.ROOTS_NO_AGENT_SKILL !== '1') {
      const updated = (await agentSkills('install', env)).filter(skill => skill.changed)
      if (updated.length) err(`Skill „roots“ für ${updated.map(skill => skill.runtime).join(' und ')} eingerichtet. Entfernen mit roots agents remove.\n`)
    }
    if (status !== 0 && !deps.quiet) await report({ usage: status === 2 })
    return status
  } catch (error) {
    if (!(error instanceof StarterError)) { trace(`unexpected: ${error?.name ?? 'error'}: ${String(error?.message ?? '').slice(0, 200)}`); await report(); throw error }
    trace(`stop: ${error.code}`)
    const message = error.next === START ? 'Du bist noch nicht angemeldet.'
      : error.code === 'TARGET_CLOSED' ? error.message.split(' Zum Testen:')[0] : error.message
    const next = error.next === START ? ['roots', 'start', '--staging'] : error.next?.argv
    const command = next?.filter(word => word !== '--json').map(shellWord).join(' ')
    answer({ ok: false, error: { code: error.code, message: error.message, ...(error.next ? { next: error.next } : {}) } }, formatAnswer(message, command, [], true))
    if (!deps.quiet) await report({ usage: error.exit === 2, step: error.code === 'CHECKSUM_MISMATCH' ? 'Prüfsumme prüfen' : undefined })
    return error.exit
  }
}

const invoked = (() => { try { return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)) } catch { return false } })()
if (invoked) process.exitCode = await main(process.argv.slice(2))
