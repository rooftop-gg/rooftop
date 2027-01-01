import { afterAll, expect, test } from 'bun:test'
import { parseScreenErrorReport } from '../host/front/telemetry'


const heard: { title: string; message: string; fields?: { label: string; value: string }[] }[] = []
const channel = Bun.serve({
  port: 0,
  async fetch(request) {
    heard.push((await request.json()) as { title: string; message: string; fields?: { label: string; value: string }[] })
    return new Response('{}')
  },
})
process.env.ZENHOOK_ERRORS_URL = `http://127.0.0.1:${channel.port}/`
afterAll(() => {
  delete process.env.ZENHOOK_ERRORS_URL
  void channel.stop(true)
})
const nap = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

test('ios-native /api/report payload parses cleanly and routes real faults to Zenhook #errors while dropping transient iOS offline noise', async () => {
  // Give this module its own hourly alert budget and deduplication state.
  const isolated = './zenhook.ts?ios-test'
  const { appError }: typeof import('./zenhook') = await import(isolated)
  const rawCrash = JSON.stringify({
    where: 'ios_crash',
    version: '2842',
    system: 'ios-native',
    message: 'os=iOS 27.2 dev=iPhone18,2 exc=1 sig=11 EXC_BAD_ACCESS',
  })
  const parsedCrash = parseScreenErrorReport(rawCrash)
  expect(parsedCrash).toEqual({
    where: 'ios_crash',
    version: '2842',
    system: 'ios-native',
    message: 'os=iOS 27.2 dev=iPhone18,2 exc=1 sig=11 EXC_BAD_ACCESS',
  })

  const before = heard.length
  appError({ where: 'ios_api_http', message: 'NSURLErrorDomain(-1009): The Internet connection appears to be offline.', version: '2842', system: 'ios-native' })
  appError({ where: 'place_ws', message: 'closed before welcome host=hub.rooftop.gg | NSURLErrorDomain(-1005): The network connection was lost.', version: '2842', system: 'ios-native' })
  appError({ where: 'ios_push_reg', message: 'apns_register | NSCocoaErrorDomain(3010): remote notifications are not supported in the simulator', version: '2842', system: 'ios-native' })
  await nap()
  expect(heard.length).toBe(before)

  appError(parsedCrash!)
  const deadline = Date.now() + 2000
  while (heard.length === before && Date.now() < deadline) await nap()
  expect(heard.length).toBe(before + 1)
  appError({ where: 'ios_e2ee', message: 'init_home_engine | crypto_ffi_failed', version: '2842', system: 'ios-native' })
  const deadline2 = Date.now() + 2000
  while (heard.length < before + 2 && Date.now() < deadline2) await nap()
  expect(heard.length).toBe(before + 2)
  expect(heard[before]!.title).toBe('Rooftop · App error')
  expect(heard[before]!.fields).toContainEqual({ label: 'System', value: 'ios-native' })
  expect(heard[before]!.fields).toContainEqual({ label: 'Where', value: 'ios_crash' })
  expect(heard[before + 1]!.fields).toContainEqual({ label: 'Where', value: 'ios_e2ee' })
})
