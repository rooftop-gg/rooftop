// The desktop app on another machine, a Windows PC or a Mac, in a call test that runs here: started there over ssh, on
// its own screen, with its own sound card. Its server, its account service and its test door go through the ssh line, as
// if they were there; the sound goes straight to this machine's address.
//   ROOFTOP_DESKTOP_AT     how it is reached: `ssh -p 2222 me@a-pc` (its shell: PowerShell on Windows)
//   ROOFTOP_NATIVE_BIN     the app there, built with `debug_assertions` (a published app has no test door)
//   ROOFTOP_DESKTOP_SOUND  this machine's address as seen from there, when it is not that of its first network card
import { spawn, spawnSync } from 'node:child_process'
import { networkInterfaces } from 'node:os'

const [ssh, ...at] = (process.env.ROOFTOP_DESKTOP_AT ?? '').split(' ').filter(Boolean)
export const far = !!ssh

export const TELL_TIMEOUT_MS = 25_000

/** Where its sound is sent: what `startRooftop` takes as `apart`. */
export const soundFor = () => ({ ip: process.env.ROOFTOP_DESKTOP_SOUND ?? Object.values(networkInterfaces()).flat().find((one) => one.family === 'IPv4' && !one.internal)?.address, tcp: process.env.ROOFTOP_MEDIA_TCP })

/** SSH arguments with bounded connect and keepalive timeouts so teardown never stalls past the outer test timeout. */
export const sshArgs = (target, command) => ['-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=2', ...target, command]

/** Cleanup script for the remote test host. Avoids WMI/CIM (`Get-CimInstance`) on Windows, which can hang under load. */
export function clearScript(bin, windows) {
  const base = bin.split(/[\\/]/).at(-1) ?? ''
  if (!windows) return `pkill -x '${base}'; rm -rf /tmp/rooftop-test-*`
  const procName = base.replace(/\.exe$/i, '')
  return `
  Get-Process -Name "${procName}" -ErrorAction SilentlyContinue | Where-Object { -not $_.Path -or $_.Path -eq "${bin}" } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep 1
  Get-ScheduledTask -TaskName "rooftop-test-*" -ErrorAction SilentlyContinue | ForEach-Object { Stop-ScheduledTask -InputObject $_ -ErrorAction SilentlyContinue; Unregister-ScheduledTask -InputObject $_ -Confirm:$false -ErrorAction SilentlyContinue }
  Remove-Item "$env:TEMP\\rooftop-test-*" -Recurse -Force -ErrorAction SilentlyContinue`
}

/** Said to its shell, and what it answered. Bounded so a stalled SSH call cannot freeze cleanup. */
function tell(script, windows, timeout = TELL_TIMEOUT_MS) {
  const remote = windows ? `powershell -NoProfile -EncodedCommand ${Buffer.from(`$ProgressPreference='SilentlyContinue'\n${script}`, 'utf16le').toString('base64')}` : script
  const said = spawnSync(ssh, sshArgs(at, remote), { encoding: 'utf8', timeout })
  return `${said.stdout ?? ''}${said.stderr ?? ''}`
}

/** Stops every test app there and takes away what it left: this one's, or one whose test was cut short. */
const clear = (bin, windows) => tell(clearScript(bin, windows), windows)

/** Starts the app there. `ports`: those of this machine it must find at home. Gives its door's port, here. */
export async function startFar({ bin, args, env, ports, door, log }) {
  const windows = tell('echo $env:OS').includes('Windows_NT')
  const name = `rooftop-test-${door}`
  clear(bin, windows)
  // One line for the ports, kept as long as the test: it closes with it, and nothing stays open there.
  const line = spawn(ssh, ['-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15', '-L', `127.0.0.1:${door}:127.0.0.1:${door}`, ...ports.flatMap((port) => ['-R', `127.0.0.1:${port}:127.0.0.1:${port}`]), ...at], { stdio: ['ignore', 'ignore', 'pipe'] })
  line.stderr.on('data', (said) => log(`ssh: ${said}`))
  let app
  if (windows) {
    // By a task of the person signed in: what ssh starts by itself has no screen there.
    const vars = Object.entries({ ...env, ROOFTOP_CONFIG_DIR: `%TEMP%\\${name}` }).map(([key, value]) => `set "${key}=${value}"`)
    const cmd = ['@echo off', ...vars, `mkdir "%TEMP%\\${name}"`, `"${bin}" ${args.join(' ')} > "%TEMP%\\${name}.log" 2>&1`].join('\r\n')
    log(tell(`
      [IO.File]::WriteAllText("$env:TEMP\\${name}.cmd", ${JSON.stringify(cmd).replaceAll('\\r\\n', '`r`n').replaceAll('\\"', '`"').replaceAll('\\\\', '\\')})
      $does = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c \`"$env:TEMP\\${name}.cmd\`""
      $who = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
      Register-ScheduledTask -TaskName "${name}" -Action $does -Principal $who -Force | Out-Null
      Start-ScheduledTask -TaskName "${name}"`, true))
    app = spawn(ssh, sshArgs(at, `powershell -NoProfile -Command "while (!(Test-Path $env:TEMP\\${name}.log)) { Start-Sleep 1 }; Get-Content $env:TEMP\\${name}.log -Wait"`), { stdio: ['ignore', 'pipe', 'pipe'] })
  } else {
    const vars = Object.entries(env).map(([key, value]) => `${key}='${value}'`).join(' ')
    app = spawn(ssh, sshArgs(at, `d=$(mktemp -d /tmp/${name}.XXXX); ROOFTOP_CONFIG_DIR="$d" ${vars} '${bin}' ${args.join(' ')}`), { stdio: ['ignore', 'pipe', 'pipe'] })
  }
  for (const out of [app.stdout, app.stderr]) out.on('data', (said) => log(String(said)))
  const stop = async () => {
    // Kill remote log tail (which locks `%TEMP%\rooftop-test-*.log` on Windows) and SSH forwards before cleanup.
    app.kill()
    line.kill()
    clear(bin, windows)
  }
  return { windows, stop, gone: () => line.exitCode !== null }
}
