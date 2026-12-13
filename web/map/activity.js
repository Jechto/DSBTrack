(()=>{
  const desktop=matchMedia('(min-width: 851px)')
  const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)')
  const panel=document.querySelector('#activity')
  const timer=panel.querySelector('.odometer')
  const digits=[]
  const extraMinutes=[]
  function rollingDigit(){
    const digit=document.createElement('span')
    const face=document.createElement('b')
    face.textContent='0'
    const previous=document.createElement('b')
    previous.setAttribute('aria-hidden','true')
    digit.append(face,previous)
    return digit
  }
  for(const char of '00:00.000'){
    if(char!=='0'){
      timer.append(char)
      continue
    }
    // Keep the frame still while the two faces roll through its window.
    const digit=digits.length<4?rollingDigit():document.createElement('span')
    if(digits.length>=4)digit.textContent='0'
    digits.push(digit)
    timer.append(digit)
  }

  let source,frame,watchdog,retry,completed=0,origin=0
  function roll(digit,value,initial){
    const [face,previous]=digit.children
    if(face.textContent===value && !initial)return
    for(const part of digit.children)for(const animation of part.getAnimations())animation.cancel()
    previous.textContent=face.textContent
    face.textContent=value
    if(initial || reducedMotion.matches)return
    const timing={duration:340,easing:'cubic-bezier(.32,.02,.15,1)'}
    previous.animate([
      {transform:'translateY(0) rotateX(0deg)',opacity:1},
      {transform:'translateY(-100%) rotateX(72deg)',opacity:0}
    ],timing)
    face.animate([
      {transform:'translateY(100%) rotateX(-72deg)',opacity:0},
      {transform:'translateY(0) rotateX(0deg)',opacity:1}
    ],timing)
  }

  let firstPaint=true
  function paint(){
    const elapsed=Math.max(0,Math.floor(performance.now()-origin))
    const minutes=String(Math.floor(elapsed/60000)).padStart(2,'0')
    const seconds=String(Math.floor(elapsed/1000)%60).padStart(2,'0')
    const ms=String(elapsed%1000).padStart(3,'0')
    while(extraMinutes.length>minutes.length-2)extraMinutes.shift().remove()
    while(extraMinutes.length<minutes.length-2){
      const tile=rollingDigit()
      timer.prepend(tile)
      extraMinutes.unshift(tile)
    }
    for(let i=0;i<extraMinutes.length;i++)roll(extraMinutes[i],minutes[i],firstPaint)
    const value=[...minutes.slice(-2),...seconds,...ms]
    for(let i=0;i<digits.length;i++){
      const digit=digits[i]
      if(i<4)roll(digit,value[i],firstPaint)
      else if(digit.textContent!==value[i])digit.textContent=value[i]
    }
    firstPaint=false
    frame=requestAnimationFrame(paint)
  }

  function close(){
    source?.close()
    source=null
    clearTimeout(watchdog)
    clearTimeout(retry)
    cancelAnimationFrame(frame)
    panel.hidden=true
    firstPaint=true
  }
  function reconnect(){
    close()
    retry=setTimeout(connect,10000)
  }
  function connect(){
    close()
    if(!desktop.matches || document.hidden)return
    source=new EventSource('activity')
    source.onerror=reconnect
    source.onmessage=event=>{
      const [last,serverNow]=JSON.parse(event.data)
      clearTimeout(watchdog)
      watchdog=setTimeout(reconnect,12000)
      if(!last || (last===completed && !panel.hidden))return
      // Seed the initial snapshot once. Start live updates at browser receipt
      // and keep the same clock when reconnecting to an unchanged report.
      if(last!==completed)origin=performance.now()-(completed ? 0 : Math.max(0,serverNow-last))
      if(!panel.hidden && !reducedMotion.matches){
        panel.animate([{backgroundColor:'#b9f4e3',transform:'scale(1.025)'},{backgroundColor:'white',transform:'none'}],
          {duration:420,easing:'ease-out'})
      }
      completed=last
      panel.hidden=false
      cancelAnimationFrame(frame)
      paint()
    }
  }
  desktop.addEventListener('change',connect)
  document.addEventListener('visibilitychange',connect)
  connect()
})()
