// GTFS has no coupling records. Only infer a portion when its advertised
// destination, train number, branch and timings agree with a through train.
function distinctApproaches(main,i,branch){
  const previous=main[i-1],other=branch.at(-2)
  if(previous[0]!==other[0])return true
  // Struer and Aarhus portions both call at Vejle before joining in
  // Fredericia. Require separate departures and different approaches.
  return i>=2 && branch.length>=3 && main[i-2][0]!==branch.at(-3)[0] &&
    previous[2]!=null && other[2]!=null && other[2]<previous[2]
}

function trainLinks(schedule,serviceDay){
  const trains=new Map(),groups=new Map(),links=new Map()
  for(const rows of Object.values(schedule.boards)){
    for(const [,service,line,number,headsign,path,index] of rows){
      if((line!=='ICL' && line!=='IC') || !/^\d+$/.test(number))continue
      if(schedule.calendars[service][serviceDay]!=='1')continue
      if(!trains.has(path)){
        const train={path,line,number,calls:schedule.paths[path],signs:[]}
        trains.set(path,train)
        const key=line+number.padStart(2,'0').slice(-2)
        if(!groups.has(key))groups.set(key,[])
        groups.get(key).push(train)
      }
      trains.get(path).signs[index]=headsign
    }
  }
  function record(train,index,other,otherIndex,split){
    if(!links.has(train.path))links.set(train.path,[])
    links.get(train.path).push({index,other,otherIndex,split})
  }
  for(const group of groups.values()){
    for(const branch of group){
      if(branch.calls.length<2)continue
      const [end,arrival]=branch.calls.at(-1)
      const [start,,departure]=branch.calls[0]
      const joins=[],splits=[]
      for(const main of group){
        if(main.number.length>=branch.number.length)continue
        for(let i=1;i<main.calls.length-1;i++){
          const [station,inTime,outTime]=main.calls[i]
          if(inTime==null || outTime==null || outTime-inTime<2)continue
          const before=main.signs[i-1],after=main.signs[i]
          if(!before || !after)continue
          if(end===station && arrival!=null && arrival<=outTime && outTime-arrival<=15 &&
             distinctApproaches(main.calls,i,branch.calls) &&
             branch.signs[branch.calls.length-2]===after)joins.push({main,i})
          if(start===station && departure!=null && departure>=inTime && departure-inTime<=15 &&
             main.calls[i+1][0]!==branch.calls[1][0] && before!==after &&
             before.split(' og ').includes(branch.signs[0]) &&
             before.split(' og ').includes(after))splits.push({main,i})
        }
      }
      // Suppress ambiguous matches rather than guessing between services.
      for(const matches of [joins,splits]){
        if(matches.length!==1)continue
        const {main,i}=matches[0],split=matches===splits
        const j=split?0:branch.calls.length-1
        record(main,i,branch,j,split)
        record(branch,j,main,i,split)
      }
    }
  }
  return links
}
