const {civilDay,trainLinks}=require('./model.cjs')

// Geometry changes with the timetable, not with the selected day or reports.
// Integer deltas retain all six decimal places of the published coordinates.
function geometry({first,last,locations,stationNames,urbanShapes,urbanStops,shapes,calendars,paths}){
  const packed={}
  for(const [id,points] of Object.entries(shapes)){
    let x=0,y=0
    packed[id]=points.flatMap(([lng,lat])=>{
      const a=Math.round(lng*1e6),b=Math.round(lat*1e6)
      const delta=[a-x,b-y]
      x=a;y=b
      return delta
    })
  }
  return {first,last,locations,stationNames,urbanShapes,urbanStops,shapes:packed,calendars,pathCount:paths.length}
}

function mapData(s,net){
  const first=civilDay(s.first)
  const trips=new Map(net.trips.map(t=>[t.path,t]))
  const stationByStop=new Map()
  for(const [name,rows] of Object.entries(s.boards)){
    for(const [,,line,,destination,path,index] of rows){
      const trip=trips.get(path)
      stationByStop.set(String(s.locations[trip.calls[index][0]][3]),name)
      if(trip.index==null||index<trip.index)Object.assign(trip,{index,destination})
    }
  }
  function trains(day){
    // Yesterday’s delayed board can include a service originating two nights ago.
    const active=service=>[day-2,day-1,day,day+1].some(d=>s.calendars[service][d-first]==='1')
    const patterns=[],ids=new Map(),runs=[],classes=new Map()
    for(const {path,service,line,number,destination,index,calls} of trips.values()){
      if(!active(service)||calls.length<2)continue
      const start=calls[0][2]
      const pattern=calls.map(([id,a,d])=>[id,a==null?null:a-start,d==null?null:d-start])
      const key=JSON.stringify(pattern)
      if(!ids.has(key))ids.set(key,patterns.push(pattern)-1)
      runs.push([path,service,line,number,destination,index,s.shapeIds[path],start,ids.get(key)])
    }
    for(const [name,rows] of Object.entries(s.boards)){
      const lines=new Set()
      for(const [minute,service,line] of rows){
        if(s.calendars[service][day-first-Math.floor(minute/1440)]==='1')lines.add(line)
      }
      if(lines.size)classes.set(name,[...lines])
    }
    const metro=s.metro.map(([line,dest,shape,pattern,list])=>
      [line,dest,shape,pattern,list.filter(([service])=>active(service))]).filter(t=>t[4].length)
    return {runs,patterns,metro,classes:Object.fromEntries(classes)}
  }
  function board(day,name){
    if(!Object.hasOwn(s.boards,name))return []
    // The browser already has each train's times, line and number.
    return s.boards[name].filter(([minute,service])=>
      [day-1,day,day+1].some(d=>s.calendars[service][d-first-Math.floor(minute/1440)]==='1'))
      .map(([,,,,dest,path,index])=>[path,index,dest])
  }
  let linkDay,links
  function train(day,path){
    const trip=trips.get(path)
    if(!trip||s.calendars[trip.service][day-first]!=='1')return null
    if(linkDay!==day){
      links=trainLinks(s,day-first)
      linkDay=day
    }
    return {trip,linked:(links.get(path)||[]).map(({index,otherIndex,kind,other})=>{
      const {path,line,number,calls}=other
      return {index,otherIndex,kind,other:{path,line,number,calls,shape:s.shapeIds[path]}}
    })}
  }
  return {trains,board,train,stationByStop}
}
module.exports={geometry,mapData}
