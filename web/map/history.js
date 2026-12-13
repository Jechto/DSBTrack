// Historical running time uses only consecutive scheduled stops. Each
// direction is a separate series, including where both share a track.
const historyStations=new Set(), historyShapes=new Map()
const rangeControl=$('#history-range'),fromDate=$('#history-from'),toDate=$('#history-to')
const historySummary=$('#history-summary')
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
const signed=n=>(n>0?'+':'')+n.toFixed(1)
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

function rebuildHistory(){
  historyLegs=[]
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
  let count=0,forecastCount=0,previews=0,maxGap=0
  for(let day=Math.floor(lo/dayMinutes)-1;day<=Math.floor(hi/dayMinutes);day++){
    const active=trips.filter(t=>schedule.calendars[t.service][day-firstDay]==='1')
    const reports=historyReports(active,schedule,feeds,isoDate(day))
    const seen=new Set()
    for(const trip of active){
      const {path,number}=trip
      const dataset=historyDataset(trip.line),period=windows[dataset]
      const report=reports.get(trip)
      const calls=schedule.paths[path]
      for(let i=0;i<calls.length-1;i++){
        const [a,,dep]=calls[i],[b,arr]=calls[i+1]
        if(dep==null || arr==null || arr<dep || day*dayMinutes+dep<lo || day*dayMinutes+arr>hi)continue
        const src=schedule.locations[a],dst=schedule.locations[b]
        const key=src[3]+'/'+dst[3]
        const id=dataset+'/'+(number||'path'+path)+'/'+key+'/'+dep+'/'+arr
        if(seen.has(id))continue
        seen.add(id)
        let leg=legs.get(key)
        if(!leg){
          const shape=historyShape(trip,i)
          const from=schedule.stationNames[a]||stopName(src[0]),to=schedule.stationNames[b]||stopName(dst[0])
          leg={...shape,key,from,to,planned:0,scheduled:0,forecasts:0,values:[],sum:0,avg:null,
            outside:new Set(),adjusted:0,preview:0,excluded:0,invalid:0,missing:0}
          legs.set(key,leg)
          historyStations.add(from)
          historyStations.add(to)
        }
        leg.scheduled++
        if(!period || day*dayMinutes+dep<period.start || day*dayMinutes+arr>period.end){
          leg.outside.add(historyOperators[dataset])
          continue
        }
        leg.planned++
        const {reason,delta,forecast}=historyPair(report,src[3],dep,dst[3],arr)
        if(reason){
          leg[reason]++
          continue
        }
        if(report.adjusted)leg.adjusted++
        if(feeds[dataset].preview){
          leg.preview++
          previews++
          maxGap=Math.max(maxGap,feeds[dataset].maxGap||0)
        }
        if(forecast){
          leg.forecasts++
          forecastCount++
        }
        leg.sum+=delta
        leg.values.push(delta)
        leg.avg=leg.sum/leg.values.length
        count++
      }
    }
  }
  historyLegs=[...legs.values()].sort((a,b)=>a.values.length-b.values.length)
  const missing=historyLegs.filter(l=>l.avg==null).length
  if(historyData)historySummary.textContent=historyLegs.length
    ?count.toLocaleString('en-GB')+' runs · '+forecastCount.toLocaleString('en-GB')+' using forecasts · '+
      missing+'/'+historyLegs.length+' sections without data'
    :'No scheduled sections in this range.'
  $('#history-span').textContent=feedStart<=feedEnd
    ?historyStamp(feedStart)+' – '+historyStamp(feedEnd)+' · Copenhagen'+
      (previews?' · '+previews+' via Transitous preview':'')+
      (maxGap?' · Longest sample gap '+Math.ceil(maxGap/60)+' min':'')
    :'No feed coverage in this range'
  const focused=legs.get(historyFocus)
  if(focused)historyPopup.setContent(historyDetails(focused))
  else historyPopup.remove()
  draw()
}

function showHistoryLeg(leg,at){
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
  const historyDetail=node('div','')
  historyDetail.id='history-detail'
  const n=leg.values.length
  const service=$('#history-lines [aria-pressed=true]').textContent
  historyDetail.append(node('small',service+' · DELAY HISTORY'),node('b',leg.from+' → '+leg.to))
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
  if(leg.invalid)stat('Invalid travel time',leg.invalid)
  if(leg.outside.size)stat('Outside feed coverage · '+[...leg.outside].join(', '),leg.scheduled-leg.planned)
  if(leg.preview)historyDetail.append(node('div',leg.preview+' included via Transitous preview'))
  if(leg.adjusted)historyDetail.append(node('div',leg.adjusted+' included via NT timetable matching'))
  if(n){
    const sorted=leg.values.slice().sort((a,b)=>a-b)
    const median=(sorted[Math.floor((n-1)/2)]+sorted[Math.floor(n/2)])/2
    const sd=n>1?Math.sqrt(sorted.reduce((sum,v)=>sum+(v-leg.avg)**2,0)/(n-1)):null
    const title=node('div','Net delay per train (min)')
    title.className='history-chart-title'
    title.append(node('span',n+(n===1?' train':' trains')))
    historyDetail.append(title,node('div','Arrival delay − departure delay'),historyHistogram(sorted))
    stat('Mean',signed(leg.avg)+' min',leg.avg)
    stat('Median',signed(median)+' min',median)
    stat('Standard deviation',sd==null?'Need 2 runs':sd.toFixed(2)+' min')
  }else historyDetail.append(node('div','No net delay to calculate.'))
  const reverse=historyLegs.find(l=>l.from===leg.to && l.to===leg.from)
  if(reverse){
    const swap=node('button','⇄ Reverse direction · '+(reverse.avg==null?'No data':signed(reverse.avg)+' min'))
    swap.className='history-reverse'
    swap.onclick=event=>{
      // Replacing the button detaches it before Leaflet checks the click target.
      event.stopPropagation()
      showHistoryLeg(reverse,historyPopup.getLatLng())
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
function drawHistory(){
  const z=map.getZoom(),bounds=map.getBounds().pad(.1)
  const weight=z<8?3:z<10?5:7
  const visible=historyLegs.filter(l=>bounds.intersects(l.bounds))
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
  function reserve(p,w,h){
    if(occupied.some(r=>Math.abs(p.x-r.x)<w+r.w && Math.abs(p.y-r.y)<h+r.h))return false
    for(let y=Math.floor((p.y-h)/6);y<=Math.floor((p.y+h)/6);y++)
      for(let x=Math.floor((p.x-w)/6);x<=Math.floor((p.x+w)/6);x++)
        if(rail.has(y*100000+x))return false
    occupied.push({x:p.x,y:p.y,w,h})
    return true
  }
  for(const s of stations){
    if(!historyStations.has(s.name)||!bounds.contains(s.center))continue
    const pt=map.latLngToContainerPoint(s.center)
    const width=labelMeasure.measureText(s.name).width/2+9
    const pad=weight*2+9
    const candidates=[[width+pad,0],[-width-pad,0],[0,-pad-13],[0,pad+13]]
    const shift=candidates.find(([dx,dy])=>reserve(pt.add([dx,dy]),width,13))
    L.circleMarker(s.center,{radius:3,color:'#183949',weight:1.5,fillColor:'white',fillOpacity:1,interactive:false}).addTo(overlay)
    if(!shift)continue
    badge(s.center,s.name,'history-station',[width-3-shift[0],10-shift[1]],()=>choose(s))
  }
  for(const {leg,line,screen} of lines.reverse()){
    if(line.length<2)continue
    const empty=leg.avg==null
    if(empty && leg.key!==historyFocus && screen[0].distanceTo(screen.at(-1))<62)continue
    // Alternate label positions so the opposite direction has room too.
    let label
    for(const fraction of [.38,.62,.5,.25,.75,.12,.88]){
      const mid=Math.max(1,Math.floor(line.length*fraction))
      const p=screen[mid],q=screen[mid-1]
      if(p.x<30||p.y<20||p.x>size.x-30||p.y>size.y-30)continue
      const dir=p.subtract(q)
      const len=Math.hypot(dir.x,dir.y)
      if(!len)continue
      const w=empty?43:29
      const offset=(Math.abs(dir.y)*w+Math.abs(dir.x)*12)/len+8
      const pos=p.add(L.point(-dir.y,dir.x).multiplyBy(offset/len))
      if(!reserve(pos,w,12))continue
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
    tag.title=leg.from+' → '+leg.to
    const at=map.containerPointToLatLng(pos)
    badge(at,tag,'history-value',[empty?40:26,11],()=>showHistoryLeg(leg,at))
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
  $('#history-controls').hidden=$('#history-key').hidden=!on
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
$('#history-toggle').onclick=()=>switchHistory(!historyMode)
$('#history-close').onclick=()=>switchHistory(false)
for(const button of $('#history-lines').children)button.onclick=()=>{
  historyLine=button.value
  for(const b of $('#history-lines').children)b.setAttribute('aria-pressed',String(b===button))
  historyFocus=null
  rebuildHistory()
}
rangeControl.onchange=()=>{
  $('#history-dates').hidden=rangeControl.value!=='custom'
  rebuildHistory()
}
fromDate.onchange=toDate.onchange=rebuildHistory
setInterval(()=>{if(historyMode && !document.hidden)loadHistory()},60000)
