'use strict'
// A single owner of the timetable and report indexes. Inputs are atomic
// snapshots from the Go consumers. No browser or API connection to Kafka.
const fs=require('node:fs'),path=require('node:path')
const {gunzipSync}=require('node:zlib')
const m=require('./model.cjs')
const {geometry,mapData}=require('./map.cjs')
const packed=fs.readFileSync(path.join(__dirname,'../map/departures.json.gz'))
const version=require('node:crypto').createHash('sha256').update(packed).digest('hex').slice(0,20)
const s=JSON.parse(gunzipSync(packed))
const net=m.network(s),map=mapData(s,net)
const nt=net.trips.filter(t=>m.historyDataset(t.line)==='787')
const names=[...net.transfers.keys()].sort((a,b)=>a.localeCompare(b,'da'))
const first=m.civilDay(s.first),last=m.civilDay(s.last)
const files=new Map(),versions=new Map()
let history,sections=new Map(),feed,expires=0,revision='0'
function snapshot(name,apply){
  const file=path.join(process.env.REPORTS||'/reports/public',name+'.json')
  try{
    const stat=fs.statSync(file,{throwIfNoEntry:false})
    if(!stat||files.get(name)===stat.mtimeMs)return
    apply(JSON.parse(fs.readFileSync(file)))
    files.set(name,stat.mtimeMs)
  }catch(e){console.error('Keeping previous '+name+' snapshot',e.message)}
}
function refresh(){
  snapshot('history',data=>{
    const next=m.sectionStats(net,data)
    for(const samples of next.values())samples.fits=new Map()
    sections=next
    history=data
  })
  snapshot('delays',data=>{
    const platformKeys=new Map()
    const next=m.eventFeed(data,nt,s,platformKeys)
    if(!next)return
    next.platforms=new Map()
    for(const [source,platform] of Object.entries(data.platforms||{})){
      const key=source.startsWith('787:')?platformKeys.get(source):source
      if(!key)continue
      const station=map.stationByStop.get(key.split('/',2)[1])
      if(!station)continue
      if(!next.platforms.has(station))next.platforms.set(station,{})
      next.platforms.get(station)[key]=platform
    }
    feed=next
    expires=(data.updated+90)*1000
    revision=String(data.updated)
    versions.set(revision,feed.delays)
    if(versions.size>10)versions.delete(versions.keys().next().value)
  })
  if(feed && Date.now()>=expires){feed=null;revision='0'}
}
function live(since){
  const previous=versions.get(since),current=feed?.delays||{}
  if(!previous)return {revision,delays:current}
  const changes={}
  if(since!==revision){
    for(const key in previous)if(!(key in current))changes[key]=null
    for(const key in current)if(current[key]!==previous[key])changes[key]=current[key]
  }
  return {revision,since,changes}
}
function valid(value){
  if(!value)throw new RangeError('Invalid request')
}
// Send only the bins drawn by the transfer chart. Keep all model inputs,
// percentiles and connection totals at full precision.
function transferChart(transfer){
  if(!transfer.length)return null
  const peak=Math.max(...transfer.map(t=>t.p))
  const visible=transfer.filter(t=>t.p>=peak*.001)
  const lo=visible[0].time,hi=visible.at(-1).time
  const width=Math.max(1,Math.ceil((hi-lo+1)/56))
  const groups=Array.from({length:Math.ceil((hi-lo+1)/width)},()=>({p:0,parts:[]}))
  for(const bin of transfer){
    if(bin.time<lo || bin.time>hi)continue
    const group=groups[Math.floor((bin.time-lo)/width)]
    group.p+=bin.p
    bin.parts.forEach((p,i)=>group.parts[i]=(group.parts[i]||0)+p)
  }
  for(const g of groups)g.parts=g.parts.map(p=>Number(p.toPrecision(6)))
  return {lo,hi,width,groups}
}
function query(endpoint,q){
  valid(!q.v||q.v===version)
  const minute=m.civilMinute(Date.now()/1000),today=Math.floor(minute/1440)
  switch(endpoint){
    case 'stations':return {names,first:s.first,last:s.last}
    case 'geometry':return {version,...geometry(s)}
    case 'live':return live(q.since)
    case 'platforms':return feed?.platforms.get(q.station)||{}
    case 'sections':{
      valid(['both','travel','wait'].includes(q.metric))
      let selected,category=q.line
      if(q.train!==undefined){
        selected=net.trips.find(t=>t.line===q.line && t.number && String(t.number)===q.train)
        valid(selected)
        category=m.filterClass(selected.line)
      }
      valid(['ICL','RE','IC','S'].includes(category)||(selected && category==='Intl'))
      let lo,hi
      if(q.range==='custom'){
        lo=m.civilDay(q.from)*1440
        hi=(m.civilDay(q.to)+1)*1440-1
        valid(lo<hi && lo>=(today-30)*1440 && hi<(today+1)*1440)
      }else{
        valid(/^(?:[1-9]|[12]\d|30)$/.test(q.range))
        lo=m.civilMinute(Date.now()/1000-Number(q.range)*86400)
        hi=minute
      }
      return {history:!!history,...m.overview(s,net.trips,history,category,q.metric,
        Math.max(lo,first*1440),Math.min(hi,minute),selected)}
    }
    case 'plan':{
      const {from,to,date}=q,start=Number(q.start),arriveBy=q.arriveBy==='true'
      valid(names.includes(from)&&names.includes(to)&&from!==to&&/^\d{4}-\d\d-\d\d$/.test(date)
        &&date>=s.first&&date<=s.last&&Number.isFinite(m.civilDay(date))
        &&Number.isInteger(start)&&start>=0&&start<1440)
      const table=m.timetable(net,date,start,arriveBy)
      const plans=m.routes(net,table,from,to).map(plan=>{
        const stages=m.connections(net,table,plan)
        const result=m.distribution(s,sections,stages,feed,date,today)
        // Send minute probabilities once. The UI can restore their exact running sum.
        result.times=result.times.map(({time,p})=>[time,p])
        for(const stage of result.graph){
          stage.transfer=transferChart(stage.transfer)
          for(const edge of stage.edges)for(const step of edge.steps){
            // These are display values only. Routing and propagation are complete.
            for(const k of ['mean','spread','delta','sd'])step[k]=Number(step[k].toFixed(1))
            for(const k of ['onTime','bySchedule'])step[k]=Number(step[k].toPrecision(5))
          }
        }
        return {...result,
          reference:m.arrivalReference(s,stages,date,feed?.delays??{})}
      })
      return {plans,history:sections.size>0}
    }
  }
  const day=Number(q.day)
  valid(Number.isInteger(day)&&day>=first-1&&day<=last+1)
  if(endpoint==='trains')return map.trains(day)
  if(endpoint==='board')return map.board(day,q.station)
  valid(endpoint==='train'||endpoint==='charts')
  const result=map.train(day,Number(q.path))
  valid(result)
  const {trip,linked}=result
  if(endpoint==='train')return {linked}
  const trains=[trip,...linked.map(l=>l.other)].map(({line,number,path,calls})=>({
    line,number,calls,serviceDay:day,events:m.trainEvents(s,calls,m.liveNumber(line,number,path),day*1440,feed)
  }))
  const key=require('node:crypto').createHash('sha256')
    .update(JSON.stringify([day,q.path,files.get('history'),today,trains.map(t=>t.events)])).digest('hex').slice(0,20)
  if(key===q.key)return {key}
  if(!sections.size&&!trains.some(t=>Object.keys(t.events).length))return {error:'Delay history unavailable'}
  return {key,...m.chartPayload(trains.map(t=>m.stopDistributions(s,sections,t,today)))}
}
if(require.main===module){
  // Line-delimited JSON on private pipes. Only the Go API has a listening socket.
  refresh()
  setInterval(refresh,5000).unref()
  process.stdout.write('ready\n')
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    try{
      const {endpoint,params}=JSON.parse(line)
      const data=query(endpoint,params)
      process.stdout.write(JSON.stringify(data)+'\n')
    }catch(error){
      if(error instanceof RangeError && error.message==='Invalid request')process.stdout.write('400\n')
      else {console.error(error);process.stdout.write('500\n')}
    }
  })
}
module.exports={query,refresh}
