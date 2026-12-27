const $=q=>document.querySelector(q);
let state={},drag=null,editing=null,frame=0;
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
function plot(){
  const c=$('canvas'),ctx=c.getContext('2d');
  if(!c.clientWidth||!state.spec||$('.display').classList.contains('art'))return;
  const w=c.width=c.clientWidth*2,h=c.height=c.clientHeight*2;
  const values=state.controls.map(k=>k.value);
  const color=state.spec.accent||'#fe8047';
  ctx.strokeStyle=color;ctx.lineWidth=1;
  for(let i=0;i<32;i++){
    ctx.beginPath();ctx.globalAlpha=.12+.7*(1-i/32);
    for(let n=0;n<=360;n++){
      const t=n/360;
      const x=w*(.5+t*.47);
      const phase=t*(5+4*(values[1]??.35))*Math.PI-i*.058;
      const a=Math.sin(t*Math.PI)**.65*Math.exp(-t*(1-(values[0]??.5)));
      const y=h*(.5+.32*a*Math.tanh(Math.sin(phase)*(1+(values[2]??values[0]??.2)*3)));
      ctx.lineTo(x,y);
    }
    ctx.stroke();
  }
}
new ResizeObserver(plot).observe($('canvas'));
function draw(next){
  const hero=$('.display');
  if(next.artwork){
    if(next.artwork!==state.spec?.artwork)return;
    if(next.jpeg){
      hero.style.backgroundImage='linear-gradient(90deg, #090a0ef2, #0d0e1070 52%, #0d0e1010),url(data:image/jpeg;base64,'+next.jpeg+')';
      hero.classList.add('art');
    }else $('#error').textContent='贴图不在本机，已使用默认面板。';
    return;
  }
  if(next.spec?.artwork!==state.spec?.artwork){
    hero.style.backgroundImage='';
    hero.classList.remove('art');
  }
  const changed=next.id!==state.id || next.controls.length!==state.controls?.length;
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
  $('#error').textContent=next.error||'';
  $('main').hidden=!next.spec;
  if(!next.spec){$('#create').hidden=false;return}
  if(changed){
    const s=next.spec;
    document.documentElement.style.setProperty('--accent',s.accent||'#fe8047');
    $('h1').textContent=s.name;
    $('#kind').textContent=s.instrument?(s.instrument.toUpperCase()+'  /  SYNTH'):'FX  /  STEREO';
    $('details').open=false;
    $('#chain').replaceChildren();
    const nodes=[...(s.instrument?['808']:[]),...(s.stages||[]).map(x=>x.type),...(s.native||[]).map(x=>x.name)];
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
