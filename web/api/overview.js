// Group observations server-side. Send only exact frequency counts, never individual reports.
function overview(schedule,trips,historyData,historyLine,metric,lo,hi,selected){
  const datasetId=selected && historyDataset(selected.line)
  const matches=t=>t.line===selected.line && t.number===selected.number
  const firstDay=civilDay(schedule.first)
  const waits=new Map()
  const feeds={'785':historyData,...historyData?.regional}
  const windows={}
  let feedStart=Infinity,feedEnd=-Infinity
  for(const [id,feed] of Object.entries(feeds)){
    if(selected && id!==datasetId)continue
    if(!feed?.first || (historyLine==='S')!==(id==='801'))continue
    if(historyLine!=='RE' && historyLine!=='S' && id!=='785')continue
    const start=Math.max(lo,civilMinute(feed.first)),end=Math.min(hi,civilMinute(feed.last))
    if(start>end)continue
    windows[id]={start,end}
    feedStart=Math.min(feedStart,start)
    feedEnd=Math.max(feedEnd,end)
  }
  const legs=new Map()
  // NT needs all candidate paths to resolve renumbered reports before filtering.
  trips=selected && datasetId!=='787'?trips.filter(matches):
    trips.filter(t=>filterClass(t.line)===historyLine)
  const waitsOnly=metric==='wait',combined=metric==='both'
  const intervals=combined?[false,true]:[waitsOnly]
  let count=0,waitCount=0,forecastCount=0,previews=0,maxGap=0
  for(let day=Math.floor(lo/dayMinutes)-1;day<=Math.floor(hi/dayMinutes);day++){
    const active=trips.filter(t=>schedule.calendars[t.service][day-firstDay]==='1')
    const reports=historyReports(active,schedule,feeds,isoDate(day))
    const seen=new Set()
    for(const trip of active){
      if(selected && !matches(trip))continue
      const {path,number}=trip
      const dataset=historyDataset(trip.line),period=windows[dataset]
      const report=reports.get(trip)
      const calls=schedule.paths[path]
      for(const stationWaits of intervals)for(let i=0;i<calls.length-1;i++){
        const [a,inTime,dep]=calls[i],[b,arr]=calls[i+1]
        const src=schedule.locations[a],dst=schedule.locations[b]
        const key=src[3]+'/'+dst[3]
        const start=stationWaits && i>0?inTime:dep,end=stationWaits?dep:arr
        if(start==null || end==null || end<start || day*dayMinutes+start<lo || day*dayMinutes+end>hi)continue
        const id=dataset+'/'+(number||'path'+path)+'/'+(stationWaits?src[3]:key)+'/'+start+'/'+end
        if(seen.has(id))continue
        seen.add(id)
        let leg=legs.get(key)
        if(!leg){
          const shape={shape:schedule.shapeIds[path],line:trip.line,calls:calls.map(c=>c[0]),i}
          const from=schedule.stationNames[a]||stopName(src[0]),to=schedule.stationNames[b]||stopName(dst[0])
          leg={...shape,...historySeries(key,from,to)}
          legs.set(key,leg)
        }
        if(stationWaits && i===0)continue
        const covered=period && day*dayMinutes+start>=period.start && day*dayMinutes+end<=period.end
        const sample=covered?(stationWaits?historyWait(report,src[3],inTime,dep):
          historyPair(report,src[3],dep,dst[3],arr)):null
        const record=series=>addSample(series,sample,historyOperators[dataset],report?.adjusted,feeds[dataset]?.preview)
        if(stationWaits){
          if(!waits.has(key))waits.set(key,historySeries(key,leg.from,leg.to))
          record(waits.get(key))
        }else record(leg)
        if(!sample || sample.reason)continue
        if(feeds[dataset].preview){
          previews++
          maxGap=Math.max(maxGap,feeds[dataset].maxGap||0)
        }
        if(sample.forecast)forecastCount++
        if(stationWaits)waitCount++
        else count++
      }
    }
  }
  const list=[...legs.values()].filter(l=>waitsOnly||l.scheduled).sort((a,b)=>a.n-b.n)
  return {legs:list,waits:[...waits.values()],count,waitCount,forecastCount,previews,maxGap,feedStart,feedEnd}
}

function historySeries(key,from,to){
  return {key,from,to,planned:0,scheduled:0,forecasts:0,n:0,hist:{},sum:0,avg:null,
    outside:[],adjusted:0,preview:0,excluded:0,invalid:0,missing:0,lateStarts:0}
}

function addSample(series,sample,operator,adjusted,preview){
  series.scheduled++
  if(!sample){
    if(!series.outside.includes(operator))series.outside.push(operator)
    return
  }
  series.planned++
  if(sample.reason){
    series[sample.reason]++
    return
  }
  if(adjusted)series.adjusted++
  if(preview)series.preview++
  if(sample.forecast)series.forecasts++
  if(sample.before<=0 && sample.after>0)series.lateStarts++
  series.sum+=sample.delta
  series.hist[sample.delta]=(series.hist[sample.delta]||0)+1
  series.avg=series.sum/++series.n
}
