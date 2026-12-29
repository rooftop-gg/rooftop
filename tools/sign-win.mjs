/**
 * The signature clients/desktop/tools/dist-win.sh asks for, for the program and then its installer: it runs the command in
 * ROOFTOP_SIGN on the file, as `$ROOFTOP_SIGN NAME URL FILE`, which signs it in place. Without ROOFTOP_SIGN the build
 * is unsigned, to try it out, and must not be published (tools/check-signed.mjs tells): Smart App Control blocks an
 * unsigned installer on Windows 11.
 */
import { execFileSync } from 'node:child_process'
import { closeSync, openSync, readSync } from 'node:fs'

let said = false
/** A Windows program or library: the other systems' native modules shipped beside them are left as they are. */
function windowsProgram(file) {
  const head = Buffer.alloc(2)
  const fd = openSync(file, 'r')
  try { readSync(fd, head, 0, 2, 0) } finally { closeSync(fd) }
  return head.toString('latin1') === 'MZ'
}

export default async function sign(configuration) {
  if (!windowsProgram(configuration.path)) return
  const command = process.env.ROOFTOP_SIGN
  if (!command) {
    if (!said) console.log('  • unsigned build: ROOFTOP_SIGN is not set')
    said = true
    return
  }
  for (let attempt = 1; ; attempt += 1) {
    try {
      execFileSync(command, ['Rooftop', 'https://rooftop.gg', configuration.path], { stdio: ['ignore', 'inherit', 'inherit'] })
      return
    } catch (error) {
      // Azure's certificate rotates, and for a while a signature can come back that does not match it: asked again, it
      // does (2026-11-25, Rooftop 195). Not configured (3) is not asked again.
      if (attempt === 4 || error.status === 3) throw error
      console.log(`  • signing again (${attempt}): ${configuration.path.split('/').pop()}`)
      await new Promise((resolve) => setTimeout(resolve, 20_000 * attempt))
    }
  }
}
