import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openUsage } from './usage'
import { unionMs } from './individual-activity'
const base=Date.parse('2026-12-24T05:00:00Z')
function fixture(run:(u:ReturnType<typeof openUsage>)=>void, disabled=false) {
  const folder=mkdtempSync(join(tmpdir(),'individual-activity-'))
  const u=openUsage(folder,base,{metricsExcludedAccounts:['testing'],metricsDisabled:disabled,internal:id=>id==='staff-test'})
  try{run(u)}finally{u.close(base+3_600_000);rmSync(folder,{recursive:true,force:true})}
}
test('distinct accepted messages, reactions deduplicated and bots excluded',()=>fixture(u=>{
  for(const id of ['one','two','one'])u.metricAction('u','web','message',id,base+1000)
  u.metricAction('u','desktop','reaction','target:emoji',base+2000)
  u.metricAction('u','web','reaction','target:emoji',base+3000)
  for(const id of ['bot:test','testing','guest:test','system:test','pseudo:test'])u.metricAction(id,'web','message','one',base+1000)
  const report=u.individualReport('all',base,base+4000)
  expect(report.users).toHaveLength(1)
  expect(report.users[0]).toMatchObject({account:'u',messages:2,reactions:1,cameraSeconds:null})
  expect(u.individualReport('web',base,base+4000).users[0]?.reactions).toBe(0)
  expect(u.individualReport('all',base-1000,base+4000).coverage.messages).toBe(base)
}))
test('internal accounts never appear in the individual activity report',()=>fixture(u=>{
  for(const id of ['staff-test','visitor']){
    u.metricActivity(id,'web',base+1000)
    u.metricSeat(id,'room','web',true,base+2000,'1',true)
    u.metricAction(id,'web','message','post',base+3000)
    u.metricAction(id,'web','reaction','post:emoji',base+4000)
  }
  for(const platform of ['web','all'] as const) {
    const report=u.individualReport(platform,base,base+12000)
    expect(report.users.map(r=>r.account)).toEqual(['visitor'])
    expect(report.users[0]).toMatchObject({activeDays:1,voiceSeconds:10,screenSeconds:10,cameraSeconds:10,messages:1,reactions:1})
  }
}))
test('camera and screen independent; overlap not inflated; old seat unknown',()=>fixture(u=>{
  u.metricSeat('u','a','desktop',false,base,'1',false)
  u.metricSeat('u','a','desktop',true,base+10000,'1',true)
  u.metricSeat('u','b','web',false,base+15000,'1',true)
  u.metricSeat('u','a','desktop',true,base+20000,'1',false)
  u.metrics.leave('u','a',base+30000)
  u.metrics.leave('u','b',base+25000)
  u.metricSeat('legacy','c','web',false,base)
  u.metrics.leave('legacy','c',base+25000)
  const a=u.individualReport('all',base,base+40000).users.find(m=>m.account==='u')
  expect(a).toMatchObject({voiceSeconds:30,screenSeconds:20,cameraSeconds:15})
  expect(u.individualReport('all',base,base+40000).users.find(m=>m.account==='legacy')?.cameraSeconds).toBeNull()
}))
test('disabled collection has no counters',()=>fixture(u=>{
  u.metricAction('u','web','message','one',base+1000)
  u.metricSeat('u','r','web',true,base,'1',true)
  expect(u.individualReport('all',base,base+20000)).toMatchObject({disabled:true,users:[]})
},true))
test('duration union clips to selected period',()=>{
  expect(unionMs([{started:0,ended:12},{started:10,ended:25},{started:28,ended:40}],5,30)).toBe(22)
})
test('live voice is current, active days deduplicate and later erasure removes all counters',()=>fixture(u=>{
  u.metricSeat('u','a','desktop',false,base,'1',true)
  u.metricActivity('u','web',base+1000)
  u.metricAction('u','web','message','one',base+1000)
  const report=u.individualReport('all',base,base+15000)
  expect(report.users[0]).toMatchObject({voiceSeconds:15,cameraSeconds:15,activeDays:1,messages:1})
  u.metrics.forget('u')
  expect(u.individualReport('all',base,base+15000).users).toEqual([])
}))
