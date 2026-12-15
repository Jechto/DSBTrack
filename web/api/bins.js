function stopQuantile(bins,q){
  let sum=0
  for(const [minute,p] of bins)if((sum+=p)>=q-1e-9)return minute
  return bins.at(-1)[0]
}
function stopGroups(bins,width){
  const groups=Array(25).fill(0)
  for(const [m,p] of bins){
    const index=m<=0?0:m<=stopGrace?1:1+Math.ceil((m-stopGrace)/width)
    groups[Math.min(24,index)]+=p
  }
  return groups
}

// One scale for all the stops on the selected and linked trains.
function chartPayload(profiles){
  const events=profiles.flat(1).flatMap(stop=>Object.values(stop)).filter(e=>e && !e.event)
  const width=Math.max(1,Math.ceil((Math.max(0,...events.map(e=>stopQuantile(e.bins,.995)))-stopGrace)/22))
  for(const stop of profiles.flat(1)){
    for(const e of Object.values(stop)){
      if(!e)continue
      if(!e.event){
        e.median=stopQuantile(e.bins,.5)
        e.p95=stopQuantile(e.bins,.95)
        e.groups=stopGroups(e.bins,width)
      }
      delete e.bins
    }
  }
  return {profiles,width}
}
