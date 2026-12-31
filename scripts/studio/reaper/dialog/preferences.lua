local M = {}

function M.change(state,bridge,choice)
  local q=state.book.quick
  if q.job then return end
  q.notice,q.catalog,q.error=nil,nil,nil
  q.job,q.error=bridge.preferences(state.config,choice)
  q.action=choice.action
  if not q.job then q.sequence=(q.sequence or 0)+1 end
  q.saving=q.job~=nil and choice.action~="load" and choice.action~="presets"
  if q.error then state.status=q.error end
end

function M.switching(state)
  return state.book.quick and state.book.quick.saving
end

function M.update(state,bridge)
  local q=state.book.quick
  if not q then
    state.book.quick={}
    M.change(state,bridge,{action="load",startup=true})
    return
  end
  if not q.job then return end
  local result=bridge.poll(q.job)
  if not result then return end
  q.job,q.saving=nil,false
  q.sequence=(q.sequence or 0)+1
  if result.ok then
    if result.presets then
      q.presets,q.error=result.presets,nil
    elseif result.catalog then
      q.catalog,q.notice,q.error=result.catalog,"已获取模型目录，请选择要添加的模型。",nil
    elseif result.tested~=nil then
      q.notice,q.error=result.text,nil
      q.reload=result.restarted
    else
      local notice=result.imageSaved and (result.image.configured and "生图配置已保存，立即生效。" or "已清除生图配置。")
        or result.removed and "提供商已删除；请重启 Agent 后生效。"
        or result.restart and "提供商已保存；请重启 Agent 后使用。" or nil
      q.value,q.catalog,q.notice,q.error=result,nil,notice,nil
    end
  else
    q.error=result.text or "模型设置失败，请重试。"
    state.status=q.error
  end
end

return M
