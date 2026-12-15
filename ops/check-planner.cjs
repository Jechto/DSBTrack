// Run with node ops/check-planner.cjs from the repository root.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const vm=require('node:vm')
const {gunzipSync}=require('node:zlib')
for(const file of ['history-feed','planner','chances']){
  vm.runInThisContext(fs.readFileSync('web/map/'+file+'.js','utf8'),{filename:file})
}

for(const line of ['802','803','804','805','806']){
  assert.equal(passengerLine(line),'ØT')
  assert.equal(liveNumber(line,'1120',0),'800:1120')
}
assert.equal(passengerLine('RE'),'RE')
assert.equal(reportedDelay({locations:[['København H',0,0,'8600626']]},
  {line:'803',number:'1120',calls:[[0]]},0,'2026-12-15',1154,'d',
  {'800:1120/8600626/2026-12-15T19:14/d':6}),6)

// Transfer between two stations 111 metres apart across midnight.
const s={
  first:'2026-12-01',calendars:{first:'10',second:'01'},metro:[],
  stationNames:['A','B','C','D'],
  locations:[['A',10,55,'1'],['B',11,55,'2'],['C',11,55.001,'3'],['D',12,55,'4']],
  boards:{
    A:[[1420,'first','IC','10','B',0,0]],
    C:[[3,'second','C','11','D',1,0],[13,'second','C','12','D',2,0]]
  },
  paths:[[[0,1420,1420],[1,1433,1433]],[[2,3,3],[3,20,20]],[[2,13,13],[3,30,30]]]
}
const net=network(s)
const table=timetable(net,s.first,1400)
const plans=routes(net,table,'A','D').map(p=>connections(net,table,p))
assert.equal(plans.length,1)
assert.equal(plans[0][0].change.minutes,10)
assert.equal(net.transfers.get('B')[0].minutes,3)
assert.equal(plans[0][1].rides[0].dep,1443)
// An arrival deadline can require leaving yesterday. Later fallback trains
// must remain available for the distribution even when they miss the deadline.
const by=timetable(net,'2026-12-02',20,true)
const overnight=routes(net,by,'A','D')
assert.deepEqual(overnight.map(p=>[p.start,p.finish]),[[-20,20]])
assert.deepEqual(connections(net,by,overnight[0])[1].rides.map(r=>r.arr),[20,30])
assert.equal(routes(net,timetable(net,'2026-12-02',19,true),'A','D').length,0)
assert.equal(routes(net,timetable(net,'2026-12-02',2,true),'A','C').length,0)
assert.deepEqual(routes(net,timetable(net,'2026-12-02',30,true),'C','D').map(p=>p.start),[13,3])
const updates={'801:11/4/2026-12-02T00:20/a':6,'801:11/4/2026-12-02T00:20/d':9}
const fresh=eventFeed({updated:Date.now()/1000,delays:updates},[],s).delays
assert.deepEqual(arrivalReference(s,plans[0],s.first,fresh),{time:1466,delay:6,walk:0,source:'DSB S-tog'})
const expired=eventFeed({updated:Date.now()/1000-120,delays:updates},[],s)
assert.equal(expired,null)
const stale=expired?.delays??{}
assert.deepEqual(arrivalReference(s,plans[0],s.first,stale),{time:1460,delay:0,walk:0,source:'Rejseplanen'})
const withWalk=[{...plans[0][1],change:{minutes:10}}]
assert.equal(arrivalReference(s,withWalk,s.first,fresh).time,1476)
assert.equal(arrivalReference(s,plans[0],'2026-12-02',fresh).time,1460)
assert.equal(routes(net,timetable(net,'2026-12-02',0),'A','D').length,0)
const calculate=history=>distribution(s,sectionStats(net,history),plans[0],null,s.first,civilDay(s.first)+1)
const days={'2026-12-01':{'10':[[1,1420,1,0],[2,1433,0,6]]}}
const fallback=calculate({days})
assert.equal(fallback.graph[1].edges[0].chance,0)
assert.equal(fallback.graph[1].edges[1].chance,1)
assert.equal(fallback.times[0].time,1470)
assert.equal(fallback.onTime,0)
assert.equal(calculate(null).graph[0].edges[0].steps[1].n,0)
const regional={'801':{days:{'2026-12-02':{'11':[[3,3,1,7],[4,20,4,4]]}}}}
const delayed=calculate({days,regional})
assert.equal(delayed.times.length,1)
assert.equal(delayed.times[0].time,1464)
const missed=calculate({days:{'2026-12-01':{'10':[[1,1420,1,0],[2,1433,0,20]]}}})
assert.equal(missed.graph[1].lost,1)
assert.equal(missed.times.length,0)

// An 18-minute delay plus the walk leaves only the tenth train catchable.
const frequent={...s,boards:{A:s.boards.A,C:[]},paths:[s.paths[0]]}
for(let k=0;k<11;k++){
  const dep=3+2*k
  frequent.boards.C.push([dep,'second','C',String(11+k),'D',k+1,0])
  frequent.paths.push([[2,dep,dep],[3,dep+17,dep+17]])
}
const fn=network(frequent),ft=timetable(fn,s.first,1400)
const many=connections(fn,ft,routes(fn,ft,'A','D')[0])
const recovered=distribution(frequent,new Map([['IC/1/2',{start:emptyStat(),track:{mean:18,variance:0,n:1}}]]),many)
assert.equal(recovered.graph[1].edges.length,10)
assert.equal(recovered.times.find(t=>t.total>=.95).time,1478)

// Separate days supply the first section, the dwell, and the second section.
// No historical run covers both endpoints of the journey.
const direct={...s,calendars:{first:'1111111111'},boards:{A:s.boards.A},
  paths:[[[0,1420,1420],[1,1438,1438],[3,1470,1470]]]}
const network2=network(direct)
const reports={}
function report(day,rows){reports['2026-12-0'+day]={'10':rows}}
;[-5,5,15].forEach((value,i)=>report(i+1,[[1,1420,1,0],[2,1438,0,value]]))
;[0,2,4].forEach((value,i)=>report(i+4,[[2,1438,0,0],[2,1438,1,value]]))
;[-4,-1,2].forEach((value,i)=>report(i+7,[[2,1438,1,0],[4,1470,0,value]]))
reports['2026-12-10']={'10':[]}
const samples=sectionStats(network2,{days:reports})
const route=routes(network2,timetable(network2,direct.first,1400),'A','D')[0]
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' != '+b)
const monday=civilDay('2026-12-14')
const weight=(age,dep=357,number='10',target=monday)=>observationWeight(
  {day:monday-age,number,dep},'10',357,target,monday)
near(weight(0),6)
near(weight(7),6*25/32)
near(weight(16),4*.5*.5)
near(weight(1),4*.5*31/32)
near(weight(1,357,'10',monday+5),4*31/32)
near(weight(4),4*28/32)
near(weight(32),0)
near(weight(-1),0)
near(weight(0,372),6)
near(weight(0,373),4.5)
near(weight(0,417,'11'),4.5)
near(weight(0,477),3)
near(weight(0,478),1.5)
near(observationWeight({day:monday,number:'',dep:1435},'',5,monday,monday),4.5)
// Weights 4:3:1. The expired observation must not affect the fitted bounds.
const fit=fitSection([357,387,537,357].map((dep,i)=>({
  day:i===3?monday-32:monday,number:'10',dep,start:i*10,wait:i*10,track:i*10,duration:20-i
})),'10',357,monday,monday)
for(const stat of Object.values(fit)){
  assert.equal(stat.n,3)
  near(stat.mean,6.25)
  near(stat.variance,3100/38)
}
assert.equal(fit.track.fastest,18)
// The same trip must produce the same distribution in both views.
const weighted=distribution(direct,samples,[{rides:[route]}],null,'2026-12-14',monday)
const mapped=stopDistributions(direct,samples,{...route.run.trip,serviceDay:monday},monday)
assert.equal(weighted.graph[0].edges[0].steps[1].n,3)
assert.notEqual(weighted.graph[0].edges[0].steps[1].delta,5)
assert.deepEqual(mapped.at(-1).arrival.bins,weighted.times.map(t=>[t.time-route.arr,t.p]))
// Hold sample dates constant for the equal-weight Gaussian regression below.
const stats=new Map([...samples].map(([key,rows])=>[key,
  fitSection(rows.map(r=>({...r,day:monday})),'10',rows[0].dep,monday,monday)]))
const result=distribution(direct,stats,[{rides:[route]}])
const steps=result.graph[0].edges[0].steps
// The fastest observed run bounds the lower tail of the fitted normal.
assert.ok(steps[1].mean>5 && steps[1].mean<6)
assert.deepEqual(steps.map(t=>t.sd),[0,10,2,3])
near(steps[1].onTime,normal((3-5)/10))
near(steps[1].bySchedule,normal(-5/10))
assert.equal(summarize(new Map([[3,.6],[3.125,.4]])).onTime,.6)
assert.equal(result.onTimeBy,result.scheduled+3)
// Holding early trains changes the distribution carried into the next run.
assert.ok(steps[2].mean>7)
assert.ok(steps[3].mean>steps[2].mean-1)
assert.ok(steps[3].spread<Math.sqrt(100+4+9))
near(result.onTime,steps[3].onTime)
near(result.bySchedule,steps[3].bySchedule)
near(result.times.at(-1).total,1)
const branch=distribution(s,stats,plans[0])
near(branch.graph[1].edges[0].chance,.30853754)
near(branch.graph[1].edges[1].chance,.38292492)
near(branch.graph[1].lost,.30853754)
near(branch.onTime,.30853754)
near(branch.times.at(-1).total+branch.graph[1].lost,1)

// Half the Gaussian is early. That entire half leaves on schedule.
const uncertain={mean:0,variance:4,n:10}
const departures=advance(new Map([[0,1]]),uncertain,'start')
near(departures.get(0),.5)
assert.ok([...departures.keys()].every(d=>d>=0))
near([...departures.values()].reduce((a,b)=>a+b),1)
const early={mean:-4,variance:0,n:1,fastest:14,earliest:-4}
const zero=emptyStat()
const initial=new Map([[0,1]])
const arrivals=advance(initial,early,'track',18)
assert.equal(advance(initial,{...early,mean:-100,earliest:-100},'track',18).get(-4),1)
assert.equal(advance(new Map([[1,1]]),early,'track',18).get(0),1)
assert.equal(advance(initial,{...early,earliest:0},'track',18).get(0),1)
assert.equal(arrivals.get(-4),1)
assert.equal(advance(arrivals,zero,'wait',2).get(0),1)
assert.equal(advance(new Map([[5,1]]),early,'wait',2).get(3),1)
const held=new Map([
  ['IC/1/2',{start:early,track:early}],
  ['IC/2/4',{wait:zero,track:zero}]
])
const through=distribution(direct,held,[{rides:[route]}])
const profile=stopDistributions(direct,held,route.run.trip)
// A newer departure replaces both the upstream delay and its uncertainty.
const actual={'10/1/2026-12-01T23:40/d':15,'10/2/2026-12-01T23:58/d':20,
  '10/4/2026-12-02T00:30/a':22}
const midnight=civilDay(direct.first)*1440
const feed={actual,minute:midnight+1460,delays:{'10/2/2026-12-01T23:58/a':19,'10/2/2026-12-01T23:58/d':18}}
const events=trainEvents(direct,direct.paths[0],'10',midnight,feed)
assert.deepEqual(events,{'0d':{delay:15,source:'Recorded'},'1a':{delay:19,source:'Reported'},'1d':{delay:20,source:'Recorded'}})
const known=new Map([['IC/1/2',{start:uncertain,track:{...zero,mean:6}}],
  ['IC/2/4',{wait:zero,track:{...zero,mean:2}}]])
// Show forecast delays across midnight without treating future times as observations.
const forecast=distribution(direct,known,[{rides:[route]}],{actual:{},minute:midnight+1400,
  delays:{'10/1/2026-12-01T23:40/d':8,'10/4/2026-12-02T00:30/a':12}},direct.first).graph[0].edges[0]
assert.equal(forecast.depDelay,8)
assert.equal(forecast.arrDelay,12)
assert.equal(forecast.steps[0].event,undefined)
assert.equal(distribution(direct,known,[{rides:[route]}],feed,direct.first).graph[0].edges[0].depDelay,15)
const liveProfile=stopDistributions(direct,known,{...route.run.trip,events})
assert.deepEqual(liveProfile.flatMap(stop=>Object.values(stop).map(e=>e.bins)),[[[15,1]],[[19,1]],[[20,1]],[[22,1]]])
// An empty or partial confirmation list must not hide a later elapsed departure.
const partial={...feed,actual:{'10/1/2026-12-01T23:40/d':15},delays:{'10/2/2026-12-01T23:58/d':3}}
for(const confirmations of [{},partial.actual]){
  const snapshot={...partial,actual:confirmations,minute:midnight+1441}
  const seen=trainEvents(direct,direct.paths[0],'10',midnight,snapshot)
  assert.deepEqual(seen['1d'],{delay:3,source:'Reported'})
  assert.equal(trainEvents(direct,direct.paths[0],'10',midnight,{...snapshot,minute:midnight+1440})['1d'],undefined)
  const prediction=distribution(direct,known,[{rides:[route]}],snapshot,direct.first)
  assert.equal(prediction.times[0].time,1475)
  assert.deepEqual(stopDistributions(direct,known,{...route.run.trip,events:seen})[2].arrival.bins,[[5,1]])
}
assert.equal(distribution(direct,known,[{rides:[route]}],feed,direct.first).times[0].time,1492)
const upstream=rideDistribution(direct,stats,{...route,i:1,events:{'0d':events['0d']}})
assert.equal(upstream.steps[0].mean,15)
assert.ok(upstream.steps[1].spread>0)
const reset=trainEvents(direct,direct.paths[0],'10',midnight,{...feed,actual:{...actual,'10/2/2026-12-01T23:58/d':0}})
assert.deepEqual(stopDistributions(direct,known,{...route.run.trip,events:reset})[2].arrival.bins,[[2,1]])
assert.equal(trainEvents(direct,direct.paths[0],'10',midnight,{...feed,minute:midnight+1492})['2a'].delay,22)
assert.equal(trainEvents(direct,direct.paths[0],'10',midnight,{...feed,actual:null})['1a'].source,'Reported')
assert.equal(profile.length,3)
assert.equal(profile[0].arrival,undefined)
assert.equal(profile[2].departure,undefined)
assert.deepEqual(profile[1].arrival.bins,[[-4,1]])
assert.deepEqual(profile[1].departure.bins,[[0,1]])
assert.equal(profile[1].departure.n,0)
const estimated=stopDistributions(direct,stats,route.run.trip)
for(const stop of estimated){
  for(const event of Object.values(stop))near(event.bins.reduce((sum,[,p])=>sum+p,0),1)
  if(stop.departure)assert.ok(stop.departure.bins.every(([minute])=>minute>=0))
}
near(estimated.at(-1).arrival.bins.filter(([m])=>m<=3).reduce((sum,[,p])=>sum+p,0),result.onTime)
assert.deepEqual(through.graph[0].edges[0].steps.map(step=>step.mean),[0,-4,0,0])
assert.equal(through.times[0].time,1470)
// A passenger ready at the scheduled minute catches every departure.
const transfer=distribution(s,new Map([['S/3/4',{start:uncertain,track:zero}]]),plans[0])
near(transfer.graph[1].edges[0].chance,1)
near(transfer.onTime,normal(3/2))
assert.equal(transfer.times[0].time,1460)
near(transfer.times.at(-1).total,1)
// The transfer chart is anchored to the arrival before the ten-minute walk.
assert.equal(transfer.graph[1].transfer[0].time,1433)
for(const stage of [branch.graph[1],fallback.graph[1],transfer.graph[1],missed.graph[1]]){
  for(const bin of stage.transfer)near(bin.parts.reduce((sum,p)=>sum+p,0),bin.p)
  const totals=[...stage.edges.map(e=>e.chance),stage.lost]
  totals.forEach((value,i)=>near(stage.transfer.reduce((sum,t)=>sum+(t.parts[i]||0),0),value))
}
const split=distribution(s,new Map([
  ['IC/1/2',{start:zero,track:{...zero,mean:1}}],
  ['S/3/4',{start:uncertain,track:zero}]
]),plans[0]).graph[1].transfer[0]
assert.equal(split.time,1434)
near(split.parts[0],normal(-.5))
near(split.parts[1],normal(.5))
// Compare the sorted transfer sweep to enumerating every possible pairing.
// Include unsorted arrivals, an exact tie and a missed last departure.
{
  const ride=plans[0][1].rides[0]
  const ready=new Map([[ride.dep+20,.1],[ride.dep,.2],[ride.dep+1.125,.4],[ride.dep-1,.3]])
  const model=new Map([['S/3/4',{start:uncertain,track:zero}]])
  const {chance,missed,delays}=rideDistribution(s,model,ride,ready)
  const expected=new Map()
  for(const [time,mass] of ready){
    let miss=0
    for(const [d,p] of departures){
      if(time<=ride.dep+d)addMass(expected,d,p*mass)
      else miss+=p*mass
    }
    near(missed.get(time)||0,miss)
  }
  near(chance,[...expected.values()].reduce((a,b)=>a+b,0))
  for(const [d,p] of expected)near(delays.get(d)*chance,p)
}
// Off-grid arrival floors must retain their exact time even for wide inputs
// that fall back to sparse accumulation.
{
  const model={...uncertain,mean:-2.3,fastest:17.2}
  const mixed=advance(new Map([[1.1,.4],[3.3,.6]]),model,'track',18)
  const sparse=advance(new Map([[1.1,.4],[3.3,.6],[20000,0]]),model,'track',18)
  assert.ok(mixed.has(1.1+17.2-18))
  assert.equal(mixed.size,sparse.size)
  for(const [d,p] of mixed)near(p,sparse.get(d))
}
const snapshot=JSON.parse(gunzipSync(fs.readFileSync('web/map/departures.json.gz')))
const rail=network(snapshot)
const trips=routes(rail,timetable(rail,snapshot.first,480),'Odense','Klampenborg')
assert.ok(trips.length)
assert.ok(trips.some(t=>t.next))
console.log('Planner checks passed')
