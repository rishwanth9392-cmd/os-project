const $ = id => document.getElementById(id)
let latest, shown, paused = false, view = 'Events'
function connect(){
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = new WebSocket(protocol + '//' + location.host + '/ws/events')
  socket.onmessage = msg => {
    latest = JSON.parse(msg.data)
    $('connection').textContent = '● Connected'
    $('connection').className = 'push green'
    if (!paused) render()
  }
  socket.onclose = () => {
    $('connection').className = 'push'
    $('connection').textContent = 'Offline · retrying in 2s'
    setTimeout(connect,2000)
  }
}
function render(){
  if (!latest) return
  shown = latest
  const {status:s, events} = shown
  $('mode').textContent = s.mode.toUpperCase()
  $('source').textContent = s.source + '  ·  ' + (s.mode === 'live' ?
    'Kernel module ' + (s.loaded ? 'loaded' : 'not detected') :
    s.mode === 'demo' ? 'Synthetic events • no kernel connection' : 'Recorded events • playback time')
  for (const key of ['created','exited','unmatched']) $(key).textContent=s[key]
  $('uptime').textContent=[Math.floor(s.uptime/3600),Math.floor(s.uptime/60)%60,s.uptime%60].map(n=>String(n).padStart(2,'0')).join(':')
  const bars = [Array(60).fill(0),Array(60).fill(0)]
  for(const e of events){
    const i = 59 - s.uptime + e.second
    if(i>=0) bars[Number(e.event==='EXIT')][i]++
  }
  const c=$('chart'), w=c.width=c.clientWidth*2, h=c.height=208, ctx=c.getContext('2d')
  const peak=Math.max(...bars.flat())
  $('peak').textContent='Peak per series '+peak+' / s · retained events'
  ctx.fillStyle='#26333e'
  for(let y=7;y<h;y+=50) ctx.fillRect(0,y,w,1)
  bars.forEach((series,j)=>{
    ctx.fillStyle=j?'#88adff':'#62e3b6'
    series.forEach((n,i)=>ctx.fillRect((i+j*.4)*w/60,h,w/170,-195*n/(peak||1)))
  })
  drawRows()
}
function drawRows(){
  if(!shown) return
  const q=$('query').value.trim().toLowerCase()
  const rows=shown.events.filter(e=>(!$('filter').value || $('filter').value===e.event) &&
    [e.pid,e.ppid,e.name,e.parent_name].join(' ').toLowerCase().includes(q)).reverse()
  const out=$('output')
  $('total').textContent=rows.length+' matching events. '
  const oldScroll=out.scrollTop
  out.replaceChildren()
  if(!rows.length || view!=='Events'){
    const pre=document.createElement('pre')
    const links=new Set(rows.filter(e=>e.ppid!=null).map(e=>e.parent_name+' ('+e.ppid+') → '+e.name+' ('+e.pid+')'))
    pre.textContent=!rows.length?'No matching events yet.':view==='Logs'?rows.map(e=>e.raw).join('\n'):[...links].join('\n')||'No known parent links.'
    out.append(pre)
  }else{
    const table=document.createElement('table')
    table.innerHTML='<thead><tr><th>Received</th><th>Event</th><th>Process</th><th>PID</th><th>PPID</th><th>Parent at fork</th></tr></thead>'
    const body=table.createTBody()
    for(const e of rows){
      const tr=body.insertRow()
      for(const v of [new Date(e.received).toLocaleTimeString('en-GB'),e.event,e.name,e.pid,e.ppid,e.parent_name])
        tr.insertCell().textContent=v??'—'
      tr.cells[1].className=e.event==='CREATE'?'green':'blue'
    }
    out.append(table)
  }
  out.scrollTop=oldScroll
}
$('query').oninput=$('filter').onchange=drawRows
$('pause').onclick=()=>{
  paused=!paused
  $('pause').textContent=paused?'Resume':'Pause'
  if(!paused)render()
}
const tabs=document.querySelectorAll('[data-view]')
tabs.forEach(btn=>btn.onclick=()=>{
  view=btn.dataset.view
  tabs.forEach(t=>t.classList.toggle('active',t===btn))
  drawRows()
})
connect()
