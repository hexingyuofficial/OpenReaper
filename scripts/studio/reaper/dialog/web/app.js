const $ = selector => document.querySelector(selector);
const chat = $('#chat'), input = $('#input'), go = $('#send'), menu = $('#menu');
const brand = $('#brand'), preview = $('#preview'), chips = $('#chips');
const editMenu = document.createElement('div');
editMenu.className = 'edit-menu';
editMenu.hidden = true;
editMenu.setAttribute('role','menu');
editMenu.innerHTML = '<button type="button" role="menuitem" data-edit="cut">剪切 <kbd>⌘X</kbd></button>'+
  '<button type="button" role="menuitem" data-edit="copy">复制 <kbd>⌘C</kbd></button>'+
  '<button type="button" role="menuitem" data-edit="paste">粘贴 <kbd>⌘V</kbd></button>'+
  '<button type="button" role="menuitem" data-edit="select-all">全选 <kbd>⌘A</kbd></button>';
document.body.append(editMenu);
function setKeyboardCapture(enabled) {
  try {
    // Keyboard capture belongs to ReaWebAPI's window namespace. `reaper.host`
    // only exposes the Lua message bridge, so calling it here silently left
    // REAPER free to consume the focused field's keystrokes.
    const result = reaper.window.setKeyboardCapture(enabled);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch { /* ReaWebAPI may not be ready during the first focus event. */ }
}
window.addEventListener('focus', () => setKeyboardCapture(true));
window.addEventListener('blur', () => setKeyboardCapture(false));
document.addEventListener('focusin', event => {
  if (event.target instanceof Element && event.target.closest('input,textarea,[contenteditable="true"]')) {
    setKeyboardCapture(true);
  }
}, true);
// A WebView can regain native focus while its textarea remains `activeElement`;
// in that case WebKit does not emit another focusin. Arm capture on pointerdown
// too, before the user types, so REAPER shortcuts cannot consume the next key.
document.addEventListener('pointerdown', event => {
  if (event.target instanceof Element && event.target.closest('input,textarea,[contenteditable="true"]')) {
    setKeyboardCapture(true);
  }
}, true);
let state, composing = false, composedAt = -Infinity, following = true;
const drafts = new Map();
const restartKey = 'studio-restart-drafts';
let restarted = false;
try {
  const saved = sessionStorage.getItem(restartKey);
  if (saved) {
    for (const [thread, text] of JSON.parse(saved)) drafts.set(thread, text);
    sessionStorage.removeItem(restartKey);
    restarted = true;
  }
} catch { /* Storage may be unavailable in embedded browsers. */ }
const list = value => Array.isArray(value) ? value : [];
const sendLua = (action, payload = {}) => reaper.host.send(JSON.stringify({action, ...payload}));

function applyTheme(colors) {
  if (!colors) return;
  const style = document.documentElement.style;
  for (const [key, value] of Object.entries(colors)) {
    style.setProperty('--' + key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()), value);
  }
  const n = parseInt(colors.bg.slice(1), 16);
  const light = (.2126 * (n >> 16) + .7152 * ((n >> 8) & 255) + .0722 * (n & 255)) > 128;
  style.colorScheme = light ? 'light' : 'dark';
}

function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[c]);
}

function emphasis(value) {
  return escape(value).replace(/\*\*([^*]+)\*\*|\*([^*]+)\*/g, (_, bold, em) =>
    bold ? `<strong>${bold}</strong>` : `<em>${em}</em>`);
}

function mediaKind(path) {
  const ext = path.split('.').pop().toLowerCase();
  if (/^(png|jpe?g|gif|webp|bmp|avif|heic)$/.test(ext)) return 'image';
  if (/^(mp4|mov|webm|m4v|avi|mkv)$/.test(ext)) return 'video';
  if (/^(wave?|mp3|m4a|aac|flac|ogg|oga|opus|aiff?)$/.test(ext)) return 'audio';
  if (/^(txt|md|json|csv|srt|vtt|rpp|log|lua|xml|yaml|yml|js|py|ini)$/.test(ext)) return 'text';
  if (ext === 'pdf') return 'pdf';
  return 'file';
}

// Parse only attachment links. Never treat arbitrary reply HTML as a document.
function inline(value) {
  const links = /`([^`]+)`|!?\[([^\]]*)\]\((?:<([^>]+)>|((?:[^()]|\([^()]*\))+))\)/g;
  const protectedHtml = [];
  let source = '', at = 0;
  const protect = html => {
    const index = protectedHtml.push(html) - 1;
    return `\u0001${index}\u0002`;
  };
  for (const match of value.matchAll(links)) {
    source += value.slice(at, match.index);
    at = match.index + match[0].length;
    const [,code,label,angle,target] = match;
    let path = (code || angle || target).trim();
    if (path.startsWith('file:///')) path = path.slice(7);
    if (!code && path.startsWith('/')) {
      try { path = decodeURIComponent(path); } catch { /* Literal % in a filename */ }
    }
    const remote = /^https:\/\//i.test(path);
    const kind = mediaKind(remote ? path.split(/[?#]/)[0] : path);
    if ((/^\/[^/]/.test(path) || remote) && kind !== 'file' && !(remote && ['text','pdf'].includes(kind))) {
      source += protect(renderMedia({label:label || path.split('/').pop(),path},false,remote));
    } else {
      source += code ? protect('<code>'+escape(code)+'</code>') : match[0];
    }
  }
  return emphasis(source + value.slice(at)).replace(/\u0001(\d+)\u0002/g, (_, index) => protectedHtml[Number(index)] ?? '');
}

const icons = Object.freeze({
  create: '<svg viewBox="0 0 24 24"><path d="M5 3h9l5 5v13H5zM14 3v6h5M9 15h6m-3-3v6"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2zM2 10h20"/></svg>',
  wave: '<svg viewBox="0 0 24 24"><path d="M2 10v4m4-8v12m4-15v18m4-13v8m4-11v14m4-9v4"/></svg>',
  screen: '<svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4m-5 0h10"/></svg>',
  undo: '<svg viewBox="0 0 24 24"><path d="M8 4 3 9l5 5M4 9h11a5 5 0 0 1 0 10H9"/></svg>',
  pulse: '<svg viewBox="0 0 24 24"><path d="M2 12h5l3-9 4 18 3-9h5"/></svg>',
  layers: '<svg viewBox="0 0 24 24"><path d="m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5"/></svg>',
  book: '<svg viewBox="0 0 24 24"><path d="M12 6Q8 3 2 4v15q6-1 10 2 4-3 10-2V4Q16 3 12 6v15"/></svg>',
  pencil: '<svg viewBox="0 0 24 24"><path d="m4 15 12-12 5 5L9 20l-6 1zM14 5l5 5"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>',
  terminal: '<svg viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/></svg>',
  track: '<svg viewBox="0 0 24 24"><path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/></svg>',
  item: '<svg viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="16" rx="3"/><path d="M6 11v2m4-5v8m4-6v4m4-3v2"/></svg>',
  midi_notes: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 4v16m8-16v16m-4-16v9"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="m6 6 12 12M6 18 18 6"/></svg>',
  shield: '<svg viewBox="0 0 24 24"><path d="m12 2 8 3v6q0 7-8 11-8-4-8-11V5zM8 12l3 3 5-6"/></svg>',
  new: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  archive: '<svg viewBox="0 0 24 24"><path d="M4 9v11h16V9M3 4h18v5H3zM10 13h4"/></svg>',
  export: '<svg viewBox="0 0 24 24"><path d="M4 14v6h16v-6M12 15V3m-5 5 5-5 5 5"/></svg>',
  file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5M9 13h6M9 17h6"/></svg>',
  image: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m4 17 5-5 4 4 2-2 5 5"/></svg>',
  video: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="13" height="14" rx="2"/><path d="m16 10 5-3v10l-5-3z"/></svg>',
  audio: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V6l10-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/></svg>',
  chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
  time: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 8v5l3 2"/></svg>',
  region: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14v14H5z"/><path d="M8 9h8M8 13h5"/></svg>',
  marker: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12l-2 7 2 7H6l2-7z"/></svg>',
});

function icon(kind) {
  return Object.hasOwn(icons,kind) ? icons[kind] : icons.file;
}

function markdown(value) {
  const out = [];
  let code = null;
  const lines = String(value || '').split(/\r?\n/);
  const cells = line => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'));
  const isRule = line => {
    const columns = cells(line);
    return columns.length > 1 && columns.every(cell => /^:?-{3,}:?$/.test(cell));
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('```')) {
      if (code) out.push(`<pre>${escape(code.join('\n'))}</pre>`);
      code = code ? null : [];
    } else if (code) code.push(line);
    else {
      let rule = i + 1;
      while (rule < lines.length && !lines[rule].trim()) rule++;
      if (line.includes('|') && rule < lines.length && isRule(lines[rule])) {
      const headers = cells(line);
      const rows = [];
      i = rule;
      while (i + 1 < lines.length) {
        let next = i + 1;
        while (next < lines.length && !lines[next].trim()) next++;
        if (next >= lines.length || !lines[next].includes('|')) break;
        i = next;
        const row = cells(lines[i]);
        rows.push('<tr>' + headers.map((_, col) => '<td>' + inline(row[col] ?? '') + '</td>').join('') + '</tr>');
      }
      out.push('<div class="table-wrap"><table><thead><tr>' + headers.map(cell => '<th>' + inline(cell) + '</th>').join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>');
      } else if (line.trim()) {
      const heading = line.match(/^(#{1,3})\s+(.*)$/);
      const tag = heading ? `h${heading[1].length}` : line.startsWith('>') ? 'blockquote' : 'p';
      const body = heading ? heading[2] : line.replace(/^>\s?/, '').replace(/^[-*]\s+/, '• ');
      out.push(`<${tag}>${inline(body)}</${tag}>`);
      }
    }
  }
  if (code) out.push(`<pre>${escape(code.join('\n'))}</pre>`);
  return out.join('');
}

const actions = {
  read: ['book','读取文件'], edit: ['pencil','编辑文件'], write: ['create','写入文件'],
  bash: ['terminal','运行命令'], grep: ['search','搜索内容'], find: ['search','查找文件'],
  ls: ['folder','查看目录'], openreaper_list_templates: ['search','查找 REAPER 操作'],
  openreaper_get_state: ['screen','读取工程状态'], openreaper_capture_video_frames: ['video','提取视频帧'],
  openreaper_undo: ['undo','撤销操作'], openreaper_analyze_dsp: ['wave','分析音频'],
  openreaper_ping: ['pulse','检查 REAPER 连接'], openreaper_list_recipes: ['layers','查找操作流程'],
  openreaper_search_actions: ['book','查找 REAPER 动作'],
  openreaper_image: ['image','生成与处理图片'],
  openreaper_forge: ['wave','Forge 插件'],
  openreaper_theme: ['screen','REAPER 主题'],
  openreaper_run_action: ['layers','执行 REAPER 动作'],
  openreaper_computer_desktop_screenshot: ['screen','截取窗口画面'],
  restart_bridge: ['pulse','恢复 REAPER 连接'],
  openreaper_propose_edit: ['pencil','准备编辑方案'], 'macro.project.file': ['folder','查看工程文件'],
  'macro.project.query': ['screen','查询工程'], 'template.tracks.list_tracks': ['track','查看轨道'],
};
function actionInfo(step, live) {
  const name = step.name || '工具调用';
  if (step.kind === 'compaction') return ['archive',step.failed ? '上下文压缩未完成' :
    step.complete ? '已压缩上下文' : live ? '正在压缩上下文' : '上下文压缩中断'];
  if (step.kind === 'thinking') return ['chat',live && !step.complete ? 'Cooking' : '模型响应'];
  const [symbol, label] = Object.hasOwn(actions, name) ? actions[name] :
    [/computer|project/.test(name) ? 'screen' : /audio|listen/.test(name) ? 'audio' :
     /video/.test(name) ? 'video' : /midi/.test(name) ? 'midi_notes' : /item/.test(name) ? 'item' :
     /marker/.test(name) ? 'marker' : /region/.test(name) ? 'region' : /track/.test(name) ? 'track' : 'layers', name];
  return [symbol, label + (step.target ? ' · ' + step.target : '')];
}

function timeline(steps, live, expanded) {
  let html = '', group = [];
  function flush() {
    if (!group.length) return;
    const counts = new Map();
    const rows = group.map(step => {
      const [symbol, label] = actionInfo(step, live);
      const countLabel = step.kind === 'tool' ? (Object.hasOwn(actions, step.name) ? actions[step.name][1] : 'REAPER 操作') : label;
      const item = counts.get(countLabel) || {symbol, count:0};
      item.count++;
      counts.set(countLabel, item);
      const status = step.failed ? '失败' : step.complete ? '' : live ? '进行中' : '未完成';
      const time = step.duration_ms == null ? '' : step.duration_ms < 100 ? '<0.1 秒' : (step.duration_ms/1000).toFixed(1)+' 秒';
      const cooking = step.kind === 'thinking' && live && !step.complete;
      return '<div class="run-row'+(step.failed ? ' failed' : '')+(cooking ? ' is-cooking' : '')+'">'+icon(symbol)+'<span>'+escape(label)+(cooking ? '<i class="cook-dots" aria-label="正在生成"><i></i><i></i><i></i></i>' : '')+'</span><small>'+
        escape([status,time].filter(Boolean).join(' · '))+'</small></div>';
    }).join('');
    if (group.length === 1) html += rows;
    else {
      const key = 'group-' + group[0].id;
      const failed = group.filter(s => s.failed).length;
      const running = live && group.find(s => !s.complete);
      const title = running ? icon(actionInfo(running,live)[0])+'<span>'+escape('正在'+actionInfo(running,live)[1]+' · 共 '+group.length+' 步')+'</span>' :
        [...counts].map(([label,{symbol,count}]) => '<span class="run-count">'+icon(symbol)+escape(label)+' '+count+' 次</span>').join('');
      html += '<details data-step="'+escape(key)+'" '+(expanded.has(key) ? 'open' : '')+'><summary>'+
        '<span class="run-counts">'+title+'</span>'+(failed ? '<small>失败 '+failed+'</small>' : '')+'</summary><div>'+rows+'</div></details>';
    }
    group = [];
  }
  for (const step of steps) {
    if (step.kind === 'thinking' && step.complete && (group.length || !(step.duration_ms >= 1000))) continue;
    if (step.kind === 'tool') { group.push(step); continue; }
    flush();
    if (step.kind === 'text') {
      if (step.text) html += '<div class="progress-note">'+markdown(step.text)+'</div>';
    } else { group.push(step); flush(); }
  }
  flush();
  return html;
}

function renderTurn(el, message, live) {
  const expanded = new Set([...el.querySelectorAll('details[open]')].map(detail => detail.dataset.step));
  const steps = [...list(message.steps)];
  const files = list(message.attachments);
  let html = files.length ? '<div class="media-list">'+files.map(file => renderMedia(file)).join('')+'</div>' : '';
  if (message.question) html += '<div class="question">'+escape(message.question)+'</div>';
  const seconds = Math.max(0, Math.round(Number(message.elapsed) || 0));
  const duration = '用时 '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  let answer = message.text || '';
  if (!live && !message.failure && steps.at(-1)?.kind === 'text') {
    const last = steps.pop().text;
    if (last && answer.endsWith(last)) answer = last;
  } else if (steps.some(s => s.kind === 'text' && s.text)) {
    if (live || answer === steps.filter(s => s.kind === 'text').map(s => s.text || '').join('')) answer = '';
  }
  const history = timeline(steps, live, expanded);
  const active = steps.at(-1);
  if (live) {
    html += '<div class="steps">'+history+'</div>';
  } else if (history) {
    html += '<details class="steps" data-step="run" '+(expanded.has('run') ? 'open' : '')+'><summary>'+icon('time')+
      duration+'</summary><div>'+history+'</div></details>';
  }
  if (answer) html += '<div class="reply">'+markdown(answer)+'</div>';
  if (message.failure) html += '<div class="reply failure" role="alert">'+escape(message.failure)+'</div>';
  if (!live && (answer || message.failure)) {
    html += `<div class="meta"><button aria-label="复制回答" title="复制回答"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="12" rx="2"/><path d="M6 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1"/></svg></button>${!history && seconds ? duration : ''}</div>`;
  }
  // Keep the user's player alive while Pi streams new steps.
  const previous = el.querySelector('.media-list');
  if (previous && el.fileKey === JSON.stringify(files)) {
    const content = document.createElement('template');
    content.innerHTML = html;
    content.content.querySelector('.media-list')?.remove();
    while (previous.nextSibling) previous.nextSibling.remove();
    el.append(content.content);
  } else el.innerHTML = html;
  el.fileKey = JSON.stringify(files);
  observeMedia(el);
}

function renderMedia(file, compact = false, remote = false) {
  const path = file.path || '';
  const kind = mediaKind(remote ? path.split(/[?#]/)[0] : path);
  const label = escape(typeof file === 'string' ? file : file.label || path.split('/').pop() || '附件');
  const inlinePlayer = !compact && !remote && (kind === 'video' || kind === 'audio');
  const visual = !remote && (kind === 'image' || kind === 'video');
  const tag = inlinePlayer ? 'span' : 'button';
  const data = path ? 'data-path="'+escape(path)+'" data-kind="'+kind+'"' : 'disabled';
  const thumb = visual || inlinePlayer ? '<span class="thumbnail">'+icon(kind)+'</span>' : icon(kind);
  return '<'+tag+' class="media '+kind+(compact ? ' compact' : '')+'" '+data+' title="'+label+'">'+
    thumb+'<span class="filename">'+label+'</span></'+tag+'>';
}

const resources = new Map();
async function openResource(path, kind) {
  if (/^https:\/\//i.test(path)) return {url:path, close(){}};
  if (kind === 'video' || kind === 'audio') {
    try { return await reaper.fs.openMedia(path); }
    catch { /* Small files with extensions such as MOV can use a Blob. */ }
  }
  const bytes = await reaper.fs.readFile(path,{encoding:'binary'});
  const type = kind === 'pdf' ? 'application/pdf' : kind === 'image' ? 'image/'+path.split('.').pop().toLowerCase().replace(/^jpg$/, 'jpeg') :
    kind === 'video' ? 'video/mp4' : 'audio/wav';
  const url = URL.createObjectURL(new Blob([bytes],{type}));
  return {url, close:() => URL.revokeObjectURL(url)};
}

function release(slot) {
  const entry = resources.get(slot);
  if (!entry) return;
  resources.delete(slot);
  const player = slot.querySelector('audio,video');
  if (player) {
    player.onerror = null;
    player.pause();
    player.removeAttribute('src');
    player.load();
  }
  slot.replaceChildren();
  entry.then(resource => resource.close()).catch(() => {});
}

function failure(slot, message) {
  release(slot);
  slot.textContent = message;
  slot.classList.add('unavailable');
}

async function mount(slot, path, kind, compact = false) {
  if (resources.has(slot)) return;
  slot.classList.remove('unavailable');
  const entry = openResource(path,kind);
  resources.set(slot,entry);
  try {
    const resource = await entry;
    if (resources.get(slot) !== entry) return;
    const node = document.createElement(({image:'img',pdf:'iframe'})[kind] || kind);
    node.onerror = () => failure(slot, compact ? '不可用' : '文件不存在或格式不支持');
    if (kind === 'video' || kind === 'audio') {
      node.controls = !compact;
      node.preload = 'metadata';
      node.playsInline = true;
      node.muted = compact;
      if (!path.startsWith('https://')) node.crossOrigin = 'anonymous';
      // Seek a fraction into the clip so WebKit paints a frame before playback.
      if (kind === 'video') node.addEventListener('loadedmetadata', () => {
        if (node.paused && node.duration > 0) node.currentTime = Math.min(.1,node.duration / 2);
      }, {once:true});
    }
    if (kind === 'pdf') node.setAttribute('sandbox','');
    if (kind === 'image') node.alt = '';
    node.src = resource.url;
    slot.replaceChildren(node);
  } catch {
    if (resources.get(slot) === entry) failure(slot, compact ? '不可用' : '文件已失效、过大或无法读取');
  }
}

// The host limits simultaneous media handles. Only acquire visible previews.
const visible = new IntersectionObserver(entries => {
  for (const {target:slot,isIntersecting} of entries) {
    if (!slot.isConnected) { visible.unobserve(slot); release(slot); continue; }
    const card = slot.closest('.media');
    const {path,kind} = card.dataset;
    if (isIntersecting) mount(slot,path,kind,card.classList.contains('compact'));
    else if (slot.querySelector('audio,video')?.paused !== false) release(slot);
  }
}, {rootMargin:'150px'});
function observeMedia(root) {
  for (const slot of root.querySelectorAll('.thumbnail')) visible.observe(slot);
}
function releaseDetached() {
  for (const slot of resources.keys()) {
    if (!slot.isConnected) { visible.unobserve(slot); release(slot); }
  }
}
const body = $('#preview-body');
preview.querySelector('button').onclick = () => preview.close();
preview.onclose = () => { release(body); body.replaceChildren(); };
async function showPreview(card) {
  const {path,kind} = card.dataset;
  $('#preview-label').textContent = card.title;
  body.className = '';
  body.textContent = '正在载入…';
  preview.showModal();
  if (kind === 'text' || kind === 'file') {
    const content = document.createElement('pre');
    body.replaceChildren(content);
    try {
      const info = await reaper.fs.stat(path);
      if (!info.exists) throw Error();
      content.textContent = path+'\n'+(info.size/1024).toFixed(1)+' KB';
      if (kind === 'text' && info.size <= 1024*1024) content.textContent = await reaper.fs.readFile(path);
      else content.textContent += '\n暂不支持预览此文件的内容。';
    } catch { content.textContent = '文件已失效或无法读取。'; }
  } else await mount(body,path,kind);
}

document.addEventListener('click', event => {
  const card = event.target.closest('button.media[data-path]');
  if (card) showPreview(card);
});
chat.onclick = async event => {
  const button = event.target.closest('.meta button');
  if (!button) return;
  const body = button.closest('.msg').querySelectorAll('.reply, .output');
  const value = [...body].map(node => node.innerText.trim()).join('\n\n');
  try {
    if (!await writeClipboard(value)) throw new Error();
    button.textContent = '已复制';
    setTimeout(() => { button.textContent = '复制'; }, 1200);
  } catch {
    button.textContent = '请选中文字复制';
  }
};

function syncScroll() {
  if (following) chat.scrollTop = chat.scrollHeight;
  $('#latest').hidden = following || chat.scrollHeight <= chat.clientHeight;
}
chat.onscroll = () => {
  following = chat.scrollHeight - chat.clientHeight - chat.scrollTop < 80;
  $('#latest').hidden = following;
};
$('#latest').onclick = () => { following = true; syncScroll(); };
const resize = new ResizeObserver(syncScroll);
resize.observe(chat);

function updateGo() {
  const stop = !!state?.pending;
  go.classList.toggle('stop', stop);
  go.title = stop ? '停止生成' : '发送';
  go.setAttribute('aria-label', go.title);
  const empty = !input.value.trim() && !list(state?.chips).some(c => c.kind === 'file');
  go.disabled = !state || (!stop && (state.saving || state.pasting || !!state.permissionPrompt?.edit || empty));
}
function grow() {
  input.style.height = 'auto';
  input.style.height = input.scrollHeight + 'px';
  updateGo();
}
window.addEventListener('resize', grow);
input.oninput = grow;
input.oncompositionstart = () => { composing = true; };
input.oncompositionend = () => { composing = false; composedAt = performance.now(); };

function textControl(node) {
  const control = node instanceof Element ? node.closest('textarea,input') : null;
  if (!control || control.disabled || control.readOnly) return null;
  if (control instanceof HTMLTextAreaElement) return control;
  return /^(text|password|search|url|email|tel)$/i.test(control.type) ? control : null;
}
function selectedControlText(control) {
  if (!control || control.selectionStart == null) return '';
  return control.value.slice(control.selectionStart,control.selectionEnd);
}
async function writeClipboard(value) {
  if (!value) return false;
  try {
    if (reaper.clipboard?.writeText) return await reaper.clipboard.writeText(value);
    await navigator.clipboard.writeText(value);
    return true;
  }
  catch { $('#notice').textContent = '无法写入剪贴板。'; return false; }
}
async function pasteClipboard(control) {
  if (!control) return false;
  try {
    const value = reaper.clipboard?.readText
      ? await reaper.clipboard.readText()
      : await navigator.clipboard.readText();
    control.focus({preventScroll:true});
    control.setRangeText(value,control.selectionStart,control.selectionEnd,'end');
    control.dispatchEvent(new Event('input',{bubbles:true}));
    return true;
  } catch {
    $('#notice').textContent = '无法读取剪贴板，请确认系统允许 OpenReaper 粘贴。';
    return false;
  }
}
function hideEditMenu() { editMenu.hidden = true; }
function showEditMenu(event) {
  const control = textControl(event.target);
  const inChat = event.target instanceof Element && !!event.target.closest('#chat');
  if (!control && !inChat) return;
  event.preventDefault();
  event.stopPropagation();
  editMenu._target = control;
  const selected = control ? !!selectedControlText(control) : !!String(window.getSelection() || '');
  editMenu.querySelector('[data-edit="cut"]').hidden = !control || !selected;
  editMenu.querySelector('[data-edit="copy"]').hidden = !selected;
  editMenu.querySelector('[data-edit="paste"]').hidden = !control;
  editMenu.querySelector('[data-edit="select-all"]').hidden = !control && !inChat;
  editMenu.hidden = false;
  const x = Math.min(event.clientX,window.innerWidth-editMenu.offsetWidth-8);
  const y = Math.min(event.clientY,window.innerHeight-editMenu.offsetHeight-8);
  editMenu.style.left = Math.max(8,x)+'px';
  editMenu.style.top = Math.max(8,y)+'px';
}
document.addEventListener('contextmenu',showEditMenu,true);
editMenu.addEventListener('mousedown',event=>event.preventDefault());
editMenu.addEventListener('click',async event=>{
  const action=event.target.closest('[data-edit]')?.dataset.edit;
  const control=editMenu._target;
  if (!action) return;
  hideEditMenu();
  if (action==='paste') { await pasteClipboard(control); return; }
  if (action==='select-all') {
    if (control) { control.focus({preventScroll:true}); control.select(); }
    else { const selection=window.getSelection(); const range=document.createRange(); range.selectNodeContents(chat); selection.removeAllRanges(); selection.addRange(range); }
    return;
  }
  const value=control ? selectedControlText(control) : String(window.getSelection() || '');
  if (!value || !await writeClipboard(value)) return;
  if (action==='cut' && control) {
    control.setRangeText('',control.selectionStart,control.selectionEnd,'end');
    control.dispatchEvent(new Event('input',{bubbles:true}));
  }
});
document.addEventListener('click',event=>{ if (!event.target.closest('.edit-menu')) hideEditMenu(); });
document.addEventListener('keydown',event=>{
  if (event.key==='Escape') { hideEditMenu(); return; }
  if (!(event.metaKey||event.ctrlKey) || event.altKey) return;
  const key=event.key.toLowerCase();
  const control=textControl(event.target);
  if (key==='v' && control) {
    event.preventDefault(); event.stopPropagation(); hideEditMenu(); void pasteClipboard(control); return;
  }
  if (key==='c' || key==='x') {
    const value=control ? selectedControlText(control) : String(window.getSelection() || '');
    if (!value) return;
    event.preventDefault(); event.stopPropagation(); hideEditMenu();
    void writeClipboard(value).then(ok=>{
      if (ok && key==='x' && control) {
        control.setRangeText('',control.selectionStart,control.selectionEnd,'end');
        control.dispatchEvent(new Event('input',{bubbles:true}));
      }
    });
  }
},true);
input.onkeydown = e => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || composing || e.keyCode === 229) return;
  e.preventDefault();
  if (performance.now() - composedAt > 80 && !state?.pending) go.click();
};
go.onclick = async () => {
  if (state.pending) return sendLua('cancel');
  const message = input.value, thread = state.thread;
  following = true;
  input.value = '';
  grow();
  try {
    await sendLua('send', {message});
  } catch {
    if (state.thread === thread && !input.value) { input.value = message; grow(); }
    $('#notice').textContent = '发送失败，请重试。';
  }
};
input.onpaste = e => {
  if (e.clipboardData?.files.length || e.clipboardData?.types.includes('Files')) {
    e.preventDefault();
    sendLua('paste');
  }
};
const attach = $('#attach-menu');
function toggleAttach(show) {
  attach.hidden = !show;
  $('#add').setAttribute('aria-expanded',String(show));
}
$('#add').onclick = () => toggleAttach(attach.hidden);
document.addEventListener('click', e => {
  if (!e.target.closest('#add')) toggleAttach(false);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') toggleAttach(false);
});
for (const item of attach.querySelectorAll('button')) {
  item.insertAdjacentHTML('afterbegin',icon(item.dataset.kind === 'restore' ? 'track' : item.dataset.kind));
}
attach.onclick = e => {
  const kind = e.target.closest('button')?.dataset.kind;
  if (kind === 'file') sendLua('choose-file');
  else if (kind) sendLua('reference',{kind});
};
chips.onclick = e => {
  const remove = e.target.closest('[data-remove]');
  if (remove) sendLua('dismiss', {index:Number(remove.dataset.remove)});
};
function drawChips(items) {
  chips.innerHTML = items.map((item,i) => {
    const label = escape(item.label);
    const content = item.kind === 'file' ? renderMedia(item,true) :
      '<span class="reference">'+icon(item.kind)+'<span title="'+label+'">'+label+'</span></span>';
    return '<span class="chip">'+content+'<button data-remove="'+(i+1)+'" aria-label="移除 '+label+'">'+icon('close')+'</button></span>';
  }).join('');
  observeMedia(chips);
}

function hideMenu() {
  menu.close();
  input.focus();
}
brand.onclick = () => {
  if (!state) return;
  settingsTab = 'model'; modelTab = 'chat'; providerDraft = null;
  drawSettings();
  brand.setAttribute('aria-expanded', 'true');
  menu.showModal();
  menu.scrollTop = 0;
  sendLua('settings-open');
};
menu.onclose = () => brand.setAttribute('aria-expanded', 'false');
$('#menu-close').onclick = hideMenu;
$('#new').onclick = () => { sendLua('new'); hideMenu(); };
$('#archive-current').onclick = () => { sendLua('archive-current'); hideMenu(); };
function handleTabs(event, closeMenu = false) {
  const close = event.target.closest('[data-close]');
  const tab = event.target.closest('[data-index]');
  if (close && tab) {
    event.stopPropagation();
    sendLua('archive', {thread: tab.dataset.thread});
    if (closeMenu) hideMenu();
    return;
  }
  if (tab) {
    sendLua('select', {index: Number(tab.dataset.index)});
    if (closeMenu) hideMenu();
  } else if (event.target.closest('[data-new]')) {
    sendLua('new');
    if (closeMenu) hideMenu();
  }
}
if ($('#tabs')) $('#tabs').onclick = event => handleTabs(event, true);
$('#tabs-main').onclick = event => handleTabs(event);
$('#forge').onclick = () => { sendLua('forge'); hideMenu(); };
$('#export').onclick = () => { sendLua('export'); hideMenu(); };
for (const [id,kind] of [['new','new'],['archive-current','archive'],['forge','wave'],['export','export']]) {
  $('#'+id).insertAdjacentHTML('afterbegin',icon(kind));
}
for (const sheet of [menu, preview]) {
  sheet.onclick = e => {
    if (e.target !== sheet) return;
    const b = sheet.getBoundingClientRect();
    if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) sheet.close();
  };
}
$('#archives').onclick = e => {
  const row = e.target.closest('[data-restore]');
  if (row) { sendLua('restore', {thread: row.dataset.restore}); hideMenu(); }
  const remove = e.target.closest('[data-delete-archive]');
  if (remove) sendLua('delete-archive', {thread: remove.dataset.deleteArchive});
};
const model = $('#model-choice'), audio = $('#audio-choice'), slider = $('#think-choice');
let maintenance = '';
for (const action of ['diagnose','restart']) {
  $('#'+action).onclick = async () => {
    if (state.settingsBusy || maintenance) return;
    maintenance = action;
    $('#restart').disabled = $('#diagnose').disabled = true;
    $('#runtime-result').textContent = action === 'restart' ? '正在重启面板与 Pi…' : '正在检查连接和模型…';
    try { await sendLua(action); }
    catch {
      maintenance = '';
      $('#restart').disabled = $('#diagnose').disabled = false;
      $('#runtime-result').textContent = '无法连接面板，请重试。';
    }
  };
}
let settingsTab = 'model', modelTab = 'chat', providerDraft = null;
const permissionTrigger = $('#permission-trigger'), permissionPopover = $('#permission-popover');
const modelTrigger = $('#model-trigger'), modelPopover = $('#model-popover');
const modelMenuTrigger = $('#model-menu-trigger');
const composerModel = $('#composer-model-choice'), composerSlider = $('#composer-think-choice');
const modelPicker = $('#model-picker'), modelListPopover = $('#model-list-popover'), composerModelList = $('#composer-model-list');
const labels = {off:'关闭',minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最高'};
const permissionLabels = {full:'完全访问',workspace:'工作区访问',ask:'更改前询问'};
let levels = [];
let composerLevels = [];
let composerDraft = null;
slider.oninput = () => {
  const label = labels[levels[slider.value]] || levels[slider.value];
  $('#think-label').textContent = label;
  slider.setAttribute('aria-valuetext',label);
};
function updateLevels(level) {
  const d = state.settingsData || {};
  const selected = list(d.models)[model.selectedIndex];
  $('#think-setting').hidden = !selected?.reasoning;
  levels = selected?.reasoning ? list(d.levels).filter(x => selected.minimum !== 'low' || !['off','minimal'].includes(x)) : ['off'];
  if (!levels.length) levels = ['off'];
  slider.max = levels.length-1;
  slider.value = Math.max(0,levels.indexOf(level));
  slider.oninput();
}
model.onchange = () => updateLevels(levels[slider.value]);
let imageConfig, imageCatalogSource;
const imageProvider=$('#image-provider');
function imageSource(){
  const shared=!!imageProvider.value;
  for(const field of ['#image-url','#image-key']) $(field).closest('label').hidden=shared;
  $('#image-fetch').hidden=!shared;
  const ids=imageCatalogSource===imageProvider.value ? list(state.settingsCatalog) : [];
  const choices=ids.filter(id=>/image|banana|flux|dall|imagen|seedream/i.test(id));
  $('#image-list').closest('label').hidden=!ids.length;
  $('#image-list').replaceChildren(new Option('选择或手动输入模型 ID',''),...(choices.length?choices:ids).map(id=>new Option(id,id)));
}
imageProvider.onchange=()=>{
  imageCatalogSource=null;
  $('#image-key').value='';
  imageSource();
};
$('#image-fetch').onclick=()=>{
  const p=list(state.settingsData?.providers).find(p=>p.id===imageProvider.value);
  if(!p)return;
  imageCatalogSource=p.id;
  sendLua('provider-catalog',{provider:p.id,api:p.api,baseUrl:p.baseUrl,create:false});
};
$('#image-list').onchange=e=>{if(e.target.value)$('#image-model').value=e.target.value;};
menu.addEventListener('close',()=>{ imageConfig=undefined; imageCatalogSource=null; $('#image-key').value=''; });
$('#image-clear').onclick=()=>{
  if(confirm('清除本机的生图 API 配置和密钥？已生成的图片会保留。')) sendLua('image-save',{clear:true});
};
$('#settings-save').onclick = () => {
  if(settingsTab==='model' && modelTab==='image'){
    sendLua('image-save',imageProvider.value ? {provider:imageProvider.value,model:$('#image-model').value.trim()} : {baseUrl:$('#image-url').value.trim(),model:$('#image-model').value.trim(),apiKey:$('#image-key').value.trim()});
    $('#image-key').value='';
    return;
  }
  const models = list(state.settingsData?.models);
  const selected = models[model.selectedIndex];
  const listening = models[audio.value];
  const permissionMode = $('input[name="mode"]:checked')?.value;
  const forgeSavePolicy = $('input[name="forge-save"]:checked')?.value;
  if (!selected) return sendLua('permission-save',{mode:permissionMode});
  sendLua('settings-save',{provider:selected.provider,model:selected.id,level:levels[slider.value],permissionMode,
    audio:listening ? {provider:listening.provider,model:listening.id} : false,forgeSavePolicy});
};
function drawSettings(saved = false) {
  const d = state.settingsData || {};
  const models = list(d.models);
  const option = (m,i) => new Option((m.name || m.id)+' · '+m.provider,i);
  model.replaceChildren(...(models.length ? models.map(option) : [new Option('暂无已配置的模型')]));
  model.disabled = !models.length;
  model.selectedIndex = Math.max(0,models.findIndex(m => m.provider === d.provider && m.id === d.model));
  updateLevels(d.level);
  audio.replaceChildren(new Option('未启用',''),...models.flatMap((m,i) => m.audioProtocol ? [option(m,i)] : []));
  $('#audio-setting').hidden = audio.options.length === 1;
  const idx = models.findIndex(m => m.provider === d.audio?.provider && m.id === d.audio?.model);
  audio.value = idx < 0 ? '' : idx;
  for (const mode of menu.querySelectorAll('[name="mode"]')) mode.checked = mode.value === d.permissionMode;
  for (const mode of menu.querySelectorAll('[name="forge-save"]')) mode.checked = mode.value === (d.forgeSavePolicy || 'ask');
  for (const button of menu.querySelectorAll('[data-settings-tab]')) {
    button.setAttribute('aria-selected',String(button.dataset.settingsTab===settingsTab));
  }
  $('#model-settings').hidden = settingsTab !== 'model';
  $('#general-settings').hidden = settingsTab !== 'general';
  for (const button of menu.querySelectorAll('[data-model-tab]')) {
    button.setAttribute('aria-selected',String(button.dataset.modelTab===modelTab));
  }
  $('#chat-model-settings').hidden = modelTab !== 'chat';
  $('#audio-model-settings').hidden = modelTab !== 'audio';
  $('#image-model-settings').hidden = modelTab !== 'image';
  const image=d.image||{};
  const providers=list(d.providers).filter(p=>p.configured && p.api!=='google-generative-ai');
  const currentImageConfig=JSON.stringify([image,providers.map(p=>p.id)]);
  if(imageConfig!==currentImageConfig){
    imageConfig=currentImageConfig;
    imageProvider.replaceChildren(new Option('独立 API',''),...providers.map(p=>new Option('复用 '+p.id,p.id)));
    imageProvider.value=image.provider||'';
    if(imageProvider.selectedIndex<0)imageProvider.value='';
    $('#image-url').value=(!image.provider && image.baseUrl)||'https://api.openai.com/v1';
    $('#image-model').value=image.model||'gpt-image-2';
    $('#image-key').value='';
    $('#image-key').placeholder=image.configured&&!image.provider?'已配置 · 留空保留现有密钥':'输入生图 API Key';
  }
  imageSource();
  $('#image-fetch').disabled=!!state.settingsBusy;
  $('#image-clear').hidden=!image.configured;
  $('#image-clear').disabled=!!state.settingsBusy;
  $('#provider-settings').hidden = modelTab !== 'providers';
  $('#settings-save').disabled = !!state.settingsBusy;
  $('.setting-actions').hidden = settingsTab==='model' && modelTab==='providers';
  $('#settings-note').textContent = state.settingsError || state.settingsNotice || (state.settingsBusy ? '正在同步…' :
    saved ? '已保存，下次发送生效' : '');
  drawProviders(d);
}

function drawProviders(data) {
  const providers = list(data.providers);
  $('#provider-notice').textContent = state.settingsError || (state.settingsBusy ? '正在处理…' : state.settingsNotice || '');
  const listEl = $('#provider-list');
  listEl.innerHTML = providers.length ? providers.map(p =>
    '<article class="provider-card"><div class="provider-summary"><div><strong>'+escape(p.id)+'</strong><small>'+escape(p.baseUrl||'')+'</small></div><span class="provider-state '+(p.configured?'configured':'')+'">'+(p.configured?'已配置':'密钥缺失')+'</span></div><div class="provider-card-bottom"><span>'+escape(p.api||'')+' · '+list(p.models).length+' 个模型</span><span><button type="button" data-provider-edit="'+escape(p.id)+'">编辑</button><button type="button" class="provider-delete" data-provider-delete="'+escape(p.id)+'">删除</button></span></div></article>'
  ).join('') : '<div class="provider-empty"><strong>还没有模型 API</strong><span>添加兼容的 API 地址和密钥，再选择可用模型。</span></div>';
  if (!state.settingsBusy && state.settingsNotice?.startsWith('提供商已保存')) providerDraft = null;
  const editor = $('#provider-editor');
  editor.hidden = !providerDraft;
  listEl.hidden = !!providerDraft;
  $('#provider-add').hidden = !!providerDraft;
  if (providerDraft) {
    $('#provider-editor-title').textContent = providerDraft.create ? '添加模型 API' : '编辑 '+providerDraft.id;
    $('#provider-id').value = providerDraft.id;
    $('#provider-id').disabled = !providerDraft.create;
    $('#provider-url').value = providerDraft.baseUrl;
    $('#provider-url').disabled = !providerDraft.create;
    $('#provider-api').value = providerDraft.api;
    $('#provider-key').value = providerDraft.apiKey;
    const catalog = list(state.settingsCatalog);
    const catalogEl = $('#provider-catalog');
    catalogEl.replaceChildren(new Option(catalog.length ? '选择模型加入清单…' : '先获取模型目录',''),...catalog.map(id=>new Option(id,id)));
    catalogEl.disabled = !catalog.length;
    $('#provider-models').innerHTML = providerDraft.models.map((m,i)=>
      '<div class="provider-model" data-provider-model="'+i+'"><label><span>模型 ID</span><input data-model-field="id" value="'+escape(m.id)+'" placeholder="例如 gpt-4.1"></label><label><span>显示名称</span><input data-model-field="name" value="'+escape(m.name||m.id)+'" placeholder="选填"></label><label class="check"><input data-model-field="reasoning" type="checkbox" '+(m.reasoning?'checked':'')+'> 思考</label><label class="check"><input data-model-field="vision" type="checkbox" '+(m.vision?'checked':'')+'> 视觉</label><button type="button" data-model-remove="'+i+'" aria-label="移除模型">×</button></div>'
    ).join('');
  }
}

function readProviderDraft() {
  if (!providerDraft) return null;
  providerDraft.id = $('#provider-id').value.trim();
  providerDraft.baseUrl = $('#provider-url').value.trim();
  providerDraft.api = $('#provider-api').value;
  providerDraft.apiKey = $('#provider-key').value.trim();
  providerDraft.models = [...$('#provider-models').querySelectorAll('.provider-model')].map(row=>({
    id:row.querySelector('[data-model-field="id"]').value.trim(),
    name:row.querySelector('[data-model-field="name"]').value.trim(),
    reasoning:row.querySelector('[data-model-field="reasoning"]').checked,
    vision:row.querySelector('[data-model-field="vision"]').checked,
  }));
  return providerDraft;
}

function sendProviderAction(action) {
  const draft=readProviderDraft();
  if (!draft) return;
  sendLua('provider-'+action,{provider:draft.id,baseUrl:draft.baseUrl,api:draft.api,
    create:draft.create,apiKey:draft.apiKey,models:draft.models});
}

function openProviderEditor(provider) {
  const existing=provider && list(state.settingsData?.providers).find(p=>p.id===provider);
  providerDraft=existing ? {id:existing.id,baseUrl:existing.baseUrl,api:existing.api,apiKey:'',create:false,
    models:list(existing.models).map(m=>({id:m.id,name:m.name,reasoning:m.reasoning,vision:m.vision}))}
    : {id:'',baseUrl:'',api:'openai-completions',apiKey:'',create:true,models:[]};
  state.settingsCatalog=[];
  drawProviders(state.settingsData||{});
}

for (const button of menu.querySelectorAll('[data-settings-tab]')) button.onclick=()=>{settingsTab=button.dataset.settingsTab;drawSettings();};
for (const button of menu.querySelectorAll('[data-model-tab]')) button.onclick=()=>{modelTab=button.dataset.modelTab;drawSettings();};
$('#provider-add').onclick=()=>openProviderEditor(null);
$('#provider-list').onclick=event=>{
  const button=event.target.closest('[data-provider-edit]');
  if (button) openProviderEditor(button.dataset.providerEdit);
  const remove=event.target.closest('[data-provider-delete]');
  if (remove && confirm('删除模型提供商“'+remove.dataset.providerDelete+'”？本机保存的密钥和模型清单也会一并删除。')) {
    sendLua('provider-remove',{provider:remove.dataset.providerDelete});
  }
};
$('#provider-cancel').onclick=()=>{providerDraft=null;state.settingsCatalog=[];drawSettings();};
$('#provider-model-add').onclick=()=>{
  readProviderDraft();providerDraft.models.push({id:'',name:'',reasoning:false,vision:false});drawProviders(state.settingsData||{});
};
$('#provider-models').onclick=event=>{
  const button=event.target.closest('[data-model-remove]');
  if (!button) return;
  readProviderDraft();providerDraft.models.splice(Number(button.dataset.modelRemove),1);drawProviders(state.settingsData||{});
};
$('#provider-catalog').onchange=event=>{
  const id=event.target.value;
  if (!id || !providerDraft || providerDraft.models.some(m=>m.id===id)) return;
  readProviderDraft();providerDraft.models.push({id,name:id,reasoning:/gpt-[456]|astra/i.test(id),vision:/gpt-[456]|astra|gemini/i.test(id)});
  drawProviders(state.settingsData||{});
};
$('#provider-fetch').onclick=()=>sendProviderAction('catalog');
$('#provider-test').onclick=()=>sendProviderAction('test');
$('#provider-save').onclick=()=>sendProviderAction('save');

function selectedModel(data, select) {
  return list(data?.models)[select.selectedIndex];
}

function levelsFor(data, selected) {
  let values = selected?.reasoning ? list(data?.levels).filter(x => selected.minimum !== 'low' || !['off','minimal'].includes(x)) : ['off'];
  return values.length ? values : ['off'];
}

function modelText(data, select, level) {
  const selected = selectedModel(data, select);
  if (!selected) return {name:'选择模型', level:''};
  return {name:selected.name || selected.id, level:selected.reasoning ? (labels[level] || level || '关闭') : ''};
}

function renderComposerModelList() {
  const data = state?.settingsData || {};
  const selected = selectedModel(data, composerModel);
  composerModelList.innerHTML = list(data.models).map((m, index) =>
    `<button type="button" role="menuitemradio" data-model-index="${index}" aria-checked="${String(m === selected)}"><span>${escape(m.name || m.id)}</span><small>${escape(m.provider || '')}</small>${m === selected ? '<span class="model-check">✓</span>' : ''}</button>`
  ).join('') || '<div class="muted model-list-empty">暂无已配置的模型</div>';
}

function drawComposerSettings() {
  const data = state?.settingsData || {};
  const permission = permissionLabels[data.permissionMode] || permissionLabels.full;
  $('#permission-label').textContent = permission;
  permissionTrigger.title = permission;
  for (const button of permissionPopover.querySelectorAll('[data-mode]')) {
    const checked = button.dataset.mode === (data.permissionMode || 'full');
    button.classList.toggle('selected', checked);
    button.setAttribute('aria-checked', String(checked));
  }
  const selected = list(data.models).find(m => m.provider === data.provider && m.id === data.model);
  const name = selected?.name || selected?.id || '选择模型';
  const level = selected?.reasoning ? (labels[data.level] || data.level || '关闭') : '';
  $('#model-label').textContent = name;
  $('#composer-think-label').textContent = level;
  $('#model-popover-model').textContent = name;
  $('#model-popover-level').textContent = level || '思考关闭';
  $('#model-picker-label').textContent = name;
}

function openPermissionPopover() {
  if (!state?.settingsData) sendLua('settings-open');
  permissionPopover.hidden = false;
  permissionTrigger.setAttribute('aria-expanded','true');
  modelPopover.hidden = true;
  modelTrigger.setAttribute('aria-expanded','false');
}
function closePermissionPopover() {
  permissionPopover.hidden = true;
  permissionTrigger.setAttribute('aria-expanded','false');
}
function openModelPopover() {
  if (!state?.settingsData) sendLua('settings-open');
  const data = state?.settingsData || {};
  composerDraft = {provider:data.provider, model:data.model, level:data.level || 'off'};
  composerModel.replaceChildren(...(list(data.models).length ? list(data.models).map((m,i) => {
    const option = new Option((m.name || m.id) + ' · ' + m.provider, i);
    option.dataset.provider = m.provider;
    option.dataset.model = m.id;
    return option;
  }) : [new Option('暂无已配置的模型')]));
  const index = list(data.models).findIndex(m => m.provider === data.provider && m.id === data.model);
  composerModel.selectedIndex = Math.max(0,index);
  updateComposerLevels(composerDraft.level);
  renderComposerModelList();
  modelPopover.hidden = false;
  modelTrigger.setAttribute('aria-expanded','true');
  modelMenuTrigger.setAttribute('aria-expanded','false');
  modelListPopover.hidden = true;
  modelPicker.setAttribute('aria-expanded','false');
  closePermissionPopover();
}
function closeModelPopover() {
  modelPopover.hidden = true;
  modelTrigger.setAttribute('aria-expanded','false');
  modelMenuTrigger.setAttribute('aria-expanded','false');
  modelListPopover.hidden = true;
  modelPicker.setAttribute('aria-expanded','false');
  composerDraft = null;
}
function updateComposerLevels(level) {
  const data = state?.settingsData || {};
  const selected = selectedModel(data, composerModel);
  composerLevels = levelsFor(data, selected);
  composerSlider.max = composerLevels.length - 1;
  composerSlider.value = Math.max(0, composerLevels.indexOf(level));
  const label = labels[composerLevels[composerSlider.value]] || composerLevels[composerSlider.value] || '关闭';
  $('#composer-think-output').textContent = label;
  composerSlider.setAttribute('aria-valuetext',label);
  $('.thinking-field').hidden = !selected?.reasoning;
  const text = modelText(data, composerModel, composerLevels[composerSlider.value]);
  $('#model-popover-model').textContent = text.name;
  $('#model-popover-level').textContent = text.level || '思考关闭';
  $('#model-picker-label').textContent = text.name;
}
permissionTrigger.onclick = event => { event.stopPropagation(); permissionPopover.hidden ? openPermissionPopover() : closePermissionPopover(); };
permissionPopover.onclick = event => {
  const button = event.target.closest('[data-mode]');
  if (!button) return;
  sendLua('permission-save',{mode:button.dataset.mode});
  closePermissionPopover();
};
modelTrigger.onclick = event => { event.stopPropagation(); modelPopover.hidden ? openModelPopover() : closeModelPopover(); };
modelMenuTrigger.onclick = event => {
  event.stopPropagation();
  if (!modelListPopover.hidden) { closeModelPopover(); return; }
  openModelPopover();
  modelPopover.hidden = true;
  modelListPopover.hidden = false;
  modelTrigger.setAttribute('aria-expanded','false');
  modelMenuTrigger.setAttribute('aria-expanded','true');
};
modelPicker.onclick = event => {
  event.stopPropagation();
  if (modelListPopover.hidden) {
    renderComposerModelList();
    modelPopover.hidden = true;
    modelListPopover.hidden = false;
    modelPicker.setAttribute('aria-expanded','true');
  } else {
    modelListPopover.hidden = true;
    modelPopover.hidden = false;
    modelPicker.setAttribute('aria-expanded','false');
  }
};
composerModelList.onclick = event => {
  const button = event.target.closest('[data-model-index]');
  if (!button) return;
  composerModel.selectedIndex = Number(button.dataset.modelIndex);
  const selected = selectedModel(state?.settingsData, composerModel);
  composerDraft = {...composerDraft, provider:selected?.provider, model:selected?.id};
  updateComposerLevels(composerDraft.level || 'off');
  renderComposerModelList();
  modelListPopover.hidden = true;
  modelPopover.hidden = false;
  modelPicker.setAttribute('aria-expanded','false');
};
composerModel.onchange = () => updateComposerLevels(composerLevels[composerSlider.value] || 'off');
composerSlider.oninput = () => {
  const label = labels[composerLevels[composerSlider.value]] || composerLevels[composerSlider.value] || '关闭';
  $('#composer-think-output').textContent = label;
  composerSlider.setAttribute('aria-valuetext',label);
  const text = modelText(state?.settingsData, composerModel, composerLevels[composerSlider.value]);
  $('#model-popover-level').textContent = text.level || '思考关闭';
};
$('#model-popover-save').onclick = () => {
  const data = state?.settingsData || {};
  const selected = selectedModel(data, composerModel);
  if (!selected) return;
  sendLua('settings-save',{provider:selected.provider,model:selected.id,level:composerLevels[composerSlider.value] || 'off',permissionMode:data.permissionMode,
    audio:data.audio || false});
  closeModelPopover();
};
$('#model-popover-cancel').onclick = closeModelPopover;
$('#model-popover-reset').onclick = () => {
  const data = state?.settingsData || {};
  const index = list(data.models).findIndex(m => m.provider === data.provider && m.id === data.model);
  composerModel.selectedIndex = Math.max(0,index);
  updateComposerLevels(data.level || 'off');
};
document.addEventListener('click', event => {
  if (!event.target.closest('#permission-popover, #permission-trigger')) closePermissionPopover();
  if (!event.target.closest('#model-popover, #model-list-popover, #model-trigger, #model-menu-trigger')) closeModelPopover();
});

function renderApproval(prompt) {
  let card = $('#approval-card');
  if (!prompt?.id) { card?.remove(); return; }
  if (card?.dataset.id === prompt.id) return;
  card?.remove();
  card = document.createElement('article');
  card.id = 'approval-card';
  card.dataset.id = prompt.id;
  card.innerHTML = '<strong>'+icon('shield')+escape(prompt.title || '需要确认')+'</strong>'+
    '<div class="approval-text">'+escape(prompt.message)+'</div>'+(prompt.save?'<label class="save-choice"><span>保存结果</span><select id="approval-save"><option value="save">保存为可复用资源</option><option value="skip">仅保留当前工程</option></select></label><label class="save-choice"><input id="approval-no-remind" type="checkbox"><span>以后不再提醒</span></label>':'')+'<div class="approval-actions">'+
    '<button data-answer="no">拒绝</button><button data-answer="yes" class="primary">'+
    (prompt.artwork ? '更新贴图' : prompt.forge ? '生成插件' : prompt.theme ? '切换主题' : prompt.actionList ? '执行一次' : prompt.edit ? '确认应用' : '允许本次')+'</button></div>';
  card.onclick = async e => {
    const button = e.target.closest('button');
    if (!button) return;
    for (const b of card.querySelectorAll('button')) b.disabled = true;
    try {
      await sendLua('permission-respond',{id:prompt.id,confirmed:button.dataset.answer === 'yes',saveChoice:$('#approval-save')?.value,noRemind:$('#approval-no-remind')?.checked});
    } catch {
      for (const b of card.querySelectorAll('button')) b.disabled = false;
      $('#notice').textContent = '未能提交，请重试。';
    }
  };
  chat.append(card);
}

function draw(next) {
  const prev = state;
  state = next;
  if (next.reload) {
    drafts.set(next.thread, input.value);
    try {
      sessionStorage.setItem(restartKey, JSON.stringify([...drafts]));
      location.reload();
    } catch {
      $('#runtime-result').textContent = 'Pi 已重启，无法暂存草稿，已保留当前面板。';
      sendLua('ready');
    }
    return;
  }
  $('#restart').disabled = $('#diagnose').disabled = !!next.settingsBusy;
  if (maintenance && !next.settingsBusy && (next.settingsError || next.settingsNotice)) {
    $('#runtime-result').textContent = next.settingsError || next.settingsNotice;
    maintenance = '';
  }
  const changed = key => JSON.stringify(prev?.[key]) !== JSON.stringify(next[key]);
  if (changed('colors')) applyTheme(next.colors);
  if (!prev || prev.thread !== next.thread) {
    if (prev) drafts.set(prev.thread, input.value);
    if (preview.open) preview.close();
    input.value = drafts.get(next.thread) ?? next.input ?? '';
    for (const turn of chat.querySelectorAll(".msg")) resize.unobserve(turn);
    chat.replaceChildren();
    following = true;
    grow();
  }
  if (changed('input') && next.input && !input.value) { input.value = next.input; grow(); }
  if (changed('tabs')) {
    const tabHtml = list(next.tabs).filter(t => !t.archived && !t.closed).map(t =>
      `<button class="tab ${t.waiting ? 'waiting' : ''} ${t.selected ? 'active' : ''}" data-index="${Number(t.index)}" data-thread="${escape(t.thread)}" title="${escape(t.title)}"><span class="tab-icon">${icon('chat')}</span><span class="tab-title">${escape(t.title)}</span><span class="tab-close" data-close="1" aria-label="关闭对话" title="归档">${icon('close')}</span></button>`
    ).join('') + '<button class="tab new-tab" data-new="1" title="新建对话">＋</button>';
    $('#tabs-main').innerHTML = tabHtml;
    $('#tabs-main .active')?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  if (changed('chips')) drawChips(list(next.chips));
  if (changed('archived')) {
    $('#archives').innerHTML = list(next.archived).map(t =>
      '<div class="archive"><span>'+escape(t.title)+'</span><span class="archive-actions"><button data-restore="'+escape(t.thread)+'">恢复</button><button data-delete-archive="'+escape(t.thread)+'">彻底删除</button></span></div>'
    ).join('') || '<span class="muted">暂无归档对话</span>';
  }
  const messages = list(next.messages);
  $('#app').classList.toggle('empty', !messages.length && !next.pending);
  const turns = chat.querySelectorAll(".msg");
  messages.forEach((message, i) => {
    const live = next.pending && i === messages.length - 1;
    let node = turns[i];
    if (!node) {
      node = document.createElement('article');
      node.className = 'msg';
      resize.observe(node);
      chat.insertBefore(node,$('#approval-card'));
    }
    const key = JSON.stringify([message, live, live && !!next.permissionPrompt?.id]);
    if (node.renderKey !== key) { renderTurn(node, message, live); node.renderKey = key; }
  });
  for (let i=messages.length; i<turns.length; i++) { resize.unobserve(turns[i]); turns[i].remove(); }
  releaseDetached();
  $('#notice').textContent = next.status || (next.pasting ? '正在添加截图…' : '');
  if (restarted) { $('#notice').textContent = '面板与 Pi 已重启。'; restarted = false; }
  $('#archive-current').disabled = !!next.pending || !!next.permissionPrompt;
  $('#export').disabled = messages.length === 0;
  if (menu.open && ['settingsData','settingsBusy','settingsError','settingsNotice','settingsCatalog','saving'].some(changed)) {
    drawSettings(prev?.saving && !next.settingsBusy);
  }
  if (changed('settingsData') || !prev) drawComposerSettings();
  if (!modelPopover.hidden && composerModel.options.length === 1 && !composerModel.options[0].dataset.provider && list(next.settingsData?.models).length) {
    openModelPopover();
  }
  renderApproval(next.permissionPrompt);
  updateGo();
  syncScroll();
}

await reaper.lifecycle.ready;
await reaper.events.on('message', raw => {
  try {
    const next = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (next?.contract !== 'openreaper.studio.web_state.v1') return;
    draw(next);
  } catch (error) {
    $('#notice').textContent = '对话加载失败，请重新打开面板。';
    console.error(error);
  }
});
await reaper.events.on('native-drop', event => {
  for (const path of event.files || []) sendLua('attach', {path});
});
await sendLua('ready');
