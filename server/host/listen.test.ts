import { expect, test } from 'bun:test'
import { mediaSignalling } from './listen'

const iphone = 'App/2991 LiveKitSwift/2.21.0'
const others = ['Mozilla/5.0 (X11; Linux x86_64) Chrome/151.0 Safari/537.36', 'okhttp/5.3.0', '', null]

test('an iPhone opens one connection for both directions, the others keep two', () => {
  for (const path of ['/rtc/v1', '/rtc/v1/validate']) {
    expect(mediaSignalling(path, iphone)).toBe(true)
    expect(mediaSignalling(path, 'App/2991 CFNetwork/3896.200.61 Darwin/27.2.0')).toBe(true)
    for (const agent of others) expect(mediaSignalling(path, agent)).toBe(false)
  }
})

test('the signalling is open to all, the rest of the media server to nobody', () => {
  for (const agent of [iphone, ...others]) {
    for (const path of ['/rtc', '/rtc/', '/rtc/validate']) expect(mediaSignalling(path, agent)).toBe(true)
    for (const path of ['/', '/twirp/livekit.RoomService/DeleteRoom', '/rtc/v1/', '/rtc/v2', '/rtc/v1/../../twirp', '/metrics']) expect(mediaSignalling(path, agent)).toBe(false)
  }
})
