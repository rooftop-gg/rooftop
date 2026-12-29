import type { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import type { MetricPlatform, MetricPeriod } from './usage-metrics'

const DAY = 86_400_000
type Context = 'room' | 'duo' | 'multi'
type Seat = {person:string; room:string; platform:string; started:number; ended:number; context:Context}
type Policy = {
  disabled:boolean; eligible:(id:string)=>boolean; excluded:(time:number)=>boolean
  cleanParts:(a:number,b:number)=>[number,number][]; platformOf:(p:string)=>string
}
const zero = () => ({dm:0,group:0,server:0,calls:0,ok:0,seconds:0,duo:0,multi:0,room:0})
type Counts = ReturnType<typeof zero>
type Edge = { at:number; s:Seat; delta:number }
const keyOf = (user:string, id:number) => createHash('sha256').update(JSON.stringify([user,id])).digest('hex')

/** In calls, only count time with another eligible participant. Filter the
 * reporting device AFTER establishing overlap, even for cross-platform calls.
 * A second sweep prevents concurrent connections from inflating user totals. */
export function voiceIntervals(seats:Seat[], platform:string, visit:(id:string,kind:Context,a:number,b:number)=>void) {
  const rooms = new Map<string,Edge[]>(), people = new Map<string,Edge[]>()
  function push(map:Map<string,Edge[]>,key:string,s:Seat,a:number,b:number) {
    if (b<=a) return
    const list=map.get(key)??[]
    list.push({at:a,s,delta:1},{at:b,s,delta:-1})
    map.set(key,list)
  }
  function include(s:Seat,a:number,b:number) {
    if(platform==='all'||platform===s.platform) push(people,s.person,s,a,b)
  }
  for(const s of seats) {
    if(s.context==='room') include(s,s.started,s.ended)
    else push(rooms,s.room,s,s.started,s.ended)
  }
  for(const edges of rooms.values()) {
    const active=new Set<Seat>(), accounts=new Map<string,number>()
    let last=0
    for(const {at,s,delta} of edges.sort((a,b)=>a.at-b.at)) {
      if(at>last&&accounts.size>1) for(const row of active) include(row,last,at)
      if(delta>0) active.add(s)
      else active.delete(s)
      const n=(accounts.get(s.person)??0)+delta
      if(n) accounts.set(s.person,n)
      else accounts.delete(s.person)
      last=at
    }
  }
  for(const [person,edges] of people) {
    const n={duo:0,multi:0,room:0}
    let last=0
    for(const {at,s,delta} of edges.sort((a,b)=>a.at-b.at)) {
      if(at>last && (n.duo||n.multi||n.room)) visit(person,n.duo?'duo':n.multi?'multi':'room',last,at)
      n[s.context]+=delta
      last=at
    }
  }
}

export function openCommunications(db:Database, boot:number, opts:Policy) {
  // Side tables keep V13 inserts and rollback compatible. No recipient or content.
  db.exec(`
    CREATE TABLE IF NOT EXISTS comm_messages(event TEXT PRIMARY KEY, category TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS comm_calls(event TEXT PRIMARY KEY, person TEXT NOT NULL,
      platform TEXT NOT NULL, started INTEGER NOT NULL, duration INTEGER);
    CREATE INDEX IF NOT EXISTS comm_calls_start ON comm_calls(started);
    CREATE INDEX IF NOT EXISTS comm_calls_person ON comm_calls(person);
  `)
  if (!(db.query('PRAGMA table_info(metric_seats)').all() as {name:string}[]).some(c=>c.name==='context'))
    db.exec('ALTER TABLE metric_seats ADD COLUMN context TEXT')
  if(opts.disabled) db.query("DELETE FROM individual_meta WHERE key='communications_since'").run()
  else db.query("INSERT OR IGNORE INTO individual_meta VALUES ('communications_since',?)").run(boot)
  const since=(db.query("SELECT value FROM individual_meta WHERE key='communications_since'").get() as {value:number}|null)?.value??boot
  const allowed=(id:string)=>opts.eligible(id)&&!id.startsWith('guest:')
  const message=(event:string,key:string)=>{
    const category=key.startsWith('home:dm:')?'dm':key.startsWith('home:group:')?'group':key.startsWith('home:')?null:'server'
    if(category && !opts.disabled) db.query('INSERT OR IGNORE INTO comm_messages VALUES (?,?)').run(event,category)
  }
  const begin=(caller:string,other:string,id:number,device:string,at:number)=>{
    if(opts.disabled||!Number.isSafeInteger(id)||!allowed(caller)||!allowed(other)||at<since||opts.excluded(at))return
    db.query('INSERT OR IGNORE INTO comm_calls VALUES(?,?,?,?,NULL)').run(keyOf(caller,id),caller,opts.platformOf(device),at)
  }
  const finish=(caller:string,id:number,seconds:number)=>{
    if(opts.disabled||!Number.isSafeInteger(id)||!allowed(caller)||!Number.isFinite(seconds)||seconds<0)return
    db.query('UPDATE comm_calls SET duration=? WHERE event=? AND duration IS NULL').run(Math.round(seconds),keyOf(caller,id))
  }
  const prune=(before:number)=>{
    db.query('DELETE FROM comm_calls WHERE started<?').run(before)
    db.query('DELETE FROM comm_messages WHERE NOT EXISTS (SELECT 1 FROM individual_actions a WHERE a.event=comm_messages.event)').run()
  }
  const forget=(id:string)=>{
    db.query('DELETE FROM comm_calls WHERE person=?').run(id)
    db.query('DELETE FROM comm_messages WHERE event IN (SELECT event FROM individual_actions WHERE person=?)').run(id)
  }
  function report(platform:MetricPlatform,period:Exclude<MetricPeriod,'live'>,now:number) {
    const days={'24h':1,'7d':7,'30d':30,'90d':90,'1y':365,total:400}[period]
    const end=now, span=days*DAY, start=end-span, count=days===1?24:days<=30?days:days===90?30:days===365?12:13
    const coverage=Math.max(since,now-400*DAY), from=Math.max(start-span,coverage)
    const points=Array.from({length:2*count},(_,i)=>{
      const a=start-span+Math.floor(i*span/count),b=start-span+Math.floor((i+1)*span/count)
      const valid=opts.cleanParts(a,b).reduce((n,[x,y])=>n+Math.max(0,y-Math.max(x,coverage)),0)
      return {from:a,to:b,coverage:!valid?'none':valid===b-a?'full':'partial',rows:new Map<string,Counts>()}
    })
    if(!opts.disabled && from<now) {
      function index(at:number){return Math.min(points.length-1,Math.floor(((at-start+span+1)*count-1)/span))}
      function row(i:number,person:string){
        const m=points[i]!.rows
        let r=m.get(person)
        if(!r){r=zero();m.set(person,r)}
        return r
      }
      const statements=[
        "SELECT a.person,a.platform,a.at,m.category,0 AS duration FROM individual_actions a JOIN comm_messages m ON a.event=m.event WHERE a.kind='message' AND a.at>=? AND a.at<?",
        "SELECT person,platform,started AS at,'call' AS category,duration FROM comm_calls WHERE duration IS NOT NULL AND started>=? AND started<?"
      ]
      for(const sql of statements) {
        const events=db.query(sql).iterate(from,end) as unknown as Iterable<{person:string;platform:string;at:number;category:'dm'|'group'|'server'|'call';duration:number}>
        for(const v of events) {
          if(!allowed(v.person)||opts.excluded(v.at)||(platform!=='all'&&v.platform!==platform))continue
          const r=row(index(v.at),v.person)
          if(v.category==='call'){r.calls++;if(v.duration>0){r.ok++;r.seconds+=v.duration}}
          else r[v.category]++
        }
      }
      const seats=db.query("SELECT person,room,platform,context,started,CASE WHEN live=1 THEN ?2 ELSE ended END AS ended FROM metric_seats WHERE (live=1 OR ended>?1) AND started<?2 AND context IN ('duo','multi','room')").all(from,end) as Seat[]
      voiceIntervals(seats.filter(s=>allowed(s.person)),platform,(id,k,l,h)=>{
        for(const [a,b] of opts.cleanParts(Math.max(l,from),Math.min(h,end))){
          for(let t=a;t<b;){
            const i=index(t), until=Math.min(points[i]!.to,b)
            row(i,id)[k]+=until-t
            t=until
          }
        }
      })
    }
    return {period,platform,disabled:opts.disabled,coverage,points}
  }
  return {message,begin,finish,prune,forget,report}
}

export type ActivitySeries = ReturnType<ReturnType<typeof openCommunications>['report']>
/** Never return account identifiers. The non-owner response has no user rows. */
export function presentCommunications(report:ActivitySeries,names:Map<string,string>|null) {
  const indexes=new Map<string,number>()
  const points=report.points.map(({rows,...point})=>{
    const totals=zero(),users:{index:number;name:string;values:Counts}[]=[]
    for(const [account,values] of rows){
      const name=names?.get(account)
      for(const k of Object.keys(totals) as (keyof Counts)[])totals[k]+=values[k]
      if(name&&name!==account){
        if(!indexes.has(account))indexes.set(account,indexes.size)
        users.push({index:indexes.get(account)!,name,values})
      }
    }
    return {...point,totals,...(names?{users}:{})}
  })
  return {...report,named:!!names,points}
}
