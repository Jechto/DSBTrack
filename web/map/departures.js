// Civil minutes on the Copenhagen timetable. Calendar arithmetic is independent
// of the browser's timezone and of 23/25-hour local days.
const dayMinutes=1440
const civilDay=iso=>Date.parse(iso+'T00:00:00Z')/86400000
const isoDate=d=>new Date(d*86400000).toISOString().slice(0,10)
const pad=n=>String(n).padStart(2,'0')
const hhmm=m=>pad(Math.floor(m/60))+':'+pad(m%60)
const localClock=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Europe/Copenhagen',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23'
})
const shortDay=new Intl.DateTimeFormat('en-GB',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'})
const clockDate=$('#date'),clockTime=$('#time'),slider=$('#slider'),board=$('#departures')
let schedule,firstDay,lastDay,chosen,following=true,cacheKey,rows=[],cursor=0
let state='Loading departures…'
let classifiedDay
let reports={},liveRevision,refreshing=false
const reportedNumbers=new Map()
function reportKey(number,id,at,kind){
  const stop=schedule.locations[id][3]
  return number+'/'+stop+'/'+isoDate(Math.floor(at/dayMinutes))+'T'+hhmm(at%dayMinutes)+'/'+kind
}
function delay(number,id,at,kind){
  if(!number || at==null)return 0
  const minutes=reports[reportKey(number,id,at,kind)]
  return Number.isInteger(minutes) && minutes>0?minutes:0
}
function setTime(el,text,minutes){
  el.textContent=text
  if(minutes){
    const extra=node('em','+'+minutes)
    extra.title='Reported delay in minutes'
    el.append(' ',extra)
  }
}
async function refreshDelays(){
  if(refreshing||historyMode||document.hidden||!schedule)return
  refreshPlatforms()
  refreshing=true
  let next={}
  try{
    const data=await mapAPI('live',liveRevision?{since:liveRevision}:{})
    if(data.since && data.since===liveRevision){
      next={...reports}
      for(const [key,value] of Object.entries(data.changes)){
        if(value==null)delete next[key]
        else next[key]=value
      }
    }else next=data.delays||{}
    liveRevision=data.revision
  }catch{liveRevision=null}
  finally{refreshing=false}
  if(JSON.stringify(next)===JSON.stringify(reports)){
    if(journey && !stopKey.hidden)requestStopCharts()
    return
  }
  reports=next
  reportedNumbers.clear()
  movementCache.clear()
  for(const [key,minutes] of Object.entries(reports)){
    if(!Number.isInteger(minutes) || minutes<=0)continue
    const number=key.split('/',1)[0]
    reportedNumbers.set(number,Math.max(minutes,reportedNumbers.get(number)||0))
  }
  if(schedule && !journey)drawTraffic()
  cacheKey=null
  if(journey){
    if(refreshJourneyTimes())draw()
    if(!stopKey.hidden)requestStopCharts()
  }else if(current && schedule){
    const scroll=board.scrollTop
    renderBoard()
    while(scroll>board.scrollHeight && cursor<rows.length && board.clientHeight)appendRows()
    board.scrollTop=scroll
  }
}
// Rank scheduled products, independent of how late in the day the user is browsing.
const priority=['M','LT','LOK','S','RE','IC','ICL']
function serviceClass(line){
  if(/^M[1-4]$/.test(line))return 'M'
  if(/^ICL/.test(line))return 'ICL'
  if(/^(IC|EC|ECE|ICE|RJ|083)$/.test(line))return 'IC'
  if(/^(RE|RA|RX|030|031|75|76|80[2-6])$/.test(line))return 'RE'
  if(/^(A|B|Bx|C|E|F|H)$/.test(line))return 'S'
  if(/^L[12]?$/.test(line))return 'LT'
  if(/^\d+R?$/.test(line))return 'LOK'
}
function filterClass(line){
  if(line.startsWith('Togbus'))return 'Bus'
  if(/^(EC|ECE|ICE|RJ|083)$/.test(line))return 'Intl'
  return serviceClass(line)
}
function matchesService(line){
  return !activeServices.size || activeServices.has(filterClass(line))
}
function changeService(){
  if(journey)leaveJourney(true)
  activeServices.clear()
  for(const input of serviceFilter.querySelectorAll('input:checked'))activeServices.add(input.value)
  const clear=$('#clear-service')
  clear.hidden=!activeServices.size
  $('#all-services').disabled=!activeServices.size
  clear.textContent=(activeServices.size===1?[...activeServices][0]:activeServices.size)+' ×'
  clear.setAttribute('aria-label','Clear '+[...activeServices].join(', ')+' and show all services')
  map.closePopup()
  cacheKey=null
  classifyStations(Math.floor(chosen/dayMinutes),true)
  renderBoard()
  if(!results.hidden)find()
}
serviceFilter.onchange=changeService
$('#all-services').disabled=true
$('#all-services').onclick=$('#clear-service').onclick=()=>{
  for(const input of serviceFilter.querySelectorAll('input'))input.checked=false
  changeService()
}
function runsOn(day,minute,service){
  return schedule.calendars[service][day-firstDay-Math.floor(minute/dayMinutes)]==='1'
}
function classifyStations(day,force=false){
  if(!schedule || (!force && classifiedDay===day))return
  if(schedule.day!==day && day>=firstDay && day<=lastDay){
    loadDay(day)
    return
  }
  classifiedDay=day
  stationClasses.clear()
  if(!activeServices.size && day>=firstDay && day<=lastDay){
    for(const [name,lines] of Object.entries(schedule.classes)){
      const rank=Math.max(...lines.map(line=>priority.indexOf(serviceClass(line))))
      if(rank>=0)stationClasses.set(name,priority[rank])
    }
    for(const name of metroNames.values())if(schedule.boards[name]?.some(([m,s])=>runsOn(day,m,s)))stationClasses.set(name,'M')
  }
  // The departure board omits final stops and set-down-only calls.
  if(activeServices.size){
    const ranks=['Bus','M','LT','LOK','S','RE','Intl','IC','ICL']
    for(const {path,line,service} of trafficIndex.values()){
      if(!matchesService(line))continue
      const category=filterClass(line)
      for(const [id,arrival,departure] of schedule.paths[path]){
        const name=schedule.stationNames[id]
        if(!name || ranks.indexOf(stationClasses.get(name))>=ranks.indexOf(category))continue
        if((arrival!=null && runsOn(day,arrival,service)) || (departure!=null && runsOn(day,departure,service)))
          stationClasses.set(name,category)
      }
    }
  }
  if(stations.length)draw()
}

function now(){
  const [date,time]=localClock.format(new Date()).split(' ')
  return civilDay(date)*dayMinutes+Number(time.slice(0,2))*60+Number(time.slice(3))
}
function update(value,live=false,recenter=true){
  if(!Number.isFinite(value))return
  following=live
  chosen=value
  const d=Math.floor(value/dayMinutes)
  clockDate.value=isoDate(d)
  clockTime.value=hhmm(value%dayMinutes)
  $('#now').setAttribute('aria-pressed',String(live))
  $('#prev').disabled=schedule && d<=firstDay
  $('#next').disabled=schedule && d>=lastDay
  if(recenter){
    const lo=Math.max(firstDay??d-3,d-3),hi=Math.min(lastDay??d+3,d+3)
    const valid=lo<=hi
    slider.disabled=!valid
    slider.min=(valid?lo:d)*dayMinutes
    slider.max=((valid?hi:d)+1)*dayMinutes-1
    const ticks=$('#ticks')
    ticks.replaceChildren()
    const label=day=>shortDay.format(day*86400000)
    if(valid)ticks.append(node('span',label(lo)),node('span','Copenhagen'),node('span',label(hi)))
  }
  slider.value=value
  slider.setAttribute('aria-valuetext',clockDate.value+' '+clockTime.value)
  if(journey)return updateProgress()
  classifyStations(d)
  drawTraffic()
  renderBoard()
}
function services(day){
  const result=[]
  for(const [minute,service,line,number,destination,path,index] of schedule.boards[current.name]){
    if(runsOn(day,minute,service) && matchesService(line)){
      const at=day*dayMinutes+minute%dayMinutes
      const late=delay(liveNumber(line,number,path),schedule.paths[path][index][0],at,'d')
      result.push({at,line,number,destination,path,index,late})
    }
  }
  return result.sort((a,b)=>a.at-b.at)
}
function renderBoard(){
  if(!current)return
  const day=Math.floor(chosen/dayMinutes)
  board.scrollTop=0
  board.replaceChildren()
  cursor=0
  if(!schedule){board.textContent=state;return}
  if(day<firstDay||day>lastDay){
    board.textContent='Timetable available '+schedule.first+' – '+schedule.last
    return
  }
  if(schedule.day!==day){board.textContent=state;return}
  if(!Object.hasOwn(schedule.boards,current.name)){
    board.textContent='Loading departures…'
    loadStation(current.name,day)
    return
  }
  if(!schedule.boards[current.name].length){
    board.textContent='No rail timetable for this station.'
    return
  }
  const key=current.name+'|'+day
  if(cacheKey!==key){
    rows=services(day)
    if(day>firstDay && Object.keys(reports).length){
      const overnight=services(day-1).filter(r=>r.at+r.late>=day*dayMinutes)
      rows.unshift(...overnight)
    }
    if(day<lastDay)rows.push(...services(day+1))
    cacheKey=key
  }
  while(cursor<rows.length && rows[cursor].at+rows[cursor].late<chosen)cursor++
  if(cursor===rows.length){
    board.textContent=day===lastDay?'No later departures in this timetable.':'No more departures today or tomorrow.'
    return
  }
  appendRows()
}
function serviceBadge(line,number){
  // Rejseplanen uses numeric route codes for GoCollective in the GTFS feed.
  const prefix=({'030':'RA','031':'RA',RX:'Rex',RE:'Re'})[line]??passengerLine(line)
  const numbered=/^(ICL\+?|IC|Re|RA|Rex|EC|ECE|ICE|RJ)$/.test(prefix)
  const train=node('span',prefix==='ØT' && number?'ØT '+number:numbered?prefix+number:prefix)
  train.className='service'
  train.dataset.line=prefix==='RA'||prefix==='ØT'?prefix:line
  if(number)train.title=prefix+' · '+(line.startsWith('Togbus')?'Trip ':'Train ')+number
  return train
}
function appendRows(){
  const fragment=document.createDocumentFragment()
  const end=Math.min(cursor+40,rows.length)
  for(;cursor<end;cursor++){
    const departure=rows[cursor]
    if(departure.at+departure.late<chosen)continue
    const {at,line,number,destination}=departure
    const day=Math.floor(at/dayMinutes)
    if(day!==Math.floor(chosen/dayMinutes) && (cursor===0||rows[cursor-1].at<day*dayMinutes)){
      fragment.append(node('div',shortDay.format(day*86400000)))
    }
    const row=node('button','')
    row.className='departure'
    const train=serviceBadge(line,number)
    const dest=node('div',stopName(destination))
    const time=node('time','')
    setTime(time,hhmm(at%dayMinutes),departure.late)
    const info=node('div','')
    info.className='departure-info'
    info.append(dest)
    const key=reportKey(liveNumber(line,number,departure.path),schedule.paths[departure.path][departure.index][0],at,'d')
    info.dataset.call=key
    showPlatform(info,departurePlatforms[key])
    row.append(time,train,info)
    row.onclick=()=>openJourney(departure,train,dest.textContent,row)
    fragment.append(row)
  }
  board.append(fragment)
}
board.onscroll=()=>{
  if(schedule && cacheKey===current?.name+'|'+Math.floor(chosen/dayMinutes) &&
     board.scrollTop+board.clientHeight>=board.scrollHeight-100)appendRows()
}
$('#now').onclick=()=>update(now(),true)
$('#prev').onclick=()=>update(chosen-dayMinutes)
$('#next').onclick=()=>update(chosen+dayMinutes)
clockDate.onchange=()=>{
  if(clockDate.value && clockDate.validity.valid)update(civilDay(clockDate.value)*dayMinutes+chosen%dayMinutes)
  else clockDate.value=isoDate(Math.floor(chosen/dayMinutes))
}
clockTime.onchange=()=>{
  if(clockTime.value)update(chosen-chosen%dayMinutes+clockTime.valueAsNumber/60000)
  else clockTime.value=hhmm(chosen%dayMinutes)
}
slider.oninput=()=>update(slider.valueAsNumber,false,false)
let departurePlatforms={},platformRequest=0
function showPlatform(info,value){
  const badge=info.querySelector('.platform')
  if(!value){badge?.remove();return}
  const label=badge||node('small','')
  label.className='platform'
  label.textContent='Platform '+value
  if(!badge)info.append(label)
}
async function refreshPlatforms(){
  if(!current||journey)return
  const station=current.name,request=++platformRequest
  let next={}
  try{next=await mapAPI('platforms',{station})}catch{}
  if(request!==platformRequest||current?.name!==station)return
  departurePlatforms=next
  for(const info of board.querySelectorAll('.departure-info'))showPlatform(info,next[info.dataset.call])
}
document.addEventListener('stationchange',()=>{
  departurePlatforms={}
  renderBoard()
  refreshPlatforms()
})
update(now(),true)
setInterval(()=>{
  const minute=now()
  refreshChartWindow()
  if(following && chosen!==minute && ![clockDate,clockTime].includes(document.activeElement)){
    const scroll=board.scrollTop
    update(minute,true)
    while(scroll>board.scrollHeight && cursor<rows.length && current && board.clientHeight)appendRows()
    board.scrollTop=scroll
  }
},5000)
const metroNames=new Map()
let metroStart
function initUrban(){
  metroStart=schedule.paths.length
  for(const [name,[mode,id]] of Object.entries(schedule.urbanStops)){
    const [,lng,lat]=schedule.locations[id]
    stations.push({name,mode:mode==='rail'?null:mode,center:L.latLng(lat,lng),rails:[],count:0})
    if(mode==='metro')metroNames.set(id,name)
  }
  // Opposite directions and short workings often share geometry. Draw each
  // segment once so overlapping dashes don't turn into a solid stroke.
  const seen=new Set()
  const shapes=Object.keys(schedule.urbanShapes).sort((a,b)=>schedule.shapes[b].length-schedule.shapes[a].length)
  for(const id of shapes){
    const mode=schedule.urbanShapes[id],shape=schedule.shapes[id]
    let points=[]
    function flush(){
      if(points.length)urbanLines.push({mode,points,bounds:L.latLngBounds(points)})
      points=[]
    }
    for(let i=1;i<shape.length;i++){
      const a=shape[i-1],b=shape[i]
      const key=mode+[a.join(','),b.join(',')].sort().join('/')
      if(seen.has(key)){flush();continue}
      seen.add(key)
      if(!points.length)points.push(latlng(a))
      points.push(latlng(b))
    }
    flush()
  }
}

// Only materialize metro runs needed for this board, including overnight
// service and tomorrow's departures. Keep rail path indices stable.
function loadMetroDay(day){
  for(let i=metroStart;i<schedule.paths.length;i++)trafficIndex.delete(i)
  schedule.paths.length=schedule.shapeIds.length=metroStart
  for(const name of metroNames.values())schedule.boards[name]=[]
  const offset=day-firstDay
  for(const [line,destination,shape,pattern,runs] of schedule.metro){
    for(const [service,start] of runs){
      const calendar=schedule.calendars[service]
      if(calendar[offset-1]!=='1' && calendar[offset]!=='1' && calendar[offset+1]!=='1')continue
      const path=schedule.paths.length
      const calls=pattern.map(([id,a,d])=>[id,start+a,start+d])
      schedule.paths.push(calls)
      schedule.shapeIds.push(shape)
      trafficIndex.set(path,{path,service,line,number:'',destination,start,end:calls.at(-1)[1]})
      pattern.forEach(([id,,d,headsign,pickup],i)=>{
        if(pickup && i<pattern.length-1)
          schedule.boards[metroNames.get(id)].push([start+d,service,line,'',headsign,path,i])
      })
    }
  }
  cacheKey=null
}

async function mapAPI(endpoint,params={}){
  if(schedule?.version && endpoint!=='live')params.v=schedule.version
  const response=await fetch('/api/'+endpoint+'?'+new URLSearchParams(params),{signal:AbortSignal.timeout(25000)})
  if(!response.ok)throw Error(response.status)
  return response.json()
}
let loadingDay,dayTimer
function loadDay(day){
  if(loadingDay===day)return
  loadingDay=day
  clearTimeout(dayTimer)
  dayTimer=setTimeout(async()=>{
    try{
      const data=await mapAPI('trains',{day})
      if(day!==Math.floor(chosen/dayMinutes)||loadingDay!==day)return
      trafficIndex.clear()
      movementCache.clear()
      schedule.paths=Array(metroStart)
      schedule.shapeIds=Array(metroStart)
      schedule.boards=Object.create(null)
      for(const [path,service,line,number,destination,index,shape,start,pattern] of data.runs){
        const calls=data.patterns[pattern].map(([id,a,d])=>[id,a==null?null:a+start,d==null?null:d+start])
        schedule.paths[path]=calls
        schedule.shapeIds[path]=shape
        trafficIndex.set(path,{service,line,number,destination,path,index,liveID:liveNumber(line,number,path),start,end:calls.at(-1)[1]})
      }
      schedule.classes=data.classes
      schedule.metro=data.metro
      loadMetroDay(day)
      schedule.day=day
      classifyStations(day,true)
      renderBoard()
    }catch(error){
      console.error(error)
      state='Timetable unavailable. Reload to try again.'
      if(current)board.textContent=state
    }finally{if(loadingDay===day)loadingDay=null}
  },80)
}
const loadingBoards=new Set()
async function loadStation(station,day){
  const key=station+'|'+day
  if(loadingBoards.has(key))return
  loadingBoards.add(key)
  try{
    const entries=await mapAPI('board',{station,day})
    if(schedule.day!==day)return
    schedule.boards[station]=entries.flatMap(([path,index,dest])=>{
      const t=trafficIndex.get(path)
      return t?[[schedule.paths[path][index][2],t.service,t.line,t.number,dest,path,index]]:[]
    })
    if(current?.name===station&&!journey)renderBoard()
  }catch{
    if(current?.name===station)board.textContent='Departures unavailable. Select the station to retry.'
  }finally{loadingBoards.delete(key)}
}
async function loadBoard(){
  try{
    schedule=await mapAPI('geometry')
    for(const [id,deltas] of Object.entries(schedule.shapes)){
      let x=0,y=0
      const points=[]
      for(let i=0;i<deltas.length;i+=2)points.push([(x+=deltas[i])/1e6,(y+=deltas[i+1])/1e6])
      schedule.shapes[id]=points
    }
    schedule.paths=Array(schedule.pathCount)
    schedule.shapeIds=[]
    schedule.boards=Object.create(null)
    initUrban()
    firstDay=civilDay(schedule.first)
    lastDay=civilDay(schedule.last)
    clockDate.min=schedule.first
    clockDate.max=schedule.last
    changeService()
    update(chosen,following)
    serviceFilter.disabled=false
    $('#history-toggle').disabled=false
  }catch(err){
    state='Timetable unavailable. Reload to try again.'
    console.error(err)
    renderBoard()
  }
}
const timetableReady=loadBoard()
timetableReady.then(refreshDelays)
setInterval(refreshDelays,20000)

const stopName=name=>name.replace(/\s*\((?:togbus|Metro|(?:Odense )?Letbane)\)$/i,'').replace(/ St\.$/,'')
let selection=0
function showLinks(links,stops,stamp){
  const panel=$('#trip-links')
  const linked=[]
  panel.replaceChildren()
  for(const {index,other,otherIndex,kind} of links){
    schedule.shapeIds[other.path]=other.shape
    const stop=stops[index],calls=other.calls
    const place=call=>stopName(schedule.locations[call[0]][0])
    const service=other.line+other.number
    const heading='Likely '+kind+' at '+stop.name
    const onward=kind==='join' && index===stops.length-1 && otherIndex<calls.length-1
    const detail=onward
      ?service+' from '+place(calls[0])+' · departs '+stamp(calls[otherIndex][2])+' for '+place(calls.at(-1))
      :otherIndex===0
      ?service+' to '+place(calls.at(-1))+' · departs '+stamp(calls[0][2])
      :service+' from '+place(calls[0])+' · arrives '+stamp(calls[otherIndex][1])
    const button=node('button','')
    const progress=node('strong','')
    progress.className='link-progress'
    const summary=node('span',detail)
    button.append(node('strong',heading),progress,summary)
    button.title='Inferred from scheduled times, train numbers and destinations. Show '+stop.name+' on the map.'
    button.onclick=()=>focusStop(index)
    panel.append(button)
    stop.link=(stop.link?stop.link+' · ':'')+heading+' · '+detail
    const otherStops=journeyStops(calls)
    const route=journeyRoute(other.path,otherStops,false)
    const endpoint=onward || otherIndex===0?otherStops.at(-1):otherStops[0]
    const jump=node('button','View '+service+' stops ↓')
    jump.className='link-jump'
    panel.append(jump)
    linked.push({route,calls,line:other.line,number:other.number,stops:otherStops,progress,endpoint,service,index,detail,jump,otherIndex,
      el:summary,liveID:liveNumber(other.line,other.number,other.path),call:calls[otherIndex],outgoing:onward || otherIndex===0})
  }
  return linked
}

function journeyStops(calls){
  return calls.map(([id,arr,dep],i)=>{
    const [name,x,y]=schedule.locations[id]
    return {id,name:stopName(name),
      point:L.latLng(y,x),arrival:i===0?null:arr,departure:i===calls.length-1?null:dep}
  })
}

const stamp=m=>m==null?'—':hhmm((m%dayMinutes+dayMinutes)%dayMinutes)+
  (m>=dayMinutes?' +'+Math.floor(m/dayMinutes)+'d':m<0?' −1d':'')
function refreshJourneyTimes(){
  const {linked,midnight}=journey
  let changed=false
  for(const trip of [journey,...linked]){
    trip.times=movementTimes(trip.calls,trip.liveID,midnight)
  }
  for(const {call,outgoing,liveID,el,detail} of linked){
    const late=delay(liveID,call[0],midnight+call[outgoing?2:1],outgoing?'d':'a')
    setTime(el,detail,late)
  }
  for(const {stops,liveID} of [journey,...linked])stops.forEach((s,i)=>{
    const arrival=s.arrival==null?0:delay(liveID,s.id,midnight+s.arrival,'a')
    const departure=s.departure==null?0:delay(liveID,s.id,midnight+s.departure,'d')
    if(arrival===s.lateIn && departure===s.lateOut)return
    changed=true
    s.lateIn=arrival
    s.lateOut=departure
    const item=s.row
    setTime(item.children[1],stamp(s.arrival),arrival)
    setTime(item.children[2],stamp(s.departure),departure)
    const late=i===0?departure:arrival
    s.timeLabel=s.name+' · '+stamp(s.arrival??s.departure)
    s.label=s.timeLabel+(late?' +'+late:'')+(i===0?' dep.':'')
  })
  const hasDelay=$('#journey em')!==null
  if(changed)journey.chartWindow=null
  const scheduled=historyDataset(journey.line)==='800'?' · Timetable only':' · Scheduled'
  $('#trip-date').textContent=shortDay.format(midnight*60000)+(hasDelay?' · Delay +min':scheduled)
  return changed
}

async function openJourney({at,path,index,line,number},badge,destination,row){
  const calls=schedule.paths[path]
  // GTFS carries departures past midnight as 24:xx and later.
  const midnight=at-calls[index][2]
  const stops=journeyStops(calls)
  const route=journeyRoute(path,stops,line.startsWith('Togbus'))
  const request=++selection,station=current,minute=chosen
  let links=[]
  if(line==='IC'||line==='ICL'){
    try{links=(await mapAPI('train',{path,day:midnight/dayMinutes})).linked}
    catch(error){console.warn('Coupling information unavailable',error)}
    if(request!==selection||current!==station||minute!==chosen||historyMode)return
  }
  const linked=showLinks(links,stops,stamp)
  journey={path,route,calls,stops,linked,midnight,number,liveID:liveNumber(line,number,path),openedAt:chosen,index,focus:index,center:map.getCenter(),zoom:map.getZoom(),row,scroll:board.scrollTop}
  $('section').hidden=false
  $('#station-board').hidden=true
  $('#journey').hidden=false
  journey.line=line
  resetStopCharts()
  $('#back').textContent=row?'‹ '+current.name+' departures':'‹ Back to map'
  $('#trip-title').replaceChildren(badge.cloneNode(true),node('span',destination))
  if(number && ['ICL','IC','RE','S'].includes(serviceClass(line))){
    const link=node('a','Delay map ↗')
    link.href='./?'+new URLSearchParams({line,train:number})
    link.target='_blank'
    link.rel='noopener'
    $('#trip-title').append(link)
  }
  const list=$('#calls')
  list.replaceChildren()
  for(const trip of [journey,...linked]){
    if(trip!==journey){
      const heading=node('button',trip.service+' · '+trip.stops[0].name+' → '+trip.stops.at(-1).name)
      heading.className='link-heading'
      heading.append(node('span','↑ '+badge.textContent))
      heading.onclick=()=>centerRow(index)
      list.append(heading)
      trip.jump.onclick=()=>{
        list.scrollTop=heading.offsetTop
        heading.focus({preventScroll:true})
      }
    }
    trip.stops.forEach((s,i)=>{
      const item=node('button','')
      s.row=item
      item.className='trip-row'+(trip!==journey?' branch':i===index?' origin':i<index?' earlier':'')
      if(s.link){item.classList.add('junction');item.title=s.link}
      const name=node('span',s.name)
      name.prepend(node('b',i+1))
      item.append(name,node('time',''),node('time',''))
      item.onclick=()=>focusStop(i,trip)
      list.append(item)
    })
  }
  refreshJourneyTimes()
  centerRow(index)
  const narrow=innerWidth<=850
  const bounds=L.latLngBounds(stops.map(s=>s.point))
  for(const trip of [journey,...linked]){
    for(const part of trip.route.parts)bounds.extend(L.latLngBounds(part.points))
  }
  map.fitBounds(bounds,{
    paddingTopLeft:[narrow?30:$('section').getBoundingClientRect().right+25,innerWidth<=1010?175:110],
    paddingBottomRight:[90,narrow?$('section').offsetHeight+65:60],
    maxZoom:15,animate:false
  })
  draw()
  $('#back').focus({preventScroll:true})
}
function centerRow(i,trip=journey){
  const list=$('#calls')
  list.scrollTop=trip.stops[i].row.offsetTop-list.clientHeight/2+18
}
function focusStop(i,trip=journey){
  journey.focus=i
  journey.focusTrip=trip===journey?null:trip
  centerRow(i,trip)
  const point=trip.stops[i].point
  const zoom=Math.max(14,map.getZoom())
  const offset=innerWidth<=850?[0,-$('section').offsetHeight/2+55]:[($('section').getBoundingClientRect().right-65)/2,0]
  map.setView(map.unproject(map.project(point,zoom).subtract(offset),zoom),zoom,{animate:false})
  draw()
}
function leaveJourney(restore){
  const saved=journey
  journey=null
  $('#journey').hidden=true
  $('#station-board').hidden=false
  classifyStations(Math.floor(chosen/dayMinutes))
  if(restore){
    refreshPlatforms()
    map.setView(saved.center,saved.zoom,{animate:false})
    draw()
    if(!saved.row && !current){
      $('section').hidden=true
    }else if(saved.row && saved.openedAt===chosen && cacheKey){
      board.scrollTop=saved.scroll
      saved.row.focus({preventScroll:true})
    }else{
      renderBoard()
      board.focus({preventScroll:true})
    }
  }
}
$('#back').onclick=()=>leaveJourney(true)
document.addEventListener('keydown',e=>{
  if(e.key==='Escape' && journey && e.target.tagName!=='INPUT')leaveJourney(true)
})

function drawJourney(){
  const {stops,index,focus,linked}=journey
  const size=map.getSize()
  const panels=['section','nav','header','#timeline'].map(selector=>$(selector).getBoundingClientRect())
  const placed=[]
  const selected=(journey.focusTrip||journey).stops[focus]
  const all=[journey,...linked].flatMap(trip=>trip.stops.map((s,i)=>{
    s.row.classList.toggle('focused',s===selected)
    return {trip,s,i,p:map.latLngToContainerPoint(s.point)}
  }))
  const points=all.filter(({trip,i})=>trip===journey || i!==trip.otherIndex).map(entry=>entry.p)
  const priority=[selected,stops[index],...linked.map(t=>t.endpoint),stops[0],stops.at(-1)]
  const rank=entry=>priority.includes(entry.s)?priority.indexOf(entry.s):priority.length
  all.sort((a,b)=>rank(a)-rank(b))
  for(const {trip,s,i,p} of all){
    const branch=trip!==journey
    if(branch && i===trip.otherIndex)continue
    const style=branch?' link-label':(i===index?' origin':i<index?' earlier':'')+(s.link?' junction':'')
    const label=branch && s===trip.endpoint?trip.service+' · '+s.label:s.label
    const crowded=s!==selected && points.some(q=>q!==p && q.distanceTo(p)<25)
    const dot=node('b',crowded?'':i+1)
    const icon=L.divIcon({className:'trip-dot'+style,html:dot,iconSize:crowded?[10,10]:[22,22]})
    L.marker(s.point,{icon,title:label,zIndexOffset:s===selected?2000:1000})
      .bindTooltip(node('span',branch?trip.service+' · '+s.label:s.link||s.label),{direction:'top',offset:[0,-10]})
      .on('click',()=>focusStop(i,trip)).addTo(overlay)
    // Keep every stop marker, placing time labels only where they fit.
    const late=i===0?s.lateOut:s.lateIn
    const badgePadding=branch && late?4:0 // .trip-label.link-label em
    const w=Math.ceil(labelMeasure.measureText(label).width)+18+badgePadding
    for(const dx of [15,-w-15]){
      const x=p.x+dx,y=p.y
      if(x<2||x+w>size.x-2||y<0||y>size.y)continue
      if(panels.some(r=>x<r.right+4&&x+w>r.left-4&&y>r.top-16&&y<r.bottom+16))continue
      if(points.some(q=>Math.abs(q.y-y)<24&&q.x>x-12&&q.x<x+w+12))continue
      if(placed.some(q=>Math.abs(q.y-y)<31&&q.x<x+w+4&&q.right>x-4))continue
      placed.push({x,y,right:x+w})
      const html=node('span','')
      setTime(html,(branch && s===trip.endpoint?trip.service+' · ':'')+s.timeLabel,late)
      if(i===0)html.append(' dep.')
      badge(s.point,html,'trip-label'+style,[-dx,13],()=>focusStop(i,trip))
      break
    }
  }
}
