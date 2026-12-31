import {expect,it} from "vitest";
import {compileGraph,guide} from "../../../packages/pi-extension-openreaper/forge-graph.mjs";
import {registerActionList} from "../../../packages/pi-extension-openreaper/action-list.mjs";

const patch = nodes => ({knobs:[{label:"Amount",value:.5}],graph:{nodes,gain:"k1"}});
it("exposes a working two-way FM recipe without touching a project",async()=>{
  let tool;
  registerActionList({registerTool:t=>{if(t.name==="openreaper_forge")tool=t}});
  const {example}=JSON.parse((await tool.execute("",{action:"guide"})).content[0].text);
  expect((await tool.execute("",{...example,action:"validate"})).isError).toBe(false);
  example.graph.nodes[2].fm={src:"A"};
  expect((await tool.execute("",{...example,action:"validate"})).isError).toBe(true);
});
it("exposes panel editing as a distinct existing-instance operation",async()=>{
  let tool;
  registerActionList({registerTool:t=>{if(t.name==="openreaper_forge")tool=t}});
  expect(tool.parameters.properties.action.enum).toContain("panel");
  expect(tool.parameters.properties.panel.maxLength).toBeGreaterThan(0);
  expect(guide.panel).toContain("action:'panel'");
});
it("supports custom wave math and user-defined node counts without accepting raw statements",()=>{
  const nodes=Array.from({length:20},(_,i)=>({id:"o"+i,type:"osc",wave:"custom",expr:"sin(2*pi*p)+x*cos(4*pi*p)"}));
  nodes.push({id:"all",type:"mix",inputs:nodes.map(n=>n.id)});
  expect(compileGraph(patch(nodes)).sample).toContain("cos(");
  nodes[0].expr="p);slider1=0;(";
  expect(()=>compileGraph(patch(nodes))).toThrow();
});
it("rejects ambiguous routing, invalid tables and excess per-voice delay buffers",()=>{
  expect(()=>compileGraph(patch([{id:"a",type:"noise"},{id:"a",type:"sub"}]))).toThrow(/duplicate/);
  expect(()=>compileGraph(patch([{id:"t",type:"osc",wave:"table",frames:[[0,1],[1]]}]))).toThrow(/frames/);
  expect(()=>compileGraph(patch([{id:"s",type:"sampler",file:"../test.wav"}]))).toThrow(/relative/);
  const p=patch([{id:"a",type:"osc"},{id:"echo",type:"delay",in:"a"}]);
  p.instrument="keys";p.graph.voices=16;
  expect(()=>compileGraph(p)).toThrow(/memory/);
});
it("requires every knob to connect and isolates signal names from generated code",()=>{
  const p=patch([{id:"t",type:"math",expr:"a*b",b:1}]);
  p.graph.gain=1;
  expect(()=>compileGraph(p)).toThrow(/knob/);
  p.graph.nodes[0].b="k1";
  expect(compileGraph(p).sample).toContain("spl1*k1");
  p.graph.nodes[0].b="k1;slider1=0";
  expect(()=>compileGraph(p)).toThrow(/source/);
});
