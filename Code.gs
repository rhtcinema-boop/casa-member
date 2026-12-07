// 本番用（Apps Script）。この後ろに core.js の中身をつなげて1つのファイルとして入れる（tools なしで gas.txt を作る: cat Code.gs core.js）。
// スプレッドシートの「settings」タブに2つ入れる（A列=名前、B列=値）:
//   STAFF_PASS      … スタッフ用の合言葉
//   LINE_CHANNEL_ID … LINEログイン チャネルのID（お客さんの本人確認に使う）
var SHEET_ID = '1aAsmATpkrmPJwPaqIIisadBB3bN8aKENKeIvLp1gLBQ';

var COLS = {
  members: ['userId', 'no', 'name', 'chips', 'stamps', 'visits', 'lastStamp', 'createdAt', 'phone', 'bounty', 'staff'],
  rewards: ['id', 'userId', 'title', 'issuedAt', 'usedAt'],
  log: ['at', 'staff', 'no', 'type', 'amount', 'note'],
  visits: ['id', 'no', 'kind', 'inAt', 'outAt', 'buyin', 'out', 'bounty', 'staff'],
  settings: ['key', 'value']
};

// 店ごとにタブを分ける（渋谷は members、札幌は members_sapporo）。settings だけは共通。
var STORES = { '': '', 'sapporo': '_sapporo' };
var SUFFIX = '';
function sheet_(name) {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var tab = name === 'settings' ? name : name + SUFFIX;
  var sh = ss.getSheetByName(tab);
  if (!sh) { sh = ss.insertSheet(tab); sh.appendRow(COLS[name]); }
  return sh;
}
function read_(name) {
  var v = sheet_(name).getDataRange().getDisplayValues(), out = [];
  for (var i = 1; i < v.length; i++) {
    var o = {};
    for (var c = 0; c < COLS[name].length; c++) o[COLS[name][c]] = v[i][c];
    out.push(o);
  }
  return out;
}
function write_(name, rows) {
  var sh = sheet_(name), cols = COLS[name];
  var data = rows.map(function (r) { return cols.map(function (c) { return r[c] == null ? '' : r[c]; }); });
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).clearContent();
  // 文字のまま入れる（電話番号の先頭0や日付が勝手に変換されないように）
  if (data.length) sh.getRange(2, 1, data.length, cols.length).setNumberFormat('@').setValues(data);
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var req = JSON.parse(e.postData.contents);
    var st = String(req.store || '');
    if (!STORES.hasOwnProperty(st)) throw new Error('店の指定が違います');
    SUFFIX = STORES[st];
    var set = {};
    read_('settings').forEach(function (r) { set[r.key] = String(r.value); });
    var ctx = {
      now: new Date().toISOString(),
      today: Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'),
      userId: '', name: '',
      isStaff: !!req.pass && String(req.pass) === (set['STAFF_PASS' + SUFFIX] || set.STAFF_PASS)
    };
    if (req.idToken) { // LINE に問い合わせて本人か確かめる
      var r = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {
        method: 'post', muteHttpExceptions: true,
        payload: { id_token: req.idToken, client_id: set.LINE_CHANNEL_ID }
      });
      var j = JSON.parse(r.getContentText());
      if (j.sub) { ctx.userId = j.sub; ctx.name = j.name || ''; }
    }
    var db = {
      load: function () { return { members: read_('members'), rewards: read_('rewards') }; },
      visits: function () { return read_('visits'); }, // 在店・来店・退店の時だけ呼ばれる
      save: function (d) { write_('members', d.members); write_('rewards', d.rewards); if (d.visits) write_('visits', d.visits); },
      history: function (no, n) { // 新しい順に n 件
        var v = sheet_('log').getDataRange().getValues(), out = [];
        for (var i = v.length - 1; i >= 1 && out.length < n; i--) {
          if (Number(v[i][2]) !== Number(no)) continue;
          var o = {};
          for (var c = 0; c < COLS.log.length; c++) o[COLS.log[c]] = v[i][c] instanceof Date ? v[i][c].toISOString() : v[i][c];
          out.push(o);
        }
        return out;
      },
      recent: function (n) { // 店全体の履歴を新しい順に n 件
        var v = sheet_('log').getDataRange().getValues(), out = [];
        for (var i = v.length - 1; i >= 1 && out.length < n; i--) {
          var o = {};
          for (var c = 0; c < COLS.log.length; c++) o[COLS.log[c]] = v[i][c] instanceof Date ? v[i][c].toISOString() : v[i][c];
          out.push(o);
        }
        return out;
      },
      // スタッフ共通のチップ残高は settings の STAFF_POOL（札幌は STAFF_POOL_sapporo）。空なら最初の数
      pool: function () { return set.hasOwnProperty('STAFF_POOL' + SUFFIX) ? set['STAFF_POOL' + SUFFIX] : ''; },
      setPool: function (n) {
        var key = 'STAFF_POOL' + SUFFIX, sh = sheet_('settings'), v = sh.getDataRange().getValues();
        for (var i = 1; i < v.length; i++) if (String(v[i][0]) === key) { sh.getRange(i + 1, 2).setValue(n); set[key] = String(n); return; }
        sh.appendRow([key, n]); set[key] = String(n);
      },
      log: function (x) { sheet_('log').appendRow(COLS.log.map(function (c) { return x[c] == null ? '' : x[c]; })); }
    };
    return json_({ ok: true, data: casaHandle(req, db, ctx) });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  } finally {
    lock.releaseLock();
  }
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// 初回の許可用。エディタから1回だけ実行する。
function setup() { ['members', 'rewards', 'log', 'settings'].forEach(sheet_); UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', { method: 'post', muteHttpExceptions: true, payload: { id_token: 'x', client_id: 'x' } }); }
