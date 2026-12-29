import { test, expect } from 'bun:test'
import { Database } from 'bun:sqlite'
import { openUsageMetrics } from './usage-metrics'
import { presentCommunications, voiceIntervals } from './communications'

const t=Date.UTC(2026,11,26,12)
const day=86_400_000
function fixture(run:(u:ReturnType<typeof openUsageMetrics>,db:Database)=>void,disabled=false) {
  const db=new Database(':memory:')
  try {
    const u=openUsageMetrics(db,t-4*day,{disabled,excludedAccounts:['robot'],internal:id=>id==='staff-test'})
    run(u,db)
  } finally {db.close()}
}
test('distinct direct, group and server messages; no system, guest, bot, test or reaction events',()=>fixture((u,db)=>{
  const c=u.individual.communications
  for(const key of ['home:dm:1','home:dm:1','home:group:2','["root","1"]'])u.individual.action('ada','web','message',key,t-3000)
  for(const id of ['bot:test','system:a','robot','staff-test','guest:1'])u.individual.action(id,'web','message','home:dm:3',t-2000)
  u.individual.action('ada','web','reaction','home:heart',t-2000)
  const data=c.report('web','24h',t)
  const publicView=presentCommunications(data,null)
  expect(publicView.points).toHaveLength(48)
  expect(publicView.points.at(-1)?.totals).toMatchObject({dm:1,group:1,server:1})
  expect(JSON.stringify(publicView)).not.toContain('ada')
  expect(publicView.points.at(-1)).not.toHaveProperty('users')
  const owner=presentCommunications(data,new Map([['ada','Alice']]))
  expect(owner.points.at(-1)?.users?.[0]?.name).toBe('Alice')
  expect(JSON.stringify(owner)).not.toContain('ada')
  u.forget('ada')
  expect(db.query('SELECT COUNT(*) AS n FROM comm_messages').get()).toEqual({n:0})
}))
test('only finalized outgoing calls, no duplicate finishes, platform of the caller, no contact identifier',()=>fixture((u,db)=>{
  const c=u.individual.communications
  for(const id of [1,2,3])c.begin('ada','private-recipient',id,'ios',t-1000)
  c.begin('ada','robot',4,'ios',t-1000)
  c.finish('ada',1,60);c.finish('ada',1,900);c.finish('ada',2,0);c.finish('ada',4,90)
  const report=(p:'all'|'web')=>presentCommunications(c.report(p,'24h',t),null).points.at(-1)?.totals
  expect(report('all')).toMatchObject({calls:2,ok:1,seconds:60})
  expect(report('web')?.calls).toBe(0)
  expect(JSON.stringify(db.query('SELECT * FROM comm_calls').all())).not.toContain('private-recipient')
  u.forget('ada')
  expect(report('all')?.calls).toBe(0)
}))
test('voice counts shared time only and resolves overlapping devices once',()=>{
  const base={person:'ada',room:'x',context:'duo' as const,platform:'web',started:0,ended:100}
  const out={duo:0,multi:0,room:0}
  voiceIntervals([base,{...base,person:'bob',platform:'ios',started:20,ended:80},{...base,context:'room',room:'y'}],'web',(_,k,a,b)=>out[k]+=b-a)
  expect(out).toEqual({duo:60,multi:0,room:40})
})
test('unmeasured buckets are not zeroes, midnight boundaries are exclusive, disabled collection is empty',()=>{
  fixture(u=>{
    const c=u.individual.communications
    u.individual.action('ada','desktop','message','home:dm:11',t-day)
    u.individual.action('ada','desktop','message','home:dm:12',t)
    expect(c.report('all','7d',t).points[0]?.coverage).toBe('none')
    const data=presentCommunications(c.report('all','24h',t),null)
    expect(data.points[24]?.totals.dm).toBe(1)
    expect(data.points.reduce((n,p)=>n+p.totals.dm,0)).toBe(1)
  })
  fixture(u=>{
    const c=u.individual.communications
    c.begin('ada','bob',42,'web',t-1000);c.finish('ada',42,60)
    expect(c.report('all','24h',t).disabled).toBe(true)
  },true)
})
