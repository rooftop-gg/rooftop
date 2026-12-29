/**
 * General-purpose geographic region matching for multi-region LiveKit SFU voice routing.
 * Zero provider or server hardcoding: resolves coordinates from explicit `lat`/`lon` config
 * or standard cloud region slugs, and picks the nearest healthy node for any ISO-3166 country.
 */

export interface GeoCandidate {
  id: string
  lat?: number
  lon?: number
}

/** Standard cloud/datacenter region slug -> [lat, lon] fallback when explicit coordinates are omitted. */
const REGION_COORDS: readonly [RegExp, readonly [number, number]][] = [
  [/^(?:eu-west|eu-central|frankfurt|falkenstein|nuremberg|germany|paris|france|london|uk|amsterdam)/i, [50.1, 8.7]],
  [/^(?:eu-north|helsinki|finland|stockholm|sweden|oslo|norway)/i, [60.2, 24.9]],
  [/^(?:eu-south|milan|italy|madrid|spain|marseille)/i, [43.3, 5.4]],
  [/^(?:ap-tokyo|ap-northeast-?1|tokyo|osaka|japan|jp)/i, [35.7, 139.7]],
  [/^(?:ap-seoul|ap-northeast-?2|seoul|korea|kr)/i, [37.6, 127.0]],
  [/^(?:ap-hongkong|ap-east|hong-?kong|hk|taipei|taiwan|tw)/i, [22.3, 114.2]],
  [/^(?:ap-singapore|ap-southeast-?1|singapore|sg)/i, [1.35, 103.8]],
  [/^(?:ap-sydney|ap-southeast-?2|ap-oceania|sydney|melbourne|australia|au)/i, [-33.9, 151.2]],
  [/^(?:ap-south|mumbai|india|in)/i, [19.1, 72.9]],
  [/^(?:me-central|me-south|dubai|bahrain|doha|riyadh|middle-?east)/i, [25.2, 55.3]],
  [/^(?:af-south|johannesburg|cape-?town|south-?africa)/i, [-26.2, 28.0]],
  [/^(?:us-east|ashburn|virginia|new-?york|ny|miami|atlanta|ca-central|toronto|montreal)/i, [39.0, -77.5]],
  [/^(?:us-central|dallas|chicago|texas|iowa)/i, [32.8, -96.8]],
  [/^(?:us-west|oregon|california|san-?jose|los-?angeles|seattle|silicon-?valley)/i, [37.4, -122.0]],
  [/^(?:sa-east|sao-?paulo|brazil|br)/i, [-23.5, -46.6]],
]

/** Compact ISO-3166 alpha-2 country -> [lat, lon] capital/population centroid table. */
const COUNTRY_COORDS: Record<string, readonly [number, number]> = {
  // East & Southeast Asia
  JP: [35.7, 139.7], KR: [37.6, 127.0], CN: [31.2, 121.5], HK: [22.3, 114.2], MO: [22.2, 113.5],
  TW: [25.0, 121.5], VN: [16.0, 107.0], TH: [13.7, 100.5], SG: [1.35, 103.8], MY: [3.1, 101.7],
  ID: [-6.2, 106.8], PH: [14.6, 121.0], KH: [11.6, 104.9], LA: [18.0, 102.6], MM: [16.8, 96.2],
  MN: [47.9, 106.9], BN: [4.9, 114.9],
  // South Asia & Oceania
  IN: [19.1, 72.9], PK: [24.9, 67.0], BD: [23.8, 90.4], LK: [6.9, 79.9], NP: [27.7, 85.3],
  AU: [-33.9, 151.2], NZ: [-36.8, 174.8],
  // Europe
  FR: [48.9, 2.3], DE: [50.1, 8.7], GB: [51.5, -0.1], ES: [40.4, -3.7], IT: [45.5, 9.2],
  NL: [52.4, 4.9], BE: [50.8, 4.4], CH: [47.4, 8.5], AT: [48.2, 16.4], PT: [38.7, -9.1],
  IE: [53.3, -6.3], LU: [49.6, 6.1], PL: [52.2, 21.0], CZ: [50.1, 14.4], SK: [48.1, 17.1],
  HU: [47.5, 19.0], RO: [44.4, 26.1], BG: [42.7, 23.3], GR: [38.0, 23.7], HR: [45.8, 16.0],
  SI: [46.1, 14.5], RS: [44.8, 20.5], SE: [59.3, 18.1], NO: [59.9, 10.8], DK: [55.7, 12.6],
  FI: [60.2, 24.9], EE: [59.4, 24.7], LV: [56.9, 24.1], LT: [54.7, 25.3], IS: [64.1, -21.9],
  UA: [50.4, 30.5], TR: [41.0, 29.0], RU: [55.8, 37.6], KZ: [43.2, 76.9],
  // Middle East & Africa
  JO: [31.9, 35.9], AE: [25.2, 55.3], SA: [24.7, 46.7], QA: [25.3, 51.5], KW: [29.4, 48.0],
  BH: [26.2, 50.6], OM: [23.6, 58.5], IL: [32.1, 34.8], LB: [33.9, 35.5], IQ: [33.3, 44.4],
  EG: [30.0, 31.2], MA: [33.6, -7.6], DZ: [36.8, 3.1], TN: [36.8, 10.2], ZA: [-26.2, 28.0],
  NG: [6.5, 3.4], KE: [-1.3, 36.8], GH: [5.6, -0.2],
  // Americas
  US: [39.8, -98.6], CA: [45.4, -75.7], MX: [19.4, -99.1], BR: [-23.5, -46.6], AR: [-34.6, -58.4],
  CL: [-33.4, -70.7], CO: [4.7, -74.1], PE: [-12.0, -77.0], UY: [-34.9, -56.2], CR: [9.9, -84.1],
  PA: [9.0, -79.5], DO: [18.5, -69.9], PR: [18.5, -66.1],
}

export function regionCoords(candidate: GeoCandidate): readonly [number, number] | null {
  if (
    typeof candidate.lat === 'number' && Number.isFinite(candidate.lat) && candidate.lat >= -90 && candidate.lat <= 90
    && typeof candidate.lon === 'number' && Number.isFinite(candidate.lon) && candidate.lon >= -180 && candidate.lon <= 180
  ) {
    return [candidate.lat, candidate.lon]
  }
  const clean = candidate.id.trim()
  for (const [re, coords] of REGION_COORDS) {
    if (re.test(clean)) return coords
  }
  return null
}

function haversineKm(a: readonly [number, number], b: readonly [number, number]): number {
  const rad = Math.PI / 180
  const dLat = (b[0] - a[0]) * rad
  const dLon = (b[1] - a[1]) * rad
  const sinLat = Math.sin(dLat / 2)
  const sinLon = Math.sin(dLon / 2)
  const h = sinLat * sinLat + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * sinLon * sinLon
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)))
}

/** Return the geographically closest candidate id for an ISO-3166 alpha-2 country code, or `null` if unknown. */
export function nearestRegionId(country: string | undefined, candidates: readonly GeoCandidate[]): string | null {
  if (!country || candidates.length === 0) return null
  const origin = COUNTRY_COORDS[country.trim().toUpperCase()]
  if (!origin) return null
  let bestId: string | null = null
  let bestDist = Infinity
  for (const c of candidates) {
    const pos = regionCoords(c)
    if (!pos) continue
    const d = haversineKm(origin, pos)
    if (d < bestDist) {
      bestDist = d
      bestId = c.id
    }
  }
  return bestId
}
