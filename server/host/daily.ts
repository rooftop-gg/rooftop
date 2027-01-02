import { dayNumbers } from '../services/zenhook'
import { cutsOf } from './cut-watch'
import type { Host } from './types'

/** The numbers of the day before, said once each morning (UTC), and a warning when nobody came at all. */
export const openDaily = (host: Host) => {
  const { usage, steps, home } = host
  if (!steps) return null
  const daily = setInterval(() => {
    const day = steps.claimYesterday()
    if (!day) return
    const { day: date, ...placeNums } = day
    const eng = home?.numbers()
    const actDay = home?.activity().days.find((d) => d.day === date)
    const voiceDay = usage?.report().days.find((d) => d.day === date)
    const fleet = home?.desktopFleet()
    const dau = actDay?.active ?? 0
    const wau = eng?.wau ?? 0
    const mau = eng?.mau ?? 0
    const voiceMin = voiceDay?.minutes ?? 0
    const voicers = voiceDay?.voicers ?? 0
    const voiceRooms = voiceDay?.rooms ?? 0
    const rustLabel = fleet && fleet.total > 0 ? `${fleet.pct}% (${fleet.rust}/${fleet.total})` : 'n/a'
    const cuts = cutsOf(date)
    const anomaly = dau === 0 && wau > 0
    const summary = anomaly
      ? `Anomaly: 0 active accounts yesterday (WAU ${wau}, MAU ${mau}) · ${voiceMin} voice min · ${placeNums.created} places.`
      : `DAU ${dau} (WAU ${wau}, MAU ${mau}) · ${voiceMin} voice min (${voicers} people, ${voiceRooms} rooms) · ${placeNums.created} places · Rust ${rustLabel}.`
    dayNumbers(
      date,
      summary,
      {
        dau,
        wau,
        mau,
        'voice min': voiceMin,
        voicers,
        'voice rooms': voiceRooms,
        'places created': placeNums.created,
        'first friend': placeNums.friend,
        'first call': placeNums.call,
        friendships: eng?.friendships ?? 0,
        'rust fleet': rustLabel,
        ...(cuts ? { 'server restarts': cuts.crashes ? `${cuts.restarts} (${cuts.crashes} not asked)` : cuts.restarts, 'connections held': cuts.held, 'connections cut': cuts.cut } : {}),
      },
      anomaly ? 'warning' : 'info',
    )
  }, 15 * 60_000)
  daily.unref()
  return daily
}
