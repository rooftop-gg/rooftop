import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openUsage, DAY, MINUTE } from './usage'
import { metricQuery, platformFromUA } from './usage-metrics'
const base=Date.parse('2026-12-24T00:00:00Z')
function fixture(run:(folder:string)=>void) {const folder=mkdtempSync(join(tmpdir(),'metric-test-'));try{run(folder)}finally{rmSync(folder,{recursive:true,force:true})}}

test('validates filters; ambiguous user agent stays unknown',()=>{
 expect(metricQuery('desktop','7d')).toEqual({platform:'desktop',period:'7d'})
 expect(metricQuery('x','24h')).toBeNull()
 expect(metricQuery('web','360')).toBeNull()
 expect(platformFromUA('RooftopAndroid/123')).toBe('android')
 expect(platformFromUA('Mozilla/5.0')).toBe('unknown')
})
test('deduplicates users across devices and periods; exact session attribution',()=>fixture(folder=>{
 const u=openUsage(folder,base,{metricsExcludedAccounts:['test-01']})
 try {
  u.appDay('a','1','desktop-rust',base+MINUTE,'sid-a')
  u.appDay('a','2','android',base+2*MINUTE,'sid-b')
  u.appDay('b','2','android',base+3*MINUTE,'sid')
  u.appDay('test-01','2','android',base+3*MINUTE)
  u.appDay('bot:other','2','android',base+3*MINUTE)
  expect(u.platformForSession('a','sid-a')).toBe('desktop')
  expect(u.platformForSession('a','sid-b')).toBe('android')
  expect(u.platformForSession('a','no-match')).toBe('unknown')
  const all=u.metrics.report('all','24h',base+DAY/2)
  expect(all.values?.active).toBe(2)
  expect(u.metrics.report('desktop','24h',base+DAY/2).values?.active).toBe(1)
  expect(u.metrics.report('android','24h',base+DAY/2).values?.active).toBe(2)
  expect(all.versions.reduce((n,r)=>n+r.people,0)).toBe(3)
  expect(all.partial.active).toBe(true)
  expect(u.metrics.report('all','24h',base+2*DAY).values?.active).toBe(0)
 } finally {u.close(base+3*DAY)}
}))
test('human-only live, overlap, groups and streaming; mixed platform subset and device change',()=>fixture(folder=>{
 const u=openUsage(folder,base,{metricsExcludedAccounts:['test-01']})
 try {
  u.metricSeat('a','room','desktop',false,base)
  u.metricSeat('test-01','room','desktop',true,base)
  u.metricSeat('bot:x','room','desktop',true,base)
  u.metricSeat('b','room','android',false,base)
  u.metricSeat('b','room','desktop',true,base+10*MINUTE)
  u.metrics.leave('a','room',base+20*MINUTE)
  u.metrics.leave('b','room',base+20*MINUTE)
  const all=u.metrics.report('all','24h',base+21*MINUTE)
  expect(all.values?.minutes).toBe(40)
  expect(all.values?.voicers).toBe(2)
  expect(all.values?.groups).toBe(1)
  expect(all.values?.rooms).toBe(1)
  expect(all.values?.calls).toBe(1)
  expect(all.values?.streamCalls).toBe(1)
  expect(all.values?.streamMinutes).toBe(10)
  const desktop=u.metrics.report('desktop','24h',base+21*MINUTE)
  expect(desktop.values?.minutes).toBe(30)
  expect(desktop.values?.groups).toBe(1)
  expect(desktop.values?.streamMinutes).toBe(10)
  const android=u.metrics.report('android','24h',base+21*MINUTE)
  expect(android.values?.minutes).toBe(10)
  expect(android.values?.calls).toBe(0)
  u.metricSeat('a','room','desktop',false,base+22*MINUTE)
  u.metricSeat('bot:x','room','desktop',true,base+22*MINUTE)
  expect(u.metrics.report('all','live',base+22*MINUTE).live).toEqual({people:1,rooms:1})
 } finally { u.close(base+30*MINUTE) }
}))
test('Hub counts distinct silent readers, posting on another platform is excluded only globally',()=>fixture(folder=>{
 const u=openUsage(folder,base)
 try {
  u.hubActivity('a',false,base+MINUTE,'desktop');u.hubActivity('a',true,base+2*MINUTE,'android');u.hubActivity('b',false,base+3*MINUTE,'desktop');u.hubActivity('bot:x',false,base+3*MINUTE,'desktop')
  expect(u.metrics.report('all','7d',base+5*MINUTE).values?.silentHub).toBe(1)
  expect(u.metrics.report('desktop','7d',base+5*MINUTE).values?.silentHub).toBe(2)
 } finally{u.close(base+5*MINUTE)}
}))
test('December test days remain visible diagnostically, never in clean totals; registry persists',()=>fixture(folder=>{
 const old=Date.parse('2026-12-11T00:00:00Z')
 const u=openUsage(folder,old,{metricsExcludedAccounts:['machine']})
 u.enter('a','r',old+DAY);u.leave('a','r',old+DAY+20*MINUTE);u.appDay('machine','9','web',old+MINUTE);u.close(old+2*DAY)
 const v=openUsage(folder,base)
 try {
  v.appDay('machine','10','web',base+MINUTE)
  expect(v.metrics.report('all','7d',base+2*MINUTE).values?.active).toBe(0)
  const history=[{account:'person',day:'2026-12-12'},{account:'person',day:'2026-12-15'},{account:'person',day:'2026-12-16'}]
  // Historical clean calculations use a deployment after the event dates.
  const other=mkdtempSync(join(tmpdir(),'metric-history-'));const w=openUsage(other,base)
  try{const r=w.metrics.report('all','30d',base+MINUTE,history);expect(r.values?.active).toBe(1);expect(r.history.find(d=>d.date.startsWith('2026-12-12'))?.rawActive).toBe(1);expect(r.history.find(d=>d.date.startsWith('2026-12-12'))?.active).toBe(0)}finally{w.close();rmSync(other,{recursive:true,force:true})}
 }finally{v.close(base+3*MINUTE)}
}))
test('disabled test mode is not reimported after restart; retention and unknown stay explicit',()=>fixture(folder=>{
 const u=openUsage(folder,base,{metricsDisabled:true});u.appDay('fake','9','web',base+MINUTE);u.enter('fake','r',base+MINUTE);u.leave('fake','r',base+2*MINUTE);u.close(base+3*MINUTE)
 const v=openUsage(folder,base+DAY,{metricsDisabled:false})
 try{const r=v.metrics.report('all','7d',base+DAY+MINUTE);expect(r.values?.active).toBe(0);expect(r.values?.minutes).toBe(0);expect(r.versions).toEqual([]);expect(r.partial.voice).toBe(true)}finally{v.close(base+DAY+MINUTE)}
}))

test('ratings use the actual voice socket version and platform rather than the last device opened',()=>fixture(folder=>{
 const u=openUsage(folder,base)
 try {
  u.appDay('a','200','desktop-rust',base,'desk');u.appDay('a','300','android',base+MINUTE,'phone')
  u.metricSeat('a','call:test','desktop',false,base+2*MINUTE,'200');u.enter('a','call:test',base+2*MINUTE)
  u.metricSeat('b','call:test','desktop',false,base+2*MINUTE,'200');u.enter('b','call:test',base+2*MINUTE)
  u.leave('a','call:test',base+3*MINUTE);const ask=u.voiceLeft('a',base+3*MINUTE)!
  expect(u.rate('a',ask,{score:5},base+4*MINUTE)).toBe(true)
  const desktop=u.metrics.report('desktop','7d',base+5*MINUTE)
  expect(desktop.values?.rating).toBe(5);expect(desktop.ratingVersions).toEqual([{version:'200',count:1,avg:5}])
  expect(u.metrics.report('android','7d',base+5*MINUTE).values?.answers).toBe(0)
 } finally {u.close(base+6*MINUTE)}
}))

test('Usage history exposes clean cohorts, Monday weeks and partial comparisons',()=>fixture(folder=>{
 const u=openUsage(folder,base,{metricsExcludedAccounts:['machine']})
 try {
  const historical=[{account:'existing',day:'2026-12-09'},{account:'machine',day:'2026-12-10'},{account:'a',day:'2026-12-10'},{account:'a',day:'2026-12-11'},{account:'test-day',day:'2026-12-12'},{account:'b',day:'2026-12-16'}]
  u.appDay('new','1','desktop',base+MINUTE)
  const now=base+2*MINUTE
  const daily=u.metrics.report('all','30d',now,historical)
  expect(daily.values?.fresh).toBe(3)
  expect(daily.history.find(d=>d.date.startsWith('2026-12-10'))?.fresh).toBe(1)
  expect(daily.history.find(d=>d.date.startsWith('2026-12-12'))?.activeComplete).toBe(false)
  expect(daily.history.find(d=>d.date.startsWith('2026-12-12'))?.rawActive).toBe(1)
  expect(daily.history.at(-1)?.activeComplete).toBe(false)
  const weekly=u.metrics.report('all','90d',now,historical)
  expect(weekly.history.slice(1).every(d=>new Date(d.date).getUTCDay()===1)).toBe(true)
 } finally {u.close(base+3*MINUTE)}
}))

test('J7 shifts the seven-day window to completed cohorts; test days never count',()=>fixture(folder=>{
 const u=openUsage(folder,base,{metricsExcludedAccounts:['machine']})
 try {
  const history=[
   {account:'known',day:'2026-12-09'},
   {account:'a',day:'2026-12-10'},{account:'a',day:'2026-12-17'},
   {account:'b',day:'2026-12-16'},{account:'b',day:'2026-12-23'},
   {account:'c',day:'2026-12-16'},
   {account:'test-first',day:'2026-12-12'},{account:'test-first',day:'2026-12-19'},
   {account:'test-return',day:'2026-12-08'},{account:'test-return',day:'2026-12-15'},
   {account:'machine',day:'2026-12-16'},{account:'machine',day:'2026-12-23'},
  ]
  const r=u.metrics.report('all','7d',base+MINUTE,history)
  expect(r.values?.d7).toEqual({sample:3,percent:67})
  const j7=r.retentionHistory!.d7
  expect(j7.from).toBe('2026-12-10')
  expect(j7.through).toBe('2026-12-16')
  expect(j7.series.find(x=>x.date==='2026-12-12')?.status).toBe('test')
  expect(j7.series.find(x=>x.date==='2026-12-16')).toMatchObject({status:'complete',sample:2,returned:1,percent:50})
  expect(j7.series.find(x=>x.date==='2026-12-24')).toMatchObject({status:'waiting',percent:null,returnDate:'2026-12-31'})
 } finally {u.close(base+2*MINUTE)}
}))

test('retention shows real partial and in-progress returns without making them final',()=>fixture(folder=>{
 const boot=base+3*60*MINUTE, u=openUsage(folder,boot)
 try {
  const history=[{account:'known',day:'2026-12-20'},{account:'a',day:'2026-12-23'},{account:'b',day:'2026-12-23'}]
  u.appDay('a','1','desktop',boot+MINUTE)
  u.appDay('new','1','desktop',boot+2*MINUTE)
  const report=u.metrics.report('all','7d',boot+3*MINUTE,history)
  const j1=report.retentionHistory!.d1
  expect(j1.series.find(x=>x.date==='2026-12-23')).toMatchObject({status:'transition',sample:2,returned:1,percent:50})
  expect(j1.series.find(x=>x.date==='2026-12-24')).toMatchObject({status:'waiting',percent:null,returnDate:'2026-12-25'})
  expect(report.values?.d1.sample).toBe(0)
  u.appDay('later','1','desktop',base+DAY+MINUTE)
  u.appDay('later','1','desktop',base+2*DAY+MINUTE)
  u.appDay('new','1','desktop',base+DAY+2*MINUTE)
  const underway=u.metrics.report('all','7d',base+2*DAY+2*MINUTE,history)
  expect(underway.retentionHistory!.d1.series.find(x=>x.date==='2026-12-25')).toMatchObject({status:'progress',sample:1,returned:1,percent:100})
  const finalized=u.metrics.report('all','7d',base+3*DAY+MINUTE,history)
  expect(finalized.retentionHistory!.d1.series.find(x=>x.date==='2026-12-25')?.status).toBe('complete')
  expect(finalized.retentionHistory!.d1.series.find(x=>x.date==='2026-12-24')?.status).toBe('partial')
  expect(finalized.values?.d1).toEqual({sample:1,percent:100})
 }finally{u.close(base+3*DAY+2*MINUTE)}
}))

test('historical app opens restore platform activity without mixing bots or unsupported hours',()=>fixture(folder=>{
 const boot=base+3*60*MINUTE, u=openUsage(folder,boot,{metricsExcludedAccounts:['machine']})
 try {
  // Direct legacy rows model the database from before filtered collection.
  const db=new (require('bun:sqlite').Database)(join(folder,'usage.db'))
  for(const [id,day,platform] of [['old','2026-12-22','android'],['old','2026-12-23','android'],['other','2026-12-23','desktop-rust'],['machine','2026-12-23','android'],['bot:x','2026-12-23','android'],['test','2026-12-15','android']]) db.query('INSERT INTO app_days VALUES (?,?,?,?)').run(id,day,'1',platform)
  db.close()
  u.appDay('new','2','android',boot+MINUTE)
  u.appDay('old','2','android',boot+MINUTE)
  const now=boot+2*MINUTE, history=[{account:'known',day:'2026-12-10'},{account:'old',day:'2026-12-22'},{account:'before-boot',day:'2026-12-24'},{account:'machine',day:'2026-12-24'}]
  const android=u.metrics.report('android','7d',now,history)
  expect(android.values?.active).toBe(2)
  expect(android.history.find(d=>d.date.startsWith('2026-12-23'))).toMatchObject({active:1,activeComplete:false,fresh:null})
  expect(u.metrics.report('android','24h',now,history).values?.active).toBe(2)
  const all=u.metrics.report('all','7d',now,history)
  expect(all.today?.active).toBe(3)
  expect(all.today?.fresh).toBe(2)
  expect(all.values?.active).toBe(4)
 }finally{u.close(boot+3*MINUTE)}
}))

test('legacy stream groups return only when intact and all participants are eligible',()=>fixture(folder=>{
 const u=openUsage(folder,base,{metricsExcludedAccounts:['machine']})
 try {
  const db=new (require('bun:sqlite').Database)(join(folder,'usage.db'))
  const row=db.query('INSERT INTO together (room,started,ended,live,people,accounts,had_stream,stream_seconds) VALUES (?,?,?,0,?,?,?,?)')
  const add=(start:number,ids:string,stream:number,seconds:number)=>row.run('room',start,start+10*MINUTE,ids.split(',').length,ids,stream,seconds)
  add(base-2*DAY,'a,b',1,300)
  add(base-2*DAY+20*MINUTE,'a,c',0,0)
  add(base-2*DAY+40*MINUTE,'a,machine',1,300)
  add(base-2*DAY+60*MINUTE,'a,bot:x',1,300)
  add(base-9*DAY,'a,b',1,300) // excluded test date
  add(base-5*MINUTE,'a,b',1,300) // crosses collection boundary
  db.close()
  const r=u.metrics.report('all','30d',base+MINUTE)
  expect(r.values?.streamCalls).toBe(1)
  expect(r.values?.streamEligibleCalls).toBe(2)
  expect(r.values?.streamMinutes).toBe(5)
  expect(r.partial.stream).toBe(true)
  expect(u.metrics.report('android','30d',base+MINUTE).values?.streamCalls).toBe(0)
 }finally{u.close(base+2*MINUTE)}
}))

test('legacy Hub counts only recognised human accounts and a pre-collection post prevents a silent read',()=>fixture(folder=>{
 const boot=base+3*60*MINUTE,u=openUsage(folder,boot,{metricsExcludedAccounts:['machine']})
 try {
  // The legacy latest-read/post table also exists during collection; write old rows directly.
  const db=new (require('bun:sqlite').Database)(join(folder,'usage.db'))
  const hash=(id:string)=>require('node:crypto').createHash('sha256').update('hub-visitor:'+id).digest('hex').slice(0,24)
  for(const [id,post] of [['reader',false],['poster',true],['bot:x',false],['machine',false],['unknown',false]] as const) db.query('INSERT INTO hub_activity VALUES (?,?,?)').run(hash(id),base+MINUTE,post?base+MINUTE:null)
  db.close()
  u.hubActivity('poster',false,boot+MINUTE,'android')
  const history=['reader','poster','bot:x','machine'].map(account=>({account,day:'2026-12-23'}))
  expect(u.metrics.report('all','7d',boot+2*MINUTE,history).values?.silentHub).toBe(1)
  expect(u.metrics.report('android','7d',boot+2*MINUTE,history).values?.silentHub).toBe(1)
 }finally{u.close(boot+3*MINUTE)}
}))

test('server restart restores upgrade unknown seats in place without leaving phantom short unknown rows',()=>fixture(folder=>{
 const u=openUsage(folder,base)
 try {
  // 1. Server restart restores an active voice participant before their WebSocket reconnects.
  u.enter('alice','place:hub/talk',base)
  // 4 seconds later, client reconnects and reports desktop platform.
  u.metricSeat('alice','place:hub/talk','desktop',false,base+4_000,'3991',false,undefined,'sid-desk')
  // A transient WS drop (unknown UA/sid) must never downgrade the confirmed desktop seat back to unknown.
  u.metricSeat('alice','place:hub/talk','unknown',false,base+2*MINUTE,'?',false,undefined,null)
  u.leave('alice','place:hub/talk',base+10*MINUTE)

  // 2. Web caller reconnects place WS before Home WS registers sid -> appDay upgrades the exact sid only.
  u.enter('bob','place:hub/talk',base)
  u.metricSeat('bob','place:hub/talk','unknown',false,base+3_000,'?',false,undefined,'sid-web')
  // A different device opening on Android must NOT hijack Bob's Web voice seat.
  u.appDay('bob','3991','android',base+4_000,'sid-phone','android')
  // Bob's matching Web session registers on Home WS 1s later -> upgrades his seat in place.
  u.appDay('bob','3991','web',base+5_000,'sid-web','web')
  u.leave('bob','place:hub/talk',base+10*MINUTE)

  const db=new (require('bun:sqlite').Database)(join(folder,'usage.db'),{readonly:true})
  const rows=db.query('SELECT person, platform, started, ended FROM metric_seats ORDER BY id').all() as {person:string;platform:string;started:number;ended:number}[]
  db.close()
  expect(rows).toEqual([
   {person:'alice',platform:'desktop',started:base,ended:base+10*MINUTE},
   {person:'bob',platform:'web',started:base,ended:base+10*MINUTE},
  ])
  expect(u.metrics.report('desktop','24h',base+11*MINUTE).values?.minutes).toBe(10)
  expect(u.metrics.report('web','24h',base+11*MINUTE).values?.minutes).toBe(10)
  expect(u.metrics.report('android','24h',base+11*MINUTE).values?.minutes).toBe(0)
 }finally{u.close(base+12*MINUTE)}
}))
