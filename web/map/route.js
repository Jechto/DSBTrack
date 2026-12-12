// Match the published corridor to nearby in-service rails. This is a visual
// approximation: a timetable shape does not identify a reserved track.
const railCells=new Map()
const cellKey=(x,y)=>x*100000+y
function indexRails(){
  for(const track of tracks){
    if(track.side)continue
    for(let i=1;i<track.points.length;i++){
      const a=track.points[i-1],b=track.points[i]
      const segment={track,i,a,b}
      for(let x=Math.floor(Math.min(a.lng,b.lng)*250);x<=Math.floor(Math.max(a.lng,b.lng)*250);x++){
        for(let y=Math.floor(Math.min(a.lat,b.lat)*250);y<=Math.floor(Math.max(a.lat,b.lat)*250);y++){
          const key=cellKey(x,y)
          if(!railCells.has(key))railCells.set(key,[])
          railCells.get(key).push(segment)
        }
      }
    }
  }
}

const railMatchMeters=50
function nearestRail(point,previous){
  const scale=Math.cos(point.lat*Math.PI/180)
  const latMargin=railMatchMeters/111320,lngMargin=latMargin/scale
  let best=Infinity,match={point}
  for(let x=Math.floor((point.lng-lngMargin)*250);x<=Math.floor((point.lng+lngMargin)*250);x++){
    for(let y=Math.floor((point.lat-latMargin)*250);y<=Math.floor((point.lat+latMargin)*250);y++){
      for(const {track,i,a,b} of railCells.get(cellKey(x,y))||[]){
        const dx=(b.lng-a.lng)*scale,dy=b.lat-a.lat
        const u=(point.lng-a.lng)*scale,v=point.lat-a.lat
        const fraction=Math.max(0,Math.min(1,(u*dx+v*dy)/(dx*dx+dy*dy||1)))
        // Prefer continuing along one rail when parallel tracks are equally close.
        const distance=Math.hypot(u-dx*fraction,v-dy*fraction)*111320
        const score=distance+(previous && previous!==track?5:0)
        if(distance>railMatchMeters || score>=best)continue
        best=score
        match={track,i,point:L.latLng(a.lat+fraction*dy,a.lng+fraction*dx/scale)}
      }
    }
  }
  return match
}

function journeyRoute(path,stops,bus){
  const shape=schedule.shapes[schedule.shapeIds[path]]
  const fallback=stops.map(s=>s.point)
  if(bus||!shape||shape.length<3)return measureRoute([{points:fallback,dashed:true}],stops,true)
  if(schedule.urbanShapes[schedule.shapeIds[path]]){
    return measureRoute([{points:shape.map(latlng),dashed:true}],stops)
  }
  if(!railCells.size)indexRails()
  const parts=[]
  let previous,part
  function add(point){
    const next=nearestRail(point,previous?.track)
    if(!part){
      part=[next.point]
      parts.push({points:part})
    }else{
      const dashed=!previous.track || !next.track
      if(part.length===1)parts.at(-1).dashed=dashed
      else if(parts.at(-1).dashed!==dashed){
        part=[previous.point]
        parts.push({points:part,dashed})
      }
      if(next.track && previous.track===next.track){
        const step=Math.sign(next.i-previous.i)
        for(let j=previous.i;j!==next.i;j+=step){
          part.push(next.track.points[step>0?j:j-1])
        }
      }
      part.push(next.point)
    }
    previous=next
  }
  let a=latlng(shape[0])
  add(a)
  for(const coord of shape.slice(1)){
    const b=latlng(coord),distance=a.distanceTo(b)
    const interpolate=f=>L.latLng(a.lat+(b.lat-a.lat)*f,a.lng+(b.lng-a.lng)*f)
    // Long straight rails can have widely spaced shape points. Check the
    // corridor before treating a sparse stretch as a stop-to-stop link.
    let gap=false
    if(distance>1500){
      const probes=Math.ceil(distance/300)
      for(let i=1;i<probes;i++){
        if(!nearestRail(interpolate(i/probes)).track){
          gap=true
          break
        }
      }
    }
    if(gap){
      const start=previous.point
      previous=part=null
      add(b)
      parts.splice(-1,0,{points:[start,previous.point],dashed:true})
    }else{
      const steps=Math.ceil(distance/65)
      for(let i=1;i<=steps;i++){
        add(interpolate(i/steps))
      }
    }
    a=b
  }
  return measureRoute(parts.filter(p=>p.points.length>1),stops)
}

// Measure once per trip. Anchor each stop in travel order so the clock
// interpolates distance between calls, excluding scheduled dwell time.
function measureRoute(parts,stops,direct=false){
  let total=0
  const samples=[]
  for(const part of parts){
    part.distances=part.points.map((point,i)=>{
      if(i)total+=point.distanceTo(part.points[i-1])
      samples.push({point,distance:total})
      return total
    })
  }
  let start=0
  stops.forEach((stop,i)=>{
    if(direct){stop.distance=parts[0].distances[i];return}
    if(!i){stop.distance=0;return}
    if(i===stops.length-1){stop.distance=total;return}
    let best=Infinity
    for(let j=start;j<samples.length;j++){
      const {lat,lng}=samples[j].point
      const error=(lat-stop.point.lat)**2+(.56*(lng-stop.point.lng))**2
      if(error<best){best=error;start=j}
    }
    stop.distance=samples[start].distance
  })
  return {parts,total}
}

// Keep scheduled calls intact for matching reports and displaying the board.
// Both the overview marker and the selected route use this same clock.
function movementTimes(calls,number,midnight){
  if(!number || !reportedNumbers.has(number))return calls
  let previous
  return calls.map(([id,a,d],i)=>{
    let arrival=i?a+delay(number,id,midnight+a,'a'):a
    if(i && arrival<=previous){
      // A partial update can put the next arrival before the last departure.
      // Keep the scheduled running time until a usable arrival is available.
      arrival=previous+Math.max(0,a-calls[i-1][2])
    }
    let departure=d
    if(i<calls.length-1)departure+=delay(number,id,midnight+d,'d')
    if(i && departure!=null)departure=Math.max(arrival,departure)
    previous=departure
    return [id,arrival,departure]
  })
}

function legAt(calls,time){
  let index=0
  while(index<calls.length-2 && time>=calls[index+1][1])index++
  const start=calls[index][2],end=calls[index+1][1]
  const fraction=time>=end?1:time<=start?0:(time-start)/(end-start)
  return {index,fraction}
}

function drawRoute(route,zoom,linked=false){
  const weight=Math.max(5,Math.min(12,zoom-5))
  const color=linked?'#7054b8':'#df421c'
  for(const part of route.parts){
    const style={interactive:false,smoothFactor:.6,dashArray:part.dashed?'9 10':null}
    L.polyline(part.points,{...style,color:'white',opacity:.9,weight:weight+3}).addTo(overlay)
    L.polyline(part.points,{...style,color:linked?'#c2b5e5':'#ebaa89',weight}).addTo(overlay)
    part.fill=L.polyline([],{...style,color,weight}).addTo(overlay)
  }
  route.tip=L.circleMarker(route.parts[0].points[0],{interactive:false,radius:weight/2+4,
    color:'white',weight:2,fillColor:color,fillOpacity:1})
}

function updateProgress(){
  const time=trafficTime()-journey.midnight
  for(const link of journey.linked){
    link.progress.textContent=fillRoute(link,time)+'% estimated'
  }
  $('#trip-progress').textContent='Estimated progress · '+fillRoute(journey,time)+'%'
}

function fillRoute({stops,route,times},time){
  const {index,fraction}=legAt(times,time)
  const distance=stops[index].distance+fraction*(stops[index+1].distance-stops[index].distance)
  const percent=route.total?Math.round(distance/route.total*100):0
  overlay.removeLayer(route.tip)
  for(const {points,distances,fill,dashed} of route.parts){
    if(distance<distances[0])fill.setLatLngs([])
    else if(distance>=distances.at(-1))fill.setLatLngs(points)
    else{
      const i=distances.findIndex(d=>d>distance)
      const f=(distance-distances[i-1])/(distances[i]-distances[i-1])
      const a=points[i-1],b=points[i]
      const tip=L.latLng(a.lat+(b.lat-a.lat)*f,a.lng+(b.lng-a.lng)*f)
      fill.setLatLngs([...points.slice(0,i),tip])
      if(enabled('trains'))route.tip.setStyle({dashArray:dashed?'4 4':null,weight:dashed?3:2}).setLatLng(tip).addTo(overlay)
    }
  }
  return percent
}
