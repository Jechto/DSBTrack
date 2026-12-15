// Run with node ops/check-motion.cjs. Times are Copenhagen service-day minutes.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const vm=require('node:vm')
const offsets=new Map()
const context=vm.createContext({
  reportedNumbers:new Map([['63',10]]),
  delay:(number,id,at,kind)=>offsets.get([number,id,at,kind].join('/'))||0
})
vm.runInContext(fs.readFileSync(path.join(__dirname,'../web/map/route.js'),'utf8'),context)
const {movementTimes,legAt}=context
const calls=[[1,980,980],[2,1020,1022],[3,1050,1050]]
offsets.set('63/1/980/d',10)
offsets.set('63/2/1020/a',10)
offsets.set('63/2/1022/d',12)
const times=movementTimes(calls,'63',0)
context.$=()=>({})
vm.runInContext(fs.readFileSync(path.join(__dirname,'../web/map/history-feed.js'),'utf8'),context)
vm.runInContext(fs.readFileSync(path.join(__dirname,'../web/map/stop-charts.js'),'utf8'),context)
vm.runInContext(fs.readFileSync(path.join(__dirname,'../web/api/bins.js'),'utf8'),context)
// The white bar always covers +1 through +3, even with wide late bins.
for(const width of [1,3,7]){
  const groups=context.stopGroups([[-1,.1],[0,.1],[1,.2],[3,.1],[4,.1],[3+width,.1],[4+width,.1],[300,.2]],width)
  assert.equal(groups[0]+groups[1],.5)
  assert.equal(groups[2],.2)
  assert.equal(groups[3],.1)
  assert.equal(groups[24],.2)
}
const forecast={bins:[[0,1]]},recorded={event:{delay:10,source:'Recorded'}}
const profile=[{departure:forecast},{arrival:forecast,departure:forecast},{arrival:forecast}]
const during=context.upcomingStops(profile,times,1032)
// Sorø has elapsed board reports but no confirmed arrival or departure.
const past={past:true}
assert.equal(context.stopReading(past,17*60+14,11).time,17*60+25)
assert.equal(context.stopReading(past,17*60+15,13).time,17*60+28)
assert.equal(context.stopReading(past,1034,11).label,'Reported')
assert.equal(context.stopReading(past,1034,0).label,'Scheduled')
assert.equal(context.stopReading(recorded,1034,11).time,1044)
assert.equal(context.stopReading(recorded,1034,11).label,'Recorded')
assert.equal(during[0].departure.past,true)
assert.equal(during[1].arrival.past,true)
assert.equal(during[1].departure,forecast)
assert.equal(during[2].arrival,forecast)
assert.equal(context.upcomingStops(profile,times,1034)[1].departure.past,true)
assert.equal(context.upcomingStops(profile,times,1050)[2].arrival.past,true)
assert.equal(context.upcomingStops([{departure:recorded}],times,1032)[0].departure,recorded)
assert.equal(legAt(times,1020).fraction,.75)
assert.equal(legAt(times,985).fraction,0)
assert.equal(legAt(times,1032).index,1)
assert.equal(legAt(times,1032).fraction,0)
assert.equal(legAt(times,1042).fraction,.5)
assert.equal(legAt(times,1050).fraction,1)
assert.equal(calls[0][2],980)
assert.equal(movementTimes(calls,'71',0),calls)
assert.equal(legAt(movementTimes(calls,'63',1440),1020).index,1)
offsets.set('63/2/1020/a',5)
assert.equal(legAt(movementTimes(calls,'63',0),1020).fraction,30/35)
offsets.clear()
assert.equal(legAt(movementTimes(calls,'63',0),1020).index,1)
offsets.set('63/1/1430/d',10)
offsets.set('63/2/1450/a',10)
const overnight=movementTimes([[1,1430,1430],[2,1450,1450]],'63',0)
assert.equal(legAt(overnight,1450).fraction,.5)
offsets.clear()
offsets.set('63/1/980/d',10)
const partial=movementTimes([[1,980,980],[2,985,985]],'63',0)
assert.equal(legAt(partial,992).fraction,.4)
console.log('Movement timing checks passed')
