const $ = selector => document.querySelector(selector);
const state = { config: null, taskInstalled: false, activeJob: null };
const dayNames = ['日', '一', '二', '三', '四', '五', '六'];
const presets = {
  current: [['08:00','12:00'],['12:00','16:00'],['16:00','20:00'],['20:00','21:00']],
  future: [['08:30','12:30'],['12:30','16:30'],['16:30','20:30'],['20:30','21:45']]
};

function toast(message, error = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast show${error ? ' error' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.className = 'toast'; }, 3600);
}

async function api(path, options = {}) {
  const response = await fetch(path, { headers: { 'Content-Type': 'application/json', 'X-Reading-Desk':'1' }, ...options });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || '操作失败');
  return result;
}

function renderDays(selected) {
  $('#weekdays').innerHTML = dayNames.map((name, index) => `<label class="day-chip"><input type="checkbox" value="${index}" ${selected.includes(index) ? 'checked' : ''}><span>${name}</span></label>`).join('');
}

function renderSlots(slots) {
  $('#slotEditor').innerHTML = slots.map((slot, index) => `<div class="slot-row" data-index="${index}"><input type="time" value="${slot.start}" aria-label="开始时间"><i>–</i><input type="time" value="${slot.end}" aria-label="结束时间"><button title="删除时段" aria-label="删除时段">×</button></div>`).join('');
  $('#slotEditor').querySelectorAll('input').forEach(input => input.addEventListener('change', renderTimeline));
  $('#slotEditor').querySelectorAll('button').forEach(button => button.addEventListener('click', () => { button.closest('.slot-row').remove(); renderTimeline(); }));
  renderTimeline();
}

function readSlots() {
  return [...document.querySelectorAll('.slot-row')].map(row => ({ start: row.querySelectorAll('input')[0].value, end: row.querySelectorAll('input')[1].value }));
}

function asMinutes(value) { const [h,m] = value.split(':').map(Number); return h * 60 + m; }
function renderTimeline() {
  const slots = readSlots();
  $('.timeline-labels').textContent = slots.map(slot => slot.start+'–'+slot.end).join('　');
  $('#timeline').innerHTML = slots.map(slot => {
    const width = Math.max(1, asMinutes(slot.end) - asMinutes(slot.start));
    return `<div class="timeline-block" style="flex:${width}" title="${slot.start}–${slot.end}">${slot.start}<span>–</span>${slot.end}</div>`;
  }).join('');
  const total = slots.reduce((sum, slot) => sum + Math.max(0, asMinutes(slot.end) - asMinutes(slot.start)), 0);
  $('#timeline').title = `已安排 ${Math.round(total / 60 * 10) / 10} 小时`;
}

function fill(config) {
  state.config = config;
  rooms = structuredClone(config.rooms || []);
  backups = structuredClone(config.alternates || []);
  $('#importStatus').textContent = '';
  listRooms(config.area, config.preferredSeat);
  options('#retryIntervalMinutes', Array.from({length:24}, (_,index)=>String((index+1)*5)), String(config.retryIntervalMinutes));
  $('#runTime').value = config.runTime;
  $('#copyFirst').checked = config.copyFirst;
  $('#notify').checked = config.notify;
  $('#headlessScheduled').checked = config.headlessScheduled;
  $('#catchUpEnabled').checked = config.catchUpEnabled;
  $('#launchAtLogin').checked = config.launchAtLogin;
  $('#retryIntervalMinutes').value = config.retryIntervalMinutes;
  $('#retryUntil').value = config.retryUntil;
  renderDays(config.weekdays || []);
  renderSlots(config.timeSlots || []);
  updateHero();
}

function collect() {
  return {
    ...state.config,
    building: currentRoom()?.title || '',
    area: $('#area').value,
    preferredSeat: $('#preferredSeat').value,
    rooms, alternates: backups,
    runTime: $('#runTime').value,
    timeSlots: readSlots(),
    weekdays: [...document.querySelectorAll('#weekdays input:checked')].map(x => Number(x.value)),
    copyFirst: $('#copyFirst').checked,
    notify: $('#notify').checked,
    headlessScheduled: $('#headlessScheduled').checked,
    catchUpEnabled: $('#catchUpEnabled').checked,
    launchAtLogin: $('#launchAtLogin').checked,
    retryIntervalMinutes: Number($('#retryIntervalMinutes').value),
    retryUntil: $('#retryUntil').value
  };
}

function updateHero() {
  $('#heroSeat').textContent = $('#preferredSeat').value || '未设置';
  $('#heroArea').textContent = currentRoom()?.title || '未设置区域';
  $('#heroTime').textContent = $('#runTime').value || '--:--';
}

async function save(silent = false) {
  const result = await api('/api/config', { method: 'POST', body: JSON.stringify(collect()) });
  state.config = result.config;
  updateHero();
  if (!silent) toast('所有设置已保存');
  return result.config;
}

function renderLogs(logs) {
  const list = $('#logList');
  if (!logs.length) { list.innerHTML = '<p class="empty">还没有运行记录。</p>'; return; }
  list.innerHTML = [...logs].reverse().map(entry => {
    const date = new Date(entry.at);
    const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    return `<div class="log-entry ${entry.level}"><time>${time}</time><b>${entry.level}</b><span>${escapeHtml(entry.message)}</span></div>`;
  }).join('');
}

function escapeHtml(value) { const div = document.createElement('div'); div.textContent = value; return div.innerHTML; }

function renderStatus(data) {
  state.taskInstalled = data.task.installed;
  state.activeJob = data.activeJob;
  const pill = $('#statusPill');
  pill.className = `status-pill ${data.activeJob ? 'running' : 'ready'}`;
  pill.querySelector('b').textContent = data.activeJob ? `正在${data.activeJob}` : data.task.installed ? '每日任务已启用' : '定时未启用';
  $('#taskTitle').textContent = data.task.installed ? '每日任务已安装' : '尚未安装每日任务';
  $('#taskHint').textContent = data.task.installed
    ? data.task.catchUpReady
      ? `已开启自动补约`
      : `按所选日期运行`
    : '按所选日期预约次日';
  $('#taskButton').textContent = data.task.installed ? '停用每日任务' : '安装每日任务';
  const credentials = data.credentials || { saved: false };
  $('#credentialStatus').textContent = credentials.invalid
    ? '加密信息已失效，请重新保存'
    : credentials.saved
      ? `已保存：${credentials.maskedStudentId} · ${credentials.protection === 'current-user' ? '当前用户加密' : '设备加密'}`
      : '尚未保存登录信息';
  $('#deleteCredentialsButton').hidden = !credentials.saved;
  $('#loginButton').disabled = Boolean(data.activeJob);
  $('#runButton').disabled = Boolean(data.activeJob);
  renderRestDays(data.restDays);
  renderLogs(data.logs || []);
}

function shortDate(value) {
  const [, month, day] = value.split('-');
  return `${Number(month)}月${Number(day)}日`;
}

function renderRestDays(restDays) {
  if (!restDays) return;
  const pairs = [
    ['#restTodayButton', '#restTodayDate', restDays.today],
    ['#restTomorrowButton', '#restTomorrowDate', restDays.tomorrow]
  ];
  for (const [buttonSelector, dateSelector, item] of pairs) {
    const button = $(buttonSelector);
    button.classList.toggle('active', item.rest);
    button.setAttribute('aria-pressed', String(item.rest));
    $(dateSelector).textContent = `${shortDate(item.date)} · ${item.rest ? '已暂停' : '正常预约'}`;
  }
}

async function refresh(first = false) {
  try {
    const data = await api('/api/status');
    if (first) {
      fill(data.config);
      document.body.classList.remove('loading');
      if (!data.config.preferredSeat) guide(1);
    }
    renderStatus(data);
  } catch (error) { if (first) toast(error.message, true); }
}

$('#saveButton').addEventListener('click', () => save().catch(error => toast(error.message, true)));
$('#loginButton').addEventListener('click', async () => {
  try { await save(true); const result = await api('/api/login', { method: 'POST' }); toast(result.message); refresh(); } catch (error) { toast(error.message, true); }
});
$('#runButton').addEventListener('click', async () => {
  if (!confirm('将向图书馆提交明天的真实预约，继续吗？')) return;
  try { await save(true); const result = await api('/api/run', { method: 'POST' }); toast(result.message); refresh(); } catch (error) { toast(error.message, true); }
});
$('#taskButton').addEventListener('click', async () => {
  try {
    await save(true);
    if (state.taskInstalled) { await api('/api/task/remove', { method: 'POST' }); toast('每日任务已停用'); }
    else {
      const result = await api('/api/task/install', { method: 'POST' });
      toast(result.warning || `每日任务已安装，将在 ${result.startTime} 启动`, Boolean(result.warning));
    }
    refresh();
  } catch (error) { toast(error.message, true); }
});
$('#saveCredentialsButton').addEventListener('click', async () => {
  const studentId = $('#studentId').value.trim();
  const password = $('#studentPassword').value;
  try {
    await api('/api/credentials', { method: 'POST', body: JSON.stringify({ studentId, password }) });
    $('#studentId').value = '';
    $('#studentPassword').value = '';
    toast('登录信息已由 Windows 加密保存');
    refresh();
  } catch (error) { toast(error.message, true); }
});
$('#deleteCredentialsButton').addEventListener('click', async () => {
  try {
    await api('/api/credentials', { method: 'DELETE' });
    $('#studentId').value = '';
    $('#studentPassword').value = '';
    toast('登录信息已删除');
    refresh();
  } catch (error) { toast(error.message, true); }
});
document.querySelectorAll('.rest-button').forEach(button => button.addEventListener('click', async () => {
  const rest = button.getAttribute('aria-pressed') !== 'true';
  try {
    const result = await api('/api/rest-day', { method: 'POST', body: JSON.stringify({ offset: Number(button.dataset.offset), rest }) });
    renderRestDays(result.restDays);
    toast(`${result.date} ${rest ? '已设为休息日，不会自动预约' : '已恢复自动预约'}`);
  } catch (error) { toast(error.message, true); }
}));
$('#shutdownButton').addEventListener('click', async () => {
  try {
    const result = await api('/api/shutdown', { method: 'POST' });
    document.body.innerHTML = `<main class="shutdown-screen"><div><span class="section-mark">阅座</span><h1>控制面板已关闭</h1><p>${escapeHtml(result.message)}</p><p>需要再次打开时，双击 start.cmd。</p></div></main>`;
  } catch (error) { toast(error.message, true); }
});
$('#addSlotButton').addEventListener('click', () => {
  const slots = readSlots();
  const start = slots.at(-1)?.end || '08:00';
  const endMinutes = Math.min(asMinutes(start) + 240, 23 * 60 + 59);
  const end = `${String(Math.floor(endMinutes / 60)).padStart(2,'0')}:${String(endMinutes % 60).padStart(2,'0')}`;
  renderSlots([...slots, { start, end }]);
});
document.querySelectorAll('[data-preset]').forEach(button => button.addEventListener('click', () => renderSlots(presets[button.dataset.preset].map(([start,end]) => ({ start,end })))));
['area','preferredSeat','runTime'].forEach(id => $(`#${id}`).addEventListener('input', updateHero));

let rooms = [], backups = [], step = 0;
const currentRoom = () => rooms.find(room => room.url === $('#area').value);
const roomTitle = url => rooms.find(room => room.url === url)?.title || '未选择';
function options(selector, values, selected, placeholder) {
  const select = $(selector);
  select.replaceChildren();
  if (placeholder) select.add(new Option(placeholder, ''));
  for (const value of values) {
    const option = typeof value === 'string' ? new Option(value,value) : new Option(value.title,value.url);
    select.add(option);
  }
  select.value = selected || '';
  select.disabled = !values.length;
}
function listRooms(url, seat) {
  options('#area', rooms, url, '选择区域');
  options('#preferredSeat', currentRoom()?.seats || [], seat, '选择座号');
  options('#backupArea', rooms, url, '选择区域');
  listBackupSeats();
  showBackups();
  updateHero();
}
function listBackupSeats() {
  const room = rooms.find(item => item.url === $('#backupArea').value);
  options('#backupSeat', room?.seats || [], '', '自动选同一座位');
}
function showBackups() {
  $('#backups').replaceChildren(...backups.map((item,index)=>{
    const row = document.createElement('li');
    row.textContent = roomTitle(item.url)+' · '+(item.seat || '自动选座');
    const remove = document.createElement('button');
    remove.className='text-button';
    remove.textContent='移除';
    remove.onclick=()=>{backups.splice(index,1);showBackups();};
    row.append(remove);
    return row;
  }));
}
function guide(index) {
  step = index;
  document.body.dataset.step = String(index);
  const guided = index > 0;
  document.body.classList.toggle('guiding', guided);
  $('#intro').hidden = $('#nav').hidden = !guided;
  $('.columns .panel').hidden = guided && index !== 1;
  $('.timeline-card').hidden = guided && index !== 2;
  $('.columns .panel:last-child').hidden = guided;
  $('#review').hidden = index !== 3;
  if (!guided) return;
  $('#step').textContent = '0'+index+' / 03';
  $('#question').textContent = ['','选择座位','选择时段','确认计划'][index];
  $('#help').textContent = ['', '登录官网，选到座位图即可。','每段 1–4 小时，不能重叠。','仅保存设置，不提交预约。'][index];
  $('#back').disabled = index === 1 && !state.config.preferredSeat;
  $('#back').textContent = index === 1 ? '返回面板' : '上一步';
  $('#next').textContent = index === 3 ? '保存并进入面板' : '下一步';
  $('#summary').textContent = [roomTitle($('#area').value)+' · '+$('#preferredSeat').value,readSlots().map(item=>item.start+'–'+item.end).join('　'),backups.length ? '备选顺序  '+backups.map(item=>roomTitle(item.url)+' '+(item.seat||'自动选座')).join(' → ') : '仅尝试首选座位'].join('\n');
  $('#question').focus();
  window.scrollTo(0,0);
}
function initGuide() {
  let beforeGuide;
  $('#guide').onclick=()=>{
    beforeGuide = structuredClone(collect());
    guide(1);
  };
  $('#back').onclick=()=>{
    if (step===1) {
      const saved = state.config;
      fill(beforeGuide || saved);
      state.config = saved;
    }
    guide(step-1);
  };
  $('#next').onclick=async()=>{
    if (!$('#preferredSeat').value) return toast('请先选择区域和座号',true);
    if (step===2) {
      const slots=readSlots().sort((left,right)=>left.start.localeCompare(right.start));
      if (!slots.length || slots.some((slot,index)=>{
        const duration=asMinutes(slot.end)-asMinutes(slot.start);
        return !Number.isFinite(duration)||duration<60||duration>240||(index && slot.start<slots[index-1].end);
      })) return toast('请选择不重叠的时段，每段 1 至 4 小时',true);
      renderSlots(slots);
    }
    if (step<3) return guide(step+1);
    try { await save(true); guide(0); toast('已保存，尚未提交预约'); }
    catch(error) { toast(error.message,true); }
  };
  $('#area').onchange=()=>listRooms($('#area').value,'');
  $('#backupArea').onchange=listBackupSeats;
  $('#addBackup').onclick=()=>{
    const url=$('#backupArea').value, seat=$('#backupSeat').value;
    if (!url || (url===$('#area').value && seat && seat===$('#preferredSeat').value)) return toast('请选择其他座位或自动选座',true);
    if (backups.some(item=>item.url===url && (!item.seat || !seat || item.seat===seat))) return toast('这个区域已有相同或自动选座规则',true);
    backups.push({url,seat}); showBackups();
  };
  $('#importRoom').onclick=async()=>{
    $('#importRoom').disabled=$('#next').disabled=true;
    $('#importStatus').textContent='请在 Edge 选择区域';
    try {
      const room=await api('/api/room',{method:'POST'});
      const previous=currentRoom(), seat=$('#preferredSeat').value;
      const existing=rooms.findIndex(item=>item.url===room.url);
      if(existing<0) rooms.push(room); else rooms[existing]=room;
      const primary=seat && previous ? rooms.find(item=>item.url===previous.url) : room;
      listRooms(primary.url,primary.seats.includes(seat)?seat:'');
      $('#backupArea').value=room.url; listBackupSeats();
      $('#importStatus').textContent=room.title+' · '+room.seats.length+' 个座号';
    } catch(error) { $('#importStatus').textContent=error.message; }
    finally { $('#importRoom').disabled=$('#next').disabled=false; }
  };
}
initGuide();
refresh(true);
setInterval(() => refresh(false), 3000);
