-- Compile a bounded patch into standalone JSFX. No generated source from user text.
local M={}
local modules={
  drive=[[
gain = 1+20*x*x;
spl0 = (spl0*gain)/(1+abs(spl0)*gain)*(1-0.42*x)*x+spl0*(1-x);
spl1 = (spl1*gain)/(1+abs(spl1)*gain)*(1-0.42*x)*x+spl1*(1-x);
]],
  lowpass=[[
a = 1-exp(-2*$pi*min(srate*0.45,55*320^x)/srate);
lpL# += a*(spl0-lpL#); lpR# += a*(spl1-lpR#);
spl0=lpL#; spl1=lpR#;
]],
  tilt=[[
a = 1-exp(-2*$pi*800/srate);
lpL# += a*(spl0-lpL#); lpR# += a*(spl1-lpR#);
g = 2^(2*x-1);
spl0 = lpL#/g+(spl0-lpL#)*g;
spl1 = lpR#/g+(spl1-lpR#)*g;
]],
  tremolo=[[
phase# += 2*$pi*RATE/srate;
phase# >= 2*$pi ? phase# -= 2*$pi;
g = 1-x*(0.5+0.5*sin(phase#));
spl0*=g; spl1*=g;
]],
  gain=[[
spl0*=x; spl1*=x;
]],
  delay=[[
base = BASE + idx#*2;
dl=base[0]; dr=base[1];
base[0]=spl0+dr*FEEDBACK; base[1]=spl1+dl*FEEDBACK;
idx# += 1; idx# >= min(384000,floor(srate*TIME)) ? idx#=0;
spl0=spl0*(1-x)+dl*x; spl1=spl1*(1-x)+dr*x;
]],
}
local synth=[[
@block
offset=0;
has=midirecv(pos,status,data);
sliderPREVIEW > 0 ? (
  pitch=sliderPREVIEW-1; velocity=0.76; hit=1;
  sliderPREVIEW=0;
);
@sample
while (has && pos<=offset) (
  msg=status&240;
  msg==144 && ((data>>8)&127)>0 ? (
    pitch=data&127; velocity=((data>>8)&127)/127; hit=1;
  );
  msg==176 && ((data&127)==120 || (data&127)==123) ? (hit=0; env=0;);
  midisend(pos,status,data);
  has=midirecv(pos,status,data);
);
offset+=1;
hit ? (
  hit=0; hz=440*2^((pitch-69)/12);
  env=velocity; bend=1; attack=0; phase=0;
);
]]
local voice=[[
attack=min(1,attack+1/(0.002*srate));
bend*=bendRate;
env*=exp(-6.907755/(srate*(0.12+3.88*decay*decay)));
phase+=2*$pi*min(hz*(1+5*punch*bend),0.45*srate)/srate;
phase>=2*$pi ? phase-=2*$pi;
voice=sin(phase)*env*attack*0.56;
spl0=voice; spl1=voice;
]]
local polyvoice=[[
attack=min(1,attack+1/(0.004*srate));
bend*=bendRate;
env*=exp(-6.907755/(srate*(0.18+2.82*envDecay*envDecay)));
det=0.002+0.045*spread;
phase1+=2*$pi*min(hz*(1-det),0.45*srate)/srate;
phase2+=2*$pi*min(hz*(1+det),0.45*srate)/srate;
phase1>=2*$pi ? phase1-=2*$pi; phase2>=2*$pi ? phase2-=2*$pi;
saw1=2*(phase1/(2*$pi))-1; saw2=2*(phase2/(2*$pi))-1;
voice=((1-tone)*sin(phase1)+tone*(saw1+saw2)*0.5)*env*attack*0.42;
spl0=voice; spl1=voice;
]]
local function range(n,min,max)
  assert(type(n)=="number" and n>=min and n<=max,"参数超出允许范围。")
  return n
end
local function number(n) return (string.format("%.8f",n):gsub(",",".")) end
function M.title(s)
  assert(type(s)=="string" and #s<=64 and s:find("%S") and not s:find("[%c<>]"),"名称必须为单行短文本。")
  return s
end

function M.compile(spec)
  local instrument=spec.instrument~=nil
  local synthInstrument=spec.instrument and spec.instrument~="808"
  assert(instrument or spec.instrument==nil,"未知乐器。")
  local knobs,stages=spec.knobs,spec.stages or {}
  assert(#knobs>=1 and #knobs<=(instrument and 63 or 64) and #stages<=8,"乐器最多 63 个旋钮，效果器最多 64 个。")
  local graph=spec.compiled
  assert(not spec.graph or graph,"请通过 Forge 编译节点。")
  local code={"desc:Forge / "..M.title(spec.name),"tags:"..(instrument and "instrument synthesizer" or "effect"),
    "in_pin:"..(instrument and "none" or "Left\nin_pin:Right"),"out_pin:Left","out_pin:Right"}
  local init={"@init","smooth=1-exp(-1/(0.006*srate));","bendRate=exp(-1/(0.029*srate));"}
  local sample={}
  local used={}
  for i,k in ipairs(knobs) do
    code[#code+1]="slider"..i..":"..number(range(k.value,0,1)).."<0,1,0.0001>"..M.title(k.label)
    init[#init+1]="k"..i.."=slider"..i..";"
    sample[#sample+1]="k"..i.."+=smooth*(slider"..i.."-k"..i..");"
  end
  local function value(index,fallback)
    if not index then return fallback end
    assert(math.tointeger(index) and knobs[index],"旋钮编号无效。")
    used[index]=true
    return "k"..index
  end
  if graph then
    for _,file in ipairs(graph.files) do code[#code+1]=file end
    if instrument then
      code[#code+1]="slider"..(#knobs+1)..":0<0,128,1>-Audition"
    end
    init[#init+1]=graph.init
    if instrument then init[#init+1]="@block\n"..graph.block:gsub("PREVIEW",tostring(#knobs+1)) end
    init[#init+1]="@sample"
    sample[#sample+1]=graph.sample
    for i=1,#knobs do used[i]=true end
  elseif instrument then
    local preview=#knobs+1
    code[#code+1]="slider"..preview..":0<0,128,1>-Audition"
    if synthInstrument then
      local tone=value(spec.tone or 1,"0.5")
      local spread=value(spec.spread or 2,"0.35")
      local decay=value(spec.decay or 3,"0.5")
      sample[#sample+1]="spread="..spread.."; envDecay="..decay.."; tone="..tone..";"
      sample[#sample+1]=polyvoice
    else
      sample[#sample+1]="decay="..value(spec.decay or 1).."; punch="..value(spec.punch,"0.35")..";"
      sample[#sample+1]=voice
    end
    init[#init+1]=synth:gsub("PREVIEW",tostring(preview))
  else
    assert(#stages>0,"效果器需要至少一个处理模块。")
    init[#init+1]="@sample"
  end
  local buffers=0
  for i,s in ipairs(stages) do
    local body=assert(modules[s.type],"未知效果模块。")
    local lo,hi=range(s.min or 0,0,1),range(s.max or 1,0,1)
    local x=value(s.knob,number(range(s.amount or 0.5,0,1)))
    sample[#sample+1]="x="..number(lo).."+("..number(hi-lo)..")*"..x..";"
    body=body:gsub("#",tostring(i)):gsub("RATE",number(range(s.hz or 4,0.1,30)))
    if s.type=="delay" then
      buffers=buffers+1
      assert(buffers<=2,"最多两段延迟。")
      body=body:gsub("BASE",tostring((buffers-1)*768000))
        :gsub("TIME",number(range(s.ms or 320,5,1500)/1000))
        :gsub("FEEDBACK",number(range(s.feedback or 0.38,0,0.9)))
    end
    sample[#sample+1]=body
  end
  for i=1,#knobs do assert(used[i],"旋钮 "..i.." 未连接到声音参数。") end
  sample[#sample+1]="spl0=max(-1,min(1,spl0)); spl1=max(-1,min(1,spl1));"
  return table.concat(code,"\n").."\n"..table.concat(init,"\n").."\n"..table.concat(sample,"\n").."\n"
end
-- The Web scope leases stereo samples from one generated JSFX at a time.
-- Appended after the final output; never changes spl, sliders or DSP memory.
function M.scopeKey(file)
  local key=1
  for c in file:lower():gmatch(".") do key=(key*131+c:byte())%2147483647 end
  return key
end
function M.withScope(script,file)
  local key=M.scopeKey(file)
  local header,body=script:match("^([^\n]+\n)(.*)$")
  assert(header and not script:find("options:gmem",1,true),"Invalid Forge scope source")
  return header.."options:gmem=OpenReaperForgeScope1\n"..body..([[

// Forge output scope v1
gmem[0] == %d && gmem[1] > 0 ? (
  forge_scope_pos = (forge_scope_pos + 1) %% 16384;
  gmem[16 + forge_scope_pos * 2] = spl0;
  gmem[17 + forge_scope_pos * 2] = spl1;
  gmem[3] = srate;
  gmem[4] = forge_scope_pos;
  gmem[5] += 1;
  gmem[1] -= 1;
);
]]):format(key)
end
return M
