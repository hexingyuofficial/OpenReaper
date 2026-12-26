local M = {}

local function change(state,bridge,choice)
  local q=state.book.quick
  q.job,q.error=bridge.preferences(state.config,choice)
  q.saving=choice.action=="save" and q.job~=nil
  if q.error then state.status=q.error end
end

function M.switching(state)
  return state.book.quick and state.book.quick.saving
end

function M.update(state,bridge)
  local q=state.book.quick
  if not q then
    state.book.quick={}
    change(state,bridge,{action="load",startup=true})
    return
  end
  if not q.job then return end
  local result=bridge.poll(q.job)
  if not result then return end
  q.job,q.saving=nil,false
  if result.ok then
    if result.catalog then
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
