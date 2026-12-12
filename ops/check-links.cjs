// Run after a GTFS refresh with node ops/check-links.cjs.
const fs=require('node:fs')
const path=require('node:path')
const vm=require('node:vm')
const assert=require('node:assert/strict')
const {gunzipSync}=require('node:zlib')
const map=path.join(__dirname,'../web/map')
const schedule=JSON.parse(gunzipSync(fs.readFileSync(path.join(map,'departures.json.gz'))))
const trainLinks=vm.runInNewContext(fs.readFileSync(path.join(map,'links.js'),'utf8')+';trainLinks')
const central=schedule.boards['København H'].filter(row=>row[4].includes(' og '))
assert(central.length,'No multi-destination departures found')
const days=Object.values(schedule.calendars)[0].length
const daily=Array.from({length:days},(_,d)=>trainLinks(schedule,d))
for(const [,service,line,number,,path] of schedule.boards.Brande||[]){
  if(line!=='ICL'||number!=='716')continue
  for(let day=0;day<days;day++){
    if(schedule.calendars[service][day]!=='1')continue
    const calls=schedule.paths[path]
    if(schedule.stationNames[calls.at(-1)[0]]!=='Fredericia')continue
    const onward=daily[day].get(path)?.find(l=>l.kind==='join' && l.other.number==='14')
    assert(onward,'Missing ICL716 continuation on day '+day)
    assert(daily[day].get(onward.other.path).some(l=>l.other.path===path))
  }
}
const totals={split:0,continuation:0,unresolved:0}
for(const [minute,service,line,number,sign,trip] of central){
  for(let day=0;day<days;day++){
    if(schedule.calendars[service][day]!=='1')continue
    const links=(daily[day].get(trip)||[]).filter(link=>link.otherIndex===0)
    if(!links.length){
      console.warn('Check departure',line+number,sign,'day',day,'minute',minute)
      totals.unresolved++
      continue
    }
    totals[links.some(link=>link.kind==='split')?'split':'continuation']++
    for(const {index,other,kind} of links){
      const [station,arrival]=schedule.paths[trip][index]
      const [start,,departure]=other.calls[0]
      assert.equal(start,station)
      assert(departure>=arrival && departure-arrival<=30)
      const nextDay=day+(departure-schedule.paths[other.path][0][2])/1440
      const reverse=daily[nextDay]?.get(other.path)||[]
      assert(reverse.some(r=>r.other.path===trip && r.kind===kind && r.otherIndex===index))
    }
    if(line==='ICL' && number==='71' && sign.includes('Brande')){
      assert(links.some(link=>link.kind==='split' && link.other.number==='771' &&
        schedule.stationNames[schedule.paths[trip][link.index][0]]==='Fredericia'))
    }
  }
}
console.log(schedule.first,schedule.last,totals)
