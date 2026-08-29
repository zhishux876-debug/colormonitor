/**
 * 管理画面。**Apps Script 自身が返す。**
 *
 *   <WEBAPP_URL>?action=admin
 *
 * 静的HTMLで別に置かない理由:
 *  - 置き場所（GitHub Pages）に管理画面を公開したくない
 *  - URL と管理キーを毎回入力させたくない（URL はこの画面自身が知っている）
 *  - スマホから開けること。施主は PC を開かない日がある
 *
 * 守り:
 *  - 画面を出すだけなら誰でも開けるが、**中身は管理キーを入れるまで何も返さない。**
 *  - 状態を変える操作はすべて POST。GET では何も変わらない
 *  - すべての更新は ScriptLock の中で、version を照合してから行う
 *    （画面を開いたまま放置して、その間に予約が入った場合に上書きしないため）
 */

/* ------------------------------------------------------------------ *
 * ルーティング（Code.gs から呼ばれる）
 * ------------------------------------------------------------------ */

function handleAdminGet_(e) {
  const action = String((e && e.parameter && e.parameter.action) || '');
  if (action === 'admin') return adminPage_();
  return null;
}

function handleAdminPost_(e) {
  const p = (e && e.parameter) || {};
  const action = String(p.action || '');
  if (action.indexOf('admin') !== 0 || action === 'admin') return null;
  if (!verifyKey_(p.key)) return jsonOut_({ ok: false, error: 'unauthorized' });

  const lock = LockService.getScriptLock();
  try { lock.waitLock(15000); } catch (err) { return jsonOut_({ ok: false, error: 'busy' }); }
  try {
    if (action === 'adminList') return jsonOut_(adminList_(String(p.month || '')));
    if (action === 'adminAdd') return jsonOut_(adminAdd_(p));
    if (action === 'adminSet') return jsonOut_(adminSet_(p));
    if (action === 'adminCancel') return jsonOut_(adminCancel_(p));
    if (action === 'adminDelete') return jsonOut_(adminDelete_(p));
    return jsonOut_({ ok: false, error: 'unsupported_action' });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ *
 * 操作
 * ------------------------------------------------------------------ */

/** その月の枠を全部返す。**管理画面なので予約者名も返す。** */
function adminList_(month) {
  const rows = readSlots_B().filter(s => !month || fmtDate_(s['日付']).slice(0, 7) === month);
  const now = new Date();
  return {
    ok: true,
    month: month,
    publishAt: month ? Utilities.formatDate(publishAtFor_(month + '-01'), B_TZ, 'yyyy-MM-dd HH:mm') : '',
    slots: rows.map(s => ({
      slotId: s['枠ID'],
      date: fmtDate_(s['日付']),
      time: timeOf_(s),
      state: String(s['状態'] || ST.open),
      publish: String(s['公開'] || PUB.auto),
      code: String(s['表示番号'] || ''),
      name: String(s['予約者名'] || ''),
      holdUntil: s['保持期限'] ? Utilities.formatDate(new Date(s['保持期限']), B_TZ, 'M/d HH:mm') : '',
      expired: String(s['状態']) === ST.hold && expired_(s),
      shown: isPublished_(s) && String(s['状態'] || ST.open) === ST.open && startOf_(s) > now,
      version: Number(s['version'] || 0)
    })).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))
  };
}

/**
 * 枠を足す。**同じ日時が既にあれば飛ばす（冪等）。**
 * 同じ月を2回作っても重複しないし、既にある予約を壊さない。
 */
function adminAdd_(p) {
  let want;
  try { want = JSON.parse(p.slots || '[]'); } catch (e) { return { ok: false, error: 'invalid_json' }; }
  if (!Array.isArray(want) || !want.length) return { ok: false, error: 'no_slots' };
  if (want.length > 200) return { ok: false, error: 'too_many' };

  const sheet = bookingSheet_();
  const existing = {};
  readSlots_B().forEach(s => { existing[fmtDate_(s['日付']) + ' ' + timeOf_(s)] = true; });

  const publish = [PUB.auto, PUB.now, PUB.never].indexOf(String(p.publish)) === -1
    ? PUB.auto : String(p.publish);
  const idx = headerIndex_(sheet);
  const added = [];
  const skipped = [];

  want.forEach(w => {
    const date = String(w.date || '').trim();
    const time = String(w.time || '').trim();
    if (!isDate_(date) || !isTime_(time)) { skipped.push(date + ' ' + time + '（書式）'); return; }
    if (existing[date + ' ' + time]) { skipped.push(date + ' ' + time + '（既にある）'); return; }
    existing[date + ' ' + time] = true;

    const row = new Array(Object.keys(idx).length).fill('');
    row[idx['枠ID']] = 's' + date.replace(/-/g, '').slice(2) + '-' + time.replace(':', '') + '-' + randomHex_(2);
    row[idx['日付']] = new Date(date + 'T00:00:00+09:00');
    row[idx['時刻']] = time;               // 文字列のまま入れる（時刻値へ変換させない）
    row[idx['状態']] = ST.open;
    row[idx['公開']] = publish;
    row[idx['version']] = 0;
    row[idx['更新日時']] = new Date();
    sheet.appendRow(row);
    added.push(date + ' ' + time);
  });

  // 「時刻」列を文字列書式に固定しておく（あとから手で打っても崩れないように）
  try { sheet.getRange(2, idx['時刻'] + 1, Math.max(sheet.getMaxRows() - 1, 1), 1).setNumberFormat('@'); } catch (e) {}
  return { ok: true, added: added, skipped: skipped };
}

/** 状態か公開を変える。**予約の入っている枠は状態を触らせない。** */
function adminSet_(p) {
  const found = findSlot_(String(p.slotId || ''));
  if (!found) return { ok: false, error: 'slot_not_found' };
  const slot = found.slot;
  if (Number(p.version) !== Number(slot['version'] || 0)) {
    return { ok: false, error: 'stale', current: Number(slot['version'] || 0) };
  }

  const patch = {};
  if (p.state) {
    const state = String(p.state);
    if ([ST.open, ST.closed].indexOf(state) === -1) return { ok: false, error: 'bad_state' };
    // 仮予約・確定は「取消」を通す。ここでは変えさせない
    if ([ST.hold, ST.booked].indexOf(String(slot['状態'])) !== -1) {
      return { ok: false, error: 'has_booking' };
    }
    patch['状態'] = state;
  }
  if (p.publish) {
    const publish = String(p.publish);
    if ([PUB.auto, PUB.now, PUB.never].indexOf(publish) === -1) return { ok: false, error: 'bad_publish' };
    patch['公開'] = publish;
  }
  if (!Object.keys(patch).length) return { ok: false, error: 'nothing_to_do' };

  writeRow_(found, patch, '');
  return { ok: true };
}

/** 予約を取り消して枠を空きへ戻す。**履歴には残す。** */
function adminCancel_(p) {
  const found = findSlot_(String(p.slotId || ''));
  if (!found) return { ok: false, error: 'slot_not_found' };
  const slot = found.slot;
  if (Number(p.version) !== Number(slot['version'] || 0)) {
    return { ok: false, error: 'stale', current: Number(slot['version'] || 0) };
  }
  if ([ST.hold, ST.booked].indexOf(String(slot['状態'])) === -1) {
    return { ok: false, error: 'no_booking' };
  }
  // **過ぎた枠は空きに戻さない。** 戻すと過去の日付が受付可能に見える
  const reason = '管理画面から取消' + (p.reason ? '：' + String(p.reason).slice(0, 100) : '');
  releaseRow_(found, reason);
  if (startOf_(slot) <= new Date()) {
    writeRow_(findSlot_(String(p.slotId)), { '状態': ST.closed }, '');
  }
  return { ok: true };
}

/** 枠そのものを消す。**予約が付いていたものは消さない**（履歴との対応が切れる）。 */
function adminDelete_(p) {
  const found = findSlot_(String(p.slotId || ''));
  if (!found) return { ok: false, error: 'slot_not_found' };
  const slot = found.slot;
  if (Number(p.version) !== Number(slot['version'] || 0)) {
    return { ok: false, error: 'stale', current: Number(slot['version'] || 0) };
  }
  if ([ST.hold, ST.booked].indexOf(String(slot['状態'])) !== -1) return { ok: false, error: 'has_booking' };
  // **枠行の「予約ID」を見るだけでは足りない。** 取消のときに消しているので、
  // 一度予約が入って取り消された枠が、そのまま消せてしまう（テストで検出）。
  // 履歴に残っている枠を消すと、予約履歴からの参照が切れる
  if (slot['予約ID'] || hasHistory_(String(slot['枠ID']))) return { ok: false, error: 'has_history' };
  found.sheet.deleteRow(found.row);
  return { ok: true };
}

/** その枠IDが予約履歴に出てくるか。 */
function hasHistory_(slotId) {
  if (!slotId) return false;
  const sheet = book_().getSheetByName(BOOKING_LOG);
  if (!sheet || sheet.getLastRow() < 2) return false;
  const head = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(v => String(v).trim());
  const col = head.indexOf('枠ID');
  if (col === -1) return false;
  return sheet.getRange(2, col + 1, sheet.getLastRow() - 1, 1).getValues()
    .some(r => String(r[0]) === slotId);
}

function isDate_(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s); }
function isTime_(s) { return /^\d{2}:\d{2}$/.test(s); }

/* ------------------------------------------------------------------ *
 * 画面
 * ------------------------------------------------------------------ */

function adminPage_() {
  const url = webappUrl_();
  const html =
'<!doctype html><meta charset="utf-8">' +
'<meta name="viewport" content="width=device-width,initial-scale=1">' +
'<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">' +
'<title>予約枠の管理｜hikari hitoiro</title>' +
'<style>' + adminCss_() + '</style>' +
'<main>' +
'<h1>予約枠の管理</h1>' +

'<section id="gate"><p>管理キーを入れてください。</p>' +
'<input id="key" type="password" autocomplete="current-password" placeholder="管理キー">' +
'<button id="enter" class="primary">開く</button>' +
'<p class="msg" id="gateMsg"></p></section>' +

'<section id="app" hidden>' +
'<div class="bar"><button id="prevM" class="ghost">←</button>' +
'<strong id="label"></strong>' +
'<button id="nextM" class="ghost">→</button></div>' +
'<p class="note" id="publishNote"></p>' +

'<details id="adder"><summary>この月に枠を追加する</summary>' +
'<p class="note">曜日と時刻を選ぶと、その月の該当日すべてに枠を作ります。' +
'<strong>既にある日時は飛ばす</strong>ので、何度押しても重複しません。</p>' +
'<div class="wd" id="wd"></div>' +
'<label>時刻（カンマ区切り）<input id="times" value="10:00, 13:00" inputmode="numeric"></label>' +
'<label>公開<select id="pub">' +
'<option value="自動">自動（公開日が来たら出す）</option>' +
'<option value="即時">即時（すぐ出す）</option>' +
'<option value="なし">なし（出さない）</option>' +
'</select></label>' +
'<button id="add" class="primary">この条件で追加する</button>' +
'<div class="row2"><input id="oneDate" type="date"><input id="oneTime" type="time" value="10:00">' +
'<button id="addOne" class="ghost">1件だけ追加</button></div>' +
'</details>' +

'<p class="msg" id="msg"></p>' +
'<div id="list"></div>' +
'</section></main>' +
'<script>' + adminJs_(url) + '</script>';

  return HtmlService.createHtmlOutput(html)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setTitle('予約枠の管理')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);   // DENY は存在しない値
}

function adminCss_() {
  return 'body{margin:0;padding:20px 16px 60px;background:#fbf8f4;color:#34302e;line-height:1.7;' +
    'font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Yu Gothic",sans-serif}' +
    'main{max-width:680px;margin:auto}h1{font-size:1.35rem;margin:0 0 18px}' +
    'input,select,button{font:inherit}' +
    'input,select{width:100%;min-height:48px;padding:10px 12px;border:1px solid #ded5ce;' +
    'border-radius:10px;background:#fff;color:#34302e;box-sizing:border-box}' +
    'label{display:block;margin:14px 0 0;font-size:.85rem;color:#706965}' +
    'button{min-height:48px;padding:10px 18px;border:0;border-radius:999px;cursor:pointer}' +
    'button.primary{background:#34302e;color:#fff;width:100%;margin-top:16px}' +
    'button.ghost{background:#fff;border:1px solid #ded5ce;color:#34302e}' +
    'button:disabled{opacity:.4;cursor:not-allowed}' +
    '.bar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:18px 0 6px}' +
    '.bar button{min-width:56px}.bar strong{font-size:1.1rem}' +
    '.note{font-size:.82rem;color:#706965;margin:4px 0 14px}' +
    '.msg{min-height:1.6em;font-size:.9rem}' +
    '.msg.err{color:#a8323f}.msg.ok{color:#2f6b46}' +
    'details{background:#fff;border:1px solid #ded5ce;border-radius:16px;padding:14px 16px;margin:10px 0 20px}' +
    'summary{cursor:pointer;font-weight:700}' +
    '.wd{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}' +
    '.wd button{min-height:44px;padding:8px 14px;border:1px solid #ded5ce;background:#fff}' +
    '.wd button[aria-pressed="true"]{background:#34302e;color:#fff;border-color:#34302e}' +
    '.row2{display:flex;gap:8px;margin-top:14px;align-items:center;flex-wrap:wrap}' +
    '.row2 input{flex:1 1 130px;width:auto}.row2 button{flex:0 0 auto}' +
    '.slot{background:#fff;border:1px solid #ded5ce;border-radius:14px;padding:12px 14px;margin-bottom:10px}' +
    '.slot .head{display:flex;justify-content:space-between;gap:10px;align-items:baseline}' +
    '.slot .when{font-size:1.05rem;font-weight:700}' +
    '.tag{font-size:.75rem;padding:2px 10px;border-radius:999px;border:1px solid #ded5ce}' +
    '.t-open{background:#eef5ef;border-color:#bcd8c4}.t-hold{background:#fdf3e3;border-color:#e6cf9e}' +
    '.t-booked{background:#34302e;color:#fff;border-color:#34302e}.t-closed{background:#f1ecea;color:#706965}' +
    '.who{font-size:.85rem;color:#706965;margin-top:4px}' +
    '.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}' +
    '.acts button{min-height:44px;font-size:.85rem;padding:6px 14px}' +
    '.hidden-note{font-size:.78rem;color:#a08c7d;margin-top:6px}';
}

function adminJs_(url) {
  return "(()=>{const API=" + JSON.stringify(url) + ";" + [
    "const $=i=>document.getElementById(i);let KEY='',month=new Date(),busy=false;",
    "const wdNames=['日','月','火','水','木','金','土'];const picked={};",
    "function ym(d){return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')}",
    "function say(el,t,cls){el.textContent=t;el.className='msg'+(cls?' '+cls:'')}",
    "async function call(action,extra){",
    "  const body=new URLSearchParams(Object.assign({action:action,key:KEY},extra||{}));",
    "  const r=await fetch(API,{method:'POST',body:body});const d=await r.json();",
    "  if(!d.ok)throw new Error(d.error||'unknown');return d}",
    "$('enter').addEventListener('click',async()=>{",
    "  KEY=$('key').value.trim();if(!KEY)return;",
    "  say($('gateMsg'),'確認中…');",
    "  try{await call('adminList',{month:ym(month)});$('gate').hidden=true;$('app').hidden=false;draw()}",
    "  catch(e){KEY='';say($('gateMsg'),e.message==='unauthorized'?'管理キーが違います':('つながりません：'+e.message),'err')}});",
    "$('key').addEventListener('keydown',e=>{if(e.key==='Enter')$('enter').click()});",
    "wdNames.forEach((n,i)=>{const b=document.createElement('button');b.type='button';b.textContent=n;",
    "  b.setAttribute('aria-pressed','false');",
    "  b.addEventListener('click',()=>{picked[i]=!picked[i];b.setAttribute('aria-pressed',picked[i]?'true':'false')});",
    "  $('wd').append(b)});",
    "$('prevM').addEventListener('click',()=>{month.setMonth(month.getMonth()-1);draw()});",
    "$('nextM').addEventListener('click',()=>{month.setMonth(month.getMonth()+1);draw()});",
    "async function draw(){",
    "  if(busy)return;busy=true;$('label').textContent=month.getFullYear()+'年 '+(month.getMonth()+1)+'月';",
    "  try{const d=await call('adminList',{month:ym(month)});",
    "    $('publishNote').textContent='この月の枠は '+d.publishAt+' に自動で公開されます（公開＝自動の枠）。';",
    "    render(d.slots);say($('msg'),'')}",
    "  catch(e){say($('msg'),'読み込めません：'+e.message,'err')}finally{busy=false}}",
    "function render(slots){",
    "  const box=$('list');box.replaceChildren();",
    "  if(!slots.length){const p=document.createElement('p');p.className='note';",
    "    p.textContent='この月にはまだ枠がありません。上の「この月に枠を追加する」から作れます。';box.append(p);return}",
    "  slots.forEach(s=>{",
    "    const el=document.createElement('div');el.className='slot';",
    "    const head=document.createElement('div');head.className='head';",
    "    const when=document.createElement('span');when.className='when';",
    "    const d=new Date(s.date+'T00:00:00');",
    "    when.textContent=(d.getMonth()+1)+'/'+d.getDate()+'('+wdNames[d.getDay()]+') '+s.time;",
    "    const tag=document.createElement('span');",
    "    const cls={'空き':'t-open','仮予約':'t-hold','確定':'t-booked','受付なし':'t-closed','無効':'t-closed'};",
    "    tag.className='tag '+(cls[s.state]||'');tag.textContent=s.expired?'仮予約（期限切れ）':s.state;",
    "    head.append(when,tag);el.append(head);",
    "    if(s.name||s.code){const w=document.createElement('div');w.className='who';",
    "      w.textContent=[s.code?'受付番号 '+s.code:'',s.name?s.name+' 様':'',s.holdUntil?'期限 '+s.holdUntil:''].filter(Boolean).join('　');",
    "      el.append(w)}",
    "    if(s.state==='空き'&&!s.shown){const n=document.createElement('div');n.className='hidden-note';",
    "      n.textContent='公開：'+s.publish+'（いまサイトには出ていません）';el.append(n)}",
    "    const acts=document.createElement('div');acts.className='acts';",
    "    const act=(text,fn)=>{const b=document.createElement('button');b.type='button';b.className='ghost';",
    "      b.textContent=text;b.addEventListener('click',()=>fn(b));acts.append(b)};",
    "    if(s.state==='空き'){",
    "      act('受付を止める',b=>run(b,'adminSet',{slotId:s.slotId,version:s.version,state:'受付なし'}));",
    "      if(s.publish!=='即時')act('すぐ公開',b=>run(b,'adminSet',{slotId:s.slotId,version:s.version,publish:'即時'}));",
    "      if(s.publish!=='なし')act('出さない',b=>run(b,'adminSet',{slotId:s.slotId,version:s.version,publish:'なし'}));",
    "      act('この枠を消す',b=>{if(confirm('この枠を消しますか？'))run(b,'adminDelete',{slotId:s.slotId,version:s.version})});",
    "    }else if(s.state==='受付なし'){",
    "      act('受付を再開',b=>run(b,'adminSet',{slotId:s.slotId,version:s.version,state:'空き'}));",
    "      act('この枠を消す',b=>{if(confirm('この枠を消しますか？'))run(b,'adminDelete',{slotId:s.slotId,version:s.version})});",
    "    }else{",
    "      act('予約を取り消す',b=>{if(confirm((s.name||'この予約')+' を取り消して、枠を空きに戻しますか？'))",
    "        run(b,'adminCancel',{slotId:s.slotId,version:s.version})});}",
    "    el.append(acts);box.append(el)})}",
    "async function run(btn,action,extra){",
    "  btn.disabled=true;say($('msg'),'処理中…');",
    "  try{await call(action,extra);say($('msg'),'変更しました','ok');await draw()}",
    "  catch(e){btn.disabled=false;",
    "    const m={stale:'ほかで変更されています。読み直します',has_booking:'予約が入っているので変えられません（先に取り消してください）',",
    "      has_history:'予約の履歴があるので消せません。「受付を止める」を使ってください',",
    "      no_booking:'この枠に予約はありません',busy:'混み合っています。少し待ってください'};",
    "    say($('msg'),m[e.message]||('できませんでした：'+e.message),'err');",
    "    if(e.message==='stale')draw()}}",
    "function times(){return $('times').value.split(',').map(s=>s.trim()).filter(Boolean)",
    "  .map(t=>{const m=t.match(/^(\\d{1,2}):(\\d{2})$/);return m?('0'+m[1]).slice(-2)+':'+m[2]:null}).filter(Boolean)}",
    "$('add').addEventListener('click',async b=>{",
    "  const wds=Object.keys(picked).filter(k=>picked[k]).map(Number);",
    "  const ts=times();",
    "  if(!wds.length)return say($('msg'),'曜日を選んでください','err');",
    "  if(!ts.length)return say($('msg'),'時刻の書き方を確かめてください（例 10:00, 13:00）','err');",
    "  const y=month.getFullYear(),m=month.getMonth(),last=new Date(y,m+1,0).getDate(),want=[];",
    "  for(let n=1;n<=last;n++){const d=new Date(y,m,n);if(wds.indexOf(d.getDay())===-1)continue;",
    "    const iso=y+'-'+String(m+1).padStart(2,'0')+'-'+String(n).padStart(2,'0');",
    "    ts.forEach(t=>want.push({date:iso,time:t}))}",
    "  await addSlots(want)});",
    "$('addOne').addEventListener('click',async()=>{",
    "  const d=$('oneDate').value,t=$('oneTime').value;",
    "  if(!d||!t)return say($('msg'),'日付と時刻を入れてください','err');",
    "  await addSlots([{date:d,time:t.slice(0,5)}])});",
    "async function addSlots(want){",
    "  say($('msg'),'追加しています…');",
    "  try{const d=await call('adminAdd',{slots:JSON.stringify(want),publish:$('pub').value});",
    "    say($('msg'),d.added.length+'件を追加しました'+(d.skipped.length?'（'+d.skipped.length+'件は既にあるため飛ばしました）':''),'ok');",
    "    await draw()}",
    "  catch(e){say($('msg'),'追加できませんでした：'+e.message,'err')}}",
    "})();"
  ].join("");
}
