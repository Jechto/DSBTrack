const stopToggle=$('#stop-toggle'),stopKey=$('#stop-key')
let stopWorker,stopRequest=0
function resetStopCharts(){
  stopRequest++
  stopToggle.setAttribute('aria-expanded','false')
  stopKey.hidden=true
  $('#stop-method').open=false
  $('#journey').classList.remove('expanded')
}
function stopPercent(p){
  return p>0 && p<.01?'<1%':p<1-1e-8 && p>.99?'>99%':Math.round(p*100)+'%'
}
function stopQuantile(bins,q){
  let sum=0
  for(const [minute,p] of bins)if((sum+=p)>=q-1e-9)return minute
  return bins.at(-1)[0]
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
function stopChart(event,scheduled,kind,width,reportedDelay){
  const cell=node('span','')
  cell.className='stop-chart'
  if(!event || scheduled==null)return cell
  if(event.past || event.event){
    const reading=stopReading(event,scheduled,reportedDelay)
    const label=reading.label,time=stamp(reading.time)
    cell.classList.add('known')
    cell.append(node('strong',time),label)
    cell.title=label==='Scheduled'?'Scheduled time only. No report available.':
      label==='Recorded'?'Confirmed by the operator.':'Based on the reported delay. Unconfirmed.'
    cell.setAttribute('aria-label',kind+' '+time+' · '+label)
    return cell
  }
  const {bins,n}=event
  const bars=node('span','')
  bars.className='stop-bars'
  const groups=Array(25).fill(0)
  for(const [m,p] of bins)groups[Math.min(24,Math.max(0,Math.ceil(m/width)))]+=p
  const peak=Math.max(...groups)
  const summary=stamp(scheduled+stopQuantile(bins,.5))+' / '+stamp(scheduled+stopQuantile(bins,.95))
  const suffix=n?'':' *'
  const onTime='On-time: '+stopPercent(groups[0])+suffix
  const info=node('span',summary)
  const chance=node('strong',onTime)
  bars.onpointerleave=()=>{
    info.textContent=summary
    chance.textContent=onTime
  }
  groups.forEach((p,i)=>{
    const bar=node('span','')
    bar.style.setProperty('--height',100*p/peak+'%')
    const last=scheduled+i*width
    const range=i===0?'By '+stamp(scheduled):i===24?'From '+stamp(last-width+1):
      width===1?stamp(last):stamp(last-width+1)+' – '+stamp(last)
    bar.onpointerenter=()=>{
      info.textContent=range
      chance.textContent='Chance: '+stopPercent(p)+suffix
    }
    bars.append(bar)
  })
  cell.setAttribute('aria-label',kind+' median / 95% by '+summary+', '+onTime)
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
  const width=Math.max(1,Math.ceil(Math.max(0,...events.map(e=>stopQuantile(e.bins,.995)))/23))
  profiles.forEach((profile,t)=>profile.forEach((event,i)=>{
    const stop=trips[t].stops[i]
    stop.row.querySelectorAll('.stop-chart').forEach(cell=>cell.remove())
    stop.row.append(stopChart(event.arrival,stop.arrival,'Arrival',width,stop.lateIn),
      stopChart(event.departure,stop.departure,'Departure',width,stop.lateOut))
  }))
  const missing=events.some(e=>!e.n)
  stopKey.textContent=all.length===events.length?'Historical estimates from the first stop':
    all.some(e=>e.event?.source==='Reported')?'Using elapsed reports as estimates':'Using recorded times'
  if(events.length)stopKey.append(' · Median / 95% by · On time')
  else stopKey.textContent='No upcoming arrivals or departures.'
  const legend=node('div','')
  legend.append(node('span','On time or early'),node('span','Late · '+width+' min per bar'))
  if(events.length)stopKey.append(legend)
  if(missing)stopKey.append(node('div','* Missing history for this step. Assumed 0 min additional delay.'))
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
function requestStopCharts(){
  const stopTrips=[journey,...journey.linked].map(({line,number,calls,liveID})=>({
    line,number,calls,serviceDay:journey.midnight/dayMinutes,
    events:trainEvents(schedule,calls,liveID,journey.midnight,stopFeed)
  }))
  const key=JSON.stringify(stopTrips.map(t=>t.events))
  if(key===journey.chartKey){
    if(journey.pendingCharts)return
    if(journey.profiles){
      refreshChartWindow()
      return
    }
  }
  journey.chartKey=key
  if(!journey.profiles)stopKey.textContent='Calculating stop distributions…'
  journey.profiles=null
  const request=++stopRequest
  journey.pendingCharts=true
  if(!stopWorker){
    stopWorker=new Worker('plan-worker.js?v=6')
    stopWorker.onmessage=({data})=>{
      if(!journey || data.request!==stopRequest)return
      journey.pendingCharts=false
      if(data.profiles){
        journey.profiles=data.profiles
        renderStopCharts()
      }
      else stopChartError('Delay history unavailable.')
      if(data.error){stopWorker.terminate();stopWorker=null}
    }
    stopWorker.onerror=()=>{
      stopWorker.terminate()
      stopWorker=null
      if(!journey)return
      journey.pendingCharts=false
      stopChartError('Could not load distributions.')
    }
  }
  stopWorker.postMessage({stopTrips,request})
}
stopToggle.onclick=()=>{
  const open=stopKey.hidden
  stopToggle.setAttribute('aria-expanded',String(open))
  stopKey.hidden=!open
  $('#journey').classList.toggle('expanded',open)
  if(open)requestStopCharts()
  centerRow(journey.focus,journey.focusTrip||journey)
  draw()
}
