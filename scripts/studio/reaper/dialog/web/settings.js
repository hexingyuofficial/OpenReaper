const $ = selector => document.querySelector(selector);
const list = value => Array.isArray(value) ? value : [];
export function levelLabel(level = 'off', language) {
  if (language === 'en') return level[0].toUpperCase()+level.slice(1);
  return {off:'关闭',minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最高'}[level] || level;
}
const messages = {
  '获取失败，请检查地址和密钥。':'Check the API URL and key.',
  '没有可用模型。':'No models available.',
  '无法读取模型目录，也可以手动添加模型。':'Could not fetch models. Enter a model ID manually.',
  '请填写生图密钥，更换地址时需要重新输入。':'Enter an image API key. A new URL requires a new key.',
  '请填写 HTTPS 或本机 API 地址和有效的生图模型 ID。':'Enter an HTTPS or local API URL and a valid image model ID.',
  '请填写有效的生图模型 ID。':'Enter a valid image model ID.',
  '请选择已有的 OpenAI 兼容提供商。':'Choose an OpenAI compatible provider.',
  '名称仅支持英文、数字、下划线和短横线。':'Use letters, digits, underscores or hyphens for the name.',
  '提供商名称已占用或配置已变化。':'Name already in use or settings changed.',
  '请填写 HTTPS 或本机 API 地址，不含查询参数。':'Enter an HTTPS or local API URL without query parameters.',
  '请先添加一个模型，再测试连接。':'Add a model before testing.',
  '请填写 API 密钥。':'Enter an API key.',
  '密钥格式无效。':'Invalid API key.',
  '请单独输入用于查询的密钥。':'Enter an API key to fetch the catalog.',
  '请填写有效且不重复的模型 ID。':'Enter valid, unique model IDs.',
  '请先切换对话模型。':'Switch the chat model first.',
  '请先更换或关闭听音模型。':'Change or disable the audio model first.',
  '请先切换对话模型，再删除当前提供商。':'Switch the chat model before removing this provider.',
  '请先关闭或切换听音模型，再删除此提供商。':'Disable or change the audio model before removing this provider.',
  '请先清除或切换生图配置。':'Clear or change the image settings first.',
  '请先完成或停止其他对话中的任务。':'Finish or stop other tasks first.',
  '模型请求已通过。':'Connection successful.',
  '已获取模型目录，请选择要添加的模型。':'Models fetched. Choose a model.',
  '提供商已保存；请重启 Agent 后使用。':'Provider saved. Restart the agent to apply.',
  '提供商已删除；请重启 Agent 后生效。':'Provider removed. Restart the agent to apply.',
  '已清除生图配置。':'Image settings cleared.',
  '生图配置已保存，立即生效。':'Image settings saved.',
  '当前使用外部或独立环境，请从原启动器重启。':'Restart this environment from its launcher.',
  '找不到对应的配置文件。':'Configuration file not found.',
  '无法打开配置文件。':'Could not open the configuration file.',
};

export function createSettings({restartWeb, sendLua, escape, levelsFor, getState, syncScroll}) {
  const menu = $('#menu'), brand = $('#brand'), note = $('#settings-note');
  const model = $('#model-choice'), slider = $('#think-choice'), audio = $('#audio-choice');
  const audioProvider = $('#audio-provider'), imageProvider = $('#image-provider');
  const language = $('#language'), size = $('#chat-font-size');
  const mode = $('#permission-choice'), busy = $('#busy-mode'), policy = $('#forge-policy');
  const archives = $('#archives'), archiveToggle = $('#archive-toggle');
  const data = () => getState()?.settingsData || {};
  const t = (zh,en) => language.value === 'en' ? en : zh;
  const translations = [...menu.querySelectorAll('[data-en],[data-label-en]')].map(el => {
    const attr = el.dataset.labelEn ? 'aria-label' : null;
    const zh = attr ? el.getAttribute(attr) : el.textContent;
    return () => attr ? el.setAttribute(attr,t(zh,el.dataset.labelEn)) : el.textContent=t(zh,el.dataset.en);
  });
  let tab, sub, levels = [], editor, catalog = [], imageCatalog = [], fromAudio = false;
  let request, notice = '', failed = false, needsRestart = false;
  let loadedPresets = false;
  const page = () => tab === 'model' ? sub : tab;
  const value = m => JSON.stringify([m.provider,m.id]);
  const modelOption = m => new Option((m.name || m.id)+' · '+m.provider,value(m));
  const selected = () => list(data().models).find(m => value(m) === model.value);
  const locked = () => !!request || !!getState().settingsBusy;
  function previewSize(px) {
    $('#chat').style.setProperty('--chat-font', (px || 14)+'px');
    requestAnimationFrame(syncScroll);
  }
  function resetGeneral() {
    const d = data();
    mode.value = d.permissionMode || 'full';
    language.value = d.language || 'zh-CN';
    busy.value = d.busyMode || 'queue';
    size.value = d.chatFontSize || 14;
  }
  function showArchives(expanded = !archives.hidden) {
    const chats = list(getState().archived);
    const count = chats.length;
    $('#archive-count').textContent = count
      ? t('已归档 '+count+' 个会话',count+' archived '+(count===1?'chat':'chats'))
      : t('暂无归档会话','No archived chats');
    archives.hidden = !expanded || !count;
    archiveToggle.disabled = !count;
    archiveToggle.setAttribute('aria-expanded',String(!archives.hidden));
    archiveToggle.textContent = archives.hidden ? t('查看归档','View archive') : t('收起列表','Hide archive');
    if (archives.hidden) return archives.replaceChildren();
    archives.innerHTML = chats.map(chat => {
      const title = escape(chat.title || t('新对话','New chat'));
      const thread = escape(chat.thread);
      return `<li class="archive">
        <span title="${title}">${title}</span>
        <button data-restore="${thread}" aria-label="${t('恢复','Restore')} ${title}">${t('恢复','Restore')}</button>
        <button data-delete-archive="${thread}" aria-label="${t('删除','Delete')} ${title}">${t('删除','Delete')}</button>
      </li>`;
    }).join('');
  }
  archiveToggle.onclick = () => {
    showArchives(archives.hidden);
    if (!archives.hidden) $('#archive-setting').scrollIntoView({block:'start'});
  };
  archives.onclick = async event => {
    const button = event.target.closest('button');
    if (!button) return;
    const {restore,deleteArchive} = button.dataset;
    const title = button.closest('li').querySelector('span').textContent;
    if (deleteArchive && !confirm(t('彻底删除会话“'+title+'”？删除后无法恢复。','Permanently delete “'+title+'”? This cannot be undone.'))) return;
    try {
      await sendLua(restore ? 'restore' : 'delete-archive',{thread:restore || deleteArchive});
      if (restore) menu.close();
    } catch {
      failed = true;
      notice = t('无法连接面板，请重试。','Connection failed. Try again.');
      footer();
    }
  };
  function generalLabels() {
    $('#permission-help').textContent = {
      ask:t('修改文件或执行命令前确认','Confirm edits and commands first'),
      workspace:t('仅限工程和工作区，禁用 Shell','Project and workspace only, no shell'),
      full:t('可执行命令并读写本机文件','Run commands and edit local files'),
    }[mode.value];
    $('#busy-help').textContent = busy.value === 'queue'
      ? t('当前回复结束后按顺序发送','Send in order after the current reply')
      : t('停止当前回复，优先发送新消息','Stop the reply and send the new message first');
    $('#forge-help').textContent = {
      ask:t('每次生成插件时选择是否保存','Choose whether to save each plugin'),
      save:t('自动保存可复用的插件资源','Save reusable plugin files automatically'),
      skip:t('仅保留在当前工程中','Keep plugins in this project only'),
    }[policy.value];
    $('#shortcut-setting').hidden = typeof getState().shortcut !== 'string';
    $('#shortcut').textContent = getState().shortcut || t('设置快捷键…','Set shortcut…');
  }
  function updateLevels(level) {
    const m = selected();
    $('#think-setting').hidden = !m?.reasoning;
    levels = levelsFor(data(),m);
    slider.max = levels.length-1;
    slider.value = Math.max(0,levels.indexOf(level));
    slider.oninput();
  }
  slider.oninput = () => {
    const level = levels[slider.value] || 'off';
    const label = levelLabel(level,language.value);
    $('#think-label').textContent = label;
    slider.setAttribute('aria-valuetext',label);
  };
  model.onchange = () => updateLevels(levels[slider.value]);
  function audioChoices(id) {
    const available = list(data().models).filter(m => m.provider === audioProvider.value && m.audioProtocol);
    audio.replaceChildren(...available.map(m => new Option(m.name || m.id,m.id)));
    if (available.some(m => m.id === id)) audio.value = id;
    $('#audio-setting').hidden = !audioProvider.value;
  }
  audioProvider.onchange = () => audioChoices();
  function refreshModels(reset = false) {
    const d = data(), models = list(d.models);
    const selectedId = reset ? '' : model.value;
    const level = reset ? d.level : levels[slider.value];
    model.replaceChildren(...(models.length ? models.map(modelOption) : [new Option(t('暂无可用模型','No models available'),'')]));
    model.disabled = !models.length;
    const target = models.find(m => value(m) === selectedId) || models.find(m => m.provider === d.provider && m.id === d.model);
    if (target) model.value = value(target);
    updateLevels(level || d.level);
    const provider = reset ? d.audio?.provider : audioProvider.value, id = reset ? d.audio?.model : audio.value;
    const ids = [...new Set(models.filter(m => m.audioProtocol).map(m => m.provider))];
    audioProvider.replaceChildren(new Option(t('未启用','Disabled'),''), ...ids.map(id => new Option(id,id)));
    if (ids.includes(provider)) audioProvider.value = provider;
    audioChoices(id);
    const img = d.image || {};
    const source = reset ? img.provider : imageProvider.value;
    const providers = list(d.providers).filter(p => p.configured && p.api !== 'google-generative-ai');
    imageProvider.replaceChildren(new Option(t('独立 API','Custom API'),''), ...providers.map(p => new Option(p.id,p.id)));
    if (providers.some(p => p.id === source)) imageProvider.value = source;
    if (reset) resetImage();
    imageSource();
  }
  function resetImage() {
    const img = data().image || {};
    imageProvider.value = img.provider || '';
    if (imageProvider.selectedIndex < 0) imageProvider.value = '';
    $('#image-url').value = (img.provider ? img.custom?.baseUrl : img.baseUrl) || 'https://api.openai.com/v1';
    $('#image-model').value = img.model || 'gpt-image-2';
    $('#image-key').value = '';
    imageCatalog = [];
  }
  function imageSource() {
    const shared = !!imageProvider.value, img = data().image;
    for (const field of ['#image-url','#image-key']) $(field).closest('label').hidden = shared;
    const summary = $('#image-provider-summary');
    const providers = list(data().providers).filter(p => p.configured && p.api !== 'google-generative-ai');
    summary.hidden = !providers.length;
    summary.innerHTML = providers.map(p => {
      const active = img?.provider === p.id;
      return `<article class="provider-card">
        <div class="provider-summary"><strong>${escape(p.id)}</strong>
          <small class="provider-state ${active?'configured':''}">${active?t('使用中','Active'):t('共用 API 密钥','Shared API key')}</small></div>
        <div class="provider-url">${escape(p.baseUrl)}</div>
        <div class="provider-card-bottom"><span>${escape(p.imageModel || t('未设置生图模型','No image model'))}</span>
          <span><button type="button" data-image-select="${escape(p.id)}">${active?t('编辑','Edit'):t('选择','Select')}</button></span></div>
        </article>`;
    }).join('');
    $('#image-key').placeholder = (img?.custom || (img?.configured && !img.provider)) ? t('留空保留现有密钥','Leave blank to keep key') : t('输入生图密钥','Enter image API key');
    $('#image-clear').hidden = !img?.configured;
    $('#image-list').closest('label').hidden = !imageCatalog.length;
    $('#image-list').replaceChildren(new Option(t('选择模型或手动输入 ID','Choose a model or type an ID'),''),
      ...imageCatalog.map(id => new Option(id,id)));
  }
  imageProvider.onchange = () => {
    const img = data().image;
    const provider = list(data().providers).find(p => p.id === imageProvider.value);
    const custom = img?.provider ? img.custom : img;
    $('#image-model').value = (provider ? provider.imageModel : custom?.model) || 'gpt-image-2';
    $('#image-key').value='';
    imageCatalog=[];
    imageSource();
  };
  $('#image-provider-summary').onclick = e => {
    const button = e.target.closest('[data-image-select]');
    if (!button) return;
    imageProvider.value = button.dataset.imageSelect;
    imageProvider.onchange();
    $('#image-model').focus();
  };
  $('#image-url').oninput = $('#image-key').oninput = () => { imageCatalog=[]; imageSource(); };
  $('#image-list').onchange = e => { if (e.target.value) $('#image-model').value = e.target.value; };

  function showProviders() {
    $('#provider-editor').hidden = !editor;
    $('#provider-list').hidden = $('#provider-add').hidden = !!editor;
    if (editor) {
      $('#provider-editor-title').textContent = editor.create ? t('添加 API 提供商','Add API provider') : t('编辑 ','Edit ')+editor.id;
      $('#provider-key').placeholder = editor.create ? t('输入 API 密钥','Enter API key') : t('留空保留现有密钥','Leave blank to keep key');
      return;
    }
    const providers = list(data().providers);
    $('#provider-list').innerHTML = providers.map(p => {
      const count = list(p.models).length;
      const api = {'openai-completions':'Chat Completions','openai-responses':'Responses','google-generative-ai':'Gemini'}[p.api] || p.api;
      return `<article class="provider-card">
        <div class="provider-summary"><strong>${escape(p.id)}</strong>
          <small class="provider-state ${p.configured?'configured':''}">${p.configured?t('已配置','Configured'):t('密钥缺失','Missing key')}</small>
        </div>
        <div class="provider-url">${escape(p.baseUrl)}</div>
        <div class="provider-card-bottom">
          <span>${escape(api)} · ${count}${t(' 个模型',count===1?' model':' models')}</span>
          <span><button data-provider-edit="${escape(p.id)}">${t('编辑','Edit')}</button>
          <button class="provider-delete" data-provider-delete="${escape(p.id)}">${t('删除','Delete')}</button></span>
        </div></article>`;
    }).join('') || '<p class="provider-empty">'+t('还没有 API 提供商','No API providers yet')+'</p>';
  }
  const dialog = $('#provider-catalog-dialog');
  const search = $('#provider-catalog-search');
  const options = $('#provider-catalog-options');
  const selectAll = $('#provider-catalog-all');
  const addSelected = $('#provider-catalog-add');
  function visibleChoices() {
    return [...options.querySelectorAll('label:not([hidden]) input:enabled')];
  }
  function updateCatalogButtons() {
    const visible = visibleChoices();
    const count = options.querySelectorAll('input:enabled:checked').length;
    selectAll.disabled = !visible.length;
    selectAll.textContent = visible.length && visible.every(el => el.checked) ? t('取消全选','Deselect all') : t('全选','Select all');
    addSelected.disabled = !count;
    addSelected.textContent = t('添加所选','Add selected') + (count ? ' ('+count+')' : '');
  }
  function openCatalogDialog() {
    const existing = new Set(readModels().map(m => m.id));
    search.value = '';
    search.placeholder = t('搜索模型','Search models');
    search.setAttribute('aria-label',search.placeholder);
    $('#provider-catalog-title').textContent = t('选择要添加的模型','Choose models to add');
    dialog.querySelector('p').textContent = t('勾选要添加的模型。已添加的模型会保留。','Select models to add. Existing models will be kept.');
    $('#provider-catalog-cancel').textContent = t('取消','Cancel');
    $('#provider-catalog-close').setAttribute('aria-label',t('关闭','Close'));
    options.replaceChildren(...[...new Set(catalog)].map(id => {
      const label = document.createElement('label');
      label.className = 'catalog-option';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = id;
      input.disabled = input.checked = existing.has(id);
      label.append(input, document.createTextNode(id + (input.disabled ? t(' · 已添加',' · Added') : '')));
      return label;
    }));
    const empty = document.createElement('small');
    empty.textContent = t('没有匹配的模型','No matching models');
    options.append(empty);
    search.oninput = () => {
      const query = search.value.trim().toLowerCase();
      for (const input of options.querySelectorAll('input')) {
        input.parentElement.hidden = !input.value.toLowerCase().includes(query);
      }
      empty.hidden = !!options.querySelector('label:not([hidden])');
      updateCatalogButtons();
    };
    search.oninput();
    if (!dialog.open) dialog.showModal();
    options.scrollTop = 0;
    search.focus();
  }
  $('#provider-catalog-close').onclick = $('#provider-catalog-cancel').onclick = () => dialog.close();
  options.onchange = updateCatalogButtons;
  selectAll.onclick = () => {
    const visible = visibleChoices();
    const checked = !visible.every(el => el.checked);
    for (const input of visible) input.checked = checked;
    updateCatalogButtons();
  };
  addSelected.onclick = () => {
    for (const {value:id} of options.querySelectorAll('input:enabled:checked')) {
      addRow({id,name:id,reasoning:/gpt-[456]|astra/i.test(id),vision:/gpt-[456]|astra|gemini/i.test(id)});
    }
    dialog.close();
    notice = t('已添加到清单，请保存提供商。','Models added. Save the provider to apply.');
    footer();
  };
  function addRow(m={}) {
    const row = document.createElement('div');
    row.className='provider-model';
    row.innerHTML = `<label>${t('模型 ID','Model ID')}<input data-field="id" placeholder="model-id"></label>
      <label>${t('显示名称','Display name')}<input data-field="name" placeholder="${t('选填','Optional')}"></label>
      <label class="check"><input data-field="reasoning" type="checkbox">${t('思考','Reasoning')}</label>
      <label class="check"><input data-field="vision" type="checkbox">${t('视觉','Vision')}</label>
      <button aria-label="${t('移除模型','Remove model')}">×</button>`;
    for (const field of row.querySelectorAll('input')) {
      const fieldValue = m[field.dataset.field];
      if (field.type === 'checkbox') field.checked = !!fieldValue;
      else field.value = fieldValue || '';
    }
    row.querySelector('button').onclick = () => row.remove();
    $('#provider-models').append(row);
    return row;
  }
  function readModels() {
    return [...menu.querySelectorAll('.provider-model')].map(row => Object.fromEntries(
      [...row.querySelectorAll('input')].map(el => [el.dataset.field, el.type === 'checkbox' ? el.checked : el.value.trim()])));
  }

  function clearEditor() {
    editor = null;
    catalog = [];
    $('#provider-key').value = '';
    $('#provider-models').replaceChildren();
  }
  function openEditor(p, forAudio = false) {
    clearEditor();
    fromAudio = forAudio;
    editor = {create:!p,id:p?.id};
    $('#provider-id').value = p?.id || '';
    $('#provider-url').value = p?.baseUrl || '';
    $('#provider-id').disabled = $('#provider-url').disabled = !!p;
    $('#provider-api').value = p?.api || 'openai-completions';
    for (const m of list(p?.models)) addRow(m);
    navigate('model','providers');
    $('#provider-editor input:not(:disabled)').focus();
  }
  $('#provider-model-add').onclick = () => addRow().querySelector('input').focus();
  $('#provider-cancel').onclick = () => {
    clearEditor();
    navigate('model',fromAudio?'audio':'providers');
  };
  $('#provider-add').onclick = () => openEditor();
  $('#audio-add').onclick = () => {
    if (editor) navigate('model','providers');
    else openEditor(null,true);
  };
  $('#provider-list').onclick = e => {
    const button = e.target.closest('button');
    if (!button || locked()) return;
    const {providerEdit,providerDelete} = button.dataset;
    if (providerEdit) openEditor(list(data().providers).find(p => p.id === providerEdit));
    else if (providerDelete && confirm(t('删除提供商“'+providerDelete+'”和本机密钥及模型清单？','Delete '+providerDelete+' and its local key and models?')))
      send('provider-remove',{provider:providerDelete});
  };
  for (const [button,action] of [['fetch','catalog'],['test','test'],['save','save']]) {
    $('#provider-'+button).onclick = () => send('provider-'+action,{
      create:editor.create, provider:$('#provider-id').value.trim(), baseUrl:$('#provider-url').value.trim(),
      api:$('#provider-api').value, apiKey:$('#provider-key').value.trim(), models:readModels(),
    });
  }
  function showPresets() {
    const p = getState().presets;
    $('[data-preset="agents"]').disabled = locked() || !p?.hasAgents;
    $('[data-preset="skills"]').disabled = locked() || !p?.hasSkills;
    $('#skill-list').innerHTML = list(p?.names).map(name =>
      '<button data-preset="skill:'+escape(name)+'" '+(locked()?'disabled':'')+'><span>'+escape(name)+'</span><span aria-hidden="true">↗</span></button>'
    ).join('');
    if (loadedPresets && !p?.hasAgents && !p?.hasSkills) $('#skill-list').textContent = t('当前工作区没有配置文件。','No presets in this workspace.');
  }
  $('#agent-settings').onclick = e => {
    const target = e.target.closest('[data-preset]')?.dataset.preset;
    if (target) send('presets',{target});
  };
  function imageCredentials() {
    return {baseUrl:$('#image-url').value.trim(),apiKey:$('#image-key').value.trim()};
  }
  $('#image-fetch').onclick = () => {
    const p = list(data().providers).find(p => p.id === imageProvider.value);
    if (p) send('provider-catalog',{provider:p.id,api:p.api,baseUrl:p.baseUrl,create:false});
    else send('image-catalog',imageCredentials());
  };
  $('#image-clear').onclick = () => {
    if (confirm(t('清除所有提供商的生图设置和独立生图密钥？已生成的图片将保留。','Clear all image settings and the custom image key? Existing images will be kept.')))
      send('image-save',{clear:true});
  };
  $('#settings-save').onclick = () => {
    switch (page()) {
      case 'general': return send('general-save',{permissionMode:mode.value,language:language.value,chatFontSize:Number(size.value),busyMode:busy.value});
      case 'forge': return send('forge-save',{policy:policy.value});
      case 'chat': {
        const m = selected();
        if (m) send('settings-save',{provider:m.provider,model:m.id,level:levels[slider.value]});
        break;
      }
      case 'audio': return send('audio-save',{audio:audioProvider.value ? {provider:audioProvider.value,model:audio.value} : false});
      case 'image': return send('image-save',{model:$('#image-model').value.trim(),
        ...(imageProvider.value ? {provider:imageProvider.value} : imageCredentials())});
    }
  };
  $('#restart').onclick = () => send('restart');
  $('#restart-web').onclick = () => restartWeb();
  $('#shortcut').onclick = () => sendLua('shortcut');
  $('#forge').onclick = () => { sendLua('forge');menu.close(); };
  function footer() {
    const pending = locked();
    menu.setAttribute('aria-busy',String(pending));
    $('.settings-body').inert = pending && (request?.action === 'settings-open' || getState().settingsAction === 'load');
    const providerPage = page()==='providers';
    $('#settings-save').hidden = providerPage || tab==='agent';
    $('#settings-save').disabled = pending || !getState().settingsData || (page()==='chat' && !selected());
    $('#restart').hidden = tab!=='agent' && !(providerPage && needsRestart && !editor);
    $('#restart').disabled = pending;
    $('#restart-web').hidden = tab!=='agent';
    $('#restart-web').disabled = pending;
    for (const el of menu.querySelectorAll('#provider-editor, #image-model-settings')) el.inert = pending;
    for (const el of menu.querySelectorAll('#provider-add, #audio-add, [data-provider-edit], [data-provider-delete]')) el.disabled = pending;
    note.textContent = pending ? t('正在同步…','Syncing…') : t(notice,messages[notice] || notice);
    note.classList.toggle('error',failed);
    $('.setting-actions').hidden = $('#settings-save').hidden && $('#restart').hidden && $('#restart-web').hidden && !note.textContent;
  }
  async function send(action,payload={}) {
    if (locked()) return;
    request = {action,page:page(),provider:payload.provider};
    notice = ''; failed = false;
    footer();
    try { await sendLua(action,payload); }
    catch {
      request = null;
      failed = true;
      notice = t('无法连接面板，请重试。','Connection failed. Try again.');
      footer();
    }
  }

  function localize() {
    menu.lang = language.value;
    menu.setAttribute('aria-label',t('OpenReaper 设置','OpenReaper settings'));
    translations.forEach(fn => fn());
    const px = size.value || 14;
    size.replaceChildren(...Array.from({length:11},(_,i) => new Option((12+i)+' px'+(i===2?t('（默认）',' (default)'):''),12+i)));
    size.value = px;
    generalLabels();
    showArchives();
    refreshModels();
    if (editor) {
      const rows = readModels();
      $('#provider-models').replaceChildren();
      rows.forEach(addRow);
      }
    showProviders();
    showPresets();
    footer();
  }
  mode.onchange = busy.onchange = policy.onchange = generalLabels;
  size.onchange = () => previewSize(size.value);
  language.onchange = localize;
  menu.oninput = () => { notice=''; failed=false; footer(); };
  function navigate(next,section='providers') {
    tab=next; sub=section;
    notice=''; failed=false;
    for (const button of menu.querySelectorAll('[role="tab"]')) {
      const {settingsTab,modelTab} = button.dataset;
      const key = settingsTab || modelTab;
      const active = settingsTab ? key===tab : key===sub;
      const panel = key==='providers' ? $('#provider-settings') : $('#'+key+(modelTab ? '-model' : '')+'-settings');
      button.id = 'tab-'+key;
      button.setAttribute('aria-selected',String(active));
      button.tabIndex = active ? 0 : -1;
      button.setAttribute('aria-controls',panel.id);
      panel.setAttribute('aria-labelledby',button.id);
      panel.hidden=!active;
    }
    $('.settings-body').scrollTop=0;
    showProviders();
    showPresets();
    footer();
    if (tab==='agent' && !loadedPresets && !locked()) send('presets');
  }
  for (const button of menu.querySelectorAll('[role="tab"]')) {
    button.onclick = () => navigate(button.dataset.settingsTab || 'model',button.dataset.modelTab);
    button.onkeydown = e => {
      if (!['ArrowRight','ArrowLeft','Home','End'].includes(e.key)) return;
      e.preventDefault();
      const tabs=[...button.parentElement.children];
      const i = tabs.indexOf(button)+(e.key==='ArrowRight'?1:-1);
      const target=tabs[e.key==='Home'?0:e.key==='End'?tabs.length-1:(i+tabs.length)%tabs.length];
      target.focus(); target.click();
    };
  }

  function reset() {
    resetGeneral();
    policy.value = data().forgeSavePolicy || 'ask';
    localize();
    size.value = data().chatFontSize || 14;
    refreshModels(true);
  }
  brand.onclick = () => {
    if (!getState()) return;
    loadedPresets=false;
    archives.hidden=true;
    navigate('general');
    reset();
    brand.setAttribute('aria-expanded','true');
    menu.showModal();
    if (!locked()) send('settings-open');
  };
  $('#menu-close').onclick = () => menu.close();
  menu.onclose = () => {
    brand.setAttribute('aria-expanded','false');
    clearEditor();
    $('#image-key').value='';
    previewSize(data().chatFontSize);
    $('#input').focus();
  };

  function update(prev,next,changed) {
    if (menu.open && changed('archived')) showArchives();
    if (changed('settingsData') && (!menu.open || prev?.settingsData?.chatFontSize!==data().chatFontSize))
      previewSize(data().chatFontSize);
    const done = !next.settingsBusy && (changed('settingsSequence') || prev?.settingsBusy);
    const action = next.settingsAction;
    const sent = request;
    if (done) {
      request = null;
      if (!next.settingsError && ['provider','remove_provider'].includes(action)) needsRestart = true;
    }
    if (!menu.open || !['settingsBusy','settingsData','settingsError','settingsSequence','shortcut','presets'].some(changed)) return;
    if (done) {
      failed = !!next.settingsError;
      notice = next.settingsError || next.settingsNotice || '';
      if (!failed) {
        if (action === 'load') reset();
        if (action === 'presets') loadedPresets = true;
        if (action === 'image') { resetImage(); imageSource(); }
        if (action === 'catalog' || action === 'image_catalog') {
          if (sent?.page === 'image') { imageCatalog=list(next.settingsCatalog); imageSource(); }
          else if (sent?.page === "providers" && editor) { catalog=list(next.settingsCatalog); footer(); openCatalogDialog(); }
        }
        if (action === 'provider' || action === 'remove_provider') {
          clearEditor();
          refreshModels();
          if (action==='provider' && fromAudio && sent?.provider) {
            audioProvider.value=sent.provider;
            audioChoices();
            navigate('model','audio');
            notice=t('请选择听音模型并保存。','Choose an audio model and save.');
          }
          fromAudio=false;
        }
        if (!notice && ['general','save','audio','forge'].includes(action)) notice=t('已保存','Saved');
      }
    }
    generalLabels();
    showProviders();
    showPresets();
    footer();
    if (tab==='agent' && !loadedPresets && !locked() && action!=='presets') send('presets');
  }
  return {update};
}
