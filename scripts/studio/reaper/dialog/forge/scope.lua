local dir=debug.getinfo(1,"S").source:match("^@(.+/)")
local dsp=dofile(dir.."dsp.lua")
local r=reaper
local M={}
local read,write=r.gmem_read,r.gmem_write

function M.stop(s)
  if not s.scope then return end
  r.gmem_attach("OpenReaperForgeScope1")
  if read(0)==s.scope.key then write(1,0) end
  s.scope=nil
end

function M.start(s,m)
  M.stop(s)
  local file=s.rec and s.rec.file
  if not m.enabled or not file or not read or not write then return end
  r.gmem_attach("OpenReaperForgeScope1")
  local key=dsp.scopeKey(file)
  write(1,0)
  write(0,key)
  s.scope={key=key,start=read(5),seq=m.seq}
end

local function quantize(value)
  if value~=value then return 0 end
  return math.floor(math.max(-1,math.min(1,value))*32767+0.5)
end

function M.tick(s)
  local a=s.scope
  if not a then return end
  r.gmem_attach("OpenReaperForgeScope1")
  if read(0)~=a.key then return end
  local rate=read(3)
  write(1,math.max(rate,48000)*0.5)
  local count=read(5)
  local stride=math.max(1,math.floor(rate/44100))
  local size=512*stride
  if rate<8000 or size>8192 or count==a.last or count-a.start<size then return end
  a.last=count
  local first=read(4)-size+stride
  local points={}
  for i=0,511 do
    local pos=16+2*((first+i*stride)%16384)
    points[2*i+1]=quantize(read(pos))
    points[2*i+2]=quantize(read(pos+1))
  end
  if read(5)-count+size>=16384 then return end
  return {id=s.rec.id,scope=points,seq=a.seq}
end
return M
