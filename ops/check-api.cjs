// Run with a saved history.json and delays.json directory and an optional later delays.json.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const assert=require('node:assert/strict')
const {gzipSync}=require('node:zlib')
const [dir,next]=process.argv.slice(2)
if(!dir)throw Error('Usage: node ops/check-api.cjs <snapshot-directory> [later-delays.json]')
const read=file=>fs.readFileSync(path.join(dir,file+'.json'))
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'dsb-api-'))
process.env.REPORTS=tmp
const gzip=data=>gzipSync(data,{level:6}).length
const bytes=obj=>gzip(JSON.stringify(obj)+'\n')
const compare=(name,before,after)=>console.log(name,before,after,((1-after/before)*100).toFixed(2)+'% saved')
function install(data){
  const file=path.join(tmp,'delays.json'),{updated}=JSON.parse(data)
  Date.now=()=>updated*1000
  fs.writeFileSync(file,data)
  fs.utimesSync(file,updated,updated)
  return updated
}
try{
  const history=read('history'),delays=read('delays')
  const platformKey='67/8600512/2026-12-14T19:05/d'
  const first=install(JSON.stringify({...JSON.parse(delays),platforms:{[platformKey]:'5'}}))
  fs.writeFileSync(path.join(tmp,'history.json'),history)
  const {refresh,query}=require('../web/api/worker.cjs')
  refresh()
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Copenhagen'}).format(Date.now())
  const day=Date.parse(date)/86400000
  const get=(name,params={})=>query(name,{day,...params})
  const timetable=fs.statSync(path.join(__dirname,'../web/map/departures.json.gz')).size
  const live=get('live'),trains=get('trains'),geometry=get('geometry')
  const board=get('board',{station:'Middelfart'})
  assert.equal(live.revision,String(first))
  assert.deepEqual(get('platforms',{station:'Odense'}),{[platformKey]:'5'})
  assert.deepEqual(get('platforms',{station:'Middelfart'}),{})
  assert.ok(!live.platforms)
  assert.ok(board.length && board.every(([id])=>trains.runs.some(r=>r[0]===id)))
  assert.throws(()=>get('board',{v:'outdated'}))
  assert.throws(()=>get('train',{path:-1}))
  console.log(date,'gzip bytes before / after')
  console.log({timetable,history:gzip(history),delays:gzip(delays),geometry:bytes(geometry),
    trains:bytes(trains),board:bytes(board),live:bytes(live),stations:bytes(get('stations'))})
  compare('Cold map',timetable+gzip(delays),[geometry,trains,board,live].reduce((n,r)=>n+bytes(r),0))
  const [id]=trains.runs.find(([id,service,line,num])=>line==='ICL'&&Number(num)===67 &&
    geometry.calendars[service][day-Date.parse(geometry.first)/86400000]==='1')||board[0]
  const train=get('train',{path:id}),charts=get('charts',{path:id})
  assert.ok(charts.profiles?.length && charts.width>=1)
  for(const stop of charts.profiles.flat())for(const e of Object.values(stop)){
    if(!e||e.event)continue
    assert.ok(e.median<=e.p95 && e.groups.length===25 && !e.bins)
    assert.ok(Math.abs(e.groups.reduce((a,b)=>a+b,0)-1)<1e-6)
  }
  assert.deepEqual(get('charts',{path:id,key:charts.key}),{key:charts.key})
  compare('First train charts (path '+id+')',gzip(history),bytes(train)+bytes(charts))
  for(const line of ['ICL','S']){
    const overview=get('sections',{range:'1',metric:'both',line})
    assert.ok(overview.legs.length)
    compare(line+' day overview',gzip(history),bytes(overview))
  }
  const filter={line:'ICL',train:'67',range:'14',metric:'both'}
  const single=get('sections',filter)
  assert.ok(single.legs.length && single.legs.every(l=>l.line==='ICL' && l.scheduled<=15))
  assert.ok(single.waits.every(w=>w.scheduled<=15))
  const all=get('sections',{line:'ICL',range:'14',metric:'both'})
  assert.ok(all.legs.length>single.legs.length)
  assert.throws(()=>get('sections',{...filter,train:'invalid'}))
  assert.throws(()=>get('sections',{...filter,range:'31'}))
  for(const to of ['Nordhavn','Esbjerg']){
    const plan=get('plan',{date,from:'Odense',to,start:'1110'})
    assert.ok(plan.history && plan.plans.length)
    for(const result of plan.plans){
      assert.ok(result.times.length)
      const p=result.times.reduce((sum,[time,mass])=>sum+(time<=result.onTimeBy?mass:0),0)
      assert.equal(p,result.onTime)
      for(const stage of result.graph){
        if(!stage.transfer)continue
        for(const {parts,p} of stage.transfer.groups)
          assert.ok(Math.abs(parts.reduce((a,b)=>a+b,0)-p)<1e-5*p+1e-12)
      }
    }
    compare('Cold planner '+to,timetable+gzip(history)+gzip(delays),bytes(get('stations'))+bytes(plan))
    compare('Warm search '+to,gzip(delays),bytes(plan))
  }
  if(next){
    const data=fs.readFileSync(next),second=install(data)
    assert.ok(second>first)
    refresh()
    const delta=get('live',{since:live.revision}),full=get('live')
    assert.equal(full.revision,String(second))
    const merged={...live.delays}
    for(const [k,v] of Object.entries(delta.changes)){
      if(v==null)delete merged[k]
      else merged[k]=v
    }
    assert.deepEqual(merged,full.delays)
    compare('Live update after '+(second-first)+'s',gzip(data),bytes(delta))
    Date.now=()=>second*1000+91000
    refresh()
    assert.deepEqual(get('live').delays,{})
  }
}finally{fs.rmSync(tmp,{recursive:true})}
