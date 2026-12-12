const $ = s => document.querySelector(s)
const map = L.map('map',{zoomControl:false,zoomSnap:.25,minZoom:6,maxZoom:21,preferCanvas:true,attributionControl:true})
  .setView([55.50145,9.7359],17.5)
map.attributionControl.setPrefix(false)
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
  maxNativeZoom:19,maxZoom:21,subdomains:'abcd',
  attribution:'<a href="https://gis.bane.dk/portal/apps/webappviewer/index.html?id=6541fbc0cbba499b861e4d7fe23b10b6">Banedanmark</a> · <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>'
}).addTo(map)
L.control.scale({position:'bottomright',imperial:false}).addTo(map)
const overlay=L.layerGroup().addTo(map)
const urbanColors={metro:'#8055b4',tram:'#2179b0'}
const urbanLines=[]
function drawUrbanLines(box,z){
  for(const {mode,points,bounds} of urbanLines){
    if(activeServices.size && !activeServices.has(mode==='metro'?'M':'LT'))continue
    if(!enabled(mode) || !box.intersects(bounds))continue
    L.polyline(points,{color:urbanColors[mode],interactive:false,weight:Math.min(5,Math.max(2,z-11)),
      opacity:journey ? .32 : .93,dashArray:'7 6',lineCap:'butt'}).addTo(overlay)
  }
}
const markers=new Map(),vehicles=new Map()
const stationClasses=new Map()
const serviceFilter=$('#service-filter')
const activeServices=new Set()
const stationVisible=s=>!activeServices.size || stationClasses.has(s.name)
const labelMeasure=document.createElement('canvas').getContext('2d')
labelMeasure.font='bold 13px system-ui'
const signalNames={AM:'Block signal','AM/DS':'Block signal',I:'Entry signal',VI:'Entry signal',U:'Exit signal',VU:'Exit signal',ETCS:'Section marker'}
const latlng=([x,y])=>L.latLng(y,x)
let tracks=[],platforms=[],stations=[],current,selected
let journey=null
let historyMode=false
const enabled=id=>$('#'+id).checked
const node=(tag,value)=>Object.assign(document.createElement(tag),{textContent:value})
const stationLabel=name=>name.replace(/ \(Metro\)$| \(Letbane\)$/,'')
function badge(at,text,style,offset,fn){
  const html=typeof text==='string'?node('span',text):text
  const category=style==='station' && stationClasses.get(text)
  if(category){
    html.textContent=stationLabel(text)
    const tag=node('b',category==='RE'?'Re':category)
    tag.className='service'
    tag.dataset.line=category
    html.prepend(tag)
    html.title=text+' · Highest scheduled service on '+$('#date').value+' · '+category
  }
  const icon=L.divIcon({className:style,html,iconAnchor:offset})
  L.marker(at,{icon,keyboard:false}).on('click',fn).addTo(overlay)
}
function choose(s){
  if(historyMode){
    map.setView(s.center,11,{animate:false})
    return
  }
  if(journey)leaveJourney(false)
  current=s
  selected=null
  $('section').hidden=false
  $('h1').textContent=s.name
  document.dispatchEvent(new Event('stationchange'))
  const list=$('#list')
  list.hidden=!!s.mode
  list.replaceChildren(node('span',s.rails.length?'Tracks':'No nearby numbered tracks'))
  for(const t of s.rails){
    const button=node('button',t.num)
    button.onclick=()=>pick(t)
    list.append(button)
  }
  map.setView(s.center,17.5,{animate:false})
  draw()
}
function pick(t){
  selected=selected===t?null:t
  if(selected) map.panTo(t.anchor,{animate:false})
  draw()
}
function clearStation(){
  if(journey)leaveJourney(false)
  current=selected=null
  $('section').hidden=true
  draw()
}
// Clip before placing IDs so long stretches still get a label between stations.
function drawInfrastructureIds(visible,z,box){
  const showTracks=enabled('numbers') && z>=15
  const showSignals=enabled('signal-ids') && z>=12
  if(!showTracks && !showSignals)return
  const size=map.getSize(),bounds=L.bounds([0,0],size)
  const taken=[]
  function angleAt(track,i){
    const a=map.project(track.points[i-1]),b=map.project(track.points[i])
    // Keep text upright even when the source geometry runs right to left.
    const angle=Math.atan2(b.y-a.y,b.x-a.x)
    return angle>Math.PI/2?angle-Math.PI:angle<-Math.PI/2?angle+Math.PI:angle
  }
  function label(p,text,style,angle,offset=11){
    const w=4+text.length*7
    const cos=Math.cos(angle),sin=Math.sin(angle)
    const x=p.x+offset*sin,y=p.y-offset*cos
    const dx=(w*cos+14*Math.abs(sin))/2,dy=(14*cos+w*Math.abs(sin))/2
    if(x<dx || x>size.x-dx || y<dy || y>size.y-dy)return false
    if(taken.some(r=>{
      const u=r.x-x,v=r.y-y
      if(Math.abs(u)>=r.dx+dx+3 || Math.abs(v)>=r.dy+dy+3)return false
      // Check clearance perpendicular to the rail for parallel diagonal labels.
      return Math.abs(v*cos-u*sin)<17+Math.abs(Math.sin(r.angle-angle))*r.w/2
    }))return false
    taken.push({x,y,dx,dy,angle,w})
    const html=node('span',text)
    html.style.transform='rotate('+angle+'rad)'
    const icon=L.divIcon({className:'infra-id '+style,html,iconSize:[w,14]})
    L.marker(map.containerPointToLatLng([x,y]),{icon,interactive:false,keyboard:false,zIndexOffset:-500}).addTo(overlay)
    return true
  }
  if(showSignals && !railCells.size)indexRails()
  const signals=showSignals?[...markers.values()].filter(m=>m.ids.length && box.contains(m.at)):[]
  for(const {at,ids} of signals.sort((a,b)=>b.at.lat-a.at.lat)){
    const p=map.latLngToContainerPoint(at)
    const {track,i}=nearestRail(at)
    const angle=track?angleAt(track,i):0
    const text=ids.join(' / ')
    if(!label(p,text,'signal-id',angle,14))label(p,text,'signal-id',angle,-14)
  }
  if(!showTracks)return
  for(const t of visible){
    if(!t.num)continue
    const candidates=[]
    let a=map.latLngToContainerPoint(t.points[0])
    for(let i=1;i<t.points.length;i++){
      const b=map.latLngToContainerPoint(t.points[i])
      const segment=L.LineUtil.clipSegment(a,b,bounds)
      if(segment)candidates.push({p:segment[0].add(segment[1]).divideBy(2),i})
      a=b
    }
    const center=size.divideBy(2)
    candidates.sort((a,b)=>a.p.distanceTo(center)-b.p.distanceTo(center))
    candidates.some(({p,i})=>label(p,'Spor '+t.num,'track-id',angleAt(t,i)))
  }
}
function draw(){
  overlay.clearLayers()
  window.drawTraffic?.()
  if(historyMode)return drawHistory()
  const z=map.getZoom(), box=map.getBounds().pad(.15)
  if(current && !journey && (!box.contains(current.center) || !stationVisible(current))){
    current=selected=null
    $('section').hidden=true
  }
  document.querySelectorAll('#list button').forEach(b=>b.classList.toggle('selected',b.textContent===selected?.num))
  const visible=tracks.filter(t=>box.intersects(t.bounds) && (t.side?enabled('sidings')&&z>=13:enabled('rail')))
  const width=Math.max(2,Math.min(8,2**(z-16)*1.5))
  for(const t of visible){
    const active=!journey && t===selected
    const path=L.polyline(z<11?t.simple:t.points,{
      color:active?'#ed4e29':t.side?'#71818d':'#087479',opacity:journey ? .4 : active?1:t.side?.82:.97,
      weight:active?width+3:t.side?width*.55:width,interactive:!journey&&z>=14,smoothFactor:.5
    }).addTo(overlay)
    if(z>=14) path.bindTooltip(node('span','Track '+t.num+' · '+t.type),{sticky:true}).on('click',e=>{
      L.DomEvent.stopPropagation(e)
      if(!t.anchor)t.anchor=e.latlng
      pick(t)
    })
  }
  drawUrbanLines(box,z)
  if(enabled('platform')&&z>=13) for(const p of platforms){
    if(!box.intersects(p.bounds))continue
    L.polygon(p.points,{color:'#bb7207',weight:1.3,fillColor:'#ffbf42',fillOpacity:.94,smoothFactor:.2})
      .bindTooltip(node('span','Platform · '+p.id)).on('click',()=>{
        const station=stations.find(s=>s.code===p.id?.split(' ')[0] && s.center.distanceTo(p.center)<1200)
        if(station && stationVisible(station) && current!==station)choose(station)
        else map.setView(p.center,Math.max(z,19))
      }).addTo(overlay)
  }
  if(enabled('blocks') && z>=12){
    for(const {at,labels} of markers.values()){
      if(!box.contains(at))continue
      const dot=L.circleMarker(at,{radius:z<15?3:4.5,weight:1.6,color:'#fff',
        fillColor:'#6936bc',fillOpacity:1,bubblingMouseEvents:false})
      const title=labels.length===1?labels[0]:labels.length+' markers at this point'
      const details=node('div',labels.join('\n'))
      details.className='block-info'
      dot.bindTooltip(node('span',title),{direction:'top',offset:[0,-5]})
        .bindPopup(details,{minWidth:215,autoPan:false}).addTo(overlay)
    }
  }
  drawInfrastructureIds(visible,z,box)
  if(journey){
    for(const link of journey.linked)drawRoute(link.route,z,true)
    drawRoute(journey.route,z)
    updateProgress()
    drawJourney()
    return
  }
  const occupied=Array.from(vehicles.values(),marker=>{
    const p=map.latLngToContainerPoint(marker.getLatLng())
    const half=z<11?11:35
    return {x:p.x-half,right:p.x+half,y:p.y}
  })
  for(const s of stations){
    if(!stationVisible(s))continue
    if(s.mode==='metro' && !enabled('metro-stops'))continue
    if(s.mode==='tram' && !enabled('tram'))continue
    if(!box.contains(s.center))continue
    const pt=map.latLngToContainerPoint(s.center)
    if(s.mode && z<11)continue
    if(s.mode && enabled('dots')){
      L.circleMarker(s.center,{color:urbanColors[s.mode],radius:4,weight:2,fillColor:'#fff',fillOpacity:1})
        .bindTooltip(node('span',s.name)).on('click',()=>choose(s)).addTo(overlay)
    }else if(z<15 && enabled('dots') && (z>=10 || !enabled('stops'))){
      L.circleMarker(s.center,{color:'#103848',radius:5,weight:2,fillColor:'#fff',fillOpacity:1}).on('click',()=>choose(s)).addTo(overlay)
    }
    if((z<15 || s.mode) && enabled('stops')){
      const width=Math.ceil(labelMeasure.measureText(stationLabel(s.name)).width)+(stationClasses.has(s.name)?46:12)
      const gap=z<11?20:44
      const offset=[-9,width+9,-gap,width+gap].find(anchor=>{
        const left=pt.x-anchor,right=left+width
        if(occupied.some(o=>o.x<right+4 && left<o.right+4 && Math.abs(o.y-pt.y)<30))return false
        occupied.push({x:left,y:pt.y,right})
        return true
      })
      if(offset===undefined)continue
      if(z<10 && enabled('dots'))L.circleMarker(s.center,{color:'#103848',radius:4,weight:2,fillColor:'#fff',fillOpacity:1}).on('click',()=>choose(s)).addTo(overlay)
      badge(s.center,s.name,'station',[offset,13],()=>choose(s))
    }
    if(!s.mode && z>=15 && enabled('stops') && s!==current)badge(s.center,s.name,'station',[40,Math.min(110,Math.max(58,2**(z-12)*2))],()=>choose(s))
  }
}
function init(data){
  for(const [kind,id,track,place,km,pos] of data.markers){
    const key=pos.join(',')
    if(!markers.has(key))markers.set(key,{at:latlng(pos),labels:[],ids:[]})
    if(kind!=='ETCS' && id)markers.get(key).ids.push(kind+' '+id)
    const name=kind==='ETCS'?id:[signalNames[kind],kind,id].filter(Boolean).join(' ')
    markers.get(key).labels.push([name,track&&kind!=='ETCS'?'Track '+track:null,place,
      km!=null?'km '+km.toFixed(3):null].filter(Boolean).join(' · '))
  }
  tracks=data.tracks.filter(t=>t[2]==='I drift').map(([num,type,,,category,coords])=>{
    const points=coords.map(latlng),bounds=L.latLngBounds(points)
    // Banedanmark groups both private running lines and sidings under "Andre spor".
    return {num,type:type==='Andre spor'?category:type,points,bounds,
      side:type==='Sidespor'||category==='Privatbanespor (Sidespor)',
      simple:points.filter((_,i)=>i%8===0||i===points.length-1)}
  }).sort((a,b)=>Number(b.side)-Number(a.side))
  platforms=data.platforms.map(([id,rings])=>{
    const points=rings.map(r=>r.map(latlng)),bounds=L.latLngBounds(points)
    return {id,points,bounds,center:bounds.getCenter()}
  })
  const seen=new Set()
  for(const [name,code,pos] of data.stations){
    if(seen.has(name))continue
    seen.add(name)
    const stop=latlng(pos)
    const nearby=platforms.filter(p=>p.id?.split(' ')[0]===code && stop.distanceTo(p.center)<1200)
    const center=nearby.length?L.latLngBounds(nearby.map(p=>p.center)).getCenter():stop
    const area=center.toBounds(500),best=new Map()
    // Project the station centre onto nearby numbered rails. Stagger labels along the rail.
    const project=p=>map.project(p,20), origin=project(center)
    for(const t of tracks){
      if(t.side||!area.intersects(t.bounds)||!/^\d{1,2}[a-z]?$/i.test(t.num))continue
      const points=t.points.map(project)
      for(let i=1;i<points.length;i++){
        const a=points[i-1],b=points[i],v=b.subtract(a),len=v.distanceTo([0,0])
        if(!len)continue
        const u=v.divideBy(len),delta=origin.subtract(a)
        const along=delta.x*u.x+delta.y*u.y
        const clamp=x=>Math.min(len,Math.max(0,x))
        const dist=center.distanceTo(map.unproject(a.add(u.multiplyBy(clamp(along))),20))
        if(dist>100||dist>=(best.get(t.num)?.dist??Infinity))continue
        const shift=((parseInt(t.num)%3)-1)*440*(Math.abs(u.x)>Math.abs(u.y)?Math.sign(u.x):Math.sign(u.y))
        let j=i, offset=along+shift
        while(offset<0 && j>1){
          j--
          offset+=points[j].distanceTo(points[j-1])
        }
        while(j<points.length-1 && offset>points[j].distanceTo(points[j-1])){
          offset-=points[j].distanceTo(points[j-1])
          j++
        }
        const start=points[j-1],end=points[j]
        const fraction=Math.max(0,Math.min(1,offset/(start.distanceTo(end)||1)))
        t.anchor=map.unproject(start.add(end.subtract(start).multiplyBy(fraction)),20)
        best.set(t.num,{dist,t})
      }
    }
    const rails=[...best.values()].map(b=>b.t).sort((a,b)=>a.num.localeCompare(b.num,'da',{numeric:true}))
    stations.push({name,code,center,rails,count:nearby.length})
  }
  stations.sort((a,b)=>b.count-a.count)
  $('#status').hidden=true
  if(historyMode)draw()
  else if(location.hash==='#lillebaelt'){
    map.setView([55.511,9.7035],16,{animate:false})
    draw()
  }else if(activeServices.size && !stationClasses.has('Middelfart'))draw()
  else choose(stations.find(s=>s.name==='Middelfart'))
  map.on('moveend',draw)
}
const search=$('input[type=search]'), results=$('#results')
let index=-1
function find(){
  const q=search.value.trim().toLowerCase()
  const matches=stations.filter(s=>(historyMode?historyStations.has(s.name):stationVisible(s)) && (s.name.toLowerCase().includes(q)||s.code?.toLowerCase()===q))
    .sort((a,b)=>Number(b.name.toLowerCase().startsWith(q))-Number(a.name.toLowerCase().startsWith(q))).slice(0,8)
  index=-1
  results.replaceChildren()
  results.hidden=false
  if(!matches.length)results.textContent='No stations found'
  for(const s of matches){
    const button=node('button',s.name)
    button.append(node('span',s.code))
    button.onclick=()=>{search.value='';results.hidden=true;choose(s)}
    results.append(button)
  }
}
search.oninput=search.onfocus=find
search.onkeydown=e=>{
  const items=results.children
  if(e.key==='Escape'){results.hidden=true;search.blur()}
  if(!items.length||results.hidden)return
  if(e.key==='Enter'){items[Math.max(0,index)].click();search.blur()}
  if(['ArrowDown','ArrowUp'].includes(e.key)){
    e.preventDefault()
    index=(index+(e.key==='ArrowDown'?1:-1)+items.length)%items.length
    for(const b of items)b.classList.toggle('active',b===items[index])
    items[index].scrollIntoView({block:'nearest'})
  }
}
document.addEventListener('pointerdown',e=>{
  if(!e.target.closest('#finder'))results.hidden=true
  if(!e.target.closest('aside,#layers'))toggle(false)
})
function toggle(open){
  $('aside').hidden=!open
  $('#layers').setAttribute('aria-expanded',open)
}
$('#layers').onclick=()=>toggle($('aside').hidden)
$('aside').onchange=e=>{if(!serviceFilter.contains(e.target))draw()}
$('#close').onclick=clearStation
$('#plus').onclick=()=>map.zoomIn()
$('#minus').onclick=()=>map.zoomOut()
$('#country').onclick=()=>{clearStation();map.fitBounds([[54.55,8.05],[57.82,12.85]],{padding:[15,30]})}
fetch('rail.json').then(r=>r.json()).then(init).catch(err=>{
  $('#status').textContent='Railway data unavailable. Reload to try again.'
  console.error(err)
})
