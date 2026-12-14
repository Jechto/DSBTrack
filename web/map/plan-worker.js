importScripts('history-feed.js?v=7','planner.js?v=5','chances.js?v=6')
const localDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Copenhagen'})
let net,history
async function init(){
  const response=await fetch('departures.json.gz?v=6')
  if(!response.ok)throw Error('Timetable unavailable')
  const s=await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json()
  net=network(s)
  history=fetch('history.json',{cache:'no-cache',signal:AbortSignal.timeout(20000)})
    .then(r=>r.ok?r.json():null).then(feed=>sectionStats(net,feed)).catch(()=>new Map())
  postMessage({names:[...net.transfers.keys()].sort((a,b)=>a.localeCompare(b,'da')),first:s.first,last:s.last})
}
const loaded=init().catch(()=>postMessage({error:'Could not load the timetable. Reload to try again.'}))
onmessage=async({data:{date,start,from,to,arriveBy,stopTrips,request}})=>{
  try{
    const today=civilDay(localDate.format(new Date()))
    if(stopTrips){
      await loaded
      const sections=await history
      if(!sections || (!sections.size && !stopTrips.some(t=>Object.keys(t.events).length)))throw Error('Delay history unavailable')
      postMessage({request,profiles:stopTrips.map(trip=>stopDistributions(net.s,sections,trip,today))})
      return
    }
    const live=fetch('delays.json',{cache:'no-store',signal:AbortSignal.timeout(3000)})
      .then(r=>r.ok?r.json():null).then(data=>eventFeed(data,net.trips.filter(t=>historyDataset(t.line)==='787'),net.s)).catch(()=>null)
    const table=timetable(net,date,start,arriveBy)
    const plans=routes(net,table,from,to).map(plan=>connections(net,table,plan))
    const [sections,feed]=await Promise.all([history,live])
    postMessage({plans:plans.map(stages=>({
      ...distribution(net.s,sections,stages,feed,date,today),
      reference:arrivalReference(net.s,stages,date,feed?.delays??{})
    })),history:sections.size>0})
  }catch(error){
    console.error(error)
    postMessage({request,error:'Could not calculate this trip. Try another departure.'})
  }
}
