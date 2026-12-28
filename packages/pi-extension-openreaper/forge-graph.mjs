// Compile only the nodes in this patch. Node ids and user text never become EEL identifiers.
const check=(ok,msg)=>{if(!ok)throw Error("Forge: "+msg)};
const number=x=>{
  check(Number.isFinite(x)&&Math.abs(x)<=1e9,"expected finite number: "+x);
  return x.toFixed(10).replace(/\.?0+$/,"")||"0";
};
const clamp=(x,a=0,b=1)=>`min(${b},max(${a},${x}))`;
const functions={sin:1,cos:1,abs:1,sqrt:1,exp:1,log:1,floor:1,ceil:1,atan:1,min:2,max:2,pow:2};
// A small arithmetic language also allows custom oscillators, waveshapers and feedback networks.
function formula(source,vars){
  const tokens=String(source).match(/[a-zA-Z_]\w*|\d*\.\d+|\d+|[^\s]/g)||[];
  let i=0;
  function parse(priority=0){
    const t=tokens[i++];
    let x;
    if(t==='-')x='(-'+parse(3)+')';
    else if(t==='('){x=parse();check(tokens[i++]===')','expected )')}
    else if(Object.hasOwn(vars,t))x=vars[t];
    else if(Object.hasOwn(functions,t)){
      check(tokens[i++]==='(',t+' requires (');
      const args=[parse()];
      if(functions[t]===2){check(tokens[i++]===',',t+' needs two arguments');args.push(parse())}
      check(tokens[i++]===')','expected )');x=t+'('+args.join(',')+')';
    }else x=number(Number(t));
    while(true){
      const op=tokens[i],p=op==='+'||op==='-'?1:op==='*'||op==='/'?2:0;
      if(p<=priority)break;
      i++;x='('+x+op+parse(p)+')';
    }
    return x;
  }
  const out=parse();check(i===tokens.length,'unexpected formula token');return out;
}

export function compileGraph({graph:g,knobs,instrument}){
  check(Array.isArray(g?.nodes)&&g.nodes.length && knobs?.length,'provide nodes and knobs');
  const voices=g.voices??1;
  check(Number.isInteger(voices)&&voices>=1&&voices<=128&&(instrument||voices===1),'voices: 1–128 for instruments, 1 for effects');
  check(!g.legato||voices===1,'legato requires mono');
  const init=[],body=[],refs=new Map(),used=new Set(),files=[];
  let stride=8,shared=256,serial=0;
  const alloc=n=>{const start=stride;stride+=n;return start};
  const mem=()=>`v[${alloc(1)}]`;
  const put=s=>body.push(s);
  const temp=x=>{const t='t'+(++serial);put(t+'='+x+';');return t};
  const signals={pitch:'hz',velocity:'vel',gate:'gate',note:'note',tempo:'tempo',input:'spl0',right:'spl1'};
  function ref(id,c){
    check(typeof id==='string','expected a signal name');
    if(Object.hasOwn(signals,id))return id==='input'&&c?'spl1':signals[id];
    if(/^k[1-9]\d*$/.test(id)&&knobs[Number(id.slice(1))-1]){used.add(id);return id}
    check(refs.has(id),'unknown source '+id+' (order nodes upstream first; use prev for feedback)');
    return refs.get(id)[c];
  }
  function value(x,c=0){
    if(typeof x==='number')return number(x);
    if(typeof x==='string')return ref(x,c);
    check(x&&typeof x==='object','missing signal');
    return '('+number(x.base??0)+'+'+(x.prev?history(x.prev,c):ref(x.src,c))+'*('+value(x.depth??1,c)+'))';
  }
  const delayed=new Map();
  function history(id,c){
    if(!delayed.has(id))delayed.set(id,[mem(),mem()]);
    return delayed.get(id)[c];
  }
  function wave(n,p,dt,pos,pw){
    const saw=`(2*${p}-1-blep(${p},${dt}))`;
    switch(n.wave??'sine'){
      case 'sine':return 'sin(2*$pi*'+p+')';
      case 'saw':return saw;
      case 'triangle':return '(1-4*abs('+p+'-0.5))';
      case 'square':pw='0.5'; // fall through
      case 'pulse':return `((${p}<${pw}?1:-1)+blep(${p},${dt})-blep(fract(${p}-${pw}),${dt}))`;
      case 'custom':return formula(n.expr,{p,pi:'$pi',x:pos,w:pw});
      case 'table':{
        const frames=n.frames,size=frames?.[0]?.length;
        check(size>=2&&frames.every(f=>f.length===size),'equal length wavetable frames required');
        if(!tables.has(n)){
          tables.set(n,shared);
          for(const frame of frames)for(const y of frame)init.push(`0[${shared++}]=${number(y)};`);
        }
        return `tablewave(${tables.get(n)},${size},${frames.length},${pos},${p})`;
      }
      default:throw Error('Use wave:custom + expr for '+n.wave);
    }
  }
  const tables=new Map();
  function oscillator(n,f){
    const count=n.unison??1;
    check(Number.isInteger(count)&&count>=1&&count<=128,'unison must be 1–128');
    const start=alloc(count),i=temp('0'),left=temp('0'),right=temp('0');
    const blend=temp(clamp(f('blend',.65))),width=temp(clamp(f('width',.8)));
    put(`loop(${count},`);
    const d=temp(count===1?'0':`(2*${i}/${count-1}-1)`);
    const ph=`v[${start}+${i}]`;
    put(`trig ? ${ph}=fract(${f('phase',0)}+rand(1)*${f('random',0)});`);
    const base=f('hz',n.type==='lfo'?4:n.type==='sub'?{src:'pitch',depth:.5}:'pitch');
    const rate=n.beats?`(tempo/60/max(0.001,${f('beats')}))`:base;
    const dt=temp(clamp(`(${rate}*2^((${f('tune',0)}+${d}*${f('detune',12)}/100)/12)+${f('fm',0)})/srate`,-.49,.49));
    const p=temp(`fract(${ph}+${f('pm',0)})`);
    put(`${ph}=fract(${ph}+${dt});`);
    const w=wave(n,p,'abs('+dt+')',clamp(f('position',0)),clamp(f('pulse',.5),.01,.99));
    const weight=count<=2?'1':`(abs(${d})<${1.5/(count-1)}?1:${blend})`;
    const x=temp(`(${w})*${weight}*(1+${f('am',0)})*${f('gain',1)}`);
    put(`${left}+=${x}*sqrt(1-${d}*${width});${right}+=${x}*sqrt(1+${d}*${width});${i}+=1;);`);
    return [left,right].map(y=>temp(y+'/'+count));
  }
  function envelope(f){
    const e=mem(),stage=mem(),releaseStart=mem();
    const sustain=clamp(f('sustain',.7));
    put(`trig ? (${stage}=1;${e}=0;);
      !gate ? (
        ${stage}!=0 ? (${releaseStart}=${e};${stage}=0;);
        ${e}=max(0,${e}-${releaseStart}/max(1,srate*${f('release',.25)}));
      ) : ${stage}==1 ? (
        ${e}=min(1,${e}+1/max(1,srate*${f('attack',.01)}));
        ${e}>=1 ? ${stage}=2;
      ) : (
        ${e}=max(${sustain},${e}-(1-${sustain})/max(1,srate*${f('decay',.2)}));
      );`);
    return [e,e];
  }
  function process(n,c){
    const f=(k,d)=>value(n[k]??d,c),input=()=>f('in','input');
    switch(n.type){
      case 'noise':{
        const x=temp('rand(2)-1');
        if(n.color==='brown'){const a=mem();put(`${a}=0.997*${a}+0.06*${x};`);return a}
        if(n.color==='pink'){
          const bands=[.998,.98,.8].map((r,i)=>{const a=mem();put(`${a}=${r}*${a}+${[.035,.11,.32][i]}*${x};`);return a});
          return '('+bands.join('+')+'+0.15*'+x+')';
        }
        check(!n.color||n.color==='white','unknown noise');return x;
      }
      case 'math':return formula(n.expr,{a:input(),b:f('b',0),x:f('x',0),y:f('y',0),pi:'$pi',sr:'srate'});
      case 'am':return `(${input()}*(1+${f('b')}*${f('depth',1)}))`;
      case 'ring':return `(${input()}*${f('b')})`;
      case 'mix':{
        const pan=clamp(f('pan',0),-1,1),width=f('width',1);
        const sum=j=>(n.inputs??[n.in]).map(x=>value(x,j)).join('+');
        check(sum(c),'empty mix');
        return `(( (${sum(c)})*(1+${width})+(${sum(1-c)})*(1-${width}) )*0.5*sqrt(1${c?'+':'-'}${pan})*${f('gain',1)})`;
      }
      case 'filter':{
        const a=mem(),b=mem(),g=temp(`tan($pi*${clamp(f('cutoff',1000),10,'srate*0.45')}/srate)`);
        const k=temp(`2-1.96*${clamp(f('resonance',.1))}`);
        const bp=temp(`(${a}+${g}*(${input()}-${b}))/(1+${g}*(${g}+${k}))`),lp=temp(`${b}+${g}*${bp}`);
        put(`${a}=2*${bp}-${a};${b}=2*${lp}-${b};`);
        check(['lp','hp','bp'].includes(n.mode??'lp'),'filter mode: lp hp bp');
        return n.mode==='hp'?`(${input()}-${k}*${bp}-${lp})`:n.mode==='bp'?bp:lp;
      }
      case 'exciter':case 'drive':{
        let dry=input();
        if(n.type==='exciter'){
          const a=mem();put(`${a}+=(1-exp(-2*$pi*${clamp(f('cutoff',3000),20,'srate*0.45')}/srate))*(${dry}-${a});`);
          dry='('+dry+'-'+a+')';
        }
        const x=temp(dry+'*'+f('drive',3));
        const shapes={hard:clamp(x,-1),soft:`(${x}/(1+abs(${x})))`,fold:`(1-4*abs(fract((${x}+1)/4)-0.5))`,drive:`(2/$pi*atan(${x}))`};
        check(Object.hasOwn(shapes,n.mode??'soft'),'drive mode: soft hard drive fold');
        const wet=shapes[n.mode??'soft'];
        return n.type==='exciter'?`(${input()}+${f('mix',.25)}*(${wet}-${dry}))`:`(${input()}+${f('mix',1)}*(${wet}-${input()}))`;
      }
      case 'phaser':{
        const a=mem(),p=mem(),coef=temp(`0.55+0.4*sin(2*$pi*${p})`);
        put(`${p}=fract(${p}+${f('hz',.4)}/srate);`);
        const y=temp(`${a}-${coef}*${input()}`);put(`${a}=${input()}+${coef}*${y};`);
        return `(${input()}+${f('mix',.5)}*(${y}-${input()}))`;
      }
      default:throw Error('Unknown node '+n.type+'; use math or wave:custom');
    }
  }
  function delay(n,f){
    const size=n.type==='delay'?384000:24000,start=alloc(size*2),idx=mem(),phase=mem();
    const pair=[0,1].map(c=>{
      const ms=n.beats?`60000*${f('beats')}/max(1,tempo)`:f('ms',n.type==='delay'?320:n.type==='chorus'?18:3);
      const depth=f('depth',n.type==='delay'?0:n.type==='chorus'?4:2);
      const read=temp(`fract((${idx}-${clamp(`srate*0.001*(${ms}+${depth}*sin(2*$pi*(${phase}+${c*.25})))`,1,size-1)})/${size})*${size}`);
      return temp(`interp(v+${start+c*size},${size},${read})`);
    });
    const out=pair.map((wet,c)=>{
      const x=value(n.in??'input',c);
      put(`v[${start+c*size}+${idx}]=${x}+${pair[n.pingpong?1-c:c]}*${clamp(f('feedback',.3),-.98,.98)};`);
      return temp(`${x}+${f('mix',.35)}*(${wet}-${x})`);
    });
    put(`${idx}=(${idx}+1)%${size};${phase}=fract(${phase}+${f('hz',.35)}/srate);`);
    return out;
  }
  function sample(n,f){
    const base=shared,len='len'+base,rate='rate'+base;
    if(n.file){
      check(/^[\w .\-/]+\.(wav|aif|flac)$/i.test(n.file)&&!n.file.includes('..')&&!n.file.startsWith('/'),'use a relative REAPER/Data sample filename');
      const cap=n.capacity??1048576;
      check(Number.isInteger(cap)&&cap>=2,'sample capacity in mono frames');
      files.push('filename:'+files.length+','+n.file);
      init.push(`fd=file_open(${files.length-1});${len}=0;${rate}=srate;
        fd>=0 ? (file_riff(fd,ch,${rate});ch>0 ? (
          ${len}=min(${cap},floor(file_avail(fd)/ch));j=0;
          loop(${len},total=0;loop(ch,file_var(fd,z);total+=z;);0[${base}+j]=total/ch;j+=1;);
        );file_close(fd););`);
      shared+=cap;
    }else{
      check(n.samples?.length>=2,'provide samples or file');
      init.push(`${rate}=${number(n.rate??44100)};${len}=${n.samples.length};`);
      for(const y of n.samples)init.push(`0[${shared++}]=${number(y)};`);
    }
    const lo=temp(`floor(${clamp(f('start',0))}*max(0,${len}-2))`);
    const size=temp(`max(2,floor(${clamp(f('end',1))}*${len})-${lo})`);
    const speed=temp(`${rate}/srate*2^((note-${f('root',60)})/12)*${f('speed',1)}`);
    const pos=mem(),out=temp('0');
    const read=q=>`interp(${base}+${lo},${size},${n.reverse?size+'-1-':''}(${q}))`;
    if(n.type==='sampler'){
      put(`trig ? ${pos}=0;
        ${len}>=2 && ${pos}<${size} ? (${out}=${read(pos)};${pos}+=abs(${speed}););
        ${n.loop?pos+'=fract('+pos+'/'+size+')*'+size+';':''}`);
    }else{
      const voices=alloc(32),i=temp('0');
      put(`trig ? (${pos}=1;memset(v+${voices},0,32););
        ${pos}>=1 ? (${pos}-=1;j=0;
          while(j<16 && v[${voices}+j]>0)(j+=1;);
          j<16 ? (v[${voices}+j]=1;v[${voices+16}+j]=fract(${f('position',.5)}+(rand(1)-0.5)*${f('spray',.1)})*${size};););
        ${pos}+=${clamp(f('density',16),0,1000)}/srate;
        loop(16,j=v[${voices}+${i}];j>0 && ${len}>=2 ? (
          q=fract((v[${voices+16}+${i}]+(j-1)*${speed})/${size})*${size};
          age=(j-1)/max(2,${f('size',.08)}*srate);
          ${out}+=${read('q')}*(0.5-0.5*cos(age*2*$pi));
          v[${voices}+${i}]=age>=1?0:j+1;);${i}+=1;);`);
    }
    return [out,out];
  }
  function emit(n){
    const f=(k,d)=>value(n[k]??d);
    check(/^[A-Za-z_]\w*$/.test(n.id)&&!/^k\d+$/.test(n.id)&&!Object.hasOwn(signals,n.id)&&!refs.has(n.id),'invalid or duplicate id '+n.id);
    let pair;
    switch(n.type){
      case 'osc':case 'sub':case 'lfo':pair=oscillator(n,f);break;
      case 'adsr':pair=envelope(f);break;
      case 'delay':case 'flanger':case 'chorus':pair=delay(n,f);break;
      case 'sampler':case 'granular':pair=sample(n,f);break;
      default:pair=[0,1].map(c=>temp(process(n,c)));
    }
    refs.set(n.id,pair);
  }
  for(const n of g.nodes)emit(n);
  if(g.amp)check(g.nodes.some(n=>n.id===g.amp&&n.type==='adsr'),'amp must name an adsr');
  const output=g.output??g.nodes.at(-1).id;
  const end=instrument?(g.amp?ref(g.amp,0):envelope(k=>value(({attack:.005,decay:.1,sustain:1,release:.15})[k]))[0]):'1';
  const glide=value(g.glide??0),gain=value(g.gain??(instrument ? .25 : 1));
  const out=[0,1].map(c=>temp(value(output,c)+'*'+gain+'*'+end+'*vel'));
  for(const [id,pair] of delayed)pair.forEach((m,c)=>put(m+'='+ref(id,c)+';'));
  check(used.size===knobs.length,'connect every knob via k1, k2, ...');
  check(shared+stride*voices<=8388608,'JSFX memory exceeded; move long delay to native ReaDelay or reduce voices');
  return {files,init:[helpers,...init,`first=${shared};stride=${stride};voices=${voices};`].join('\n'),
    block:instrument?'offset=0;has=midirecv(pos,status,data);sliderPREVIEW>0?(preview=sliderPREVIEW;sliderPREVIEW=0;);':'',
    sample:(instrument?midi(!!g.legato,g.choke):'')+`
      suml=sumr=0;v=first;
      loop(voices,
        ${instrument?`gate=v[0];note=v[1];vel=v[2];trig=v[3];v[3]=0;
        target=440*2^((note-69)/12);
        v[4]<=0 ? v[4]=target;
        hz=v[4]=v[4]+(target-v[4])/max(1,${glide}*srate);
        v[5]>0 ? (v[5]-=1;v[5]<=0?v[0]=0;);
        v[6] ? (`:'gate=vel=1;note=69;hz=440;trig=!started;started=1;('}
        ${body.join('\n')}
        suml+=${out[0]};sumr+=${out[1]};
        ${instrument?`(!gate && ${end}<=0)?v[6]=0;`:''}
        );v+=stride;
      );
      spl0=suml;spl1=sumr;`};
}

const helpers=`
function fract(x)(x-floor(x));
function blep(t,d) local(x)(
  t<d ? (x=t/d;2*x-x*x-1) : t>1-d ? (x=(t-1)/d;x*x+2*x+1) : 0
);
function interp(base,n,x) local(i,t)(
  x<0?x+=n;i=floor(x);t=x-i;base[i]*(1-t)+base[(i+1)%n]*t
);
function tablewave(base,n,count,pos,p) local(i,t)(
  t=pos*(count-1);i=floor(t);t-=i;
  interp(base+n*i,n,p*n)*(1-t)+interp(base+n*min(count-1,i+1),n,p*n)*t
);`;
// Slots: gate, note, velocity, trigger, glide, preview countdown, active, age.
// The first 256 cells store held-note order and velocity for mono last-note priority.
function midi(legato,choke){
  if(choke){check(Number.isInteger(choke.trigger)&&Array.isArray(choke.targets)&&choke.targets.every(Number.isInteger),'choke needs trigger and target MIDI notes');}
  const chokeCode=choke?`key==${choke.trigger} ? (j=first;loop(voices,j[1]>=0 && j[0] && (${choke.targets.map(n=>`j[1]==${n}`).join(' || ')}) ? j[0]=0;j+=stride;););`:'';
  return `
  while(preview || (has && pos<=offset))(
    demo=preview>0;
    demo ? (msg=144;key=preview-1;volume=96;preview=0;)
         : (msg=status&240;key=data&127;volume=(data>>8)&127;);
    msg==144 && volume>0 ? (
      ${chokeCode}
      stamp+=1;!demo?(0[key]=stamp;128[key]=volume/127;);
      slot=first;j=first;
      loop(voices,
        j[0]*1000000000000+j[6]*10000000000+j[7]<slot[0]*1000000000000+slot[6]*10000000000+slot[7] ? slot=j;
        j+=stride;);
      slot[3]=${legato?'!slot[0]':'1'};slot[0]=1;slot[1]=key;slot[2]=volume/127;
      slot[5]=demo?floor(0.45*srate):0;slot[6]=1;slot[7]=stamp;
    ) : msg==128 || msg==144 ? (
      0[key]=0;last=-1;recent=0;
      voices==1 ? (j=0;loop(128,0[j]>recent?(recent=0[j];last=j;);j+=1;););
      slot=first;loop(voices,
        slot[1]==key ? (last>=0 ? (slot[1]=last;slot[2]=128[last];slot[3]=${legato?0:1};) : slot[0]=0;);
        slot+=stride;);
    ) : msg==176 && (key==120 || key==123) ? (
      memset(0,0,256);slot=first;loop(voices,slot[0]=0;key==120?slot[6]=0;slot+=stride;);
    );
    !demo ? (midisend(pos,status,data);has=midirecv(pos,status,data););
  );offset+=1;
  `;
}

export const guide={
  signals:"Ordered stereo nodes {id,type,...}. A value is a number, id, k1..k63, pitch (Hz), note, velocity, gate, tempo, input, right, or {src,base:0,depth:1} = base+source*depth. depth may be a signal. {prev:'B',depth:...} reads the previous sample, including forward edges and self feedback. Names A and B are arbitrary. Every knob must connect.",
  graph:"nodes, output (default last id), gain, voices (default mono), legato (mono), glide seconds, amp (ADSR id, otherwise automatic gate envelope). Instruments multiply by amp and velocity; effects use input. Keep long effects after poly synth via native FX. Audio parameters accept modulation; structural fields like type, wave, unison, frames, file and voices are static.",
  nodes:[
    "osc/sub/lfo: wave sine|saw|square|pulse|triangle|table|custom; hz (defaults pitch/half pitch/4), beats per cycle, tune semitones, pulse, phase cycles, random, unison, detune cents, blend, width, gain, fm Hz, pm cycles, am bipolar. table: frames=[[...],[...]] equal-length mono cycles, position 0..1. custom: expr using p phase, x position, w pulse, pi.",
    "noise color white|pink|brown; adsr attack/decay/release seconds, sustain 0..1; filter in, mode lp|hp|bp, cutoff Hz, resonance 0..1",
    "math expr using a=in,b,x,y,sr,pi with + - * / (), sin cos abs sqrt exp log floor ceil atan min max pow. am in,b,depth; ring in,b. mix inputs:[signals],pan -1..1,width,gain",
    "drive in,mode hard|soft|fold|drive,drive,mix; exciter in,cutoff,drive,mix; phaser in,hz,mix; delay/chorus/flanger in,ms or beats,depth ms,hz,feedback,pingpong bool,mix",
    "sampler/granular: file relative to REAPER/Data (mono downmix, capacity defaults 1048576 frames) or samples:[mono floats],rate Hz; root MIDI, speed,start/end normalized,reverse bool. sampler loop bool; granular size seconds,density per second,position,spray."
  ],
  panel:"Write a unique self-contained HTML fragment with inline CSS/JS. No host or network. forge.on(({controls,artwork})=>...) receives controls[{label,value,...}] and optional image data URL. forge.set(1,0.4), forge.end(1) on release, forge.env(1), forge.note(36). Use openreaper_image for artwork when desired and pass artwork id at top level. To redesign a panel on an existing live instance, call openreaper_forge with action:'panel', its exact id from action:'list', and the new panel HTML; this changes only panel HTML and preserves DSP, mappings, and automation.",
  example:{action:"create",name:"Tide",track:"new",instrument:"Bass",knobs:[{label:"Motion",value:.3},{label:"Edge",value:.4}],
    graph:{legato:true,glide:.06,amp:"env",nodes:[
      {id:"env",type:"adsr",attack:.015,decay:.2,sustain:.7,release:.3},
      {id:"slow",type:"lfo",beats:2},
      {id:"B",type:"osc",tune:12,fm:{prev:"A",depth:12}},
      {id:"A",type:"osc",wave:"saw",unison:5,blend:"k2",fm:{src:"B",depth:{src:"k1",depth:160}}},
      {id:"tone",type:"filter",in:"A",cutoff:{base:1350,src:"slow",depth:1150},resonance:.45},
      {id:"low",type:"sub"},{id:"out",type:"mix",inputs:["tone",{src:"low",depth:.4}]}
    ]},
    panel:`<style>body{background:#071921 center/cover;color:#a4ffd8;font:18px monospace;padding:8%}input{accent-color:#a4ffd8;width:100%}</style><h1>T I D E</h1>Motion<input type=range max=1000>Edge<input type=range max=1000><script>const sliders=document.querySelectorAll('input');sliders.forEach((el,i)=>{el.oninput=()=>forge.set(i+1,el.value/1000);el.onchange=()=>forge.end(i+1)});forge.on(({controls,artwork})=>{if(artwork)document.body.style.backgroundImage='url('+artwork+')';sliders.forEach((el,i)=>el.value=controls[i].value*1000)})</script>`}
};
