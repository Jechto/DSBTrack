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
  renderBoard()
}
function services(day){
  const result=[]
  for(const [minute,service,line,number,destination] of schedule.boards[current.name]){
    const offset=Math.floor(minute/dayMinutes)
    if(schedule.calendars[service][day-firstDay-offset]==='1'){
      result.push({at:day*dayMinutes+minute%dayMinutes,line,number,destination})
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
  if(!schedule.boards[current.name]){
    board.textContent='No rail timetable for this station.'
    return
  }
  const key=current.name+'|'+day
  if(cacheKey!==key){
    rows=services(day)
    if(day<lastDay)rows.push(...services(day+1))
    cacheKey=key
  }
  while(cursor<rows.length && rows[cursor].at<chosen)cursor++
  if(cursor===rows.length){
    board.textContent=day===lastDay?'No later departures in this timetable.':'No more departures today or tomorrow.'
    return
  }
  appendRows()
}
function appendRows(){
  const fragment=document.createDocumentFragment()
  const end=Math.min(cursor+40,rows.length)
  for(;cursor<end;cursor++){
    const {at,line,number,destination}=rows[cursor]
    const day=Math.floor(at/dayMinutes)
    if(day>Math.floor(chosen/dayMinutes) && (cursor===0||rows[cursor-1].at<day*dayMinutes)){
      fragment.append(node('div',shortDay.format(day*86400000)))
    }
    const row=node('div','')
    row.className='departure'
    // Rejseplanen uses numeric route codes for GoCollective in the GTFS feed.
    const prefix=({'030':'RA','031':'RA',RX:'Rex',RE:'Re'})[line]??line
    const numbered=/^(ICL\+?|IC|Re|RA|Rex|EC|ECE|ICE|RJ)$/.test(prefix)
    const train=node('span',numbered?prefix+number:prefix)
    train.className='service'
    train.dataset.line=prefix==='RA'?'RA':line
    if(number)train.title=prefix+' · '+(line.startsWith('Togbus')?'Trip ':'Train ')+number
    const dest=node('div',destination.replace(/ \(togbus\)$/i,'').replace(/ St\.$/,''))
    row.append(node('time',hhmm(at%dayMinutes)),train,dest)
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
document.addEventListener('stationchange',renderBoard)
update(now(),true)
setInterval(()=>{
  const minute=now()
  if(following && chosen!==minute && ![clockDate,clockTime].includes(document.activeElement)){
    const scroll=board.scrollTop
    update(minute,true)
    while(scroll>board.scrollHeight && cursor<rows.length && current && board.clientHeight)appendRows()
    board.scrollTop=scroll
  }
},5000)
async function loadBoard(){
  try{
    const response=await fetch('departures.json.gz')
    if(!response.ok)throw Error(response.statusText)
    const stream=response.body.pipeThrough(new DecompressionStream('gzip'))
    schedule=await new Response(stream).json()
    firstDay=civilDay(schedule.first)
    lastDay=civilDay(schedule.last)
    clockDate.min=schedule.first
    clockDate.max=schedule.last
    update(chosen,following)
  }catch(err){
    state='Timetable unavailable. Reload to try again.'
    console.error(err)
    renderBoard()
  }
}
loadBoard()
