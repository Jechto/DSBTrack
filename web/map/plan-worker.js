importScripts('history-feed.js','planner.js','chances.js')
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
init().catch(()=>postMessage({error:'Could not load the timetable. Reload to try again.'}))
onmessage=async({data:{date,start,from,to}})=>{
  try{
    const live=fetch('delays.json',{cache:'no-store',signal:AbortSignal.timeout(3000)})
      .then(r=>r.ok?r.json():null).then(data=>plannerReports(net,data)).catch(()=>({}))
    const table=timetable(net,date,start)
    const plans=routes(net,table,from,to).map(plan=>connections(net,table,plan))
    const [sections,reports]=await Promise.all([history,live])
    postMessage({plans:plans.map(stages=>({
      ...distribution(net.s,sections,stages),
      reference:arrivalReference(net.s,stages,date,reports)
    })),history:sections.size>0})
  }catch(error){
    console.error(error)
    postMessage({error:'Could not calculate this trip. Try another departure.'})
  }
}
