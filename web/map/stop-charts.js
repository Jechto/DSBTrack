const stopToggle=$('#stop-toggle'),stopKey=$('#stop-key')
let stopRequest=0
function resetStopCharts(){
  clearInterval(punctualityTimer)
  stopRequest++
  stopToggle.setAttribute('aria-expanded','false')
  stopKey.hidden=true
  $('#stop-method').open=false
  $('#journey').classList.remove('expanded')
}
function stopPercent(p){
  return p>0 && p<.01?'<1%':p<1-1e-8 && p>.99?'>99%':Math.round(p*100)+'%'
}
function stopReading(event,scheduled,reportedDelay){
  if(event.event)return {
    time:scheduled+event.event.delay,
    label:event.event.source==='Recorded'?'Recorded':'Estimated'
  }
  // An elapsed board estimate is useful even without a confirmed event.
  if(reportedDelay>0)return {time:scheduled+reportedDelay,label:'Reported'}
  return {time:scheduled,label:'Scheduled'}
}
function stopChart(event,scheduled,kind,width,reportedDelay,scheduleOnly){
  const cell=node('span','')
  cell.className='stop-chart'
  if(!event || scheduled==null)return cell
  if(event.past || event.event || scheduleOnly){
    const reading=stopReading(event,scheduled,reportedDelay)
    const label=reading.label,time=stamp(reading.time)
    cell.classList.add('known')
    cell.append(node('strong',time),label)
    cell.title=label==='Scheduled'?'Scheduled time only. No report available.':
      label==='Recorded'?'Confirmed by the operator.':'Based on the reported delay. Unconfirmed.'
    cell.setAttribute('aria-label',kind+' '+time+' · '+label)
    return cell
  }
  const {groups,n,median,p95}=event
  const bars=node('span','')
  bars.className='stop-bars'
  const peak=Math.max(...groups)
  const summary=stamp(scheduled+median)+' / '+stamp(scheduled+p95)
  const suffix=n?'':' *'
  const onTime='On time: '+stopPercent(groups[0]+groups[1])+suffix
  const info=node('span',summary)
  const strict='Strict: '+stopPercent(groups[0])+suffix
  const comparison=punctualityPair(onTime,strict)
  const chance=node('strong','')
  chance.append(comparison)
  bars.onpointerleave=()=>{
    info.textContent=summary
    chance.replaceChildren(comparison)
  }
  groups.forEach((p,i)=>{
    const bar=node('span','')
    bar.style.setProperty('--height',100*p/peak+'%')
    const last=scheduled+stopGrace+(i-1)*width
    const range=i===0?'By '+stamp(scheduled):i===1?stamp(scheduled+1)+' – '+stamp(scheduled+stopGrace):
      i===24?'From '+stamp(last-width+1):
      width===1?stamp(last):stamp(last-width+1)+' – '+stamp(last)
    bar.onpointerenter=()=>{
      info.textContent=range
      chance.textContent='Chance: '+stopPercent(p)+suffix
    }
    bars.append(bar)
  })
  cell.setAttribute('aria-label',kind+' median / 95% by '+summary+', '+onTime+' (through +'+stopGrace+' min), '+strict+' (by schedule)')
  cell.append(bars,info,chance)
  return cell
}
// A missing report is not evidence that the train was on time.
// Compare each event with the live clock, even when browsing an older board.
function upcomingStops(profile,times,minute){
  return profile.map(({arrival,departure},i)=>{
    const [,arr,dep]=times[i]
    const visible=(event,time)=>event && !event.event && time<=minute?{past:true}:event
    return {arrival:visible(arrival,arr),departure:visible(departure,dep)}
  })
}
function renderStopCharts(){
  const initial=!$('#calls .stop-chart')
  const trips=[journey,...journey.linked]
  const minute=now()-journey.midnight
  const profiles=journey.profiles.map((profile,t)=>upcomingStops(profile,trips[t].times,minute))
  const all=profiles.flatMap(stops=>stops.flatMap(stop=>Object.values(stop))).filter(e=>e && !e.past)
  const events=all.filter(e=>!e.event)
  const scheduleOnly=historyDataset(journey.line)==='800' && events.length &&
    all.every(e=>!e.n && !e.event)
  const width=journey.chartWidth
  profiles.forEach((profile,t)=>profile.forEach((event,i)=>{
    const stop=trips[t].stops[i]
    stop.row.querySelectorAll('.stop-chart').forEach(cell=>cell.remove())
    stop.row.append(stopChart(event.arrival,stop.arrival,'Arrival',width,stop.lateIn,scheduleOnly),
      stopChart(event.departure,stop.departure,'Departure',width,stop.lateOut,scheduleOnly))
  }))
  const missing=events.some(e=>!e.n)
  stopKey.textContent=all.length===events.length?'Historical estimates from the first stop':
    all.some(e=>e.event?.source==='Reported')?'Using elapsed reports as estimates':'Using recorded times'
  if(events.length)stopKey.append(' · Median / 95% by · On time allows +'+stopGrace+' min · Strict means by schedule')
  else stopKey.textContent='No upcoming arrivals or departures.'
  const legend=node('div','')
  legend.append(node('span','Scheduled or earlier'),node('span','+1–'+stopGrace+' min'),node('span','Late · '+width+' min per bar'))
  if(events.length)stopKey.append(legend)
  if(missing)stopKey.append(node('div','* Missing history for this step. Assumed 0 min additional delay.'))
  if(scheduleOnly)stopKey.textContent='No delay history available. Times follow the timetable unless a delay is reported.'
  journey.chartWindow=chartWindow(minute)
  if(initial && !stopKey.hidden)centerRow(journey.focus,journey.focusTrip||journey)
}
function chartWindow(minute){
  return [journey,...journey.linked].map(trip=>trip.times.map(([,a,d])=>
    Number(a!=null && a<=minute)+2*Number(d!=null && d<=minute)).join('')).join('/')
}
function refreshChartWindow(){
  if(journey?.profiles && !stopKey.hidden && journey.chartWindow!==chartWindow(now()-journey.midnight)){
    renderStopCharts()
  }
}
function stopChartError(message){
  document.querySelectorAll('#calls .stop-chart').forEach(cell=>cell.remove())
  stopKey.textContent=message+' Collapse and reopen to retry.'
}
async function requestStopCharts(){
  if(journey.pendingCharts)return
  const {path,midnight,chartKey}=journey
  if(path>=metroStart)return stopChartError('Delay history unavailable for metro trains.')
  if(!journey.profiles)stopKey.textContent='Calculating stop distributions…'
  const request=++stopRequest
  journey.pendingCharts=true
  try{
    const data=await mapAPI('charts',{path,day:midnight/dayMinutes,key:chartKey||''})
    if(!journey||request!==stopRequest)return
    if(data.error)return stopChartError(data.error)
    if(data.profiles){
      journey.chartKey=data.key
      journey.chartWidth=data.width
      journey.profiles=data.profiles
      renderStopCharts()
    }else refreshChartWindow()
  }catch{
    if(journey&&request===stopRequest)stopChartError('Could not load distributions.')
  }finally{if(journey&&request===stopRequest)journey.pendingCharts=false}
}
stopToggle.onclick=()=>{
  const open=stopKey.hidden
  stopToggle.setAttribute('aria-expanded',String(open))
  stopKey.hidden=!open
  $('#journey').classList.toggle('expanded',open)
  if(open){
    resetPunctuality()
    requestStopCharts()
  }else clearInterval(punctualityTimer)
  centerRow(journey.focus,journey.focusTrip||journey)
  draw()
}
