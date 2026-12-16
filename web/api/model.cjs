// Load the same unmodified scripts as the timetable regression tests in a
// single lexical scope. Only bundled, read-only source goes into this module.
const fs=require('node:fs')
const path=require('node:path')
const scripts=['../map/history-feed','../map/planner','../map/chances','../map/links','lines','overview','bins']
const code=scripts.map(name=>fs.readFileSync(path.join(__dirname,name+'.js'),'utf8')).join('\n')
module.exports=require('node:vm').compileFunction(code+`
const localClock=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Copenhagen',dateStyle:'short',timeStyle:'short'})
function civilMinute(seconds){
  const [date,time]=localClock.format(seconds*1000).split(' ')
  return civilDay(date)*1440+Number(time.slice(0,2))*60+Number(time.slice(3))
}
const stopName=name=>name.replace(/\\s*\\((?:togbus|Metro|(?:Odense )?Letbane)\\)$/i,'').replace(/ St\\.$/,'')
return {civilDay,civilMinute,network,sectionStats,eventFeed,historyDataset,filterClass,liveNumber,trainEvents,
  stopDistributions,timetable,routes,connections,distribution,arrivalReference,trainLinks,overview,chartPayload}
`)()
