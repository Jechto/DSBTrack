const $=id=>document.getElementById(id)
const form=document.querySelector('form'),fields=document.querySelector('fieldset')
const statusText=$('status'),options=$('options'),result=$('result')
const worker=new Worker('plan-worker.js')
const node=(tag,text,cls='')=>{
  const el=document.createElement(tag)
  el.textContent=text
  el.className=cls
  return el
}
const pad=n=>String(n).padStart(2,'0')
function time(m){
  const day=Math.floor(m/1440)
  return pad(Math.floor(m/60)%24)+':'+pad(m%60)+(day?' +'+day+'d':'')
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
  const [h,m]=$('time').value.split(':').map(Number)
  fields.disabled=true
  statusText.textContent='Finding connections and checking delay history…'
  worker.postMessage({from,to,date:$('date').value,start:h*60+m})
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
function breakdown(steps){
  const details=node('details','','breakdown')
  const last=steps.at(-1)
  details.append(node('summary','Train delay '+minutes(last.mean)+' min · SD '+last.spread.toFixed(1)+' min'))
  details.append(node('p','Times are scheduled. Trains can arrive early but never depart early. SD is standard deviation.'))
  for(const step of steps){
    const title={start:'Depart',wait:'After wait at',track:'Arrive at'}[step.kind]
    const item=node('div','','step')
    item.append(node('b',time(step.time)+' · '+title+' '+step.station),
      node('strong',step.event?time(step.time+step.event.delay):percent(step.onTime)+' on time'))
    if(step.event){
      item.append(node('small',step.event.source==='Recorded'?'Recorded time':'Estimated from the latest report'))
      details.append(item)
      continue
    }
    const source={start:'Departure',wait:'Wait',track:'Track'}[step.kind]
    item.append(step.n?node('small','Historical '+source.toLowerCase()+' '+minutes(step.delta)+' min · SD '+step.sd.toFixed(1)+' · '+step.n+' report'+(step.n===1?' (SD assumed 0)':'s')):
      node('small','No '+source.toLowerCase()+' estimate. Assumed 0 min.','note'))
    item.append(node('small','Cumulative delay '+minutes(step.mean)+' min · SD '+step.spread.toFixed(1)+' min'))
    details.append(item)
  }
  return details
}
function timeAxis(lo,hi){
  const axis=node('div','','axis')
  const ticks=Math.min(4,hi-lo)
  for(let i=0;i<=ticks;i++)axis.append(node('span',time(lo+Math.round((hi-lo)*i/(ticks||1)))))
  return axis
}
function histogram(times,scheduled){
  const plot=node('div','','plot')
  if(!times.length)return plot
  const peak=Math.max(...times.map(t=>t.p))
  const visible=times.filter(t=>t.p>=peak*.001)
  const lo=visible[0].time,hi=visible.at(-1).time
  const width=Math.max(1,Math.ceil((hi-lo+1)/70))
  const groups=new Map()
  for(const {time:t,p} of times){
    if(t<lo || t>hi)continue
    const end=scheduled+Math.ceil((t-scheduled)/width)*width
    groups.set(end,(groups.get(end)||0)+p)
  }
  const bars=node('div','','histogram'),caption=node('small','Hover or focus a bar for its probability.')
  const max=Math.max(...groups.values())
  for(let end=groups.keys().next().value;end<hi+width;end+=width){
    const p=groups.get(end)||0
    const bin=node('div','',end>scheduled?'late':'early')
    bin.style.height=100*p/max+'%'
    if(p){
      bin.tabIndex=0
      const first=Math.max(lo,end-width+1),last=Math.min(hi,end)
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
    const details=breakdown(edge.steps)
    const row=details.querySelector('summary')
    row.className='trainRow'
    const train=trainLabel(edge.line)
    train.style.setProperty('--swatch',color(i))
    const value=node('strong',percent(edge.chance))
    values.push(value)
    row.replaceChildren(train,node('span',time(edge.dep)),node('span',time(edge.arr)),value)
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
  if(!transfer.length)return {view,rows}
  const peak=Math.max(...transfer.map(t=>t.p))
  const visible=transfer.filter(t=>t.p>=peak*.001)
  const lo=visible[0].time,hi=visible.at(-1).time
  const width=Math.max(1,Math.ceil((hi-lo+1)/56))
  const groups=Array.from({length:Math.ceil((hi-lo+1)/width)},()=>({p:0,parts:[]}))
  for(const bin of transfer){
    if(bin.time<lo || bin.time>hi)continue
    const group=groups[Math.floor((bin.time-lo)/width)]
    group.p+=bin.p
    bin.parts.forEach((p,i)=>group.parts[i]=(group.parts[i]||0)+p)
  }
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
function show({graph,times,scheduled,onTime,reference},button){
  for(const b of options.children)b.setAttribute('aria-pressed',String(button===b))
  const path=node('section'),chart=node('section')
  path.append(node('h2','Journey'),node('p','Scheduled times · select a train for delay details'))
  let rows
  for(const [index,g] of graph.entries()){
    if(g.access)path.append(node('h3',g.access.from),walk(g.access))
    if(!index || graph[index-1].to!==g.from)path.append(node('h3',g.from))
    const branches=node('div','','branches')
    if(index)branches.append(rows)
    else{
      const first=g.edges[0]
      const line=node('div','','firstTrain')
      line.append(trainLabel(first.line),node('span',time(first.dep)+' → '+time(first.arr)))
      branches.append(line,breakdown(first.steps))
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
  chart.append(bar('By '+time(scheduled),onTime,'On time'))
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
  if(times.length>1)chart.append(node('p','Arrival distribution · orange shows late arrivals'),histogram(times,scheduled))
  const bins=node('details','','bins')
  bins.append(node('summary','Arrival probabilities by minute'))
  for(const {time:t,p} of times)bins.append(bar(time(t),p,''))
  if(times.length)chart.append(bins)
  const lost=1-(times.at(-1)?.total||0)
  if(lost>1e-8)chart.append(node('p',percent(lost)+' miss all connections in the search window. Their arrival times are unresolved.','note'))
  result.replaceChildren(path,chart)
}
worker.onerror=()=>{statusText.textContent='Planner unavailable. Reload to try again.'}
worker.onmessage=({data})=>{
  fields.disabled=!stations
  if(data.error){statusText.textContent=data.error;return}
  if(data.names){
    stations=data.names
    stationPicker('from')
    stationPicker('to')
    const [date,clock]=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Copenhagen',dateStyle:'short',timeStyle:'short'}).format(new Date()).split(' ')
    $('date').min=data.first
    $('date').max=data.last
    $('date').value=date<data.first?data.first:date>data.last?data.last:date
    $('time').value=clock
    fields.disabled=false
    statusText.textContent='Timetable available '+data.first+' – '+data.last
    return
  }
  if(!data.plans.length){
    statusText.textContent='No trip found within 12 hours and three changes. Try a different time or date.'
    return
  }
  const live=data.plans.some(p=>p.graph.some(g=>g.edges.some(e=>e.steps.some(s=>s.event))))
  statusText.textContent=(live?'Latest reports · ':'')+(data.history?'Estimates from delay history · Select a departure':'Delay history unavailable. Unreported changes assumed to be 0 min.')
  for(const plan of data.plans){
    const first=plan.graph[0],last=plan.graph.at(-1),n=plan.graph.length-1
    const button=node('button',time(first.edges[0].dep-(first.access?.minutes||0))+' → '+time(last.edges[0].arr+(last.change?.minutes||0)))
    button.append(node('small',first.edges[0].line+' · '+(n?n+' change'+(n>1?'s':''):'Direct')))
    button.append(node('small',percent(plan.onTime)+' on time'))
    button.onclick=()=>show(plan,button)
    options.append(button)
  }
  options.firstChild.click()
}
