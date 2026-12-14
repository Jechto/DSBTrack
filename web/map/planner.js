// All times are civil minutes relative to midnight on the search date.
const civilDay=date=>Date.parse(date+'T00:00:00Z')/86400000
const dayMinutes=1440
const isoDate=day=>new Date(day*86400000).toISOString().slice(0,10)
const hhmm=m=>[Math.floor(m/60),m%60].map(n=>String(n).padStart(2,'0')).join(':')

function reportedDelay(s,trip,index,date,minute,kind,reports){
  const number=liveNumber(trip.line,trip.number,trip.path)
  const stop=s.locations[trip.calls[index][0]][3]
  const day=isoDate(civilDay(date)+Math.floor(minute/dayMinutes))
  const clock=hhmm((minute%dayMinutes+dayMinutes)%dayMinutes)
  const reported=number && reports[number+'/'+stop+'/'+day+'T'+clock+'/'+kind]
  return Number.isInteger(reported) && reported>0?reported:0
}
// Compare against the planned final train, before any final walk.
function arrivalReference(s,stages,date,reports){
  const {rides,change}=stages.at(-1)
  const {run:{trip},arr,j}=rides[0]
  const delay=reportedDelay(s,trip,j,date,arr,'a',reports)
  const walk=change?.minutes||0
  return {time:arr+delay+walk,delay,walk,source:delay?historyOperators[historyDataset(trip.line)]:'Rejseplanen'}
}
function network(s){
  const paths=new Map(),points=new Map()
  s.stationNames.forEach((name,id)=>{
    if(!name)return
    if(!points.has(name))points.set(name,[])
    points.get(name).push(s.locations[id])
  })
  const transfers=new Map()
  for(const [name,places] of points){
    const changes=[{name,minutes:3}]
    for(const [other,nearby] of points){
      if(name===other)continue
      let metres=Infinity
      for(const [,x,y] of places)for(const [,u,v] of nearby){
        const dx=(x-u)*Math.cos((y+v)*Math.PI/360)
        metres=Math.min(metres,111195*Math.hypot(dx,y-v))
      }
      if(metres<=750)changes.push({name:other,metres:Math.round(metres),minutes:2*(3+Math.ceil(metres/70))})
    }
    transfers.set(name,changes)
  }
  for(const calls of Object.values(s.boards)){
    for(const [,service,line,number,,path,i] of calls){
      if(!paths.has(path))paths.set(path,{service,line,number,path,calls:s.paths[path],pickup:new Set()})
      paths.get(path).pickup.add(i)
    }
  }
  return {s,transfers,trips:[...paths.values()]}
}

function timetable({s,trips},date,minute,arriveBy=false){
  const start=arriveBy?minute-720:minute
  const offset=civilDay(date)-civilDay(s.first),end=start+720
  // Keep later departures for missed connections, even past the arrival deadline.
  const boardEnd=arriveBy?end+180:end
  const runs=[],boards=new Map()
  function add(trip,shift){
    const {calls,pickup}=trip
    if(calls.at(-1)[1]+shift<start || calls[0][2]+shift>boardEnd)return
    const run={trip,shift}
    runs.push(run)
    for(const i of pickup){
      const [id,,d]=calls[i],dep=d+shift,name=s.stationNames[id]
      if(!name || dep<start || dep>boardEnd)continue
      if(!boards.has(name))boards.set(name,[])
      boards.get(name).push({run,i,dep,from:name})
    }
  }
  for(let day=Math.floor(start/dayMinutes)-1;day<=1;day++){
    const active=service=>s.calendars[service][offset+day]==='1'
    for(const trip of trips)if(active(trip.service))add(trip,day*1440)
    for(const [line,,,calls,starts] of s.metro){
      const pickup=new Set()
      calls.forEach((call,i)=>{if(call[4] && i<calls.length-1)pickup.add(i)})
      const trip={line,number:'',calls,pickup}
      for(const [service,time] of starts)if(active(service))add(trip,time+day*1440)
    }
  }
  for(const list of boards.values())list.sort((a,b)=>a.dep-b.dep)
  return {boards,runs,start,end,arriveBy}
}

// Each round allows one more train. A suffix minimum at each station
// answers "which departure after this minute gets me there first?"
function after(list,minute){
  let lo=0,hi=list.length
  while(lo<hi){
    const mid=(lo+hi)>>1
    if(list[mid].dep<minute)lo=mid+1
    else hi=mid
  }
  return list[lo]?.best
}
function routes({s,transfers},{boards,runs,start,end,arriveBy},from,to){
  const options=[]
  const exits=new Map(transfers.get(to).map(c=>[c.name,c]))
  // Prefer a simpler journey when another change saves at most five minutes.
  for(let round=0;round<4;round++){
    for(const run of runs){
      const {trip,shift}=run
      run.tails=new Map()
      const {calls,pickup}=trip
      let best=null
      for(let j=calls.length-1;j>=0;j--){
        const [id,a]=calls[j],name=s.stationNames[id],arr=a+shift
        if(!name)continue
        if(best && pickup.has(j))run.tails.set(j,best)
        if(a==null || arr>end)continue
        if(exits.has(name)){
          const exit=exits.get(name)
          const finish=arr+(name===to?0:exit.minutes)
          if((!arriveBy || finish<=end) && (!best || finish<best.score))best={j,arr,to:name,score:finish,finish,
            change:name===to?null:{...exit,name:to}}
        }
        if(round && name!==to)for(const change of transfers.get(name)){
          const list=boards.get(change.name)
          if(!list)continue
          const next=after(list,arr+change.minutes)
          if(!next || (best && best.score<=next.score+5))continue
          best={j,arr,to:name,score:next.score+5,finish:next.finish,change,next}
        }
      }
    }
    for(const list of boards.values()){
      let best=null
      for(let k=list.length-1;k>=0;k--){
        const entry=list[k],tail=entry.run.tails.get(entry.i)
        entry.plan=tail?{run:entry.run,i:entry.i,dep:entry.dep,from:entry.from,...tail}:null
        if(tail && (!best || tail.score<=best.score))best=entry.plan
        entry.best=best
      }
    }
  }
  for(const entry of transfers.get(from)){
    const walk=entry.metres==null?0:entry.minutes
    for(const {plan} of boards.get(entry.name)||[]){
      if(!plan || plan.dep-walk<start)continue
      const visited=new Set([from,entry.name])
      let leg=plan
      while(leg && !visited.has(leg.to)){
        visited.add(leg.to)
        leg=leg.next
      }
      if(!leg)options.push({...plan,start:plan.dep-walk,access:walk?{...entry,from}:null})
    }
  }
  options.sort(arriveBy?(a,b)=>b.start-a.start || a.score-b.score:(a,b)=>a.score-b.score || b.start-a.start)
  const selected=[]
  for(const plan of options){
    if(selected.some(q=>q.finish===plan.finish && q.start>=plan.start))continue
    selected.push(plan)
    if(selected.length===5)break
  }
  return arriveBy?selected:selected.sort((a,b)=>a.start-b.start)
}

function connections({s},{boards},plan){
  const stages=[]
  for(let leg=plan;leg;leg=leg.next){
    const rides=[leg]
    if(stages.length){
      for(const entry of boards.get(leg.from)){
        if(entry.dep>leg.dep+180)break
        if(entry.dep<=leg.dep)continue
        const {trip,shift}=entry.run
        const j=trip.calls.findIndex(([id,a],i)=>i>entry.i && a!=null && s.stationNames[id]===leg.to)
        if(j<0)continue
        rides.push({run:entry.run,i:entry.i,j,dep:entry.dep,arr:trip.calls[j][1]+shift})
      }
    }
    stages.push({from:leg.from,to:leg.to,access:leg.access,change:leg.change,rides})
  }
  return stages
}
