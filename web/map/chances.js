// Pool by service class and directed pair of consecutive stops. A wait
// belongs to the outgoing pair, so opposite directions stay separate.
function sectionKey(s,trip,i){
  const line=trip.line
  const group=/^(RE|RA|RX|030|031|75|76|80[2-6])$/.test(line)?'RE':
    historyDataset(line)==='801'?'S':line.startsWith('ICL')?'ICL':line
  const id=k=>s.locations[trip.calls[k][0]][3]
  return group+'/'+id(i)+'/'+id(i+1)
}

function record(stat,value,w){
  // Weighted Welford update. Equal weights recover the sample variance.
  const delta=value-stat.mean
  stat.n++
  stat.weight+=w
  stat.squaredWeights+=w*w
  stat.mean+=delta*w/stat.weight
  stat.sumSquares+=w*delta*(value-stat.mean)
  stat.variance=stat.n>1?Math.max(0,stat.sumSquares/(stat.weight-stat.squaredWeights/stat.weight)):0
}
const emptyStat=()=>({n:0,mean:0,sumSquares:0,variance:0,weight:0,squaredWeights:0})
const weekday=day=>(day+3)%7 // Monday = 0
function observationWeight(sample,number,dep,day,asOf){
  const age=asOf-sample.day
  if(age<0 || age>=32)return 0
  const a=weekday(sample.day),b=weekday(day)
  const calendar=a===b?1.5:(a<5)===(b<5)?1:.5
  const gap=Math.abs(sample.dep-dep)%dayMinutes
  const minutes=Math.min(gap,dayMinutes-gap)
  const service=number && sample.number===number && minutes<=15?4:minutes<=60?3:minutes<=120?2:1
  return (1-age/32)*calendar*service
}
// Each sample array belongs to one immutable feed revision. Cache fits only
// on the server and bound entries even for many different search dates.
function fitSection(samples,number,dep,day,asOf){
  if(!samples.fits)return calculateFit(samples,number,dep,day,asOf)
  const key=[number,dep,weekday(day),asOf].join('/')
  if(!samples.fits.has(key)){
    if(samples.fits.size>=64)samples.fits.delete(samples.fits.keys().next().value)
    samples.fits.set(key,calculateFit(samples,number,dep,day,asOf))
  }
  return samples.fits.get(key)
}
function calculateFit(samples,number,dep,day,asOf){
  const stats={start:emptyStat(),track:emptyStat(),wait:emptyStat()}
  for(const sample of samples){
    const w=observationWeight(sample,number,dep,day,asOf)
    if(!w)continue
    if(sample.start!=null)record(stats.start,sample.start,w)
    if(sample.wait!=null)record(stats.wait,sample.wait,w)
    if(sample.track!=null){
      record(stats.track,sample.track,w)
      stats.track.fastest=Math.min(stats.track.fastest??Infinity,sample.duration)
      if(sample.start===0)stats.track.earliest=Math.min(stats.track.earliest??0,sample.track)
    }
  }
  return stats
}
function sectionStats({s,trips},history){
  const sections=new Map()
  if(!history)return sections
  const feeds={'785':history,...history.regional}
  const dates=new Set(Object.values(feeds).flatMap(f=>Object.keys(f.days||{})))
  for(const date of dates){
    const offset=civilDay(date)-civilDay(s.first)
    const active=trips.filter(t=>s.calendars[t.service][offset]==='1' && !t.line.startsWith('Togbus'))
    const seen=new Set()
    for(const [trip,report] of historyReports(active,s,feeds,date)){
      if(report.cancelled)continue
      const {calls}=trip
      for(let i=0;i<calls.length-1;i++){
        const [u,inTime,dep]=calls[i],[v,arr]=calls[i+1]
        if(dep==null || arr==null)continue
        const src=s.locations[u][3],dst=s.locations[v][3]
        const key=sectionKey(s,trip,i)
        const event=[historyDataset(trip.line),trip.number||trip.path,src,dep,dst,arr].join('/')
        if(seen.has(event))continue
        seen.add(event)
        const sample={day:civilDay(date),number:trip.number,dep}
        const prefix=src+'/'+dep+'/'
        const departure=report.offsets.get(prefix+1)??report.offsets.get(prefix+5)
        if(departure!=null && !report.offsets.has(prefix+2))sample.start=departure
        const track=historyPair(report,src,dep,dst,arr)
        if(!track.reason){
          sample.track=track.delta
          sample.duration=arr-dep+track.delta
        }
        if(i>0 && inTime!=null){
          const wait=historyWait(report,src,inTime,dep)
          if(!wait.reason)sample.wait=wait.delta
        }
        if(sample.start==null && sample.wait==null && sample.track==null)continue
        if(!sections.has(key))sections.set(key,[])
        sections.get(key).push(sample)
      }
    }
  }
  return sections
}

// Standard normal CDF, Abramowitz & Stegun 26.2.17.
function normal(z){
  if(z===0)return .5
  const t=1/(1+.2316419*Math.abs(z))
  const tail=Math.exp(-z*z/2)/Math.sqrt(2*Math.PI)*t*
    (.319381530+t*(-.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))))
  return z<0?tail:1-tail
}
function addMass(map,time,p){
  if(p>0)map.set(time,(map.get(time)||0)+p)
}

// Carry point masses between stops. Sample the normal CDF in quarter-minute
// intervals with a boundary exactly at zero. Cache the kernel for each
// fractional offset so wide distributions don't repeat the same CDF calls.
function advance(input,stat,kind,scheduledMinutes=0){
  const output=new Map(),kernels=new Map()
  const sd=Math.sqrt(stat.variance),scale=4
  // Every unconstrained kernel lands on quarter-minute midpoints. Accumulate
  // those in a dense array, keeping exact (possibly off-grid) floors separate.
  let low=Infinity,high=-Infinity
  if(sd)for(const prior of input.keys()){
    low=Math.min(low,prior)
    high=Math.max(high,prior)
  }
  const origin=Math.floor((low+stat.mean-6*sd)*scale)-1
  const size=Math.ceil((high+stat.mean+6*sd)*scale)-origin+2
  const bins=size>0 && size<=65536?new Float64Array(size):null
  for(const [prior,mass] of input){
    // A normal tail cannot imply negative travel time. Only an on-time
    // departure can arrive early, within observed limits for this section.
    const floor=kind==='track'
      ?Math.max(prior+(stat.fastest??scheduledMinutes)-scheduledMinutes,prior===0?(stat.earliest??0):0)
      :Math.max(0,prior-scheduledMinutes)
    if(!sd){
      addMass(output,Math.max(floor,prior+stat.mean),mass)
      continue
    }
    const centre=(prior+stat.mean)*scale
    const base=Math.floor(centre),fraction=Math.round((centre-base)*1e9)/1e9
    let kernel=kernels.get(fraction)
    if(!kernel){
      const weights=[]
      const width=sd*scale,last=Math.ceil(fraction+6*width)
      const first=Math.floor(fraction-6*width)+1
      let previous=0
      for(let m=first;m<=last;m++){
        const total=m===last?1:normal((m-fraction)/width)
        weights.push(Math.max(0,total-previous))
        previous=total
      }
      kernel={first,weights}
      kernels.set(fraction,kernel)
    }
    const {first,weights}=kernel
    const start=base+first
    let i=0,held=0
    while(i<weights.length && (start+i-.5)/scale<=floor)held+=weights[i++]*mass
    addMass(output,floor,held)
    if(bins){
      for(;i<weights.length;i++)bins[start-origin+i]+=mass*weights[i]
    }else{
      for(;i<weights.length;i++)addMass(output,(start+i-.5)/scale,mass*weights[i])
    }
  }
  if(bins)for(let i=0;i<bins.length;i++){
    if(bins[i])addMass(output,(origin+i-.5)/scale,bins[i])
  }
  return output
}

function summarize(delays){
  let mean=0,second=0,onTime=0,bySchedule=0
  for(const [delay,p] of delays){
    mean+=delay*p
    second+=delay*delay*p
    if(delay<=stopGrace)onTime+=p
    if(delay<=0)bySchedule+=p
  }
  return {mean,spread:Math.sqrt(Math.max(0,second-mean*mean)),onTime,bySchedule}
}

function rideDistribution(s,sections,{run:{trip,shift},i,j,dep,events={},serviceDay,today},ready,onStep){
  const steps=[],missed=new Map()
  let delays=new Map([[0,1]]),chance=1
  function step(kind,k,stat,minute,scheduledMinutes){
    const event=events[k+(kind==='track'?'a':'d')]
    delays=event?new Map([[event.delay,1]]):advance(delays,stat,kind,scheduledMinutes)
    if(k===i && kind!=='track' && ready){
      // A late train may rescue a connection. Only propagate departures
      // the passenger could board, preserving the delay of each one.
      // Sweep both distributions once in time order. Passengers ready
      // exactly at departure board. Accumulate misses directly so very
      // unlikely later connections retain their small probability mass.
      const caught=new Map()
      const arrivals=[...ready].sort((a,b)=>a[0]-b[0])
      const departures=[...delays].sort((a,b)=>a[0]-b[0])
      let i=0,available=0,gone=0
      chance=0
      for(const [delay,p] of departures){
        while(i<arrivals.length && arrivals[i][0]<=dep+delay){
          const [time,mass]=arrivals[i++]
          available+=mass
          addMass(missed,time,mass*gone)
        }
        addMass(caught,delay,p*available)
        chance+=p*available
        gone+=p
      }
      for(;i<arrivals.length;i++)addMass(missed,arrivals[i][0],arrivals[i][1]*gone)
      if(chance){
        for(const [delay,mass] of caught)caught.set(delay,mass/chance)
        delays=caught
      }
    }
    const id=trip.calls[k][0]
    if(onStep)onStep(k,kind,delays,stat.n,event)
    steps.push({kind,station:s.stationNames[id]||s.locations[id][0],time:minute+shift,
      event,n:stat.n,delta:stat.mean,sd:Math.sqrt(stat.variance),...summarize(delays)})
  }
  // For a train already running, propagate from its last known event
  // before boarding. Never apply the historical start delay a second time.
  let start=i
  for(let k=i;k>=0;k--){
    if(events[k+'d'] || events[k+'a']){start=k;break}
  }
  const startsAtArrival=events[start+'a'] && !events[start+'d']
  if(startsAtArrival)step('track',start,emptyStat(),trip.calls[start][1],0)
  for(let k=start;k<j;k++){
    const samples=sections.get(sectionKey(s,trip,k))
    const stats=Array.isArray(samples)?fitSection(samples,trip.number,trip.calls[k][2],serviceDay,Math.min(serviceDay,today)):samples
    const kind=k===start && !startsAtArrival?'start':'wait'
    const [,arrival,departure]=trip.calls[k]
    step(kind,k,stats?.[kind]??emptyStat(),departure,kind==='wait'?departure-arrival:0)
    const next=trip.calls[k+1][1]
    step('track',k+1,stats?.track??emptyStat(),next,next-departure)
  }
  return {steps,delays,chance,missed}
}

// Keep per-stop histograms out of ordinary route searches.
function stopDistributions(s,sections,trip,today=trip.serviceDay){
  const stops=trip.calls.map(()=>({}))
  const ride={run:{trip,shift:0},i:0,j:stops.length-1,events:trip.events,serviceDay:trip.serviceDay,today}
  rideDistribution(s,sections,ride,null,(i,kind,delays,n,event)=>{
    const minutes=new Map()
    for(const [delay,p] of delays)addMass(minutes,Math.ceil(delay-1e-9),p)
    const bins=[...minutes].sort(([a],[b])=>a-b)
    stops[i][kind==='track'?'arrival':'departure']={bins,n,event}
  })
  return stops
}

function distribution(s,sections,stages,feed,date=s.first,today=civilDay(date)){
  let ready
  const graph=stages.map(({from,to,access,change,rides},index)=>{
    const arrivals=new Map(),edges=[],transfer=new Map()
    // Attribute each incoming arrival to its first successful connection.
    // Ready times include the walk, but the chart shows station arrival.
    function assign(time,column,p){
      const minute=Math.ceil(time-stages[index-1].change.minutes-1e-9)
      if(!transfer.has(minute))transfer.set(minute,{time:minute,p:0,parts:[]})
      const bin=transfer.get(minute)
      bin.p+=p
      bin.parts[column]=(bin.parts[column]||0)+p
    }
    for(const ride of rides){
      const {dep,arr,run:{trip}}=ride
      const events=feed?trainEvents(s,trip.calls,liveNumber(trip.line,trip.number,trip.path),
        civilDay(date)*dayMinutes+ride.run.shift,feed):{}
      const serviceDay=civilDay(date)+Math.floor(ride.run.shift/dayMinutes)
      const {steps,delays,chance,missed}=rideDistribution(s,sections,{...ride,events,serviceDay,today},ready)
      if(ready)for(const [time,mass] of ready){
        assign(time,edges.length,Math.max(0,mass-(missed.get(time)||0)))
      }
      for(const [delay,p] of delays){
        addMass(arrivals,arr+delay+(change?.minutes||0),chance*p)
      }
      // Operator forecasts are display-only. Only elapsed events reset the distribution.
      const depDelay=events[ride.i+'d']?.delay??(feed?reportedDelay(s,trip,ride.i,date,dep,'d',feed.delays):0)
      const arrDelay=events[ride.j+'a']?.delay??(feed?reportedDelay(s,trip,ride.j,date,arr,'a',feed.delays):0)
      edges.push({dep,arr,depDelay,arrDelay,line:[passengerLine(trip.line),trip.number].filter(Boolean).join(' '),chance,steps})
      ready=missed
      if(!ready.size)break
    }
    const lost=[...ready.values()].reduce((sum,p)=>sum+p,0)
    for(const [time,p] of ready)assign(time,edges.length,p)
    ready=arrivals
    return {from,to,access,change,edges,lost,transfer:[...transfer.values()].sort((a,b)=>a.time-b.time)}
  })
  // Round up only for display. A bin ending at the scheduled minute
  // includes all early and exactly on-time arrivals.
  const minutes=new Map()
  for(const [time,p] of ready)addMass(minutes,Math.ceil(time-1e-9),p)
  let cumulative=0
  const times=[...minutes].sort(([a],[b])=>a-b).map(([time,p])=>({time,p,total:cumulative+=p}))
  const last=stages.at(-1),scheduled=last.rides[0].arr+(last.change?.minutes||0)
  const onTimeBy=scheduled+stopGrace
  const onTime=times.findLast(t=>t.time<=onTimeBy)?.total??0
  const bySchedule=times.findLast(t=>t.time<=scheduled)?.total??0
  return {graph,times,scheduled,onTimeBy,onTime,bySchedule}
}
