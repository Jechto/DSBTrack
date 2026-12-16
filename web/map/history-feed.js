// Used only for punctuality percentages on train charts and in the planner.
const stopGrace=3

// The same train number can refer to unrelated journeys on different feeds.
const historyOperators={'785':'DSB','787':'NT','789':'DSB Vores Tog','800':'Skånetrafiken','801':'DSB S-tog'}
function historyDataset(line){
  if(/^(A|B|Bx|C|E|F|H)$/.test(line))return '801'
  if(line==='75'||line==='76')return '787'
  if(line==='030'||line==='031'||line==='RX')return '789'
  if(/^80[2-6]$/.test(line))return '800'
  return '785'
}

// Keep the GTFS route code for matching, but show the passenger-facing product.
function passengerLine(line){
  return historyDataset(line)==='800'?'ØT':line
}

// Keep legacy DSB keys. NT uses the matched path rather than its feed number.
function liveNumber(line,number,path){
  const dataset=historyDataset(line)
  if(dataset==='787')return '787:'+path
  if(!number || line.startsWith('Togbus'))return ''
  return dataset==='785'?number:dataset+':'+number
}

function liveDelays(data,trips,schedule,actual,platformKeys){
  const result={...data.delays}
  for(const [date,patterns] of Object.entries(data.nt||{})){
    const day=civilDay(date),offset=day-civilDay(schedule.first)
    const active=trips.filter(t=>schedule.calendars[t.service][offset]==='1')
    for(const [trip,match] of ntPaths(active,schedule,patterns)){
      if(!match)continue
      for(const [stop,minute,kind,delay] of patterns[match.key]){
        const planned=match.calls.get(stop)[kind]
        const late=delay+minute-planned
        const dateTime=isoDate(day+Math.floor(planned/dayMinutes))+'T'+hhmm(planned%dayMinutes)
        const key=liveNumber(trip.line,trip.number,trip.path)+'/'+stop+'/'+dateTime+'/'+(kind?'d':'a')
        if(late>0)result[key]=late
        if(actual||platformKeys){
          const source='787:'+date+':'+match.key+'/'+stop+'/'+isoDate(day+Math.floor(minute/dayMinutes))+'T'+hhmm(minute%dayMinutes)+'/'+(kind?'d':'a')
          if(Number.isInteger(actual?.[source]))actual[key]=late
          if(platformKeys && data.platforms?.[source])platformKeys.set(source,key)
        }
      }
    }
  }
  return result
}

// Confirmation coverage varies by event. Fall back only after the reported
// time has passed, even when other stops have confirmed times.
function trainEvents(s,calls,number,midnight,feed){
  const events={}
  if(!number || !feed)return events
  for(let i=0;i<calls.length;i++){
    const [id,a,d]=calls[i]
    for(const [kind,m] of [['a',a],['d',d]]){
      if(m==null || (kind==='a'?i===0:i===calls.length-1))continue
      const at=midnight+m
      const key=number+'/'+s.locations[id][3]+'/'+isoDate(Math.floor(at/dayMinutes))+'T'+hhmm(at%dayMinutes)+'/'+kind
      const actual=feed.actual?.[key]
      const recorded=Number.isInteger(actual)
      const value=recorded?actual:feed.delays?.[key]
      if(!Number.isInteger(value))continue
      const delay=kind==='d'?Math.max(0,value):value
      if(at+delay>feed.minute)continue
      events[i+kind]={delay,source:recorded?'Recorded':'Reported'}
    }
  }
  return events
}

function eventFeed(data,trips,s,platformKeys){
  if(!data?.delays || !Number.isFinite(data.updated) || Math.abs(Date.now()/1000-data.updated)>=90)return null
  const actual=data.actual?{...data.actual}:null
  const delays=liveDelays(data,trips,s,actual,platformKeys)
  const [date,time]=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Copenhagen',dateStyle:'short',timeStyle:'short'}).format(data.updated*1000).split(' ')
  const minute=civilDay(date)*dayMinutes+Number(time.slice(0,2))*60+Number(time.slice(3))
  return {actual,delays,minute}
}

// NT's service numbers changed independently of the GTFS timetable. Match a
// whole pattern on one service day, never a nearest train at a single stop.
function ntPaths(trips,schedule,patterns){
  const paths=new Map()
  for(const trip of trips){
    if(historyDataset(trip.line)!=='787')continue
    const calls=new Map()
    for(const [index,arr,dep] of schedule.paths[trip.path]){
      const id=Number(schedule.locations[index][3])
      calls.set(id,calls.has(id)?null:[arr,dep])
    }
    paths.set(trip,calls)
  }
  const matches=new Map()
  for(const [key,events] of Object.entries(patterns||{})){
    const [line,number]=key.split(':')
    if(new Set(events.map(([id])=>id)).size<3)continue
    const candidates=[]
    for(const [trip,calls] of paths){
      if(trip.line!==line)continue
      if(events.every(([id,min,kind])=>{
        const planned=calls.get(id)?.[kind]
        return planned!=null && Math.abs(planned-min)<=2
      }))candidates.push(trip)
    }
    if(candidates.length!==1)continue
    const trip=candidates[0],calls=paths.get(trip)
    // Reject overlapping revisions of a scheduled event or two distinct
    // source journeys claiming the same trip.
    const distinct=new Set(events.map(([id,,kind])=>id+'/'+kind))
    if(matches.has(trip)||distinct.size!==events.length){
      matches.set(trip,null)
      continue
    }
    matches.set(trip,{key,calls,renumbered:trip.number!==number})
  }
  return matches
}

function historyReports(trips,schedule,feeds,date){
  const nt=ntPaths(trips,schedule,feeds['787']?.patterns?.[date])
  const reports=new Map()
  for(const trip of trips){
    const dataset=historyDataset(trip.line)
    const match=nt.get(trip)
    const key=dataset==='787'?match?.key:trip.number
    const rows=key && feeds[dataset]?.days?.[date]?.[key]
    if(!rows)continue
    const offsets=new Map()
    let adjusted=!!match?.renumbered
    for(const [id,minute,kind,value] of rows){
      const departure=kind===1||kind===2||kind===5
      const planned=match?match.calls.get(id)?.[departure?1:0]:minute
      if(planned==null || Math.abs(planned-minute)>2)continue
      // Rebase the reported instant to GTFS before subtracting endpoint delays.
      if(planned!==minute)adjusted=true
      offsets.set(id+'/'+planned+'/'+kind,value+minute-planned)
    }
    reports.set(trip,{offsets,cancelled:!rows.length,adjusted})
  }
  return reports
}

// Keep exclusion reasons and sample counts identical in the map and audit.
function historyPair(report,src,dep,dst,arr){
  return historyInterval(report,src,dep,dst,arr,false)
}

function historyWait(report,stop,arr,dep){
  return historyInterval(report,stop,arr,stop,dep,true)
}

function historyInterval(report,src,start,dst,end,wait){
  if(!report)return {reason:'missing'}
  const {offsets}=report
  const a=src+'/'+start+'/',b=dst+'/'+end+'/'
  const first=wait?0:1,last=1-first
  if(report.cancelled || offsets.has(a+(3-first)) || offsets.has(b+(3-last)))return {reason:'excluded'}
  const before=offsets.get(a+first)??offsets.get(a+(first+4))
  const after=offsets.get(b+last)??offsets.get(b+(last+4))
  if(before==null || after==null)return {reason:'missing'}
  const delta=after-before
  // Whole-minute reports can legitimately show zero minutes at a platform.
  const minimum=wait?0:1
  if(end-start<minimum || end-start+delta<minimum)return {reason:'invalid'}
  return {delta,forecast:!offsets.has(a+first)||!offsets.has(b+last),before,after}
}
