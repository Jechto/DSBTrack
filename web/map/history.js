// Historical running time uses only consecutive scheduled stops. Each
// direction is a separate series, including where both share a track.
const historyStations=new Set(), historyShapes=new Map()
const rangeControl=$('#history-range'),fromDate=$('#history-from'),toDate=$('#history-to')
const historySummary=$('#history-summary')
const metricControl=$('#history-metric')
let waitNext=''
const waits=new Map()
const historyPopup=L.popup({className:'history-popup',offset:[0,-10],maxWidth:310})
historyPopup.on('remove',()=>{
  historyFocus=null
  requestAnimationFrame(()=>{if(historyMode && !historyFocus)draw()})
})
let historyData,historyLine='ICL',historyLegs=[],historyFocus,historyView,historyBusy=false
const civilMinute=seconds=>{
  const [day,clock]=localClock.format(new Date(seconds*1000)).split(' ')
  return civilDay(day)*dayMinutes+Number(clock.slice(0,2))*60+Number(clock.slice(3))
}
const historyStamp=m=>shortDay.format(Math.floor(m/dayMinutes)*86400000)+' '+hhmm(m%dayMinutes)
const signed=n=>Math.abs(n)<.05?'0.0':(n>0?'+':'')+n.toFixed(1)
const deltaTextColor=n=>n<-.5?'#006746':n>.5?'#ba211c':'#526472'
function historyColor(avg){
  if(avg==null)return '#526675'
  return avg<-.5?'#00875e':avg>.5?'#d43432':'#929fa7'
}
function historyShape(trip,i){
  const calls=schedule.paths[trip.path]
  const key=schedule.shapeIds[trip.path]+'/'+calls[i][0]+'/'+calls[i+1][0]
  if(!historyShapes.has(key)){
    const {points,distances,anchors,direct}=corridor(trip)
    const start=distances.indexOf(anchors[i]),end=distances.lastIndexOf(anchors[i+1])
    const line=points.slice(start,end+1)
    const fallback=line.length<2
    const path=fallback?journeyStops(calls.slice(i,i+2)).map(s=>s.point):line
    historyShapes.set(key,{points:path,bounds:L.latLngBounds(path),direct:direct||fallback})
  }
  return historyShapes.get(key)
}

function historySeries(key,from,to){
  return {key,from,to,planned:0,scheduled:0,forecasts:0,values:[],sum:0,avg:null,
    outside:new Set(),adjusted:0,preview:0,excluded:0,invalid:0,missing:0,lateStarts:0}
}

function addSample(series,sample,operator,adjusted,preview){
  series.scheduled++
  if(!sample){
    series.outside.add(operator)
    return
  }
  series.planned++
  if(sample.reason){
    series[sample.reason]++
    return
  }
  if(adjusted)series.adjusted++
  if(preview)series.preview++
  if(sample.forecast)series.forecasts++
  if(sample.before<=0 && sample.after>0)series.lateStarts++
  series.sum+=sample.delta
  series.values.push(sample.delta)
  series.avg=series.sum/series.values.length
}

// Use the first kilometre of track so express and stopping trains leaving
// on the same line share an arrow even if their next stops differ.
function waitRoute(station,leg){
  if(station.routes.has(leg.to))return station.routes.get(leg.to)
  const origin=L.latLng(leg.points[0])
  const target=leg.points.find(p=>origin.distanceTo(p)>=1000)||leg.points.at(-1)
  const bearing=point=>{
    const vector=map.project(point,16).subtract(map.project(origin,16))
    return Math.atan2(vector.y,vector.x)
  }
  const angle=bearing(target),destination=bearing(leg.points.at(-1))
  // At reversing stations such as Aarhus H, both directions initially
  // leave on the same track. Split them by their onward destinations.
  let group=station.directions.find(d=>Math.cos(d.track-angle)>Math.SQRT1_2 &&
    Math.cos(d.destination-destination)>0)
  if(!group){
    group={...historySeries(station.key,leg.from),angle,track:angle,destination,names:[]}
    station.directions.push(group)
  }
  group.names.push(leg.to)
  const route={...historySeries(station.key,leg.from,leg.to),group}
  station.routes.set(leg.to,route)
  return route
}

function rebuildHistory(){
  historyLegs=[]
  waits.clear()
  historyStations.clear()
  $('#history-span').textContent=''
  const today=Math.floor(now()/dayMinutes)
  const custom=rangeControl.value==='custom'
  const first=Math.max(firstDay,today-30)
  fromDate.min=toDate.min=isoDate(first)
  fromDate.max=toDate.max=isoDate(Math.min(today,lastDay))
  if(custom && (!fromDate.value || !toDate.value || !fromDate.validity.valid ||
                !toDate.validity.valid || fromDate.value>toDate.value)){
    historySummary.textContent='Choose valid dates in chronological order.'
    historyPopup.remove()
    return draw()
  }
  const since=custom?civilDay(fromDate.value)*dayMinutes:
    civilMinute(Date.now()/1000-Number(rangeControl.value)*86400)
  const until=custom?(civilDay(toDate.value)+1)*dayMinutes-1:now()
  // The timetable determines which sections exist, even before the first
  // recorded call or after the last update of a local snapshot.
  const lo=Math.max(since,first*dayMinutes)
  const hi=Math.min(until,now())
  const feeds={'785':historyData,...historyData?.regional}
  const windows={}
  let feedStart=Infinity,feedEnd=-Infinity
  for(const [id,feed] of Object.entries(feeds)){
    if(!feed?.first || (historyLine==='S')!==(id==='801'))continue
    if(historyLine!=='RE' && historyLine!=='S' && id!=='785')continue
    const start=Math.max(lo,civilMinute(feed.first)),end=Math.min(hi,civilMinute(feed.last))
    if(start>end)continue
    windows[id]={start,end}
    feedStart=Math.min(feedStart,start)
    feedEnd=Math.max(feedEnd,end)
  }
  const legs=new Map()
  // Use the map's service classes, including regional routes with numeric
  // line codes. A train number is only required to match a delay report.
  const trips=Array.from(trafficIndex.values()).filter(t=>filterClass(t.line)===historyLine)
  const waitsOnly=metricControl.value==='wait',combined=metricControl.value==='both'
  const intervals=combined?[false,true]:[waitsOnly]
  let count=0,waitCount=0,forecastCount=0,previews=0,maxGap=0
  for(let day=Math.floor(lo/dayMinutes)-1;day<=Math.floor(hi/dayMinutes);day++){
    const active=trips.filter(t=>schedule.calendars[t.service][day-firstDay]==='1')
    const reports=historyReports(active,schedule,feeds,isoDate(day))
    const seen=new Set()
    for(const trip of active){
      const {path,number}=trip
      const dataset=historyDataset(trip.line),period=windows[dataset]
      const report=reports.get(trip)
      const calls=schedule.paths[path]
      for(const stationWaits of intervals)for(let i=0;i<calls.length-1;i++){
        const [a,inTime,dep]=calls[i],[b,arr]=calls[i+1]
        const src=schedule.locations[a],dst=schedule.locations[b]
        const key=src[3]+'/'+dst[3]
        const start=stationWaits && i>0?inTime:dep,end=stationWaits?dep:arr
        if(start==null || end==null || end<start || day*dayMinutes+start<lo || day*dayMinutes+end>hi)continue
        const id=dataset+'/'+(number||'path'+path)+'/'+(stationWaits?src[3]:key)+'/'+start+'/'+end
        if(seen.has(id))continue
        seen.add(id)
        let leg=legs.get(key)
        if(!leg){
          const shape=historyShape(trip,i)
          const from=schedule.stationNames[a]||stopName(src[0]),to=schedule.stationNames[b]||stopName(dst[0])
          leg={...shape,...historySeries(key,from,to)}
          legs.set(key,leg)
          historyStations.add(from)
          historyStations.add(to)
        }
        if(stationWaits && i===0)continue
        const covered=period && day*dayMinutes+start>=period.start && day*dayMinutes+end<=period.end
        const sample=covered?(stationWaits?historyWait(report,src[3],inTime,dep):
          historyPair(report,src[3],dep,dst[3],arr)):null
        const record=series=>addSample(series,sample,historyOperators[dataset],report?.adjusted,feeds[dataset]?.preview)
        if(stationWaits){
          if(!waits.has(leg.from))waits.set(leg.from,{...historySeries(leg.from,leg.from),
            center:L.latLng(src[2],src[1]),routes:new Map(),directions:[]})
          const station=waits.get(leg.from)
          const route=waitRoute(station,leg)
          record(station)
          record(route)
          record(route.group)
        }else record(leg)
        if(!sample || sample.reason)continue
        if(feeds[dataset].preview){
          previews++
          maxGap=Math.max(maxGap,feeds[dataset].maxGap||0)
        }
        if(sample.forecast)forecastCount++
        if(stationWaits)waitCount++
        else count++
      }
    }
  }
  historyLegs=[...legs.values()].filter(l=>waitsOnly||l.scheduled).sort((a,b)=>a.values.length-b.values.length)
  for(const station of waits.values()){
    for(const d of station.directions){
      if(station.directions.some(other=>other!==d && Math.cos(other.track-d.track)>Math.SQRT1_2))
        d.angle=d.destination
    }
    station.directions.sort((a,b)=>Math.cos(a.angle)-Math.cos(b.angle))
    for(const d of station.directions){
      d.names.sort()
      d.id='via:'+d.names.join('|')
      d.label='Towards '+d.names.join(' / ')
    }
  }
  const series=waitsOnly?[...waits.values()]:historyLegs
  const missing=series.filter(l=>l.avg==null).length
  if(historyData)historySummary.textContent=combined
    ?count.toLocaleString('en-GB')+' sections travelled · '+waitCount.toLocaleString('en-GB')+' station stops · '+forecastCount.toLocaleString('en-GB')+' using forecasts'
    :series.length
    ?(waitsOnly?waitCount:count).toLocaleString('en-GB')+(waitsOnly?' stops · ':' runs · ')+forecastCount.toLocaleString('en-GB')+' using forecasts · '+
      missing+'/'+series.length+(waitsOnly?' stations':' sections')+' without data'
    :'No scheduled stops in this range.'
  $('#history-span').textContent=feedStart<=feedEnd
    ?historyStamp(feedStart)+' – '+historyStamp(feedEnd)+' · Copenhagen'+
      (previews?' · '+previews+' via Transitous preview':'')+
      (maxGap?' · Longest sample gap '+Math.ceil(maxGap/60)+' min':'')
    :'No feed coverage in this range'
  const focused=waits.get(historyFocus)||historyLegs.find(l=>l.key===historyFocus)
  if(focused)historyPopup.setContent(historyDetails(focused))
  else historyPopup.remove()
  draw()
}

function showHistoryLeg(leg,at,direction=''){
  waitNext=direction
  historyFocus=leg.key
  historyPopup.options.autoPanPaddingTopLeft=L.point(12,$('#history-controls').getBoundingClientRect().bottom+10)
  historyPopup.options.autoPanPaddingBottomRight=L.point(innerWidth<440?10:73,24)
  historyPopup.setLatLng(at).setContent(historyDetails(leg)).openOn(map)
  draw()
}

// Reports use whole minutes. Keep zero separate so a bin never mixes
// time gained with time lost, even when a long delay widens the range.
function historyHistogram(sorted){
  const left=Math.max(0,-sorted[0]),right=Math.max(0,sorted.at(-1))
  let step=1
  const size=()=>Math.ceil(left/step)+1+Math.ceil(right/step)
  if(size()>9){
    step=Math.ceil((left+right)/5)
    while(size()>6)step++
  }
  const first=-Math.ceil(left/step)
  const counts=Array(size()).fill(0)
  for(const v of sorted)counts[Math.sign(v)*Math.ceil(Math.abs(v)/step)-first]++
  const chart=node('div','')
  chart.className='history-chart'
  chart.setAttribute('role','img')
  const peak=Math.max(...counts),labels=[]
  const sign=v=>v>0?'+'+v:v<0?'−'+Math.abs(v):'0'
  counts.forEach((count,i)=>{
    const bin=first+i
    const near=bin===0?0:(Math.abs(bin)-1)*step+1
    const far=Math.abs(bin)*step
    const label=near===far?sign(bin):bin<0?sign(-far)+'…'+sign(-near):sign(near)+'–'+far
    const column=node('div','')
    column.title=label+' min · '+count+(count===1?' train':' trains')
    labels.push(column.title)
    const bar=node('i','')
    bar.style.background=historyColor(bin)
    column.style.setProperty('--height',(count?Math.max(2,52*count/peak):0)+'px')
    column.append(node('strong',count||''),bar,node('span',label))
    chart.append(column)
  })
  chart.setAttribute('aria-label',labels.join(', '))
  return chart
}

function historyDetails(leg){
  const stationWaits=!!leg.routes
  const historyDetail=node('div','')
  historyDetail.id='history-detail'
  const service=$('#history-lines [aria-pressed=true]').textContent
  historyDetail.append(node('small',service+(stationWaits?' · STATION WAIT':' · DELAY HISTORY')),
    node('b',stationWaits?leg.from:leg.from+' → '+leg.to))
  if(stationWaits){
    const station=leg
    const select=document.createElement('select')
    select.setAttribute('aria-label','Direction or next stop')
    select.add(new Option('All directions',''))
    for(const d of station.directions){
      select.add(new Option(d.label,d.id))
      if(d.names.length>1)for(const name of d.names)select.add(new Option('Next stop → '+name,name))
    }
    if(![...select.options].some(o=>o.value===waitNext))waitNext=''
    select.value=waitNext
    select.onchange=()=>{
      waitNext=select.value
      historyPopup.setContent(historyDetails(station))
      draw()
    }
    historyDetail.append(select)
    if(waitNext)leg=station.directions.find(d=>d.id===waitNext)||station.routes.get(waitNext)
  }
  const n=leg.values.length
  function stat(label,value,delta,kind){
    const row=node('div',label)
    row.className='history-stat'
    if(kind)row.classList.add(kind)
    const result=node('strong',value)
    if(delta!=null)result.style.color=deltaTextColor(delta)
    row.append(result)
    historyDetail.append(row)
  }
  stat('Scheduled trains',leg.scheduled,null,'history-total')
  stat('Included with both times',n,null,'history-included')
  if(leg.forecasts){
    stat('Both times recorded',n-leg.forecasts,null,'history-sub')
    stat('Estimated departure or arrival',leg.forecasts,null,'history-sub')
  }
  if(leg.missing)stat('Missing departure or arrival time',leg.missing)
  if(leg.excluded)stat('Cancelled or flagged',leg.excluded)
  if(leg.invalid)stat(stationWaits?'Invalid station times':'Invalid travel time',leg.invalid)
  if(leg.outside.size)stat('Outside recorded period · '+[...leg.outside].join(', '),leg.scheduled-leg.planned)
  if(leg.preview)historyDetail.append(node('div',leg.preview+' included via Transitous preview'))
  if(leg.adjusted)historyDetail.append(node('div',leg.adjusted+' included via NT timetable matching'))
  if(n){
    const sorted=leg.values.slice().sort((a,b)=>a-b)
    const median=(sorted[Math.floor((n-1)/2)]+sorted[Math.floor(n/2)])/2
    const sd=n>1?Math.sqrt(sorted.reduce((sum,v)=>sum+(v-leg.avg)**2,0)/(n-1)):null
    const title=node('div',stationWaits?'Wait vs schedule (min)':'Net delay per train (min)')
    title.className='history-chart-title'
    title.append(node('span',n+(n===1?' train':' trains')))
    historyDetail.append(title,node('div',stationWaits?'Departure delay − arrival delay':'Arrival delay − departure delay'),historyHistogram(sorted))
    if(stationWaits){
      stat('Arrived early or on time, left late',leg.lateStarts+' / '+n)
      historyDetail.append(node('div','Early arrivals can increase the wait even when the train leaves on time.'))
    }
    stat('Mean',signed(leg.avg)+' min',leg.avg)
    stat('Median',signed(median)+' min',median)
    stat('Standard deviation',sd==null?'Need 2 runs':sd.toFixed(2)+' min')
  }else historyDetail.append(node('div','No net delay to calculate.'))
  const opposite=stationWaits && waitNext && waits.get(historyFocus).directions.length===2 &&
    waits.get(historyFocus).directions.find(d=>d!==(leg.group||leg) && Math.cos(d.angle-(leg.group||leg).angle)<0)
  const reverse=opposite || (!stationWaits && historyLegs.find(l=>l.from===leg.to && l.to===leg.from))
  if(reverse){
    const swap=node('button','⇄ Reverse direction · '+(reverse.avg==null?'No data':signed(reverse.avg)+' min'))
    swap.className='history-reverse'
    swap.onclick=event=>{
      // Replacing the button detaches it before Leaflet checks the click target.
      event.stopPropagation()
      if(opposite)showHistoryLeg(waits.get(historyFocus),historyPopup.getLatLng(),opposite.id)
      else showHistoryLeg(reverse,historyPopup.getLatLng())
    }
    historyDetail.append(swap)
  }
  return historyDetail
}

// Put each direction on its right in screen space, independent of zoom.
function historyLane(points,gap){
  const path=L.LineUtil.simplify(points.map(p=>map.latLngToLayerPoint(p)),1.2)
  const lane=path.map((p,i)=>{
    const a=path[i-1]||p,b=path[i+1]||p
    const dx=b.x-a.x,dy=b.y-a.y,scale=gap/(Math.hypot(dx,dy)||1)
    return L.point(p.x-dy*scale,p.y+dx*scale)
  })
  // Taper both directions into the stop. A transition from a solid leg
  // to a wider-spaced dashed leg must not leave a gap at the platform.
  for(const [i,j] of [[0,1],[path.length-1,path.length-2]]){
    if(!path[j])continue
    const delta=path[j].subtract(path[i])
    lane[i]=lane[i].add(delta.multiplyBy(Math.min(.3,gap/(Math.hypot(delta.x,delta.y)||1))))
  }
  return [path[0],...lane,path.at(-1)].map(p=>map.layerPointToLatLng(p))
}
function showHistoryDetails(stops,stationNames){
  if(map.getZoom()<11)return false
  // Count distinct stations in the viewport before label collision checks.
  // Leave room for the two travel arrows between neighbouring stations.
  const viewport=map.getBounds(),size=map.getSize()
  const limit=Math.max(3,Math.min(16,Math.floor(size.x*size.y/85000)))
  const names=new Set()
  for(const s of stops){
    if(viewport.contains(s.center))names.add(s.from)
  }
  if(metricControl.value!=='wait'){
    for(const s of stations){
      if(stationNames.has(s.name) && viewport.contains(s.center))names.add(s.name)
    }
  }
  return names.size<=limit
}

function drawHistory(){
  const z=map.getZoom(),bounds=map.getBounds().pad(.1)
  const weight=z<8?3:z<10?5:7
  const dataOnly=enabled('history-data-only')
  const labelMode=$('#history-layers input:checked[type=radio]').value
  const showLabels=labelMode!=='none'
  const waitOnly=metricControl.value==='wait'
  const visible=historyLegs.filter(l=>bounds.intersects(l.bounds) && (!dataOnly ||
    (waitOnly?waits.get(l.from)?.routes.get(l.to)?.avg:l.avg)!=null))
  const stationNames=dataOnly?new Set(visible.flatMap(l=>[l.from,l.to])):historyStations
  const stops=[...waits.values()].filter(s=>bounds.contains(s.center)&&(!dataOnly||s.avg!=null))
  const detailed=labelMode==='auto' && showHistoryDetails(stops,stationNames)
  const waitTitle=(name,direction,avg)=>name+' · '+direction+' · Mean station wait vs schedule · '+
    (avg==null?'No data':signed(avg)+' min')
  function drawWaits(labels,onRail=()=>false){
    const size=map.getSize()
    for(const el of document.querySelectorAll('header,#history-controls,#history-key,nav')){
      const {x,y,width,height}=el.getBoundingClientRect()
      labels.push({x:x+width/2,y:y+height/2,w:width/2,h:height/2})
    }
    stops.sort((a,b)=>Number(b.from===historyFocus)-Number(a.from===historyFocus)||b.scheduled-a.scheduled)
    const dots=stops.map(s=>map.latLngToContainerPoint(s.center))
    for(const station of stops){
      const {avg,center,from}=station
      const open=()=>showHistoryLeg(station,center)
      const text=waitTitle(from,'All directions',avg)
      const selected=historyFocus===from
      const plain=!detailed && metricControl.value==='both'
      L.circleMarker(center,{radius:selected?9:plain?3:detailed?7:5,color:plain||selected?'#112e40':'white',
        weight:plain?1.5:2,fillColor:plain?'white':historyColor(avg),fillOpacity:1,
        dashArray:!plain && avg==null?'3 2':null,bubblingMouseEvents:false})
        .bindTooltip(node('span',text)).on('click',open).addTo(overlay)
      if(!showLabels)continue
      const p=map.latLngToContainerPoint(center)
      const directions=station.directions.filter(d=>!dataOnly||d.avg!=null)
      const cols=Math.min(2,directions.length)
      const w=Math.ceil(Math.max(labelMeasure.measureText(from).width+18,detailed?124:0)/2)
      const h=detailed?18+12*Math.ceil(directions.length/cols):10
      const positions=[[0,-h-12],[0,h+12],[w+12,0],[-w-12,0]].map(d=>p.add(d))
        .filter(q=>q.x>w && q.x<size.x-w && q.y>h && q.y<size.y-h-35 &&
          !dots.some(d=>Math.abs(q.x-d.x)<w+8 && Math.abs(q.y-d.y)<h+8) &&
          !labels.some(l=>Math.abs(q.x-l.x)<w+l.w+5 && Math.abs(q.y-l.y)<h+l.h+5))
      const pos=positions.find(q=>!onRail(q,w,h))||positions[0]
      if(!pos)continue
      labels.push({x:pos.x,y:pos.y,w,h})
      if(!detailed){
        const name=node('span',from)
        name.title=text
        badge(center,name,'history-station',[w-3+p.x-pos.x,h+p.y-pos.y],open)
        continue
      }
      const tag=node('div','')
      tag.style.width=2*w+'px'
      tag.style.gridTemplateColumns='repeat('+cols+',1fr)'
      const heading=node('span',from)
      heading.title=text
      heading.append(node('small','Station Wait Δ - min'))
      tag.append(heading)
      for(const d of directions){
        const button=node('button',d.avg==null?'N/A':signed(d.avg))
        const arrow=node('b','➜')
        arrow.style.transform='rotate('+d.angle+'rad)'
        button.prepend(arrow)
        button.style.color=deltaTextColor(d.avg)
        button.title=waitTitle(from,d.label,d.avg)
        button.setAttribute('aria-label',button.title)
        button.setAttribute('aria-pressed',String(selected && (waitNext===d.id||station.routes.get(waitNext)?.group===d)))
        button.onclick=e=>{
          e.stopPropagation()
          showHistoryLeg(station,center,d.id)
        }
        tag.append(button)
      }
      badge(center,tag,'history-station history-wait',[w+p.x-pos.x,h+p.y-pos.y],open)
    }
  }
  if(waitOnly){
    for(const leg of visible)L.polyline(leg.points,{weight:3,color:'#637e89',opacity:.5,interactive:false}).addTo(overlay)
    return drawWaits([])
  }
  const measured=visible.filter(l=>l.avg!=null)
  const lines=visible.map(leg=>{
    // Reserve an outer lane only where a measured service can cover a
    // dashed one. Keep unreported regional corridors close to the track.
    const shared=leg.avg==null && measured.some(l=>l.bounds.contains(leg.points[Math.floor(leg.points.length/2)]))
    return {leg,line:historyLane(leg.points,weight*.6+1+(shared?weight+2:0))}
  }).sort((a,b)=>Number(a.leg.avg==null)-Number(b.leg.avg==null))
  const focus=lines.find(x=>x.leg.key===historyFocus)
  if(focus)lines.push(...lines.splice(lines.indexOf(focus),1))
  for(const {leg,line} of lines){
    const selected=leg.key===historyFocus
    const empty=leg.avg==null
    const w=empty?Math.max(3,weight-1):weight
    const dashArray=empty?'7 6':leg.direct?'5 5':null
    L.polyline(line,{weight:w+(selected?5:2),color:selected?'#112e40':'white',dashArray,lineCap:'butt',interactive:false,opacity:.95}).addTo(overlay)
    const title=leg.from+' → '+leg.to+' · '+(empty?'No data':leg.both===leg.values.length?'0.0 min · Timetable only':signed(leg.avg)+' min · '+leg.values.length+' runs')
    L.polyline(line,{color:historyColor(leg.avg),opacity:1,weight:w,dashArray,lineCap:dashArray?'butt':'round',bubblingMouseEvents:false})
      .bindTooltip(node('span',title),{sticky:true}).on('click',e=>showHistoryLeg(leg,e.latlng)).addTo(overlay)
  }
  // Keep the railway visible even where several short legs fit under
  // one label. Index the visible lanes in small screen-space cells.
  const occupied=[],rail=new Set(),size=map.getSize()
  const clip=L.bounds([-50,-30],[size.x+50,size.y+30])
  for(const entry of lines){
    const screen=entry.screen=entry.line.map(p=>map.latLngToContainerPoint(p))
    for(let i=1;i<screen.length;i++){
      const segment=L.LineUtil.clipSegment(screen[i-1],screen[i],clip)
      if(!segment)continue
      const [a,b]=segment,steps=Math.max(1,Math.ceil(a.distanceTo(b)/4))
      for(let j=0;j<=steps;j++){
        const x=Math.floor((a.x+(b.x-a.x)*j/steps)/6)
        const y=Math.floor((a.y+(b.y-a.y)*j/steps)/6)
        rail.add(y*100000+x)
      }
    }
  }
  function onRail(p,w,h){
    for(let y=Math.floor((p.y-h)/6);y<=Math.floor((p.y+h)/6);y++)
      for(let x=Math.floor((p.x-w)/6);x<=Math.floor((p.x+w)/6);x++)
        if(rail.has(y*100000+x))return true
    return false
  }
  function reserve(p,w,h){
    if(occupied.some(r=>Math.abs(p.x-r.x)<w+r.w && Math.abs(p.y-r.y)<h+r.h))return false
    if(p.x<w||p.x>size.x-w||p.y<h||p.y>size.y-h-35||onRail(p,w,h))return false
    occupied.push({x:p.x,y:p.y,w,h})
    return true
  }
  if(metricControl.value==='both')drawWaits(occupied,onRail)
  for(const s of stations){
    if(waits.has(s.name) && (!dataOnly||waits.get(s.name).avg!=null))continue
    if(!stationNames.has(s.name)||!bounds.contains(s.center))continue
    L.circleMarker(s.center,{radius:3,color:'#183949',weight:1.5,fillColor:'white',fillOpacity:1,interactive:false}).addTo(overlay)
    if(!showLabels)continue
    const pt=map.latLngToContainerPoint(s.center)
    const width=labelMeasure.measureText(s.name).width/2+9
    const pad=weight*2+9
    const candidates=[[width+pad,0],[-width-pad,0],[0,-pad-13],[0,pad+13]]
    const shift=candidates.find(([dx,dy])=>reserve(pt.add([dx,dy]),width,13))
    if(!shift)continue
    badge(s.center,s.name,'history-station',[width-3-shift[0],10-shift[1]],()=>choose(s))
  }
  if(!showLabels)return
  for(const {leg,line,screen} of lines.reverse()){
    if(line.length<2)continue
    const empty=leg.avg==null
    if(empty && leg.key!==historyFocus && screen[0].distanceTo(screen.at(-1))<62)continue
    // Alternate label positions so the opposite direction has room too.
    const w=detailed?47:empty?43:29,h=detailed?20:12
    let label
    for(const fraction of [.38,.62,.5,.25,.75,.12,.88]){
      const mid=Math.max(1,Math.floor(line.length*fraction))
      const p=screen[mid],q=screen[mid-1]
      if(p.x<30||p.y<20||p.x>size.x-30||p.y>size.y-30)continue
      const dir=p.subtract(q)
      const len=Math.hypot(dir.x,dir.y)
      if(!len)continue
      const offset=(Math.abs(dir.y)*w+Math.abs(dir.x)*h)/len+8
      const pos=p.add(L.point(-dir.y,dir.x).multiplyBy(offset/len))
      if(!reserve(pos,w,h))continue
      label={dir,pos}
      break
    }
    if(!label)continue
    const {dir,pos}=label
    const tag=node('span',empty?'No data':signed(leg.avg))
    const arrow=node('b','➜')
    arrow.style.transform='rotate('+Math.atan2(dir.y,dir.x)+'rad)'
    tag.prepend(arrow)
    tag.style.color=deltaTextColor(leg.avg)
    const content=node('div','')
    if(detailed)content.append(node('small','Travel time Δ'))
    content.append(tag)
    content.title=leg.from+' → '+leg.to+' · Mean travel time vs schedule · '+(empty?'No data':signed(leg.avg)+' min')
    const at=map.containerPointToLatLng(pos)
    badge(at,content,'history-value',[w-3,h-1],()=>showHistoryLeg(leg,at))
  }
}

async function loadHistory(){
  if(historyBusy)return
  historyBusy=true
  if(!historyData)historySummary.textContent='Loading time reports…'
  try{
    const response=await fetch('history.json',{cache:'no-cache',signal:AbortSignal.timeout(20000)})
    if(!response.ok)throw Error(response.statusText)
    historyData=await response.json()
  }catch{
    if(!historyData)historySummary.textContent='History unavailable. Waiting for the delay feed.'
  }finally{historyBusy=false}
  if(historyMode)rebuildHistory()
}
function switchHistory(on){
  historyMode=on
  document.body.classList.toggle('history-mode',on)
  $('#history-controls').hidden=!on
  $('#history-key').hidden=!on||!enabled('history-legend')
  $('#history-toggle').setAttribute('aria-pressed',String(on))
  map.closePopup()
  toggle(false)
  if(on){
    historyView={center:map.getCenter(),zoom:map.getZoom()}
    clearStation()
    if(map.getZoom()>10)map.setZoom(8,{animate:false})
    if(!fromDate.value)fromDate.value=isoDate(Math.floor(now()/dayMinutes)-6)
    if(!toDate.value)toDate.value=isoDate(Math.floor(now()/dayMinutes))
    rebuildHistory()
    loadHistory()
  }else{
    map.setView(historyView.center,historyView.zoom,{animate:false})
    draw()
  }
}
$('#history-legend').onchange=e=>{$('#history-key').hidden=!e.target.checked}
$('#history-data-only').onchange=()=>historyPopup.remove()
$('#history-toggle').onclick=()=>switchHistory(!historyMode)
$('#history-close').onclick=()=>switchHistory(false)
for(const button of $('#history-lines').children)button.onclick=()=>{
  historyLine=button.value
  for(const b of $('#history-lines').children)b.setAttribute('aria-pressed',String(b===button))
  historyFocus=null
  rebuildHistory()
}
metricControl.onchange=()=>{
  const travel=metricControl.value==='travel'
  historyFocus=null
  $('#history-key b').textContent=travel?'Time added between stops · min':
    metricControl.value==='both'?'Track delays + station waits · min':'Mean wait vs schedule · min'
  $('.history-scale span:first-child').textContent=travel?'Faster':'Shorter'
  $('.history-scale span:nth-child(3)').textContent=travel?'Slower':'Longer'
  rebuildHistory()
}
rangeControl.onchange=()=>{
  $('#history-dates').hidden=rangeControl.value!=='custom'
  rebuildHistory()
}
fromDate.onchange=toDate.onchange=rebuildHistory
setInterval(()=>{if(historyMode && !document.hidden)loadHistory()},60000)
