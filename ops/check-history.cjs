// node ops/check-history.cjs [history.json YYYY-MM-DD YYYY-MM-DD]
// Reuse the map's trip index and source matching without browser dependencies.
const fs=require('node:fs')
const path=require('node:path')
const vm=require('node:vm')
const assert=require('node:assert/strict')
const {gunzipSync}=require('node:zlib')
const map=path.join(__dirname,'../web/map')
const read=file=>fs.readFileSync(path.join(map,file),'utf8')
const departures=read('departures.js')
const {historyDataset,historyReports,historyPair,historyWait,liveNumber,liveDelays}=vm.runInNewContext(
  departures.slice(0,departures.indexOf('const clockDate'))+read('history-feed.js')+
  ';({historyDataset,historyReports,historyPair,historyWait,liveNumber,liveDelays})')

const stop={offsets:new Map([['2/20/0',0],['2/22/5',5]])}
assert.equal(historyWait(stop,2,20,22).delta,5)
assert(historyWait(stop,2,20,22).forecast)
assert.equal(historyWait(stop,2,20,23).reason,'missing')
stop.offsets.set('2/22/1',0)
stop.offsets.set('2/20/0',2)
assert.equal(historyWait(stop,2,20,22).delta,-2)
assert(!historyWait(stop,2,20,22).forecast)
stop.offsets.set('2/20/0',3)
assert.equal(historyWait(stop,2,20,22).reason,'invalid')
stop.offsets.set('2/20/3',0)
assert.equal(historyWait(stop,2,20,22).reason,'excluded')

// Two feeds with the same train ID must not share time reports.
const dsb={number:'101',line:'RE'},ra={number:'101',line:'030'}
const base={'785':{days:{today:{101:[[1,10,5,5]]}}}}
const strain={number:'101',line:'Bx'}
assert.equal(historyReports([strain],{},base,'today').size,0)
assert.equal(historyReports([strain],{},{'801':base['785']},'today').size,1)
assert.equal(historyReports([dsb,ra],{},base,'today').size,1)
assert.equal(historyReports([ra],{},base,'today').has(ra),false)
const both={...base,'789':{days:{today:{101:[[1,10,5,0]]}}}}
const isolated=historyReports([dsb,ra],{},both,'today')
assert.equal(isolated.get(dsb).offsets.get('1/10/5'),5)
assert.equal(isolated.get(ra).offsets.get('1/10/5'),0)

const fake={locations:[['A',0,0,'1'],['B',0,0,'2'],['C',0,0,'3']],
  paths:[[[0,10,10],[1,20,21],[2,30,30]]]}
const nt={line:'75',path:0,number:'2129'}
assert.equal(liveNumber('RE','101',0),'101')
assert.equal(liveNumber('Bx','101',0),'801:101')
assert.equal(liveNumber('030','101',0),'789:101')
assert.equal(liveNumber('802','101',0),'800:101')
const localNT={...fake,first:'2026-12-12',calendars:['1','0']}
const liveNT={delays:{},nt:{'2026-12-12':{'75:2137':[[1,10,1,0],[2,19,0,3],[3,32,0,-1]]}}}
const activeNT={...nt,service:0}
const platformKeys=new Map(),source='787:2026-12-12:75:2137/1/2026-12-12T00:10/d'
liveDelays({...liveNT,platforms:{[source]:'2'}},[activeNT],localNT,null,platformKeys)
assert.equal(platformKeys.get(source),'787:0/1/2026-12-12T00:10/d')
const mapped=liveDelays(liveNT,[activeNT,{...nt,service:1}],localNT)
assert.equal(mapped['787:0/2/2026-12-12T00:20/a'],2)
assert.equal(mapped['787:0/3/2026-12-12T00:30/a'],1)
assert.equal(Object.keys(mapped).length,2)
assert.equal(Object.keys(liveDelays(liveNT,[activeNT,{...activeNT}],localNT)).length,0)
const pattern=[[1,10,1],[2,19,0],[3,32,0]]
function match(patterns,extra=[]){
  const feeds={'787':{patterns:{today:patterns},days:{today:{'75:2137':[[1,10,5,5],[2,19,4,3]]}}}}
  return historyReports([nt,...extra],fake,feeds,'today').get(nt)
}
const result=match({'75:2137':pattern})
assert(result.adjusted)
assert.equal(result.offsets.get('2/20/4'),2)
assert.equal(result.offsets.has('3/30/4'),false) // A matching anchor alone isn't a time report.
assert.equal(historyPair(result,1,10,2,20).delta,-3)
assert.equal(historyPair(result,1,10,3,30).reason,'missing')
const paired={offsets:new Map([['1/10/1',0],['2/20/4',5]])}
assert.equal(historyPair(paired,1,10,2,20).delta,5)
assert(historyPair(paired,1,10,2,20).forecast)
paired.offsets.set('2/20/0',0)
assert.equal(historyPair(paired,1,10,2,20).delta,0)
assert(!historyPair(paired,1,10,2,20).forecast)
paired.offsets.set('1/10/1',10)
assert.equal(historyPair(paired,1,10,2,20).reason,'invalid')
paired.offsets.set('1/10/2',0)
assert.equal(historyPair(paired,1,10,2,20).reason,'excluded')
assert(!match({'75:2137':pattern.slice(0,2)}))
assert(!match({'75:2137':[...pattern.slice(0,2),[3,33,0]]}))
assert(!match({'75:2137':pattern,'75:2138':pattern}))
assert(!match({'75:2137':pattern},[{...nt,number:'2137'}]))
assert(!match({'76:2137':pattern}))
console.log('History matching checks passed')

const historyCode=read('history.js')
const historyBins=vm.runInNewContext(historyCode.slice(historyCode.indexOf('function historyBins('),historyCode.indexOf('function historyHistogram('))+';historyBins')
const bins=hist=>historyBins(Object.keys(hist).map(Number).sort((a,b)=>a-b),hist)
const tail=bins({'-1':28,0:55,1:149,8:5,45:1,70:1})
assert.equal(tail.step,1)
assert.equal(tail.right,8)
assert.equal(tail.counts.at(-1),2)
assert.equal(tail.counts[-tail.first],55)
assert.equal(tail.counts.reduce((a,b)=>a+b),239)
const bothTails=bins({'-70':1,'-30':20,0:60,25:20,90:1})
assert.ok(bothTails.low && bothTails.high && bothTails.counts.length<=12)
assert.equal(bothTails.counts.reduce((a,b)=>a+b),102)
assert.equal(bins({0:90,12:1}).high,false)
assert.equal(bins({0:5,70:1}).high,false)
const [file,from,to]=process.argv.slice(2)
if(!file)process.exit(0)
const schedule=JSON.parse(gunzipSync(fs.readFileSync(path.join(map,'departures.json.gz'))))
const history=JSON.parse(fs.readFileSync(file,'utf8'))
const feeds={'785':history,...history.regional}
const traffic=read('traffic.js')
const {trafficIndex,filterClass,civilDay,civilMinute,isoDate}=vm.runInNewContext(
  departures.slice(0,departures.indexOf('const clockDate'))+
  departures.slice(departures.indexOf('function serviceClass'),departures.indexOf('function matchesService'))+
  traffic.slice(0,traffic.indexOf('function trafficTime'))+
  '\nindexTraffic()\n'+historyCode.slice(historyCode.indexOf('const civilMinute='),historyCode.indexOf('const historyStamp='))+
  ';({trafficIndex,filterClass,civilDay,civilMinute,isoDate})',{schedule,liveNumber})
const start=civilDay(from),end=civilDay(to)
assert(start<=end && from>=schedule.first && to<=schedule.last,'Choose a valid GTFS date range')
const counts={}
for(let day=start-1;day<=end;day++){
  const active=[...trafficIndex.values()].filter(t=>['ICL','IC','RE','S'].includes(filterClass(t.line)) &&
    schedule.calendars[t.service][day-civilDay(schedule.first)]==='1')
  const reports=historyReports(active,schedule,feeds,isoDate(day))
  const seen=new Set()
  for(const trip of active){
    const id=historyDataset(trip.line),feed=feeds[id],report=reports.get(trip)
    const name=filterClass(trip.line)+' '+id
    const c=counts[name]??={trips:0,usableTrips:0,scheduled:0,outside:0,excluded:0,missing:0,invalid:0,paired:0,forecast:0}
    const calls=schedule.paths[trip.path]
    const first=feed?.first?civilMinute(feed.first):Infinity,last=feed?.last?civilMinute(feed.last):-Infinity
    let scheduled=false,included=false
    for(let i=1;i<calls.length;i++){
      const [a,,dep]=calls[i-1],[b,arr]=calls[i]
      if(dep==null||arr==null||arr<dep||day*1440+dep<start*1440||day*1440+arr>=(end+1)*1440)continue
      const x=schedule.locations[a][3]+'/'+dep+'/',y=schedule.locations[b][3]+'/'+arr+'/'
      const key=[name,trip.number||'path'+trip.path,x,y].join('/')
      if(seen.has(key))continue
      seen.add(key)
      scheduled=true
      c.scheduled++
      if(day*1440+dep<first||day*1440+arr>last){c.outside++;continue}
      const {reason,forecast}=historyPair(report,schedule.locations[a][3],dep,schedule.locations[b][3],arr)
      if(reason){c[reason]++;continue}
      included=true
      c.paired++
      if(forecast)c.forecast++
    }
    if(scheduled)c.trips++
    if(included)c.usableTrips++
  }
}
for(const c of Object.values(counts))assert.equal(c.scheduled,c.paired+c.outside+c.excluded+c.missing+c.invalid)
console.table(counts)
