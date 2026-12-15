// Switch every visible estimate together without rebuilding charts or open rows.
const punctualityMode=document.getElementById('punctuality-mode')
for(const [value,label] of [['auto','Compare every 5s'],['grace','On time (+3 min)'],['strict','By schedule']]){
  punctualityMode.add(new Option(label,value))
}
if(matchMedia('(prefers-reduced-motion: reduce)').matches)punctualityMode.value='grace'
let punctualityTimer
function resetPunctuality(){
  clearInterval(punctualityTimer)
  const root=document.documentElement
  root.toggleAttribute('data-strict',punctualityMode.value==='strict')
  if(punctualityMode.value==='auto'){
    punctualityTimer=setInterval(()=>root.toggleAttribute('data-strict'),5000)
  }
}
punctualityMode.onchange=resetPunctuality

function punctualityPair(grace,strict,tag='span'){
  const pair=document.createElement(tag)
  pair.className='punctuality-pair'
  for(const value of [grace,strict]){
    if(typeof value==='string'){
      const label=document.createElement('span')
      label.textContent=value
      pair.append(label)
    }else pair.append(value)
  }
  return pair
}
