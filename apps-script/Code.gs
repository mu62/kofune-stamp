/**
 * KOFUNE SAKE スタンプカード バックエンド (Google Apps Script)
 * 紐づけたスプレッドシートに3シート(sakes / cards / stamps)を自動作成します。
 * スタッフのパスワードは スクリプトプロパティ STAFF_PASS に設定してください(HTMLには含めません)。
 * 最強DBの読み取り用に、スクリプトプロパティ MASTER_DB_ID(省略時は既定のID)を使います。
 * ウェブアプリとしてデプロイ: 実行ユーザー=自分 / アクセス=全員
 */
const TZ = 'Asia/Tokyo';
const SESSION_SEC = 6 * 60 * 60;   // CacheServiceの上限
const TICKET_SEC = 3 * 60 * 60;    // 会計後のQRの有効時間
const DEFAULT_MASTER_DB_ID = '1_UTDgCsjlZcGayWwqxPAqiVso3IDqJWZEwxW54ILOdU';
const DEFAULT_MENU_MASTER_ID = '1wfXNVlI9ALLiHmdttbk2uPoLmdvzqddP0x3Uui7a5fY';
const BREWERS = ['睦', '直', '開'];  // 取り込み対象の醸造家(自社SAKEのみ)

function doPost(e) {
  let out;
  try {
    const p = JSON.parse(e.postData.contents);
    out = route_(p);
  } catch (err) {
    out = {ok: false, error: 'server'};
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}
function doGet() {
  return ContentService.createTextOutput('kofune stamp api').setMimeType(ContentService.MimeType.TEXT);
}

function route_(p) {
  const pub = ['home', 'sakes', 'register', 'card', 'redeem', 'login', 'loginGoogle', 'loginLine'];
  if (pub.indexOf(p.action) < 0 && !isStaff_(p.auth)) return {ok: false, error: 'auth'};
  switch (p.action) {
    case 'home': return home_(String(p.code || ''));
    case 'sakes': return {ok: true, today: today_(), sakes: readSakes_().map(publicSake_)};
    case 'register': return register_();
    case 'card': return card_(String(p.code || ''));
    case 'redeem': return redeem_(String(p.code || ''), String(p.token || ''));
    case 'login': return login_(String(p.password || ''));
    case 'loginGoogle': return (p.link ? linkAccount_ : accountLogin_)('google', verifyGoogle_(String(p.idToken || '')), String(p.code || ''));
    case 'loginLine': return (p.link ? linkAccount_ : accountLogin_)('line', verifyLine_(String(p.authCode || ''), String(p.redirectUri || '')), String(p.code || ''));
    case 'adminSakes': return {ok: true, sakes: readSakes_().map(publicSake_)};
    case 'saveSake': return saveSake_(p.sake);
    case 'candidates': return candidates_();
    case 'importSake': return importSake_(String(p.key || ''), String(p.status || ''));
    case 'createTicket': return createTicket_(p.ids);
    case 'changePass': return changePass_(String(p.password || ''));
  }
  return {ok: false, error: 'unknown'};
}

/* ---------- ユーティリティ ---------- */
function today_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function sheet_(name, header) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.appendRow(header); sh.setFrozenRows(1); }
  return sh;
}
const SAKE_HEAD = ['id', 'name', 'nameEn', 'brewer', 'status', 'photoId', 'note', 'noteEn', 'hidden'];  // status: 空=提供済み(スタンプ可) / next=次回予定
function sakesSheet_() { return sheet_('sakes', SAKE_HEAD); }
function cardsSheet_() { return sheet_('cards', ['code', 'created']); }
function stampsSheet_() { return sheet_('stamps', ['code', 'sakeId', 'date']); }
function cell_(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v == null ? '' : v); }
/* 速くするためのキャッシュ(スクリプトキャッシュ)。書き込みのたびに該当分を消す */
function cacheGet_(key) { try { const v = CacheService.getScriptCache().get(key); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function cachePut_(key, val, sec) { try { CacheService.getScriptCache().put(key, JSON.stringify(val), sec); } catch (e) {} }
function cacheDel_(key) { try { CacheService.getScriptCache().remove(key); } catch (e) {} }
function readSakes_() {
  const hit = cacheGet_('sakes');
  if (hit) return hit;
  const list = readSakesRaw_();
  cachePut_('sakes', list, 600);
  return list;
}
function readSakesRaw_() {
  const rows = sakesSheet_().getDataRange().getValues().slice(1);
  return rows.filter(function (r) { return r[0]; }).map(function (r) {
    return {id: String(r[0]), name: String(r[1]), nameEn: String(r[2] || ''), brewer: String(r[3] || ''), status: String(r[4]) === 'next' ? 'next' : '',
      photoId: String(r[5] || ''), note: String(r[6] || ''), noteEn: String(r[7] || ''), hidden: r[8] === true || String(r[8]) === 'TRUE' || String(r[8]) === '1'};
  });
}
function photoUrl_(id) { return id ? 'https://lh3.googleusercontent.com/d/' + id + '=w600' : ''; }
function publicSake_(m) {
  return {id: m.id, name: m.name, nameEn: m.nameEn || m.name, brewer: m.brewer, status: m.status, note: m.note, noteEn: m.noteEn || m.note, photo: photoUrl_(m.photoId), hidden: m.hidden};
}
function randHex_(n) { let s = ''; while (s.length < n) s += Utilities.getUuid().replace(/-/g, ''); return s.slice(0, n); }
function prop_(k, d) { return PropertiesService.getScriptProperties().getProperty(k) || d; }

/* ---------- お客さん ---------- */
const AL = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode_() { let c = ''; for (let i = 0; i < 10; i++) c += AL.charAt(Math.floor(Math.random() * 32)); return c; }
function register_() {
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const code = newCode_();
    cardsSheet_().appendRow([code, new Date()]);
    return {ok: true, code: code};
  } finally { lock.releaseLock(); }
}
function cardExists_(code) {
  if (!/^[A-Z2-9]{10}$/.test(code)) return false;
  if (cacheGet_('cx_' + code)) return true;
  const ok = !!cardsSheet_().createTextFinder(code).matchEntireCell(true).findNext();
  if (ok) cachePut_('cx_' + code, 1, 21600);
  return ok;
}
function stampsOf_(code) {
  const hit = cacheGet_('st_' + code);
  if (hit) return hit;
  const out = {};
  stampsSheet_().getDataRange().getValues().slice(1).forEach(function (r) { if (String(r[0]) === code) out[String(r[1])] = cell_(r[2]); });
  cachePut_('st_' + code, out, 3600);
  return out;
}
/* 画面表示に必要なもの(SAKE一覧とカード)を1回の通信で返す */
function home_(code) {
  const out = {ok: true, today: today_(), sakes: readSakes_().map(publicSake_), card: null};
  if (code) out.card = card_(code);
  return out;
}
function card_(code) {
  if (!cardExists_(code)) return {ok: false, error: 'not_found'};
  return {ok: true, code: code, stamps: stampsOf_(code)};
}
/* 会計後のQR(1回分)を読み取ると、選ばれたSAKEのスタンプがまとめて押される */
function redeem_(code, token) {
  if (!cardExists_(code)) return {ok: false, error: 'no_card'};
  if (!/^[0-9a-f]{24}$/.test(token)) return {ok: false, error: 'invalid_qr'};
  const cache = CacheService.getScriptCache();
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const raw = cache.get('tk_' + token);
    if (!raw) return {ok: false, error: 'expired'};
    const tk = JSON.parse(raw);
    if (tk.card && tk.card !== code) return {ok: false, error: 'used'};
    if (!tk.card) { tk.card = code; cache.put('tk_' + token, JSON.stringify(tk), TICKET_SEC); }
    const sakes = readSakes_(), t = today_(), st = stampsOf_(code), added = [], already = [];
    tk.ids.forEach(function (id) {
      const m = sakes.filter(function (x) { return x.id === id; })[0];
      if (!m || m.status === 'next') return;
      if (st[id]) { already.push(publicSake_(m)); return; }
      stampsSheet_().appendRow([code, id, t]);
      st[id] = t; added.push(publicSake_(m));
    });
    if (added.length) cacheDel_('st_' + code);
    return {ok: true, added: added, already: already, stamps: st};
  } finally { lock.releaseLock(); }
}

/* ---------- お客さんのログイン(任意。LINE / Google)。復元コードのカードにアカウントを結び付ける ----------
 * 保存するのは各サービスの利用者ID(sub)だけで、名前やメールアドレスは保存しません。
 * スクリプトプロパティ: GOOGLE_CLIENT_ID / LINE_CHANNEL_ID / LINE_CHANNEL_SECRET */
function accountsSheet_() { return sheet_('accounts', ['provider', 'sub', 'code', 'created']); }
function verifyGoogle_(idToken) {
  const cid = prop_('GOOGLE_CLIENT_ID', '');
  if (!cid || !idToken) return '';
  try {
    const r = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), {muteHttpExceptions: true});
    if (r.getResponseCode() !== 200) return '';
    const j = JSON.parse(r.getContentText());
    if (j.aud !== cid || ['accounts.google.com', 'https://accounts.google.com'].indexOf(j.iss) < 0) return '';
    return String(j.sub || '');
  } catch (e) { return ''; }
}
function verifyLine_(authCode, redirectUri) {
  const cid = prop_('LINE_CHANNEL_ID', ''), secret = prop_('LINE_CHANNEL_SECRET', '');
  if (!cid || !secret || !authCode || !redirectUri) return '';
  try {
    const t = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/token', {method: 'post', muteHttpExceptions: true,
      payload: {grant_type: 'authorization_code', code: authCode, redirect_uri: redirectUri, client_id: cid, client_secret: secret}});
    if (t.getResponseCode() !== 200) return '';
    const idt = JSON.parse(t.getContentText()).id_token;
    if (!idt) return '';
    const v = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {method: 'post', muteHttpExceptions: true, payload: {id_token: idt, client_id: cid}});
    if (v.getResponseCode() !== 200) return '';
    return String(JSON.parse(v.getContentText()).sub || '');
  } catch (e) { return ''; }
}
/* 既に結び付いたアカウントならそのカードを返す。初めてなら、いまのカード(あれば)に結び付ける。なければ新しいカードを作る */
function accountLogin_(provider, sub, curCode) {
  if (!sub) return {ok: false, error: 'login_failed'};
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const sh = accountsSheet_();
    const rows = sh.getDataRange().getValues().slice(1);
    for (let i = 0; i < rows.length; i++) if (String(rows[i][0]) === provider && String(rows[i][1]) === 's:' + sub) {
      const own = String(rows[i][2]);
      // ログアウト中に別のカードで押したスタンプを、アカウントのカードへ引き継ぐ
      let merged = 0;
      if (curCode && curCode !== own && cardExists_(curCode)) {
        cacheDel_('st_' + curCode); cacheDel_('st_' + own);
        const mine = stampsOf_(own), cur = stampsOf_(curCode);
        Object.keys(cur).forEach(function (id) { if (!mine[id]) { stampsSheet_().appendRow([own, id, cur[id]]); merged++; } });
        cacheDel_('st_' + own);
      }
      return {ok: true, code: own, linked: false, merged: merged};
    }
    let code = curCode, created = false;
    if (!cardExists_(code)) { code = newCode_(); cardsSheet_().appendRow([code, new Date()]); created = true; }
    sh.appendRow([provider, 's:' + sub, code, new Date()]);  // 数字だけのIDが数値に変換されないよう接頭辞を付ける
    return {ok: true, code: code, linked: !created, created: created};
  } finally { lock.releaseLock(); }
}

/* ログイン中のカードに、もう一つのログイン方法(LINE/Google)を連携する。
 * 連携先にすでに別のカードがあれば、スタンプを今のカードに合算し、そのカードに結び付いていた全アカウントを今のカードへ付け替える */
function linkAccount_(provider, sub, curCode) {
  if (!sub) return {ok: false, error: 'login_failed'};
  if (!cardExists_(curCode)) return {ok: false, error: 'no_card'};
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const sh = accountsSheet_();
    const rows = sh.getDataRange().getValues().slice(1);
    let own = '';
    for (let i = 0; i < rows.length; i++) if (String(rows[i][0]) === provider && String(rows[i][1]) === 's:' + sub) own = String(rows[i][2]);
    if (!own) { sh.appendRow([provider, 's:' + sub, curCode, new Date()]); return {ok: true, code: curCode, merged: 0}; }
    if (own === curCode) return {ok: true, code: curCode, merged: 0};
    let merged = 0;
    cacheDel_('st_' + curCode); cacheDel_('st_' + own);
    const mine = stampsOf_(curCode), other = stampsOf_(own);
    Object.keys(other).forEach(function (id) { if (!mine[id]) { stampsSheet_().appendRow([curCode, id, other[id]]); merged++; } });
    for (let i = 0; i < rows.length; i++) if (String(rows[i][2]) === own) sh.getRange(i + 2, 3).setValue(curCode);
    cacheDel_('st_' + curCode);
    return {ok: true, code: curCode, merged: merged};
  } finally { lock.releaseLock(); }
}

/* 初回だけ、Apps Scriptの画面でこの関数を選んで「実行」し、外部サービス接続(LINE/Google)の承認をします */
function authorizeExternal() {
  UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=test', {muteHttpExceptions: true});
  Logger.log('ok');
}

/* ---------- スタッフ ---------- */
function login_(password) {
  const pass = PropertiesService.getScriptProperties().getProperty('STAFF_PASS');
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('fails') || 0);   // 総当たり対策: 失敗が続いたら1分間ロック
  if (fails >= 5) return {ok: false, error: 'locked'};
  if (!pass || password !== pass) { cache.put('fails', String(fails + 1), 60); return {ok: false, error: 'bad_password'}; }
  const token = randHex_(40);
  cache.put('sess_' + token, '1', SESSION_SEC);
  return {ok: true, auth: token};
}
function isStaff_(auth) { return !!auth && !!CacheService.getScriptCache().get('sess_' + String(auth)); }
function changePass_(password) {
  if (password.length < 8) return {ok: false, error: 'weak'};
  PropertiesService.getScriptProperties().setProperty('STAFF_PASS', password);
  return {ok: true};
}
function createTicket_(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 30) return {ok: false, error: 'invalid'};
  const valid = readSakes_().map(function (m) { return m.id; });
  const use = ids.map(String).filter(function (id) { return valid.indexOf(id) >= 0; });
  if (!use.length) return {ok: false, error: 'invalid'};
  const token = randHex_(24);
  CacheService.getScriptCache().put('tk_' + token, JSON.stringify({ids: use, card: ''}), TICKET_SEC);
  return {ok: true, token: token, minutes: TICKET_SEC / 60};
}

/* ---------- 写真 ---------- */
function photoFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('PHOTO_FOLDER');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const f = DriveApp.createFolder('KOFUNEスタンプカード写真');
  f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  props.setProperty('PHOTO_FOLDER', f.getId());
  return f;
}
function savePhoto_(dataUrl) {
  const m = /^data:(image\/[a-z+]+);base64,(.+)$/.exec(dataUrl || '');
  if (!m) return '';
  const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], 'sake-' + Date.now() + '.jpg');
  const file = photoFolder_().createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file.getId();
}
/* 最強DBの画像(非公開)をアプリ用フォルダにコピーして公開リンク化。元のファイルは公開しない */
function copyPhoto_(srcId, name) {
  if (!srcId) return '';
  try {
    const copy = DriveApp.getFileById(srcId).makeCopy('sake-' + name, photoFolder_());
    copy.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    return copy.getId();
  } catch (e) { return ''; }
}

/* ---------- SAKEの登録 ---------- */
function writeSake_(sh, idx, rec) {
  if (idx < 0) sh.appendRow(rec); else sh.getRange(idx + 1, 1, 1, rec.length).setValues([rec]);
}
function saveSake_(m) {
  if (!m || !m.name) return {ok: false, error: 'invalid'};
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const sh = sakesSheet_();
    const id = String(m.id).replace(/[^\w\u3040-\u30ff\u4e00-\u9fff-]/g, '').slice(0, 40);
    if (!id) return {ok: false, error: 'invalid'};
    const rows = sh.getDataRange().getValues();
    let idx = -1;
    for (let i = 1; i < rows.length; i++) if (String(rows[i][0]) === id) { idx = i; break; }
    const oldPhoto = idx < 0 ? '' : String(rows[idx][5] || '');
    const photoId = m.photoData ? savePhoto_(m.photoData) : oldPhoto;
    const rec = [id, String(m.name).slice(0, 80), String(m.nameEn || '').slice(0, 80), String(m.brewer || '').slice(0, 40), m.status === 'next' ? 'next' : '',
      photoId, String(m.note || '').slice(0, 600), String(m.noteEn || '').slice(0, 1200), m.hidden ? 'TRUE' : ''];
    writeSake_(sh, idx, rec);
    cacheDel_('sakes');
    return {ok: true};
  } finally { lock.releaseLock(); }
}

/* ---------- 最強DBからの取り込み ---------- */
function readMaster_() {
  const sh = SpreadsheetApp.openById(prop_('MASTER_DB_ID', DEFAULT_MASTER_DB_ID)).getSheetByName('Products');
  const v = sh.getDataRange().getValues(), h = v[0].map(String);
  const c = function (n) { return h.indexOf(n); };
  const ix = {id: c('商品ID'), name: c('商品名'), brewer: c('醸造家'), cap: c('容量(ml)'), note: c('商品説明'), img: c('画像URL')};
  const menu = {};
  try {  // 英語名・英語説明・日本語名は、あればメニューマスターから補う(読むだけ)
    const mv = SpreadsheetApp.openById(prop_('MENU_MASTER_ID', DEFAULT_MENU_MASTER_ID)).getSheetByName('items').getDataRange().getValues();
    const mh = mv[0].map(String), g = function (n) { return mh.indexOf(n); };
    mv.slice(1).forEach(function (r) { if (r[g('product_id')]) menu[String(r[g('product_id')])] = {name: String(r[g('name')] || ''), nameEn: String(r[g('name_en')] || ''), noteEn: String(r[g('description_en')] || '')}; });
  } catch (e) {}
  const out = [];
  v.slice(1).forEach(function (r) {
    const pid = String(r[ix.id] || '');
    if (!pid || String(r[ix.cap]) !== '750' || BREWERS.indexOf(String(r[ix.brewer])) < 0) return;
    const note = String(r[ix.note] || '').trim();
    if (!note) return;  // 説明文がまだ無い銘柄は候補に出さない
    const full = String(r[ix.name] || ''), by = / by (.+)$/.exec(full), mm = menu[pid] || {};
    const img = /\/d\/([^\/?]+)/.exec(String(r[ix.img] || ''));
    out.push({key: pid.split('_')[0], name: mm.name || full.replace(/ by .+$/, ''), nameEn: mm.nameEn || full.replace(/ by .+$/, ''),
      brewer: by ? by[1] : '', note: note, noteEn: mm.noteEn || '', srcPhoto: img ? img[1] : ''});
  });
  return out;
}
function candidates_() {
  let list;
  try { list = readMaster_(); } catch (e) { return {ok: false, error: 'master'}; }
  const have = readSakes_().map(function (m) { return m.id; });
  return {ok: true, items: list.filter(function (x) { return have.indexOf(x.key) < 0; }).map(function (x) { return {key: x.key, name: x.name, nameEn: x.nameEn, brewer: x.brewer, note: x.note, hasPhoto: !!x.srcPhoto}; })};
}
function importSake_(key, status) {
  if (!key) return {ok: false, error: 'invalid'};
  let item;
  try { item = readMaster_().filter(function (x) { return x.key === key; })[0]; } catch (e) { return {ok: false, error: 'master'}; }
  if (!item) return {ok: false, error: 'not_found'};
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    if (readSakes_().some(function (m) { return m.id === key; })) return {ok: false, error: 'exists'};
    writeSake_(sakesSheet_(), -1, [key, item.name.slice(0, 80), item.nameEn.slice(0, 80), item.brewer, status === 'next' ? 'next' : '', copyPhoto_(item.srcPhoto, key), item.note.slice(0, 600), item.noteEn.slice(0, 1200), '']);
    cacheDel_('sakes');
    return {ok: true};
  } finally { lock.releaseLock(); }
}
