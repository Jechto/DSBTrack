// GTFS has no coupling records. Infer likely links from headsign changes,
// operating dates, station calls and the timing of separate services.
function distinctApproaches(main,i,branch){
  const previous=main[i-1],other=branch.at(-2)
  if(previous[0]!==other[0])return true
  // Struer and Aarhus portions both call at Vejle before joining in
  // Fredericia. Require separate departures and different approaches.
  return i>=2 && branch.length>=3 && main[i-2][0]!==branch.at(-3)[0] &&
    previous[2]!=null && other[2]!=null && other[2]<previous[2]
}

function distinctDepartures(main,i,branch){
  const next=main[i+1],other=branch[1]
  if(next[0]!==other[0])return true
  // The Struer portion leaves Fredericia separately but still calls at
  // Vejle before turning west. Require distinct movements at both stops.
  return i+2<main.length && branch.length>=3 && main[i+2][0]!==branch[2][0] &&
    branch[0][2]>main[i][2] && next[1]!=null && other[1]!=null && other[1]>next[1]
}

// A combined destination can include three places or a truncated 'St.'.
const destinations=sign=>(sign||'').split(/, | og /).map(s=>s.replace(/ St\.?$/,''))
const sameSeries=(a,b)=>a.number.padStart(2,'0').slice(-2)===b.number.padStart(2,'0').slice(-2)

function trainLinks(schedule,serviceDay){
  const trains=new Map(),groups=new Map(),links=new Map(),starts=new Map()
  for(const rows of Object.values(schedule.boards)){
    for(const [,service,line,number,headsign,path,index] of rows){
      if((line!=='ICL' && line!=='IC') || !/^\d+$/.test(number))continue
      const calendar=schedule.calendars[service]
      if(calendar[serviceDay]!=='1' && calendar[serviceDay+1]!=='1' && calendar[serviceDay-1]!=='1')continue
      if(!trains.has(path)){
        const train={path,line,number,calls:schedule.paths[path],signs:[],calendar}
        trains.set(path,train)
        if(calendar[serviceDay]==='1'){
          const key=line+number.padStart(2,'0').slice(-2)
          if(!groups.has(key))groups.set(key,[])
          groups.get(key).push(train)
        }
        const start=train.calls[0][0]
        if(!starts.has(start))starts.set(start,[])
        starts.get(start).push(train)
      }
      trains.get(path).signs[index]=headsign
    }
  }
  function record(train,index,other,otherIndex,kind){
    if(!links.has(train.path))links.set(train.path,[])
    links.get(train.path).push({index,other,otherIndex,kind})
  }
  for(const group of groups.values()){
    for(const branch of group){
      if(branch.calls.length<2)continue
      const [end,arrival]=branch.calls.at(-1)
      const joins=[]
      for(const main of group){
        if(main.number.length>=branch.number.length)continue
        for(let i=1;i<main.calls.length-1;i++){
          const [station,inTime,outTime]=main.calls[i]
          if(inTime==null || outTime==null || outTime-inTime<2)continue
          const before=main.signs[i-1],after=main.signs[i]
          if(!before || !after)continue
          if(end===station && arrival!=null && arrival<=outTime && outTime-arrival<=15 &&
             distinctApproaches(main.calls,i,branch.calls) &&
             branch.signs[branch.calls.length-2]===after)joins.push({main,i})
        }
      }
      if(joins.length===1){
        const {main,i}=joins[0],j=branch.calls.length-1
        record(main,i,branch,j,'join')
        record(branch,j,main,i,'join')
      }
    }
  }

  // Some through portions (e.g. ICL716) do not share the main number.
  // Require two distinct approaches to the same preceding station, the
  // same onward headsign and an unambiguous timed overlap at the join.
  const junctions=new Map()
  for(const main of trains.values()){
    if(main.calendar[serviceDay]!=='1')continue
    for(let i=2;i<main.calls.length-1;i++){
      const [id,a,d]=main.calls[i]
      if(a==null || d==null || d-a<2 || !main.signs[i])continue
      if(!junctions.has(id))junctions.set(id,[])
      junctions.get(id).push({main,i})
    }
  }
  for(const branch of trains.values()){
    const j=branch.calls.length-1
    if(j<2 || branch.calendar[serviceDay]!=='1' || links.has(branch.path))continue
    const [id,arrival]=branch.calls[j]
    const sign=branch.signs[j-1]
    if(arrival==null || !sign || destinations(sign).length!==1 ||
       destinations(sign)[0]===schedule.stationNames[id])continue
    const candidates=(junctions.get(id)||[]).filter(({main,i})=>{
      const [,a,d]=main.calls[i]
      return main.line===branch.line && main.number.length<branch.number.length &&
        main.signs[i]===sign && main.signs[i-1]===sign &&
        main.calls[i-1][0]===branch.calls[j-1][0] && distinctApproaches(main.calls,i,branch.calls) &&
        arrival<=a && d-arrival<=15
    })
    if(candidates.length!==1)continue
    const {main,i}=candidates[0]
    record(main,i,branch,j,'join')
    record(branch,j,main,i,'join')
  }

  // A branch may have a shorter number than the main train, or a new
  // number altogether. Match the destination that disappears at the stop.
  for(const main of trains.values()){
    const last=main.calls.length-1
    for(let i=1;i<=last;i++){
      const before=destinations(main.signs[i-1])
      if(before.length<2)continue
      const [station,arrival,departure]=main.calls[i]
      if(arrival==null)continue
      const terminal=i===last
      const after=terminal?[]:destinations(main.signs[i])
      if(!terminal && (departure==null || departure-arrival<2 || !main.signs[i] ||
         !after.every(place=>before.includes(place))))continue
      const removed=before.filter(place=>!after.includes(place))
      if(!removed.length)continue

      // Some trips end in GTFS at the split. Look for both onward services,
      // including a new service day when the incoming train runs past 24:00.
      for(const day of arrival>=1440?[serviceDay-1,serviceDay]:[serviceDay]){
        if(main.calendar[day]!=='1')continue
        const options=[]
        for(const train of starts.get(station)||[]){
          if(train.line!==main.line || train.calls.length<2 || !train.signs[0])continue
          const sign=destinations(train.signs[0])
          if(sign.length!==1 || !removed.includes(sign[0]))continue
          const start=train.calls[0][2]
          if(start==null)continue
          const shift=arrival>=1440 && start<1440?1440:0
          const wait=start+shift-arrival
          if(wait<0 || wait>(terminal?30:15) || train.calendar[day+shift/1440]!=='1')continue
          if(!terminal && !distinctDepartures(main.calls,i,train.calls))continue
          options.push({train,shift,place:sign[0]})
        }
        if(!options.length || new Set(options.map(o=>o.place)).size!==options.length)continue
        const kind=terminal && options.length===1?'continuation':'split'
        if(terminal){
          if(!options.some(o=>sameSeries(main,o.train)))continue
          const covered=new Set(options.map(o=>o.place))
          for(const {train} of options)for(const [id] of train.calls)
            covered.add(destinations(schedule.locations[id][0])[0])
          if(!before.every(place=>covered.has(place)))continue
          if(new Set(options.map(o=>o.train.calls[1][0])).size!==options.length)continue
        }else if(options.length!==removed.length)continue

        for(const {train,shift} of options){
          if(day===serviceDay)record(main,i,shifted(train,shift),0,kind)
          if(day+shift/1440===serviceDay)record(train,0,shifted(main,-shift),i,kind)
        }
      }
    }
  }
  function shifted(train,offset){
    if(!offset)return train
    const calls=train.calls.map(([id,a,d])=>[id,a==null?null:a+offset,d==null?null:d+offset])
    return {...train,calls}
  }
  return links
}
