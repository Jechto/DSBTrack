const $=id=>document.getElementById(id)
const form=document.querySelector('form'),fields=document.querySelector('fieldset')
const statusText=$('status'),options=$('options'),result=$('result')
const node=(tag,text,cls='')=>{
  const el=document.createElement(tag)
  el.textContent=text
  el.className=cls
  return el
}
const pad=n=>String(n).padStart(2,'0')
function time(m){
  const day=Math.floor(m/1440)
  const minute=m-day*1440
  return pad(Math.floor(minute/60))+':'+pad(minute%60)+(day?(day>0?' +':' −')+Math.abs(day)+'d':'')
}
function reportedTime(minute,delay){
  const label=node('span',time(minute))
  if(delay>0){
    const late=node('b','+'+delay,'reported')
    late.title='Reported delay of '+delay+' min · '+time(minute+delay)
    label.append(late)
  }
  return label
}
function delayLabel(edge){
  if(edge.depDelay>0)return 'Dep. '+time(edge.dep+edge.depDelay)+' (+'+edge.depDelay+' min)'
  const latest=edge.steps.findLast(s=>s.event)
  if(latest?.event.delay>0)return '+'+latest.event.delay+' min at '+latest.station
  if(edge.arrDelay>0)return 'Arrival +'+edge.arrDelay+' min'
  return ''
}
function trainLabel(line){
  if(!line.startsWith('RJ '))return node('b',line)
  const label=node('b')
  const name=node('span',line)
  name.append(node('small','Railjet'))
  label.append(name)
  return label
}
const percent=p=>p>0 && p<.001?'<0.1%':p<.999999 && p>.999?'>99.9%':+(p*100).toFixed(1)+'%'
const normalize=s=>s.trim().toLowerCase().replaceAll('ø','o').replaceAll('æ','ae').normalize('NFD').replace(/\p{M}/gu,'')
let stations
const stationKey='dsbtrack.planner.stations.v1'
const localClock=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Copenhagen',dateStyle:'short',timeStyle:'short'})
function copenhagenNow(){
  return localClock.format(new Date()).split(' ')
}
function setNow(){
  clear()
  const [date,clock]=copenhagenNow()
  const field=$('date')
  field.value=date<field.min?field.min:date>field.max?field.max:date
  $('time').value=clock
  if(field.value!==date)statusText.textContent='Today is outside the timetable. Showing the nearest available date.'
}
$('now').onclick=setNow
let arriveBy=false
function setMode(arrival){
  if(arrival===arriveBy)return
  arriveBy=arrival
  $('depart').setAttribute('aria-pressed',String(!arrival))
  $('arrive').setAttribute('aria-pressed',String(arrival))
  $('date-label').textContent=arrival?'Arrival date':'Departure date'
  clear()
}
$('depart').onclick=()=>setMode(false)
$('arrive').onclick=()=>setMode(true)
function selectedMinute(){
  const [h,m]=$('time').value.split(':').map(Number)
  return h*60+m
}
function clear(){
  result.replaceChildren()
  options.replaceChildren()
  statusText.textContent=''
}
form.oninput=clear
function stationPicker(id){
  const input=$(id),list=$(id+'-list')
  let active=-1
  function close(){
    list.hidden=true
    active=-1
    input.setAttribute('aria-expanded','false')
    input.removeAttribute('aria-activedescendant')
  }
  function choose(option){
    input.value=option.textContent
    clear()
    close()
  }
  function open(){
    close()
    const term=normalize(input.value)
    const matches=stations.filter(s=>normalize(s).includes(term))
    if(term)matches.sort((a,b)=>normalize(a).indexOf(term)-normalize(b).indexOf(term))
    list.replaceChildren()
    for(const name of matches){
      const option=node('div',name)
      option.id=id+'-'+list.childElementCount
      option.setAttribute('role','option')
      option.onclick=()=>choose(option)
      list.append(option)
    }
    if(!matches.length)list.append(node('div','No stations found'))
    list.hidden=false
    list.scrollTop=0
    input.setAttribute('aria-expanded','true')
  }
  list.onmousedown=e=>e.preventDefault()
  input.onfocus=input.oninput=open
  input.onclick=()=>{if(list.hidden)open()}
  input.onblur=close
  input.onkeydown=e=>{
    if(e.isComposing)return
    if(e.key==='Escape' && !list.hidden){
      e.preventDefault()
      close()
    }else if(e.key==='Enter' && active>=0){
      e.preventDefault()
      choose(list.children[active])
    }else if(e.key==='ArrowDown' || e.key==='ArrowUp'){
      e.preventDefault()
      if(list.hidden)open()
      if(!list.querySelector('[role=option]'))return
      if(active>=0)list.children[active].setAttribute('aria-selected','false')
      const size=list.childElementCount
      active=e.key==='ArrowDown'?(active+1)%size:active<=0?size-1:active-1
      const option=list.children[active]
      option.setAttribute('aria-selected','true')
      input.setAttribute('aria-activedescendant',option.id)
      option.scrollIntoView({block:'nearest'})
    }
  }
}
$('swap').onclick=()=>{
  const temp=$('from').value
  $('from').value=$('to').value
  $('to').value=temp
  clear()
}
form.onsubmit=e=>{
  e.preventDefault()
  clear()
  const resolve=id=>{
    const term=normalize($(id).value)
    const matches=stations.filter(name=>normalize(name).startsWith(term))
    const name=matches.find(n=>normalize(n)===term) || (matches.length===1 && matches[0])
    if(name)$(id).value=name
    return name
  }
  const from=resolve('from'),to=resolve('to')
  if(!from || !to || from===to){
    statusText.textContent='Choose two different stations from the list.'
    return
  }
  fields.disabled=true
  statusText.textContent='Finding connections and checking delay history…'
  api('plan',{from,to,date:$('date').value,start:selectedMinute(),arriveBy})
    .then(data=>receive({data}))
    .catch(()=>receive({data:{error:'Could not calculate this trip. Try again.'}}))
}

function walk(c,gap){
  const action=c.metres==null?'Change trains':'Walk to '+c.name+' · ≈'+c.metres+' m'
  const buffer=gap==null?'':' · '+(gap-c.minutes)+' min spare'
  return node('p',action+' · allow '+c.minutes+' min'+buffer,'walk')
}
function bar(label,p,caption){
  const row=node('div','','bar')
  row.append(node('b',label),node('span',caption),node('strong',percent(p)))
  const meter=node('div','','meter')
  const fill=node('div')
  fill.style.width=Math.min(100,p*100)+'%'
  meter.append(fill)
  row.append(meter)
  return row
}
const minutes=n=>(n>=.05?'+':'')+(Math.abs(n)<.05?0:n).toFixed(1)
function punctualityLabel({onTime,bySchedule}){
  return punctualityPair(percent(onTime)+' on time (+3 min)',percent(bySchedule)+' by schedule')
}
function stopCell(step,item){
  if(!step)return node('span','—')
  const cell=node('span',time(step.time))
  const label=step.kind==='track'?'Arrival':'Departure'
  if(step.event){
    const report=(step.event.source==='Recorded'?'Recorded ':'Estimated ')+time(step.time+step.event.delay)
    cell.append(node('small',report))
    item.append(node('small',label+' · '+report+' · '+minutes(step.event.delay)+' min'))
    return cell
  }
  const chance=node('small','','punctuality')
  chance.append(punctualityLabel(step))
  cell.append(node('span',minutes(step.mean)+' min','meanDelay'),chance)
  const source={start:'Starting delay',wait:'Change during stop',track:'Change en route'}[step.kind]
  item.append(node('small',label+' · Cumulative delay '+minutes(step.mean)+' min · SD '+step.spread.toFixed(1)+' min'))
  item.append(step.n?node('small',source+' '+minutes(step.delta)+' min · SD '+step.sd.toFixed(1)+' min · '+step.n+' report'+(step.n===1?' (SD assumed 0)':'s')):
    node('small',source+' unavailable. Assumed 0 min.','note'))
  return cell
}
function timetableOnly(train){
  return train.line.startsWith('ØT ') && !train.depDelay && !train.arrDelay &&
    train.steps.every(step=>!step.n && !step.event)
}
function breakdown(train,open){
  const {steps,dep}=train
  const scheduled=timetableOnly(train)
  // The model can start at an earlier report, before the passenger boards.
  const boarding=steps.findIndex(s=>s.kind!=='track' && s.time===dep)
  const stops=[]
  for(const step of steps.slice(Math.max(0,boarding))){
    if(step.kind==='wait' && stops.length)stops.at(-1).departure=step
    else if(step.kind==='track')stops.push({station:step.station,arrival:step})
    else stops.push({station:step.station,departure:step})
  }
  const details=node('details','','breakdown')
  details.open=open
  const count=stops.length-2
  const stopLabel=count===0?'Nonstop':count+' intermediate stop'+(count===1?'':'s')
  const last=steps.at(-1)
  details.append(node('summary',stopLabel+(scheduled?' · Timetable only':' · Arrival delay '+minutes(last.mean)+' min · SD '+last.spread.toFixed(1)+' min')))
  if(!scheduled)details.append(node('p',stops[0].station+' → '+last.station+' · Times show the schedule and average cumulative delay. “By schedule” includes early trains. “On time” allows 3 extra minutes.'))
  if(boarding>0){
    const prior=node('details','','step')
    prior.append(node('summary','Before boarding · '+steps[0].station+' at '+time(steps[0].time+steps[0].event.delay)))
    for(const step of steps.slice(0,boarding)){
      prior.append(node('small',step.station+' · '+time(step.time)))
      stopCell(step,prior)
    }
    details.append(prior)
  }
  const rows=node('div','','trains stopRows')
  const heading=node('div','','trainRow headings')
  for(const label of ['Station','Arrival','Departure'])heading.append(node('span',label))
  rows.append(heading)
  details.append(rows)
  for(const stop of stops){
    if(scheduled){
      const row=node('div','','trainRow')
      row.append(node('b',stop.station))
      for(const event of [stop.arrival,stop.departure])row.append(node('span',event?time(event.time):'—'))
      rows.append(row)
      continue
    }
    const item=node('details','','step')
    const row=node('summary','','trainRow')
    item.append(row)
    row.append(node('b',stop.station),stopCell(stop.arrival,item),stopCell(stop.departure,item))
    rows.append(item)
  }
  if(!scheduled)details.append(node('p','Select a station for delay details. SD is standard deviation.'))
  return {details,stopLabel}
}
function timeAxis(lo,hi){
  const axis=node('div','','axis')
  const ticks=Math.min(4,hi-lo)
  for(let i=0;i<=ticks;i++)axis.append(node('span',time(lo+Math.round((hi-lo)*i/(ticks||1)))))
  return axis
}
function histogram(times,scheduled,deadline){
  const plot=node('div','','plot')
  if(!times.length)return plot
  const peak=Math.max(...times.map(t=>t.p))
  const visible=times.filter(t=>t.p>=peak*.001)
  const lo=visible[0].time,hi=visible.at(-1).time
  const width=Math.max(1,Math.ceil((hi-lo+1)/70))
  // Split at both boundaries so wide bars never mix grace minutes with late arrivals.
  const groups=[]
  let index=times.indexOf(visible[0])
  for(let first=lo;first<=hi;){
    const early=first<=scheduled,grace=!early && first<=deadline
    const boundary=early?scheduled:grace?deadline:hi
    const last=Math.min(hi,boundary,first+width-1)
    let p=0
    while(index<times.length && times[index].time<=last)p+=times[index++].p
    groups.push({first,last,p,cls:early?'early':grace?'grace':'late'})
    first=last+1
  }
  const bars=node('div','','histogram'),caption=node('small','Hover or focus a bar for its probability.')
  const max=Math.max(...groups.map(g=>g.p))
  for(const {first,last,p,cls} of groups){
    const bin=node('div','',cls)
    bin.style.flexGrow=last-first+1
    bin.style.height=100*p/max+'%'
    if(p){
      bin.tabIndex=0
      bin.title=(first<last?time(first)+' – ':'')+time(last)+' · '+percent(p)
      bin.setAttribute('aria-label',bin.title)
      bin.onmouseenter=bin.onfocus=()=>caption.textContent=bin.title
    }
    bars.append(bin)
  }
  plot.append(bars,timeAxis(lo,hi),caption)
  return plot
}
const palette=['#087e83','#4a67cf','#db712c','#9452ae','#62922b','#c34466','#338ec4','#ae8210']
function connectionsView(stage,station){
  const {transfer,edges,lost}=stage
  const view=node('div','','connections')
  const rows=node('div','','trains')
  const heading=node('div','','trainRow headings')
  const share=node('span','Chance')
  heading.append(node('span','Train'),node('span','Departs'),node('span','Arrives'),share)
  rows.append(heading)
  const values=[],series=[]
  const color=i=>i===edges.length?'#77828c':palette[i]??'hsl('+Math.round(i*137.508%360)+' 55% 41%)'
  const extra=Math.max(0,edges.length-palette.length)
  const later=node('details','','later')
  const laterLabel=node('summary','','trainRow')
  const laterChance=node('strong')
  const title=node('b','Miss all listed trains')
  const action=node('span','','expandAction')
  const label=node('div','','missLabel')
  label.append(title,action)
  laterLabel.append(label,laterChance)
  later.append(laterLabel)
  function updateLabel(){
    title.textContent=later.open && extra?'Miss the first '+palette.length+' trains':'Miss all listed trains'
    const target=extra?extra+' later train'+(extra===1?'':'s'):'details'
    action.textContent=(later.open?'Hide ':'Show ')+target
  }
  later.ontoggle=updateLabel
  updateLabel()
  function updateChances(probabilities,total){
    let remaining=probabilities?(probabilities[edges.length]||0)/total:lost
    values.forEach((v,i)=>{
      const p=probabilities?(probabilities[i]||0)/total:edges[i]?.chance??lost
      v.textContent=percent(p)
      if(i>=palette.length && i<edges.length)remaining+=p
    })
    laterChance.textContent=percent(remaining)
  }
  function highlight(index){
    for(const [i,pieces] of series.entries()){
      for(const piece of pieces||[])piece.style.opacity=index==null || index===i?'1':'.15'
    }
  }
  for(const [i,edge] of edges.entries()){
    const {details,stopLabel}=breakdown(edge,i===0)
    const row=details.querySelector('summary')
    row.className='trainRow'
    const train=trainLabel(edge.line)
    train.append(node('small',stopLabel,'stopCount'))
    train.style.setProperty('--swatch',color(i))
    const value=node('strong',percent(edge.chance))
    values.push(value)
    if(!edge.depDelay && !edge.arrDelay && delayLabel(edge))train.append(node('small',delayLabel(edge),'reported'))
    row.replaceChildren(train,reportedTime(edge.dep,edge.depDelay),reportedTime(edge.arr,edge.arrDelay),value)
    row.onmouseenter=row.onfocus=()=>highlight(i)
    row.onmouseleave=row.onblur=()=>highlight(null)
    const list=i<palette.length?rows:later
    list.append(details)
    const missing=edge.steps.filter(s=>!s.n && !s.event).length
    if(missing)list.append(node('small',missing+' missing estimate'+(missing===1?'':'s')+' · assumed 0 min each','note'))
  }
  if(extra || lost>1e-8){
    rows.append(later)
    if(lost>1e-8){
      if(extra){
        const row=node('div','','trainRow unresolved')
        const missed=node('b','Miss all '+edges.length+' trains')
        missed.style.setProperty('--swatch',color(edges.length))
        const value=node('strong')
        values.push(value)
        row.append(missed,value)
        later.append(row)
      }
      later.append(node('small','The last matching train in the three-hour window leaves at '+time(edges.at(-1).dep)+'. Arrival after missing it is unknown.','note'))
    }
  }
  updateChances()
  if(!transfer)return {view,rows}
  const {lo,hi,width,groups}=transfer
  const max=Math.max(...groups.map(g=>g.p))
  const chart=node('div','','stacks')
  chart.setAttribute('aria-label','Arrival distribution at '+station+' by onward train')
  const hint='Hover to preview connection chances. Select a bar to keep that time.'
  const caption=node('small',hint,'readout')
  let pinned
  const clearTime=node('button','Show all times','clearTime')
  clearTime.hidden=true
  clearTime.onclick=()=>{
    pinned?.setAttribute('aria-pressed','false')
    pinned=null
    clearTime.hidden=true
    reset()
  }
  function reset(){
    if(pinned)return
    caption.textContent=hint
    share.textContent='Chance'
    updateChances()
  }
  for(const [k,{p,parts}] of groups.entries()){
    const start=lo+k*width,end=Math.min(hi,start+width-1)
    const range=time(start)+(end===start?'':'–'+time(end))
    const column=node(p?'button':'div','','column')
    parts.forEach((mass,i)=>{
      if(!mass)return
      const piece=node('div')
      piece.style.height=100*mass/max+'%'
      piece.style.background=color(i)
      column.append(piece)
      if(!series[i])series[i]=[]
      series[i].push(piece)
    })
    if(p){
      column.setAttribute('aria-pressed','false')
      column.setAttribute('aria-label',range+' · '+percent(p)+' of journeys')
      function preview(){
        if(pinned && pinned!==column)return
        share.textContent='Selected'
        caption.textContent=range+' · '+percent(p)+' of journeys arrive here.'
        updateChances(parts,p)
      }
      column.onmouseenter=column.onfocus=preview
      column.onclick=()=>{
        if(pinned===column)return clearTime.onclick()
        pinned?.setAttribute('aria-pressed','false')
        pinned=column
        pinned.setAttribute('aria-pressed','true')
        clearTime.hidden=false
        preview()
      }
      column.onmouseleave=column.onblur=reset
    }
    chart.append(column)
  }
  const readout=node('div','','readout')
  readout.append(caption,clearTime)
  view.append(node('b','Arrival time by onward train'),chart,timeAxis(lo,hi),readout)
  return {view,rows}
}
function show({graph,times,scheduled,deadline,probability,bySchedule,reference},button){
  for(const b of options.children)b.setAttribute('aria-pressed',String(button===b))
  const path=node('section'),chart=node('section')
  path.append(node('h2','Journey'),node('p','Scheduled times · +min shows reported delays'))
  let rows
  for(const [index,g] of graph.entries()){
    if(g.access)path.append(node('h3',g.access.from),walk(g.access))
    if(!index || graph[index-1].to!==g.from)path.append(node('h3',g.from))
    const branches=node('div','','branches')
    if(index)branches.append(rows)
    else{
      const first=g.edges[0]
      const line=node('div','','firstTrain')
      const timing=node('span')
      timing.append(reportedTime(first.dep,first.depDelay),' → ',reportedTime(first.arr,first.arrDelay))
      line.append(trainLabel(first.line),timing)
      if(!first.depDelay && !first.arrDelay && delayLabel(first))line.firstChild.append(node('small',delayLabel(first),'reported'))
      branches.append(line,breakdown(first,true).details)
      const missing=first.steps.filter(s=>!s.n && !s.event).length
      if(missing)branches.append(node('small',missing+' missing estimate'+(missing===1?'':'s')+' · assumed 0 min each','note'))
    }
    path.append(branches,node('h3',g.to))
    if(g.change){
      const next=graph[index+1]
      if(next){
        const transfer=connectionsView(next,g.to)
        rows=transfer.rows
        path.append(transfer.view)
      }
      path.append(walk(g.change,next?next.edges[0].dep-g.edges[0].arr:null))
      if(!next)path.append(node('h3',g.change.name))
    }
  }
  chart.append(node('h2','Arrival at '+$('to').value))
  if(graph.length===1 && timetableOnly(graph[0].edges[0])){
    chart.append(node('b','Scheduled arrival '+time(reference.time)),
      node('p','No live delay or historical estimate is available for this train. Punctuality is unknown.'))
    result.replaceChildren(path,chart)
    return
  }
  chart.append(arriveBy?bar('By '+time(deadline),probability,'By requested time'):punctualityPair(
    bar('By '+time(deadline),probability,'On time (+3 min)'),
    bar('By '+time(scheduled),bySchedule,'By schedule'),'div'))
  const stats=node('div','','stats')
  const comparison=node('div',reference.source)
  comparison.append(node('b',time(reference.time)),node('small',reference.delay?'Reported +'+reference.delay+' min':'Timetable'))
  stats.append(comparison)
  for(const [q,label] of [[.5,'Median'],[.95,'95% arrive by']]){
    const value=times.find(t=>t.total>=q-1e-8)
    const stat=node('div',label)
    stat.append(node('b',value?time(value.time):'—'))
    if(!value)stat.append(node('small','Only '+percent(times.at(-1)?.total||0)+' covered'))
    stats.append(stat)
  }
  chart.append(stats)
  if(reference.walk)chart.append(node('small','All three times include a '+reference.walk+' min walk from '+graph.at(-1).to+'.'))
  if(times.length>1)chart.append(node('p',arriveBy?'Arrival distribution · orange shows arrivals after '+time(deadline):'Arrival distribution · teal by schedule, white +1–3 min, orange +4 min or more'),histogram(times,arriveBy?deadline:scheduled,deadline))
  const bins=node('details','','bins')
  bins.append(node('summary','Arrival probabilities by minute'))
  for(const {time:t,p} of times)bins.append(bar(time(t),p,''))
  if(times.length)chart.append(bins)
  const lost=1-(times.at(-1)?.total||0)
  if(lost>1e-8)chart.append(node('p',percent(lost)+' miss all connections in the search window. Their arrival times are unresolved.','note'))
  result.replaceChildren(path,chart)
}
function showStations({names,first,last}){
  stations=names
  $('date').min=first
  $('date').max=last
  fields.disabled=false
  setNow()
  if(!statusText.textContent)statusText.textContent='Timetable available '+first+' – '+last
}
async function api(endpoint,params={}){
  const response=await fetch('/api/'+endpoint+'?'+new URLSearchParams(params),{signal:AbortSignal.timeout(30000)})
  if(!response.ok)throw Error(response.status)
  return response.json()
}
async function loadTimetable(){
  try{
    const data=await api('stations')
    try{
      localStorage.setItem(stationKey,JSON.stringify({...data,day:copenhagenNow()[0]}))
    }catch{} // Storage may be disabled or full.
    showStations(data)
  }catch{statusText.textContent='Planner unavailable. Reload to try again.'}
}
function receive({data}){
  fields.disabled=false
  if(data.error){statusText.textContent=data.error;return}
  if(!data.plans.length){
    statusText.textContent='No trip found within 12 hours and three changes. Try a different time or date.'
    return
  }
  const live=data.plans.some(p=>p.graph.some(g=>g.edges.some(e=>e.depDelay>0 || e.arrDelay>0 || e.steps.some(s=>s.event))))
  statusText.textContent=(live?'Latest reports · ':'')+(data.history?'Estimates from delay history · Select a departure':'Delay history unavailable. Unreported changes assumed to be 0 min.')
  for(const plan of data.plans){
    let total=0
    plan.times=plan.times.map(([time,p])=>({time,p,total:total+=p}))
    const first=plan.graph[0],last=plan.graph.at(-1),n=plan.graph.length-1
    const button=node('button',time(first.edges[0].dep-(first.access?.minutes||0))+' → '+time(last.edges[0].arr+(last.change?.minutes||0)))
    button.append(node('small',first.edges[0].line+' · '+(n?n+' change'+(n>1?'s':''):'Direct')))
    const delayed=plan.graph.find(g=>delayLabel(g.edges[0]))?.edges[0]
    if(delayed)button.append(node('small',(delayed===first.edges[0]?'':delayed.line+' · ')+delayLabel(delayed),'reported'))
    plan.deadline=arriveBy?selectedMinute():plan.onTimeBy
    plan.probability=arriveBy?(plan.times.findLast(t=>t.time<=plan.deadline)?.total??0):plan.onTime
    const chance=node('small','')
    if(!n && timetableOnly(first.edges[0]))chance.append('Timetable only')
    else chance.append(arriveBy?percent(plan.probability)+' by '+time(plan.deadline):punctualityLabel(plan))
    button.append(chance)
    button.onclick=()=>show(plan,button)
    options.append(button)
  }
  resetPunctuality()
  options.firstChild.click()
}
function cachedStations(){
  try{
    const data=JSON.parse(localStorage.getItem(stationKey))
    const date=/^\d{4}-\d{2}-\d{2}$/
    if(data?.day===copenhagenNow()[0] && date.test(data.first) && date.test(data.last) &&
       data.first<=data.last && Array.isArray(data.names) && data.names.length &&
       data.names.every(name=>typeof name==='string' && name.trim()))return data
  }catch{} // Fall back to the timetable for unreadable caches.
}
stationPicker('from')
stationPicker('to')
const cached=cachedStations()
if(cached)showStations(cached)
else loadTimetable()
