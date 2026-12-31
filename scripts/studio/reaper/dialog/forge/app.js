const $=q=>document.querySelector(q);
let state={},drag=null,editing=null,frame=0,panelOverride=null;
const send=(action,data={})=>reaper.host.send(JSON.stringify({action,id:state.id,...data}));
const stop=()=>{
  if (!drag) return;
  cancelAnimationFrame(frame);
  send('set',drag);
  send('end',{index:drag.index});
  drag=null;
};
window.addEventListener('blur',stop);
function display(node,row){
  const dial=node.querySelector('.dial');
  dial.style.setProperty('--angle',row.value*280+'deg');
  dial.setAttribute('aria-valuenow',Math.round(row.value*100));
  node.querySelector('output').textContent=row.unit||Math.round(row.value*100)+'%';
  node.querySelector('.env').classList.toggle('on',row.envelope);
  const cc=node.querySelector('.cc');
  cc.classList.toggle('on',row.cc!=null);
  cc.textContent=row.cc==null?'MIDI':'CC '+row.cc;
}
function control(row,index){
  const node=document.createElement('div');
  node.className='control';
  node.innerHTML='<strong></strong><div class="dial" tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="100"><b></b><i></i></div><output></output><button class="env" title="创建参数自动化包络">ENV</button><button class="cc" title="设置 MIDI 控制器">MIDI</button>';
  const label=node.querySelector('strong'),dial=node.querySelector('.dial');
  label.title=row.label;
  label.textContent=row.label.replace('ReaPitch · 1: Shift (semitones)','Pitch · semitones').replace('ReaEQ · Gain-Band ','EQ · Gain ').replace('ReaVerbate · ','Verb · ');
  dial.setAttribute('aria-label',row.label);
  const set=value=>{
    send('set',{index,value:Math.max(0,Math.min(1,value))});
    send('end',{index});
  };
  dial.onkeydown=e=>{
    if(!['ArrowUp','ArrowDown','ArrowRight','ArrowLeft','Home','End'].includes(e.key))return;
    e.preventDefault();
    set(e.key==='Home'?0:e.key==='End'?1:state.controls[index-1].value+(/Up|Right/.test(e.key)?1:-1)*(e.shiftKey?.001:.01));
  };
  dial.ondblclick=()=>set(row.initial);
  dial.onpointerdown=e=>{
    if(e.button!==0||drag)return;
    dial.setPointerCapture(e.pointerId);
    let y=e.clientY;
    drag={index,value:state.controls[index-1].value};
    dial.onpointermove=ev=>{
      if(!drag||drag.index!==index||e.pointerId!==ev.pointerId)return;
      drag.value=Math.max(0,Math.min(1,drag.value+(y-ev.clientY)/(ev.shiftKey?1600:155)));
      y=ev.clientY;
      display(node,{...state.controls[index-1],value:drag.value,unit:null});
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(()=>{if(drag)send('set',drag)});
    };
  };
  dial.onlostpointercapture=stop;
  node.querySelector('.env').onclick=()=>send('envelope',{index});
  node.querySelector('.cc').onclick=()=>{
    editing=index;
    const c=state.controls[index-1];
    $('#mapping').textContent=c.label;
    $('#cc').value=c.cc??74;
    $('#channel').value=c.channel;
    $('dialog').returnValue='cancel';
    $('dialog').showModal();
  };
  return node;
}
$('dialog').onclose=()=>{
  const answer=$('dialog').returnValue;
  if(editing && answer!=='cancel') send('cc',{index:editing,value:answer==='remove'?-1:Number($('#cc').value),channel:Number($('#channel').value)});
  editing=null;
};
const scope=$('#scope'),canvas=$('#scope canvas'),hold=$('#hold'),gain=$('#gain'),modeButton=$('#scope-mode');
let sweeps=[],frozen=false,zoom=1,seq=0,idleTimer,scopeMode='xy';
function plot(){
  if(!canvas.clientWidth)return;
  const size=Math.round(canvas.clientWidth*Math.max(2,devicePixelRatio));
  if(canvas.width!==size||canvas.height!==size)canvas.width=canvas.height=size;
  const ctx=canvas.getContext('2d'),accent=state.spec?.accent||'#fe8047';
  ctx.setTransform(size/200,0,0,size/200,0,0);
  ctx.clearRect(0,0,200,200);
  ctx.save();
  if(scopeMode==='wave'){
    ctx.translate(0,0); ctx.scale(1,1);
    ctx.strokeStyle='#b7c9dc1a'; ctx.lineWidth=.8;
    ctx.beginPath(); ctx.moveTo(0,50); ctx.lineTo(200,50); ctx.moveTo(0,100); ctx.lineTo(200,100); ctx.moveTo(0,150); ctx.lineTo(200,150); ctx.stroke();
    ctx.beginPath(); ctx.rect(0,0,200,200); ctx.clip(); ctx.strokeStyle=accent; ctx.lineWidth=1.4; ctx.lineJoin='round';
    const scale=92*zoom/32767;
    for(let n=0;n<sweeps.length;n++){
      const frame=sweeps[n],age=sweeps.length-n-1; ctx.beginPath();
      for(let i=0;i<frame.length;i+=2){ const x=i/2*200/512; const y=100-(frame[i]+frame[i+1])*0.5*scale; ctx.lineTo(x,y); }
      ctx.globalAlpha=Math.pow(.52,age); ctx.lineWidth=age?1:1.5; ctx.stroke();
    }
    ctx.restore(); return;
  }
  ctx.translate(100,100);
  ctx.lineWidth=.8;
  ctx.strokeStyle='#b7c9dc1a';
  ctx.beginPath();
  for(let i=-4;i<=4;i++){
    ctx.moveTo(-92,i*23);ctx.lineTo(92,i*23);
    ctx.moveTo(i*23,-92);ctx.lineTo(i*23,92);
  }
  ctx.moveTo(-92,-92);ctx.lineTo(92,92);
  ctx.moveTo(-92,92);ctx.lineTo(92,-92);
  ctx.stroke();
  ctx.strokeStyle='#b7c9dc42';
  ctx.beginPath();
  ctx.arc(0,0,92,0,Math.PI*2);
  ctx.moveTo(-96,0);ctx.lineTo(96,0);
  ctx.moveTo(0,-96);ctx.lineTo(0,96);
  for(let i=-4;i<=4;i++){
    ctx.moveTo(i*23,-3);ctx.lineTo(i*23,3);
    ctx.moveTo(-3,i*23);ctx.lineTo(3,i*23);
  }
  ctx.stroke();
  ctx.beginPath();ctx.rect(-92,-92,184,184);ctx.clip();
  ctx.lineJoin='round';ctx.lineCap='round';
  ctx.strokeStyle=accent;
  const scale=92*zoom/32767;
  for(let n=0;n<sweeps.length;n++){
    const frame=sweeps[n],age=sweeps.length-n-1;
    ctx.beginPath();
    for(let i=0;i<frame.length;i+=2)ctx.lineTo(frame[i]*scale,-frame[i+1]*scale);
    ctx.globalAlpha=.13*Math.pow(.56,age);
    ctx.lineWidth=4;ctx.stroke();
    ctx.globalAlpha=Math.pow(.48,age);
    ctx.lineWidth=1.25;ctx.stroke();
  }
  ctx.restore();
}
function clearScope(){
  clearTimeout(idleTimer);
  sweeps=[];scope.classList.remove('live');plot();
}
function listen(){
  const enabled=!frozen&&!document.hidden&&!$('#standard').hidden&&!$('.display').classList.contains('art');
  if(!frozen)clearScope();
  if(state.id)send('scope',{enabled,seq:++seq});
}
function receiveScope(packet){
  if(frozen||packet.id!==state.id||packet.seq!==seq)return;
  if(sweeps.length===5)sweeps.shift();
  sweeps.push(packet.scope);
  scope.classList.toggle('live',packet.scope.some(x=>x!==0));
  plot();
  clearTimeout(idleTimer);
  idleTimer=setTimeout(clearScope,240);
}
hold.onclick=()=>{
  frozen=!frozen;
  hold.setAttribute('aria-pressed',String(frozen));
  clearTimeout(idleTimer);scope.classList.remove('live');
  listen();
};
gain.onclick=()=>{zoom=zoom===8?1:zoom*2;gain.textContent='×'+zoom;plot()};
modeButton.onclick=()=>{
  scopeMode=scopeMode==='xy'?'wave':'xy';
  modeButton.textContent=scopeMode==='xy'?'WAVE':'XY';
  modeButton.setAttribute('aria-pressed',String(scopeMode==='wave'));
  $('#scope span').innerHTML=scopeMode==='xy'?'X · L<br>Y · R':'TIME · L+R';
  plot();
};
document.addEventListener('visibilitychange',listen);
new ResizeObserver(plot).observe(canvas);
// Opaque origin, a private message port and no host bridge in the panel API.
let panelPort,artURL;
function syncPanel(includeArt=false){
  panelPort?.postMessage({controls:state.controls,...(includeArt?{artwork:artURL}: {})});
}
function togglePanel(custom){
  $('#standard').hidden=custom;
  $('#custom').hidden=!custom;
  $('#switch-panel').textContent=custom?'标准控件 · ENV / MIDI':'返回自定义面板';
  listen();
}
$('#switch-panel').onclick=()=>togglePanel($('#custom').hidden);
function mountPanel(){
  panelPort?.close();panelPort=null;
  const host=$('#custom'),html=panelOverride??state.spec?.panel;
  host.replaceChildren();
  $('#switch-panel').hidden=!html;
  togglePanel(!!html);
  if(!html)return;
  const frame=document.createElement('iframe');
  frame.title=state.spec.name;
  frame.sandbox='allow-scripts';
  frame.srcdoc=`<!doctype html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'">
    <script>
    (()=>{let port,last;const listeners=new Set();
      const emit=(action,index,value)=>port?.postMessage({action,index,value});
      window.forge=Object.freeze({
        on(fn){listeners.add(fn);if(last)fn(last);return ()=>listeners.delete(fn)},
        set:(i,v)=>emit('set',i,v),end:i=>emit('end',i),
        env:i=>emit('envelope',i),note:n=>emit('audition',1,n)
      });
      addEventListener('message',e=>{
        if(e.source!==parent||!e.ports[0]||port)return;
        port=e.ports[0];port.onmessage=({data})=>{
          last={...last,...data};for(const fn of listeners)fn(last)
        };
      });
    })();
    </script>`+html;
  frame.addEventListener('load',()=>{
    if(frame.parentNode!==host)return;
    const {port1,port2}=new MessageChannel();
    panelPort=port1;
    port1.onmessage=({data:m})=>{
      if(panelPort!==port1||host.hidden||!Number.isInteger(m?.index)||!state.controls[m.index-1])return;
      if(m.action==='set'&&Number.isFinite(m.value))send('set',{index:m.index,value:Math.max(0,Math.min(1,m.value))});
      if(m.action==='end'||m.action==='envelope')send(m.action,{index:m.index});
      if(m.action==='audition'&&state.spec.instrument&&Number.isInteger(m.value)&&m.value>=24&&m.value<=60)
        send('audition',{index:1,value:m.value});
    };
    frame.contentWindow.postMessage('connect','*',[port2]);
    syncPanel(true);
  },{once:true});
  host.append(frame);
}
function draw(next){
  if(next.scope)return receiveScope(next);
  const hero=$('.display');
  if(next.artwork){
    if(next.artwork!==state.spec?.artwork)return;
    if(next.jpeg){
      artURL='data:image/jpeg;base64,'+next.jpeg;
      syncPanel(true);
      hero.style.backgroundImage='linear-gradient(90deg, #090a0ef2, #0d0e1070 52%, #0d0e1010),url(data:image/jpeg;base64,'+next.jpeg+')';
      hero.classList.add('art');listen();
    }else $('#error').textContent='贴图不在本机，已使用默认面板。';
    return;
  }
  if(next.spec?.artwork!==state.spec?.artwork){
    artURL=null;
    hero.style.backgroundImage='';
    hero.classList.remove('art');
    if(next.id===state.id)listen();
  }
  const instanceChanged=next.id!==state.id;
  if(instanceChanged){frozen=false;hold.setAttribute("aria-pressed","false");clearScope()}
  if(instanceChanged || next.spec?.panel!==state.spec?.panel)panelOverride=null;
  const changed=next.spec?.panel!==state.spec?.panel || instanceChanged || next.controls.length!==state.controls?.length;
  if(changed){
    stop(); editing=null; $('dialog').close();
    $('#controls').replaceChildren(...next.controls.map((k,i)=>control(k,i+1)));
    $('#create').hidden=!!next.id;
  }
  if(JSON.stringify(next.list)!==JSON.stringify(state.list)||changed){
    $('#racks').replaceChildren(...next.list.map((r,i)=>new Option((i+1)+' · '+r.name+(r.track===r.name?'':' / '+r.track),r.id)));
    $('#racks').value=next.id||'';
  }
  state=next;
  if(changed)mountPanel();else syncPanel(!next.spec?.artwork);
  $('#error').textContent=next.error||'';
  $('main').hidden=!next.spec;
  $('#edit-panel').hidden=!next.id;
  if(!next.spec){$('#create').hidden=false;return}
  if(changed){
    const s=next.spec;
    document.documentElement.style.setProperty('--accent',s.accent||'#fe8047');
    $('h1').textContent=s.name;
    $('#kind').textContent=s.instrument?(s.instrument.toUpperCase()+'  /  SYNTH'):'FX  /  STEREO';
    $('details').open=false;
    $('#chain').replaceChildren();
    const nodes=[...(s.instrument?[s.instrument]:[]),...(s.stages||[]).map(x=>x.type),...(s.native||[]).map(x=>x.name)];
    for(const n of nodes){
      const tag=document.createElement('span');tag.textContent=n.toUpperCase();
      if($('#chain').childElementCount)$('#chain').append('→');
      $('#chain').append(tag);
    }
    $('#keys').hidden=!s.instrument;
  }
  next.controls.forEach((row,i)=>{if(drag?.index!==i+1)display($('#controls').children[i],row)});
  plot();
}
for(let n=24,i=0;n<=48;n++){
  const key=document.createElement('button');
  if([1,3,6,8,10].includes(n%12)){key.className='black';key.style.left=i*100/15+'%'}
  else i++;
  if(n%12===0)key.textContent='C'+(n/12-1);
  key.setAttribute('aria-label','MIDI '+n);
  const play=()=>send('audition',{index:1,value:n});
  key.onpointerdown=play;
  key.onclick=e=>{if(e.detail===0)play()};
  $('#keys').append(key);
}
$('#native').onclick=()=>send('show',{index:1});
const panelEditor=$('#panel-editor'),panelSource=$('#panel-source');
$('#edit-panel').onclick=()=>{
  panelSource.value=panelOverride??state.spec?.panel??'';
  panelEditor.returnValue='cancel';
  panelEditor.showModal();
};
panelEditor.onclose=()=>{
  if(panelEditor.returnValue==='cancel')return;
  panelOverride=panelEditor.returnValue==='restore'?null:panelSource.value;
  if(state.id)mountPanel();
};
$('#racks').onchange=e=>send('select',{id:e.target.value});
$('#refresh').onclick=()=>send('refresh',{id:null});
$('#add').onclick=()=>$('#create').hidden=!$('#create').hidden;
const saveDialog=$('#save-preset');
for(const button of document.querySelectorAll('[data-preset]'))button.onclick=()=>{
  const name=button.dataset.preset;
  if(state.savePolicy!=='ask')return send('preset',{name});
  saveDialog.returnValue='cancel';
  saveDialog.onclose=()=>{
    if(saveDialog.returnValue!=='cancel')send('preset',{name,saveChoice:saveDialog.returnValue});
  };
  saveDialog.showModal();
};
await reaper.lifecycle.ready;
await reaper.events.on('message',raw=>draw(typeof raw==='string'?JSON.parse(raw):raw));
await send('ready');
