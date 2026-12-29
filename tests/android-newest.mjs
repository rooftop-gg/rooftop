// The Android app on the newest Android there is an image of, with 16 KB memory pages: what that system shows over the
// app (« Android app compatibility », a crash) is read and fails, and the tests of clients/android/app/src/androidTest run.
// tests/phones.mjs holds the look and the calls, on the Android its photos were taken on.
//
//   ROOFTOP_APK=<debug apk> ROOFTOP_TEST_APK=<androidTest apk> node tests/android-newest.mjs
//
// The emulator is made for the run, on a port of its own, and thrown away after.
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const root = new URL('..', import.meta.url).pathname
const shots = join(root, 'dist', 'shots', 'phones', 'android-newest')
mkdirSync(shots, { recursive: true })
const { ROOFTOP_APK: apk, ROOFTOP_TEST_APK: testApk } = process.env
if (!apk || !testApk) { console.error('ROOFTOP_APK and ROOFTOP_TEST_APK name the two builds'); process.exit(2) }
const sdk = process.env.ANDROID_HOME ?? join(homedir(), 'Android', 'Sdk')
const app = 'gg.rooftop.Rooftop.essai'
const run = promisify(execFile)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (what, within) => { for (const end = Date.now() + within; Date.now() < end; await wait(1000)) if (await what().catch(() => false)) return true; return false }
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(detail ? `${name}: ${detail}` : name) }

const images = join(sdk, 'system-images')
const [image] = (existsSync(images) ? readdirSync(images) : [])
  .flatMap((version) => readdirSync(join(images, version)).filter((kind) => /ps16k/.test(kind)).map((kind) => ({ version, kind, number: Number.parseFloat(version.slice(8)) })))
  .sort((a, b) => b.number - a.number)
if (!image) { console.error(`no 16 KB image in ${images}: sdkmanager "system-images;android-37.2;google_apis_playstore_ps16k;x86_64"`); process.exit(2) }

const adbFile = join(sdk, 'platform-tools', 'adb')
const taken = (await run(adbFile, ['devices'])).stdout
const port = [5600, 5602, 5604, 5606].find((one) => !taken.includes(`emulator-${one}`))
if (!port) { console.error('every port of this test is held'); process.exit(75) }
const adb = async (...args) => (await run(adbFile, ['-s', `emulator-${port}`, ...args], { maxBuffer: 64e6, encoding: 'buffer', timeout: 180_000 })).stdout
const shell = async (line) => (await adb('shell', line)).toString()

const home = mkdtempSync(join(tmpdir(), 'rooftop-avd-'))
mkdirSync(join(home, 'newest.avd'))
writeFileSync(join(home, 'newest.ini'), `path=${join(home, 'newest.avd')}\ntarget=${image.version}\n`)
writeFileSync(join(home, 'newest.avd', 'config.ini'), ['AvdId=newest', 'abi.type=x86_64', 'hw.cpu.arch=x86_64', 'hw.cpu.ncore=4', 'hw.ramSize=4096', 'disk.dataPartition.size=6G', 'hw.lcd.density=420', 'hw.lcd.width=1080', 'hw.lcd.height=2400', `image.sysdir.1=system-images/${image.version}/${image.kind}/x86_64/`, `tag.id=${image.kind}`].join('\n'))
const emulator = spawn(join(sdk, 'emulator', 'emulator'), ['-avd', 'newest', '-port', String(port), '-no-window', '-no-audio', '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-no-snapshot'], { stdio: 'ignore', env: { ...process.env, ANDROID_AVD_HOME: home } })

/** What the system holds over the app: its words, or nothing when the app itself is in front. */
const over = async () => {
  const [front] = (await shell('dumpsys window')).match(/mCurrentFocus=.*/) ?? ['nothing in front']
  if (front.includes(`${app}/`)) return ''
  await shell('uiautomator dump /sdcard/ui.xml').catch(() => undefined)
  const words = [...(await shell('cat /sdcard/ui.xml').catch(() => '')).matchAll(/ text="([^"]+)"/g)].map(([, text]) => text).join(' ')
  return (words || front).replace(/\s+/g, ' ').slice(0, 240)
}

try {
  if (!await until(async () => (await shell('getprop sys.boot_completed')).trim() === '1', 180_000)) throw new Error('the emulator did not start')
  await until(async () => Number((await shell('cat /proc/loadavg')).split(' ')[0]) < 4, 45_000)
  const page = (await shell('getconf PAGE_SIZE')).trim()
  check(`${image.version}: memory pages of 16 KB`, page === '16384', page === '16384' ? '' : page)
  await adb('install', '-g', apk)
  await shell('logcat -c')
  await shell(`am start -W -n ${app}/gg.rooftop.Rooftop.MainActivity`)
  await until(async () => !await over(), 20_000)
  // A box of the system comes a moment after the app.
  await wait(5000)
  const box = await over()
  writeFileSync(join(shots, 'opened.png'), await adb('exec-out', 'screencap', '-p'))
  check('the app opens, and Android shows nothing over it', !box, box)
  const crash = (await shell('logcat -d -b crash')).split('\n').filter((line) => line.includes(app)).slice(0, 1).join('')
  check('the app does not crash', !crash, crash.slice(0, 200))

  await adb('install', '-g', testApk)
  const said = await shell(`am instrument -w ${app}.test/androidx.test.runner.AndroidJUnitRunner`)
  const passed = said.match(/^OK \((\d+) tests?\)/m)
  check('the tests on the device', !!passed && Number(passed[1]) > 0, passed ? `${passed[1]}` : [...said.matchAll(/^\d+\) (.*)$/gm)].map(([, name]) => name).join(', ') || said.trim().slice(-300))
} catch (error) {
  check('stopped', false, String(error?.message ?? error).slice(0, 400))
} finally {
  const gone = new Promise((resolve) => emulator.once('exit', resolve))
  await adb('emu', 'kill').catch(() => emulator.kill())
  await Promise.race([gone, wait(15_000)])
  emulator.kill('SIGKILL')
  rmSync(home, { recursive: true, force: true })
}
console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
