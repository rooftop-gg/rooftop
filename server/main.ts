import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { number } from '../shared/notes'
import { version } from '../package.json'
import { openReports, type Report } from './admin/reports'
import { internalCommand } from './counts/internal'
import { openSteps, printed } from './counts/steps'
import { runGate, tellGate } from './gate/gate'
import { start } from './host/start'
import { dataFolder, type Options } from './host/types'
import { newKey } from './place/keys'
import { openStore } from './place/store'
import { serverError } from './services/zenhook'

const HELP = `rooftop ${number(version)}: a place for a group to talk, on a machine the group runs.

  rooftop              start the server; it prints the address to open
  rooftop admin-key    a new link that makes whoever opens it the admin
  rooftop places       on a server that hosts places: how far people got, from its page
                     to a call of two (--json for a program)
  rooftop internal     our own accounts (a monitor, a load test), that count nowhere;
                     add ACCOUNT WHY and remove ACCOUNT, by account ID, no restart
  rooftop reports      what people reported, still open, newest first (all: every one;
                     --json for a program)
  rooftop reports N remove|bar|close|abuse|lift
                     a decision, carried out by the server that runs within seconds:
                     remove takes the message back; bar turns the account away from every
                     place and from friends (someone without an account, from that place);
                     close changes nothing; abuse marks a false/troll report, silently mutes
                     the reporter, and bars them automatically on the 2nd strike; lift undoes
                     that report's bar or abuse strike (unbanning once no other sanction remains)
  rooftop gate         a doorkeeper that holds connections while the server is replaced:
                     PORT is its own, ROOFTOP_GATE_SERVER the server's
                     (http://127.0.0.1:4310). /ws and /api/home go to it, the rest to the server
  rooftop --version

Settings are read from the environment:
  PORT             4300
  HOST             0.0.0.0; 127.0.0.1 keeps it to this machine
  ROOFTOP_DATA       ~/.rooftop, where everything is kept: back up this folder
  ROOFTOP_URL        the address people open: for the links printed at start and in an invitation
  ROOFTOP_PASSWORD   asked at the door when set
  ROOFTOP_TLS_CERT, ROOFTOP_TLS_KEY     serve https itself, without a proxy
  ROOFTOP_MEDIA_UDP  7882, and ROOFTOP_MEDIA_TCP 7881: where calls travel. Both must be
                   reachable from outside (open them, forward them from a home router)
  ROOFTOP_MEDIA_IP   the address to give browsers for calls, when the one found is wrong
  ROOFTOP_MEDIA_URL, ROOFTOP_MEDIA_KEY, ROOFTOP_MEDIA_SECRET     a media server that runs elsewhere
  ROOFTOP_MAIL_URL   how mail leaves (smtp://user:pass@host:587), for accounts by email,
                   with ROOFTOP_MAIL_FROM (« Name <address> »). Without it: first owner code prints to logs
  ROOFTOP_MAIL_LOG   1 to print all login codes to server logs when no SMTP is configured (private LANs)
  ROOFTOP_AUTH_METHODS comma-separated login methods (code,password,passkey); configurable live in Server settings
  ROOFTOP_ACCOUNTS   1 by default (built-in local accounts); 0 disables local accounts (refuses passes unless ROOFTOP_ACCOUNT_KEY or ROOFTOP_TRUST_ROOFTOP_GG=1 is set)
  ROOFTOP_ADMIN_EXTENSION optional path to a custom admin extension module (.mjs) loaded at startup
  ROOFTOP_PLACES     a domain (chat.example.com): people then create their own places at
                   new.chat.example.com, each at its own address under the domain, beside
                   this server's own. ROOFTOP_PLACES_MOST: how many at most (50)
  ROOFTOP_GATE       the address of rooftop gate (http://127.0.0.1:4311) when it runs in front
  ROOFTOP_PLACES_KEY what a program shows to read how far people got (/api/numbers)
  ZENHOOK_URL      a Zenhook channel (zenhook.dev): a line there when a place is created,
                   when a friend comes into it, at its first call of two, when someone
                   reports, and the numbers of each day something happened
  ZENHOOK_ERRORS_URL  another channel, for what broke: here, in calls, on someone's screen
  ROOFTOP_APNS_KEY_ID, ROOFTOP_APNS_TEAM_ID, ROOFTOP_APNS_KEY_FILE, ROOFTOP_FCM_FILE
                   how phones are reached when their app is not running; each is optional
`

/** A report as whoever runs the server reads it in a terminal. */
function shown(one: Report): string {
  const when = new Date(one.at).toISOString().slice(0, 16).replace('T', ' ')
  const where = one.place === 'home' ? 'between friends' : one.place || 'this server'
  return [
    `#${one.id}  ${when}  ${one.why}  ${one.state}${one.asked ? ` (${one.asked} asked)` : ''}`,
    `  about ${one.aboutName}${one.about ? '' : ' (no account)'}, ${one.message !== null || one.note !== null ? 'a message' : 'the person'}, ${where}, reported by ${one.byName}`,
    ...(one.text ? [`  « ${one.text.replace(/\s+/g, ' ').slice(0, 400)} »`] : []),
    ...one.files.map((file) => `  ${file}`),
  ].join('\n')
}

/** What the command does with what it was given: start, unless asked for something else. */
export function run(options: Options = {}, asked: string | undefined = process.argv[2]): void {
  if (asked === '--version' || asked === '-v') console.log(number(version))
  else if (asked === '--help' || asked === '-h' || asked === 'help') console.log(HELP)
  else if (asked === 'owner-key' || asked === 'admin-key') {
    // The owner's device is gone: a new one-use key, printed like the first.
    const store = openStore(dataFolder())
    const ownerKey = newKey()
    store.setSetting('admin_key', ownerKey)
    store.close()
    console.log(`Open the server's address followed by #owner=${ownerKey}`)
  } else if (asked === 'places') {
    // Read beside a server that runs: nothing is written.
    const folder = join(dataFolder(), 'places')
    if (!existsSync(join(folder, 'steps.db'))) console.log('This server counts nothing yet: it hosts no places (ROOFTOP_PLACES), or was never started since it does.')
    else {
      const steps = openSteps(folder, true)
      const report = steps.report()
      steps.close()
      console.log(process.argv.includes('--json') ? JSON.stringify(report, null, 2) : printed(report, process.env.ROOFTOP_PLACES ? `new.${process.env.ROOFTOP_PLACES}` : ''))
    }
  } else if (asked === 'gate') runGate()
  else if (asked === 'internal') {
    const { said, code } = internalCommand(join(dataFolder(), 'places'), process.argv.slice(3))
    if (code) console.error(said); else console.log(said)
    process.exitCode = code
  } else if (asked === 'reports') {
    const reports = openReports(dataFolder())
    const [, , , which, decision] = process.argv
    try {
      if (which && /^\d+$/.test(which)) {
        const found = reports.get(Number(which))
        if (!found) { console.error(`rooftop: no report ${which}.`); process.exitCode = 1 }
        else if (decision === 'remove' || decision === 'bar' || decision === 'close' || decision === 'abuse' || decision === 'lift') {
          reports.ask(found.id, decision)
          console.log(`Report ${found.id}: ${decision}, carried out by the server within seconds.`)
        } else console.log(shown(found))
      } else {
        const list = reports.list(which === 'all')
        console.log(process.argv.includes('--json') ? JSON.stringify(list, null, 2) : list.length ? list.map(shown).join('\n\n') : 'Nothing reported is open.')
      }
    } finally { reports.close() }
  } else if (asked) {
    console.error(`rooftop: « ${asked} » is not something it does.\n\n${HELP}`)
    process.exit(2)
  } else {
    const server = start(options)
    // Asked to stop, broadcast a planned reboot countdown to connected clients (SIGTERM defaults to 10 s)
    // before shutting down cleanly so everyone sees & hears why Rooftop is restarting.
    let stopping = false
    const gracefulStop = (signal: 'SIGINT' | 'SIGTERM'): void => {
      if (stopping) {
        void server.stop().finally(() => process.exit(0))
        return
      }
      stopping = true
      server.media.prepareStop?.()
      const defaultCountdown = server.media.external ? 0 : (signal === 'SIGTERM' ? 10 : 0)
      const rawSec = Number(process.env.ROOFTOP_REBOOT_COUNTDOWN_SEC ?? defaultCountdown)
      const countdownSec = Number.isFinite(rawSec) ? Math.max(0, Math.min(60, Math.round(rawSec))) : 0
      const finish = (): void => { void tellGate().then(() => server.stop()).finally(() => process.exit(0)) }
      if (countdownSec > 0) {
        const res = server.announceReboot(countdownSec, 'update')
        if (res.notified > 0) {
          console.log(`[rooftop] server reboot countdown: ${res.seconds}s to ${res.notified} client(s)`)
          setTimeout(finish, res.seconds * 1000)
          return
        }
      }
      finish()
    }
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => gracefulStop(signal))
    // A promise that fell is told and the calls go on; after an exception nothing can be trusted, and systemd starts it again.
    process.on('unhandledRejection', (error) => { console.error('[rooftop]', error); void serverError('promise', error) })
    process.on('uncaughtException', (error) => { console.error('[rooftop]', error); void serverError('exception', error).finally(() => process.exit(1)) })
  }
}

if (import.meta.main) run()
