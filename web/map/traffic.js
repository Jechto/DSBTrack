// Board entries repeat at each station. Keep one service per GTFS trip,
// including trips that begin outside the station coverage of the map.
const trafficIndex=new Map(),corridors=new Map()
function indexTraffic(){
  for(const rows of Object.values(schedule.boards)){
    for(const [,service,line,number,destination,path,index] of rows){
      const calls=schedule.paths[path]
      if(calls.length<2 || trafficIndex.get(path)?.index<=index)continue
      trafficIndex.set(path,{service,line,number,destination,path,index,liveID:liveNumber(line,number,path),
        start:calls[0][2],end:calls.at(-1)[1]})
    }
  }
}

function trafficTime(){
  return following && chosen===now()?chosen+(Date.now()%60000)/60000:chosen
}

// Reuse the published shape across services. Only snap the current point
// to the rail network here. Full track matching runs on route selection.
function corridor({path,line}){
  const calls=schedule.paths[path],id=schedule.shapeIds[path]
  const shape=schedule.shapes[id]
  const direct=line.startsWith('Togbus') || !shape || shape.length<3
  const key=(direct?'direct':id)+'/'+calls.map(c=>c[0]).join(',')
  if(!corridors.has(key)){
    const stops=journeyStops(calls)
    const points=direct?stops.map(s=>s.point):shape.map(latlng)
    const part={points}
    measureRoute([part],stops,direct)
    corridors.set(key,{...part,direct,anchors:stops.map(s=>s.distance)})
  }
  return corridors.get(key)
}

const movementCache=new Map()
function trafficTimes(trip,midnight){
  const calls=schedule.paths[trip.path]
  if(!reportedNumbers.has(trip.liveID))return calls
  const cached=movementCache.get(trip.path)
  if(cached?.midnight===midnight)return cached.times
  const times=movementTimes(calls,trip.liveID,midnight)
  movementCache.set(trip.path,{midnight,times})
  return times
}

function estimatePosition(trip,time,times){
  const {points,distances,direct,anchors}=corridor(trip)
  const {index,fraction}=legAt(times,time)
  const distance=anchors[index]+fraction*(anchors[index+1]-anchors[index])
  let lo=0,hi=points.length-1
  while(hi-lo>1){
    const mid=(lo+hi)>>1
    if(distances[mid]<=distance)lo=mid
    else hi=mid
  }
  const f=(distance-distances[lo])/(distances[hi]-distances[lo]||1)
  const a=points[lo],b=points[hi]
  const point=L.latLng(a.lat+(b.lat-a.lat)*f,a.lng+(b.lng-a.lng)*f)
  if(direct || schedule.urbanShapes[schedule.shapeIds[trip.path]])return {point,index,dashed:true}
  const match=nearestRail(point)
  return {point:match.point,index,dashed:!match.track}
}

function selectVehicle({trip,index,midnight}){
  map.closePopup()
  const at=midnight+schedule.paths[trip.path][index][2]
  openJourney({...trip,at,index},serviceBadge(trip.line,trip.number),stopName(trip.destination))
}

let trafficPopup
function chooseVehicle(marker){
  const group=marker.group
  if(group.length===1)return selectVehicle(group[0])
  const list=node('div','')
  list.className='vehicle-list'
  for(const entry of group){
    const {line,number,destination}=entry.trip
    const row=node('button','')
    row.append(serviceBadge(line,number),node('span',stopName(destination)))
    row.onclick=()=>selectVehicle(entry)
    list.append(row)
  }
  trafficPopup=L.popup({maxHeight:230,minWidth:205}).setLatLng(marker.getLatLng()).setContent(list).openOn(map)
  trafficPopup.minute=chosen
}

function drawTraffic(){
  if(trafficPopup && (journey || !enabled('trains') || trafficPopup.minute!==chosen)){
    trafficPopup.remove()
    trafficPopup=null
  }
  const keep=new Set()
  if(!historyMode && !journey && enabled('trains') && trafficIndex.size && tracks.length){
    if(!railCells.size)indexRails()
    const time=trafficTime(),box=map.getBounds().pad(.1)
    const compact=map.getZoom()<11
    const groups=[]
    for(const trip of trafficIndex.values()){
      const {service,start,end}=trip
      if(!matchesService(trip.line))continue
      const mode=schedule.urbanShapes[schedule.shapeIds[trip.path]]
      if(mode && !enabled(mode))continue
      // The service day may be yesterday for a 25:xx departure.
      const day=Math.floor((time-start)/dayMinutes)
      const midnight=day*dayMinutes
      const elapsed=time-midnight
      if(elapsed>=end+(reportedNumbers.get(trip.liveID)||0) || schedule.calendars[service][day-firstDay]!=='1')continue
      const times=trafficTimes(trip,midnight)
      if(elapsed>=times.at(-1)[1])continue
      const {point,index,dashed}=estimatePosition(trip,elapsed,times)
      if(!box.contains(point))continue
      const p=map.latLngToContainerPoint(point)
      const nearby=groups.find(g=>Math.abs(g.p.x-p.x)<(compact?19:56) && Math.abs(g.p.y-p.y)<21)
      const calls=schedule.paths[trip.path]
      const adjusted=times[index][2]!==calls[index][2] || times[index+1][1]!==calls[index+1][1]
      const entry={trip,midnight,index,dashed,adjusted}
      if(nearby)nearby.entries.push(entry)
      else groups.push({point,p,entries:[entry]})
    }
    for(const {point,entries} of groups){
      const {path,line,number,destination}=entries[0].trip
      const single=entries.length===1
      keep.add(path)
      let marker=vehicles.get(path)
      if(!marker){
        const badge=serviceBadge(line,number)
        const title=badge.textContent+' → '+stopName(destination)
        marker=L.marker(point,{title,zIndexOffset:3000,riseOnHover:true,
          icon:L.divIcon({className:'vehicle',html:badge,iconSize:[18,18]})})
          .bindTooltip(()=>node('span',marker.getElement().title),{direction:'top',offset:[0,-12]})
          .on('click',()=>chooseVehicle(marker)).addTo(map)
        vehicles.set(path,marker)
      }else marker.setLatLng(point)
      marker.group=entries
      const el=marker.getElement()
      el.classList.toggle('unknown',entries.every(e=>e.dashed))
      el.classList.toggle('compact',compact && single)
      el.classList.toggle('group',!single)
      el.dataset.count=entries.length
      const source=single && entries[0].adjusted?'Estimate using reported delays':'Estimated position'
      el.title=(single?marker.options.title:entries.length+' services here')+' · '+source
      el.setAttribute('aria-label',el.title)
    }
  }
  for(const [path,marker] of vehicles){
    if(!keep.has(path)){
      marker.remove()
      vehicles.delete(path)
    }
  }
}
setInterval(()=>{
  if(!following || document.hidden || !enabled('trains'))return
  if(journey)updateProgress()
  else drawTraffic()
},5000)
