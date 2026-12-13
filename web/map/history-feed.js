// The same train number can refer to unrelated journeys on different feeds.
const historyOperators={'785':'DSB','787':'NT','789':'DSB Vores Tog','800':'Skånetrafiken','801':'DSB S-tog'}
function historyDataset(line){
  if(/^(A|B|Bx|C|E|F|H)$/.test(line))return '801'
  if(line==='75'||line==='76')return '787'
  if(line==='030'||line==='031'||line==='RX')return '789'
  if(/^80[2-6]$/.test(line))return '800'
  return '785'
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
  if(!report)return {reason:'missing'}
  const {offsets}=report
  const a=src+'/'+dep+'/',b=dst+'/'+arr+'/'
  if(report.cancelled || offsets.has(a+2) || offsets.has(b+3))return {reason:'excluded'}
  const out=offsets.get(a+1)??offsets.get(a+5),arrival=offsets.get(b+0)??offsets.get(b+4)
  if(out==null || arrival==null)return {reason:'missing'}
  const delta=arrival-out
  if(arr<=dep || arr-dep+delta<=0)return {reason:'invalid'}
  return {delta,forecast:!offsets.has(a+1)||!offsets.has(b+0)}
}
