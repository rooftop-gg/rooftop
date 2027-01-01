import { openIndividualActivity, unionMs } from './individual-activity'
import type { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { SUPPORT_BOT_ID } from '../../shared/home'

const DAY = 86_400_000, MIN = 60_000, KEEP = 400 * DAY
const QUARANTINE = ['2026-12-12', '2026-12-15'].map(day => Date.parse(day + 'T00:00:00Z'))
export const METRIC_PLATFORMS = ['all', 'desktop', 'web', 'android', 'ios', 'unknown'] as const
export const METRIC_PERIODS = ['live', '24h', '7d', '30d', '90d', '1y', 'total'] as const
export type MetricPlatform = typeof METRIC_PLATFORMS[number]
export type MetricPeriod = typeof METRIC_PERIODS[number]
export type Platform = Exclude<MetricPlatform, 'all'>
export const platformOf = (raw?: string | null): Platform => {
  const p = (raw ?? '').toLowerCase()
  return p === 'desktop' || p === 'desktop-rust' || p === 'desktop-electron' ? 'desktop' : p === 'web' || p === 'android' || p === 'ios' ? p : 'unknown'
}
export const platformFromUA = (ua: string): Platform => /^RooftopAndroid\//i.test(ua) ? 'android' : /^RooftopIOS\//i.test(ua) ? 'ios' : /Electron\//i.test(ua) ? 'desktop' : 'unknown'
export const metricQuery = (p: string | null, t: string | null): { platform: MetricPlatform; period: MetricPeriod } | null => {
  const platform = p ?? 'all', period = t ?? '7d'
  return METRIC_PLATFORMS.includes(platform as MetricPlatform) && METRIC_PERIODS.includes(period as MetricPeriod) ? { platform: platform as MetricPlatform, period: period as MetricPeriod } : null
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24)
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10)
const midnight = (at: number) => Math.floor(at / DAY) * DAY
const excluded = (at: number) => QUARANTINE.includes(midnight(at))
const cleanParts = (from: number, to: number): [number, number][] => {
  const pieces: [number, number][] = []
  for (const q of QUARANTINE) {
    if (q + DAY <= from || q >= to) continue
    if (from < q) pieces.push([from, q])
    from = Math.max(from, q + DAY)
  }
  if (from < to) pieces.push([from, to])
  return pieces
}
interface Seat { person: string; room: string; platform: string; started: number; ended: number; screen: number }
interface EventRow { person: string; platform: string; kind: string; detail: string; first: number; last: number }
export interface HistoricalActivity { account: string; day: string }
const humanId = (id: string) => !!id && !/^(?:bot:|hook:|pseudo:|system:)/i.test(id) && id !== SUPPORT_BOT_ID
const periodMs: Record<Exclude<MetricPeriod, 'live' | 'total'>, number> = { '24h': DAY, '7d': 7 * DAY, '30d': 30 * DAY, '90d': 90 * DAY, '1y': 365 * DAY }

/** Compute from participant intervals, not a room-level stream flag. Only selected human participants count. */
function vocal(rows: Seat[], from: number, to: number, clean = true) {
  const people = new Set<string>(), rooms = new Map<string, { started: number; ended: number; person: string; screen: number }[]>()
  let ms = 0
  for (const row of rows) {
    const a = Math.max(from, row.started), b = Math.min(to, row.ended)
    if (b <= a) continue
    for (const [started, ended] of clean ? cleanParts(a, b) : [[a, b] as [number, number]]) {
      ms += ended - started; people.add(row.person)
      const list = rooms.get(row.room) ?? []; list.push({ ...row, started, ended }); rooms.set(row.room, list)
    }
  }
  const pairs = new Map<string, number>(), parent = new Map<string, string>()
  const root = (a: string): string => { while (parent.get(a) !== a) a = parent.get(a)!; return a }
  let activeRooms = 0, calls = 0, streamCalls = 0, streamMs = 0
  for (const rows of rooms.values()) {
    const changes = rows.flatMap(r => [{ at: r.started, person: r.person, screen: r.screen, delta: 1 }, { at: r.ended, person: r.person, screen: r.screen, delta: -1 }]).sort((a,b) => a.at - b.at)
    const active = new Map<string, { n: number; screen: number }>()
    let last = changes[0]?.at ?? from, prior = '', streamed = false, together = 0
    for (let i = 0; i < changes.length;) {
      const at = changes[i]!.at, duration = at - last, ids = [...active.keys()].sort(), key = ids.length >= 2 ? ids.join('\n') : ''
      if (duration > 0) {
        if (key !== prior) { if (prior && streamed) streamCalls++; if (key) calls++; prior = key; streamed = false }
        if (key) {
          together += duration
          if ([...active.values()].some(s => s.screen > 0)) { streamed = true; streamMs += duration }
          for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
            const pair = ids[a] + '\n' + ids[b]; pairs.set(pair, (pairs.get(pair) ?? 0) + duration)
          }
        }
      }
      while (i < changes.length && changes[i]!.at === at) {
        const c = changes[i++]!, v = active.get(c.person) ?? { n: 0, screen: 0 }
        v.n += c.delta; v.screen += c.delta * c.screen
        if (v.n <= 0) active.delete(c.person); else active.set(c.person, v)
      }
      last = at
    }
    if (prior && streamed) streamCalls++
    if (together >= 10 * MIN) activeRooms++
  }
  for (const [key, duration] of pairs) if (duration >= 10 * MIN) {
    const [a,b] = key.split('\n') as [string,string]
    if (!parent.has(a)) parent.set(a,a); if (!parent.has(b)) parent.set(b,b)
    parent.set(root(a),root(b))
  }
  return { minutes: Math.round(ms / MIN), voicers: people.size, rooms: activeRooms, groups: new Set([...parent.keys()].map(root)).size, groupPeople: parent.size, calls, streamCalls, streamMinutes: Math.round(streamMs / MIN), streamMs }
}

/** Separate analytics only: old usage rows still power badges; never rewrite them. */
export function openUsageMetrics(db: Database, boot: number, options: { disabled?: boolean; excludedAccounts?: string[]; internal?: (account: string) => boolean } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS metric_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS metric_excluded (person TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS metric_events (person TEXT NOT NULL, platform TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, minute INTEGER NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY(person, platform, kind, detail, minute));
    CREATE INDEX IF NOT EXISTS metric_events_time ON metric_events(last);
    CREATE TABLE IF NOT EXISTS metric_seats (id INTEGER PRIMARY KEY, person TEXT NOT NULL, room TEXT NOT NULL, platform TEXT NOT NULL, screen INTEGER NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL, live INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX IF NOT EXISTS metric_seats_end ON metric_seats(ended);`)
  if (!(db.query('PRAGMA table_info(metric_seats)').all() as {name:string}[]).some(c=>c.name==='camera')) db.exec('ALTER TABLE metric_seats ADD COLUMN camera INTEGER')
  const disabled = options.disabled ?? process.env.ROOFTOP_METRICS_MODE === 'off'
  const ids = options.excludedAccounts ?? (process.env.ROOFTOP_METRICS_EXCLUDE_ACCOUNTS ?? '').split(',').map(s => s.trim()).filter(Boolean)
  for (const id of ids) db.query('INSERT OR IGNORE INTO metric_excluded VALUES (?)').run(id)
  const blocked = new Set((db.query('SELECT person FROM metric_excluded').all() as { person:string }[]).map(r => r.person))
  const eligible = (id: string) => humanId(id) && !blocked.has(id) && !options.internal?.(id)
  const individual = openIndividualActivity(db, boot, {disabled,eligible,excluded,cleanParts,platformOf})
  const previous = db.query("SELECT value FROM metric_meta WHERE key='enabled'").get() as {value:number} | null
  if (previous?.value === 0 && !disabled) db.query("DELETE FROM metric_meta WHERE key='since'").run()
  db.query("INSERT OR IGNORE INTO metric_meta VALUES ('first_boot', ?)").run(boot)
  const firstBoot = (db.query("SELECT value FROM metric_meta WHERE key='first_boot'").get() as {value:number}).value
  db.query("INSERT OR IGNORE INTO metric_meta VALUES ('since', ?)").run(boot)
  db.query("INSERT OR REPLACE INTO metric_meta VALUES ('enabled', ?)").run(disabled ? 0 : 1)
  const since = (db.query("SELECT value FROM metric_meta WHERE key='since'").get() as {value:number}).value
  db.exec('UPDATE metric_seats SET live=0 WHERE live=1')
  const seats = new Map<string, { id: number; person: string; room: string; platform: Platform; screen: boolean; camera: boolean | null; at: number; confirmed: boolean; sid: string | null }>()
  const record = (person: string, platform: string, kind: string, detail: string, at: number) => {
    if (disabled || !eligible(person) || excluded(at)) return
    db.query(`INSERT INTO metric_events VALUES (?,?,?,?,?,?,?) ON CONFLICT(person,platform,kind,detail,minute) DO UPDATE SET first=min(first,excluded.first), last=max(last,excluded.last)`).run(person, platformOf(platform), kind, detail, Math.floor(at/MIN), at, at)
  }
  const leave = (person: string, room: string, at: number) => {
    const key = person+'\n'+room, seat = seats.get(key)
    if (!seat) return
    seats.delete(key)
    if (at <= seat.at) db.query('DELETE FROM metric_seats WHERE id=?').run(seat.id)
    else db.query('UPDATE metric_seats SET ended=?,live=0 WHERE id=?').run(at,seat.id)
  }
  const seat = (person: string, room: string, platform: string, screen: boolean, at: number, countActivity = true, camera: boolean | null = null, callType?: 'duo'|'multi', sid: string | null = null) => {
    if (disabled || !eligible(person)) return
    const rawP = platformOf(platform), key = person+'\n'+room, prev = seats.get(key)
    if (!countActivity && prev) return
    // Never downgrade a known voice seat back to 'unknown' (e.g. transient WS drop during permission recheck).
    const p: Platform = rawP === 'unknown' && prev && prev.platform !== 'unknown' ? prev.platform : rawP
    if (prev && sid && !prev.sid) prev.sid = sid
    if (prev?.platform === p && prev.screen === screen && prev.camera === camera) {
      if (countActivity && !prev.confirmed) {
        if (callType) db.query('UPDATE metric_seats SET context=? WHERE id=?').run(callType, prev.id)
        prev.confirmed = true
        record(person, p, 'active', '', at)
      }
      return
    }
    // Upgrade a restart/LiveKit placeholder 'unknown' seat in place once the real client state arrives
    // (including when camera/screen/sid populate before platform resolves) instead of leaving a phantom 3-4s row.
    if (prev && prev.platform === 'unknown' && (!prev.confirmed || (p !== 'unknown' && prev.screen === screen && prev.camera === camera))) {
      const nextContext = callType ?? (room.startsWith('place:') ? 'room' : null)
      db.query('UPDATE metric_seats SET platform=?, screen=?, camera=?, context=COALESCE(?, context), ended=max(ended,?) WHERE id=?')
        .run(p, Number(screen), camera === null ? null : Number(camera), nextContext, at, prev.id)
      prev.platform = p
      prev.screen = screen
      prev.camera = camera
      prev.confirmed = prev.confirmed || countActivity
      if (sid) prev.sid = sid
      if (countActivity && p !== 'unknown') record(person, p, 'active', '', at)
      return
    }
    if (prev) leave(person,room,at)
    const roomKey = hash(room)
    const context=callType??(room.startsWith('place:')?'room':null)
    const id = Number(db.query('INSERT INTO metric_seats(person,room,platform,screen,started,ended,camera,context) VALUES(?,?,?,?,?,?,?,?)').run(person,roomKey,p,Number(screen),at,at,camera===null?null:Number(camera),context).lastInsertRowid)
    seats.set(key,{id,person,room,platform:p,screen,camera,at,confirmed:countActivity,sid})
    if (countActivity && (!prev || prev.platform !== p || prev.at === at)) record(person,p,'active','',at)
  }
  const resolveUnknownSession = (person: string, sid: string | null | undefined, platform: string, at: number): boolean => {
    if (disabled || !sid || !eligible(person)) return false
    const p = platformOf(platform)
    if (p === 'unknown') return false
    let upgraded = false
    for (const liveSeat of seats.values()) {
      if (liveSeat.person === person && liveSeat.platform === 'unknown' && liveSeat.sid === sid) {
        db.query('UPDATE metric_seats SET platform=?, ended=max(ended,?) WHERE id=?').run(p, at, liveSeat.id)
        liveSeat.platform = p
        liveSeat.confirmed = true
        upgraded = true
      }
    }
    if (upgraded) record(person, p, 'active', '', at)
    return upgraded
  }
  let purged=0
  const tick = (at: number) => {
    if (disabled) return
    individual.tick(at)
    db.query('UPDATE metric_seats SET ended=? WHERE live=1').run(at)
    if (at-purged >= DAY) { purged=at; db.query('DELETE FROM metric_seats WHERE live=0 AND ended<?').run(at-KEEP); db.query('DELETE FROM metric_events WHERE last<?').run(at-KEEP) }
  }
  const report = (platform: MetricPlatform, period: MetricPeriod, now: number, historical: HistoricalActivity[] = []) => {
    const matches = (p: string) => platform === 'all' || platformOf(p) === platform
    const coverage = Math.max(since, now-KEEP)
    const live = [...seats.values()].filter(s => matches(s.platform) && eligible(s.person))
    const liveMetrics = { people: new Set(live.map(s=>s.person)).size, rooms: new Set(live.map(s=>s.room)).size }
    if (period==='live') return {platform,period,from:now,start:now,to:now,coverage,disabled,live:liveMetrics,values:null,versions:[],ratingVersions:[],words:[],history:[],quarantine:QUARANTINE.map(dayOf),partial:{active:false,voice:false,stream:false,hub:false,versions:false,ratings:false},unknownVoice:new Set([...seats.values()].filter(s=>s.platform==='unknown').map(s=>s.person)).size,unknownActive:0}
    const historicalSince = historical.length ? historical.reduce((min,r)=>Math.min(min,Date.parse(r.day+'T00:00:00Z')),now) : now
    const earlyVoice = (db.query('SELECT min(started) AS at FROM voice_spans').get() as {at:number|null}).at ?? now
    const earlyApp = (db.query('SELECT min(day) AS day FROM app_days').get() as {day:string|null}).day
    const historicStart = Math.max(now-KEEP, Math.min(historicalSince, earlyVoice, earlyApp ? Date.parse(earlyApp+'T00:00:00Z') : now, coverage))
    const from = period === 'total' ? historicStart : now-periodMs[period]
    const start = Math.max(from,now-KEEP)
    const newSpans = db.query('SELECT person,room,platform,screen,started,CASE WHEN live=1 THEN max(ended,?1) ELSE ended END AS ended FROM metric_seats WHERE (live=1 OR ended>?2) AND started<?1').all(now,Math.max(start,coverage)) as Seat[]
    const legacy = platform !== 'all' || start>=firstBoot ? [] : (db.query('SELECT person,room,started,ended FROM voice_spans WHERE ended>?1 AND started<?2').all(start,firstBoot) as Omit<Seat,'platform'|'screen'>[]).map(r=>({...r,ended:Math.min(r.ended,firstBoot),platform:'unknown',screen:0}))
    const rows = [...legacy,...newSpans.map(r=>({...r,started:Math.max(r.started,coverage)}))].filter(r=>eligible(r.person)&&matches(r.platform))
    const events = (db.query('SELECT person,platform,kind,detail,first,last FROM metric_events WHERE last>=?1 AND first<=?2').all(Math.max(start,coverage),now) as EventRow[]).filter(r=>eligible(r.person)&&matches(r.platform))
    const historicDays = historical.filter(r=>eligible(r.account)).map(r=>({...r,at:Date.parse(r.day+'T00:00:00Z')}))
    // Daily historical app opens carry the actual platform, but not a time of day.
    // Recover only observed days that fit entirely in the requested interval.
    const legacyApps = (db.query('SELECT account,day,version,platform FROM app_days WHERE day>=? AND day<?').all(dayOf(start),dayOf(firstBoot)) as {account:string;day:string;version:string;platform:string}[]).filter(r=>eligible(r.account)&&matches(r.platform)).map(r=>({...r,at:Date.parse(r.day+'T00:00:00Z')}))
    const bridgeDay = coverage===firstBoot && historicalSince<midnight(firstBoot) && firstBoot>midnight(firstBoot)
    const legacyDayFits=(d:number,a:number,b:number)=>d>=a&&d+DAY<=b&&d<midnight(firstBoot)
    const bridgeFits=(d:number,a:number,b:number)=>bridgeDay&&d===midnight(firstBoot)&&d>=a&&Math.min(d+DAY,now)<=b
    const actives = (a:number,b:number,clean=true) => new Set([...events.filter(r=>r.kind==='active'&&r.last>=a&&r.first<b&&r.first>=coverage).map(r=>r.person), ...legacyApps.filter(r=>legacyDayFits(r.at,a,b)&&(!clean||!excluded(r.at))).map(r=>r.account), ...(platform==='all'?historicDays.filter(r=>(legacyDayFits(r.at,a,b)||bridgeFits(r.at,a,b))&&(!clean||!excluded(r.at))).map(r=>r.account):[])].filter(id=>!id.startsWith('guest:'))).size
    const hub = events.filter(r=>r.kind==='hub-read'||r.kind==='hub-post')
    const readers=new Set(hub.map(r=>r.person)), posters=new Set(hub.filter(r=>r.kind==='hub-post').map(r=>r.person))
    // Legacy Hub rows store only the latest read/post, with no platform or clear account ID.
    // Include only entries that can be matched internally to a known eligible human account.
    if(platform==='all'&&start<firstBoot){
      const known=new Map<string,string>()
      for(const id of new Set([...historicDays.map(r=>r.account),...legacyApps.map(r=>r.account),...events.map(r=>r.person)])) if(eligible(id)&&!id.startsWith('guest:'))known.set(hash('hub-visitor:'+id),id)
      for(const row of db.query('SELECT visitor,opened,posted FROM hub_activity WHERE opened>=?').all(start) as {visitor:string;opened:number;posted:number|null}[]){
        const id=known.get(row.visitor);if(!id)continue
        if(row.opened>=start&&row.opened<firstBoot&&!excluded(row.opened))readers.add(id)
        if(row.posted!==null&&row.posted>=start&&row.posted<firstBoot&&!excluded(row.posted))posters.add(id)
      }
    }
    const versionMap=new Map<string,Set<string>>()
    const addVersion=(account:string,version:string,p:string)=>{if(!eligible(account)||!matches(p)||account.startsWith('guest:'))return; const k=version+'\n'+platformOf(p), set=versionMap.get(k)??new Set<string>();set.add(account);versionMap.set(k,set)}
    {
      for(const row of events) if(row.kind==='app') addVersion(row.person,row.detail,row.platform)
      for(const row of db.query('SELECT account,day,version,platform FROM app_days WHERE day>=? AND day<?').all(dayOf(start),dayOf(firstBoot)) as {account:string;day:string;version:string;platform:string}[]) {const d=Date.parse(row.day+'T00:00:00Z');if(d>=start&&!excluded(d))addVersion(row.account,row.version,row.platform)}
    }
    const versions=[...versionMap.entries()].map(([key,v])=>{const [version,platform]=key.split('\n');return {version,platform,people:v.size}}).sort((a,b)=>a.platform!.localeCompare(b.platform!)||b.version!.localeCompare(a.version!,undefined,{numeric:true}))
    // Ratings retain their historical recorded platform (last reported app, not proven voice device).
    const ratings=(db.query('SELECT account,CASE WHEN asked >= ?3 THEN metric_platform ELSE platform END AS platform,asked,score,CASE WHEN asked>=?3 THEN metric_version ELSE version END AS version,answered,reasons,text FROM ratings WHERE asked>=?1 AND asked<=?2').all(start,now,firstBoot) as {account:string;platform:string;asked:number;score:number|null;version:string;answered:number|null;reasons:string;text:string}[]).filter(r=>eligible(r.account)&&matches(r.platform)&&(platform==='all'||r.asked>=firstBoot)&&!excluded(r.asked)&&(r.asked<firstBoot||r.asked>=coverage))
    const answers=ratings.filter(r=>r.score!==null), dist=[0,0,0,0,0,0];for(const r of answers)dist[r.score!] = (dist[r.score!] ?? 0) + 1
    const firsts = new Map<string,number>(), dated = new Set<string>()
    const putDay=(id:string,d:number)=>{if(id.startsWith('guest:'))return; const first=firsts.get(id);if(first===undefined||d<first)firsts.set(id,d);dated.add(id+'\n'+d)}
    if(platform==='all') for(const r of historicDays) if(r.at<midnight(firstBoot)||(bridgeDay&&r.at===midnight(firstBoot))) putDay(r.account,r.at)
    // Historical first-seen dates are needed even when selected window is short.
    const cohortEvents=(db.query("SELECT person,platform,min(first) AS first FROM metric_events WHERE kind='active' AND last>=? GROUP BY person,platform,CAST(first/86400000 AS INTEGER)").all(coverage) as {person:string;platform:string;first:number}[]).filter(r=>eligible(r.person)&&matches(r.platform))
    for(const r of cohortEvents)putDay(r.person,midnight(r.first))
    const cohortStart=platform==='all'?Math.min(historicalSince,midnight(coverage)):midnight(coverage)
    // Retention windows end at the last *fully observable return day*, not
    // at today. Otherwise the 7-day filter can never contain a mature J7 cohort.
    const todayDay = midnight(now)
    type RetentionStatus = 'complete' | 'progress' | 'waiting' | 'partial' | 'transition' | 'test' | 'unmeasured' | 'empty'
    type RetentionDay = { date:string; returnDate:string; availableAt:string; sample:number; returned:number|null; percent:number|null; status:RetentionStatus }
    const knownDay = (d:number) => (platform==='all' && d>=historicalSince && d<midnight(firstBoot)) || (d+DAY>coverage && d<=todayDay)
    const fullDay = (d:number) => d+DAY<=now && ((platform==='all' && d>=historicalSince && d<midnight(firstBoot)) || d>=coverage)
    const retentionSeries = (offset:1|7) => {
      const end = todayDay-offset*DAY
      const from = Math.max(midnight(now-KEEP), period==='total'?Math.min(midnight(historicStart),end-DAY):end-periodMs[period])
      const counts=new Map<number,{sample:number;returned:number}>()
      for (const [id,d] of firsts) {
        if(d<=cohortStart||d<from||d>todayDay||excluded(d)||excluded(d+offset*DAY)) continue
        const c=counts.get(d)??{sample:0,returned:0}
        c.sample++; if(dated.has(id+'\n'+(d+offset*DAY))) c.returned++
        counts.set(d,c)
      }
      const series:RetentionDay[]=[]
      for(let d=from;d<=todayDay;d+=DAY){
        const target=d+offset*DAY, c=counts.get(d)??{sample:0,returned:0}
        let status:RetentionStatus
        if(excluded(d)||excluded(target)) status='test'
        else if(d<=cohortStart||!knownDay(d)) status='unmeasured'
        else if(target>todayDay) status='waiting'
        else if(!knownDay(target)) status='unmeasured'
        // Do not compare across the legacy/new collection boundary, or
        // silently promote a partly collected first/return day to complete.
        else if(d<midnight(coverage)&&target>=midnight(firstBoot)) status='transition'
        else if(!fullDay(d)||(target<todayDay&&!fullDay(target))) status='partial'
        else if(target===todayDay) status='progress'
        else status=c.sample?'complete':'empty'
        const observable=['complete','progress','partial','transition'].includes(status)
        const returned=observable&&c.sample?c.returned:null
        series.push({date:dayOf(d),returnDate:dayOf(target),availableAt:new Date(target+DAY).toISOString(),sample:c.sample,returned,percent:returned===null?null:Math.round(returned*100/c.sample),status})
      }
      const complete=series.filter(d=>d.status==='complete'&&Date.parse(d.date)<end)
      const sample=complete.reduce((n,d)=>n+d.sample,0), returned=complete.reduce((n,d)=>n+(d.returned??0),0)
      return {from:dayOf(from),through:dayOf(end-DAY),sample,returned,percent:sample?Math.round(returned*100/sample):null,series}
    }
    const retentionHistory={d1:retentionSeries(1),d7:retentionSeries(7)}
    const retention=(key:'d1'|'d7',lo:number,hi:number)=>{
      const cohort=retentionHistory[key].series.filter(d=>d.status==='complete'&&Date.parse(d.date)>=lo&&Date.parse(d.date)<hi)
      const sample=cohort.reduce((n,d)=>n+d.sample,0),returned=cohort.reduce((n,d)=>n+(d.returned??0),0)
      return {sample,percent:sample?Math.round(returned*100/sample):null}
    }
    // First observations are UTC-day cohorts, not account registrations. The first
    // measured day and quarantined first observations are never counted as new.
    const fresh=(lo:number,hi:number)=>[...firsts.values()].filter(d=>d>=lo&&d<hi&&d>cohortStart&&!excluded(d)&&!(d===midnight(coverage)&&coverage>midnight(coverage)&&!(platform==='all'&&bridgeDay))).length
    const byVersion = new Map<string,{sum:number;count:number}>()
    for (const r of answers) {const v=byVersion.get(r.version)??{sum:0,count:0};v.sum+=r.score!;v.count++;byVersion.set(r.version,v)}
    const ratingVersions=[...byVersion].map(([version,v])=>({version,count:v.count,avg:Math.round(v.sum/v.count*10)/10})).sort((a,b)=>b.version.localeCompare(a.version,undefined,{numeric:true}))
    const words=answers.filter(r=>r.text||r.reasons).sort((a,b)=>(b.answered??0)-(a.answered??0)).slice(0,10).map(r=>({score:r.score,version:r.version,text:r.text,reasons:r.reasons,at:r.answered}))
    // The old table recorded stream use for unchanged groups, not individual streamers.
    // Recover only intact, all-human, non-test groups with demonstrable stream logging.
    // Do not attribute any of these to an individual platform or prorate clipped durations.
    const firstLegacyStream = platform==='all'&&start<firstBoot ? (db.query('SELECT min(started) AS at FROM together WHERE started<? AND had_stream=1').get(firstBoot) as {at:number|null}).at : null
    const legacyStream = firstLegacyStream===null ? [] : (db.query('SELECT started,ended,accounts,had_stream,stream_seconds FROM together WHERE started>=? AND ended<=? AND ended>started').all(Math.max(start,firstLegacyStream),firstBoot) as {started:number;ended:number;accounts:string;had_stream:number;stream_seconds:number}[]).filter(r=>{const ids=[...new Set(r.accounts.split(',').filter(Boolean))];return ids.length>=2&&ids.every(eligible)&&cleanParts(r.started,r.ended).some(([a,b])=>a===r.started&&b===r.ended)})
    const measuredStream=vocal(rows,Math.max(start,coverage),now)
    const values={...vocal(rows,start,now),streamCalls:measuredStream.streamCalls+legacyStream.filter(r=>r.had_stream===1).length,streamMinutes:Math.round((measuredStream.streamMs+1000*legacyStream.reduce((n,r)=>n+Math.min(Math.max(0,r.stream_seconds),(r.ended-r.started)/1000),0))/MIN),streamEligibleCalls:measuredStream.calls+legacyStream.length,active:actives(start,now+1),silentHub:[...readers].filter(p=>!posters.has(p)).length, rating:answers.length?Math.round(10*answers.reduce((v,r)=>v+r.score!,0)/answers.length)/10:null, answers:answers.length, asks:ratings.length, dist, d1:{sample:retentionHistory.d1.sample,percent:retentionHistory.d1.percent}, d7:{sample:retentionHistory.d7.sample,percent:retentionHistory.d7.percent},fresh:fresh(start,now)}
    const unknownVoice = new Set(newSpans.filter(r=>r.platform==='unknown'&&eligible(r.person)).map(r=>r.person)).size
    const unknownActive = new Set((db.query("SELECT person FROM metric_events WHERE kind='active' AND platform='unknown' AND last>=? AND first<=?").all(Math.max(start,coverage),now) as {person:string}[]).filter(r=>eligible(r.person)).map(r=>r.person)).size
    const platformPartial = platform!=='all' && platform!=='unknown'
    // Weekly buckets start Monday UTC, and comparisons distinguish complete
    // measured intervals from first/last partial and quarantined intervals.
    const step=period==='24h'?60*MIN:period==='90d'||period==='1y'||period==='total'?7*DAY:DAY
    const weekShift=step===7*DAY?3*DAY:0
    const history=[] as {date:string;end:string;active:number|null;minutes:number|null;voicers:number|null;rooms:number|null;groups:number|null;groupPeople:number|null;fresh:number|null;d1:{sample:number;percent:number|null};d7:{sample:number;percent:number|null};activeComplete:boolean;voiceComplete:boolean;quarantined:boolean;rawActive?:number;rawMinutes?:number}[]
    for(let a=Math.floor((start+weekShift)/step)*step-weekShift;a<now;a+=step){
      const lo=Math.max(a,start),hi=Math.min(a+step,now);if(hi<=lo)continue
      const spans=rows.filter(r=>r.started<hi&&r.ended>lo), quarantined=QUARANTINE.some(q=>q<hi&&q+DAY>lo)
      const voiceKnown=hi>coverage||(platform==='all'&&hi>earlyVoice&&lo<firstBoot)
      const activeKnown=hi>coverage||(period!=='24h'&&Math.ceil(lo/DAY)*DAY+DAY<=Math.min(hi,midnight(firstBoot))&&((platform==='all'&&hi>historicalSince)||(earlyApp!==null&&hi>Date.parse(earlyApp+'T00:00:00Z'))))
      const full=lo===a&&hi===a+step&&!quarantined
      const activeComplete=full&&activeKnown&&(lo>=coverage||(platform==='all'&&step>=DAY&&lo>=historicalSince&&hi<=midnight(firstBoot)))&&!(platformPartial&&unknownActive>0)
      const voiceComplete=full&&voiceKnown&&(lo>=coverage||(platform==='all'&&lo>=earlyVoice&&hi<=firstBoot))&&!(platformPartial&&unknownVoice>0)
      const voice=voiceKnown?vocal(spans,lo,hi):null
      history.push({date:new Date(lo).toISOString(),end:new Date(hi).toISOString(),active:activeKnown?actives(lo,hi):null,minutes:voice?.minutes??null,voicers:voice?.voicers??null,rooms:voice?.rooms??null,groups:voice?.groups??null,groupPeople:voice?.groupPeople??null,fresh:activeKnown&&step>=DAY&&(platform==='all'||lo>=midnight(coverage))?fresh(lo,hi):null,d1:step>=DAY?retention('d1',lo,hi):{sample:0,percent:null},d7:step>=DAY?retention('d7',lo,hi):{sample:0,percent:null},activeComplete,voiceComplete,quarantined,...(quarantined&&platform==='all'?{rawActive:actives(lo,hi,false),rawMinutes:vocal(spans,lo,hi,false).minutes}:{})})
    }
    const todayStart=midnight(now),todayVoice=vocal(rows,todayStart,now)
    const today={active:actives(todayStart,now+1),fresh:fresh(todayStart,now+1),...todayVoice,partialActive:todayStart<coverage||(platformPartial&&unknownActive>0),partialVoice:(platform!=='all'?todayStart<coverage:todayStart<earlyVoice||firstBoot<coverage)||(platformPartial&&unknownVoice>0)}
    return { platform,period,from,start,to:now,coverage,firstBoot,historicalSince,earlyVoice,disabled,live:liveMetrics,values:disabled?null:values,today:disabled?null:today,versions:disabled?[]:versions,ratingVersions:disabled?[]:ratingVersions,words:disabled?[]:words,history:disabled?[]:history,retentionHistory:disabled?null:retentionHistory,quarantine:QUARANTINE.map(dayOf),partial:{active:from<coverage||(platformPartial&&unknownActive>0),voice:(platform!=='all'?from<coverage:from<earlyVoice||firstBoot<coverage)||(platformPartial&&unknownVoice>0),stream:from<coverage||(platformPartial&&unknownVoice>0),hub:from<coverage,versions:from<coverage||!earlyApp,ratings:from<coverage},unknownVoice,unknownActive }
  }
  const individualReport = (platform: MetricPlatform, from: number, to: number, historical: HistoricalActivity[] = []) => {
    const activity=individual.report(platform,from,to)
    const members = new Map<string,{voice:{started:number;ended:number}[]; screen:{started:number;ended:number}[]; camera:{started:number;ended:number}[]; cameraKnown:boolean; screenKnown:boolean; days:Set<string>; message:number; reaction:number}>()
    const member=(id:string)=>{let item=members.get(id); if(!item){item={voice:[],screen:[],camera:[],cameraKnown:false,screenKnown:false,days:new Set<string>(),message:0,reaction:0};members.set(id,item)} return item}
    const allowed=(id:string)=>eligible(id)&&!id.startsWith('guest:')
    const start=Math.max(from,to-KEEP)
    const rows=db.query('SELECT person,platform,screen,camera,started,CASE WHEN live=1 THEN max(ended,?2) ELSE ended END AS ended FROM metric_seats WHERE (live=1 OR ended>?1) AND started<?2').all(Math.max(start,since),to) as {person:string;platform:string;screen:number;camera:number|null;started:number;ended:number}[]
    for(const r of rows) if(allowed(r.person)&&(platform==='all'||r.platform===platform)) {
      for(const [started,ended] of cleanParts(Math.max(start,since,r.started),Math.min(to,r.ended))) {
        const m=member(r.person),span={started,ended}; m.voice.push(span); m.screenKnown=true; if(r.screen)m.screen.push(span); if(r.camera!==null)m.cameraKnown=true; if(r.camera===1)m.camera.push(span)
      }
    }
    if(platform==='all' && start<firstBoot) {
      const legacy=db.query('SELECT person,started,ended FROM voice_spans WHERE ended>? AND started<?').all(start,firstBoot) as {person:string;started:number;ended:number}[]
      for(const r of legacy) if(allowed(r.person)) for(const [started,ended] of cleanParts(Math.max(start,r.started),Math.min(firstBoot,to,r.ended))) member(r.person).voice.push({started,ended})
    }
    // Only observed days, never claim an old partial day from a daily-only source.
    const activeEvents=db.query("SELECT DISTINCT person,platform,CAST(first/86400000 AS INTEGER) AS day FROM metric_events WHERE kind='active' AND last>=? AND first<?").all(Math.max(start,since),to) as {person:string;platform:string;day:number}[]
    for(const r of activeEvents) if(allowed(r.person)&&(platform==='all'||platform===r.platform)&&!excluded(r.day*DAY))member(r.person).days.add(dayOf(r.day*DAY))
    if(platform==='all')for(const r of historical) {
      const at=Date.parse(r.day+'T00:00:00Z')
      if(at>=start&&at+DAY<=Math.min(to,midnight(firstBoot))&&allowed(r.account)&&!excluded(at))member(r.account).days.add(r.day)
    }
    for(const r of activity.actions) member(r.person)[r.kind]+=r.count
    const seconds=(s:{started:number;ended:number}[])=>Math.floor(unionMs(s,start,to)/1000)
    return {platform,from,to,disabled,coverage:{activePlatform:since,voicePlatform:since,screen:since,camera:activity.coverage,messages:activity.coverage,reactions:activity.coverage},
      users:disabled?[]:[...members].map(([account,m])=>({account,activeDays:m.days.size || null,voiceSeconds:m.voice.length?seconds(m.voice):null,screenSeconds:m.screenKnown?seconds(m.screen):null,cameraSeconds:m.cameraKnown?seconds(m.camera):null,messages:from>=activity.coverage||m.message?m.message:null,reactions:from>=activity.coverage||m.reaction?m.reaction:null}))}
  }
  return {eligible,record,seat,resolveUnknownSession,leave,tick,report,individual,individualReport,close:(at:number)=>{for(const s of [...seats.values()])leave(s.person,s.room,at)},forget:(id:string)=>{individual.forget(id);for(const s of [...seats.values()])if(s.person===id)leave(id,s.room,Date.now());db.query('DELETE FROM metric_events WHERE person=?').run(id);db.query('DELETE FROM metric_seats WHERE person=?').run(id)}}
}
export type FilteredUsage = ReturnType<ReturnType<typeof openUsageMetrics>['report']>
