// 会員証の計算ルール。
// ブラウザの試し用（demo）と Apps Script（本番）で、このファイルをそのまま両方に入れて使う。

var CASA_RULES = {
  // 退店の時に、預入チップを「アウト − 総イン」だけ増減させる（2026-11-24 オーナー指定）
  chipOnLeave: true,
  // スタッフは全員で1つのチップ残高を使う。最初（と戻した時）の残高（2026-12-08 オーナー「スタッフ全員で 50,000 点使用まで」）
  staffPoolStart: 50000,
  goal: 10, // スタンプ何個で1枚たまるか
  // 何個目で特典が出るか（2026-11-22 オーナー指定）
  milestones: [
    { at: 3, title: 'アミュリン100BB 無料プレゼント' },
    { at: 5, title: 'アルコール飲み放題 無料' },
    { at: 10, title: '5,000 casa pt プレゼント' }
  ]
};

// req: {op, ...} / db: {load(), save(data), log(entry), history(no, n)} / ctx: {now, today, userId, name, isStaff}
function casaHandle(req, db, ctx) {
  var d = db.load(); // {members: [], rewards: [], visits: []}
  // 来店の記録は、使う操作（在店・来店・退店）の時だけ読む。会員証や預かりでは触らない。
  function vis() { if (!d.visits) d.visits = db.visits ? db.visits() : []; return d.visits; }

  function byUser(id) {
    for (var i = 0; i < d.members.length; i++) if (String(d.members[i].userId) === String(id)) return d.members[i];
    return null;
  }
  function byNo(no) {
    var n = Number(String(no).replace(/[^0-9]/g, ''));
    for (var i = 0; i < d.members.length; i++) if (Number(d.members[i].no) === n) return d.members[i];
    return null;
  }
  // スタッフ共通のチップ。スタッフ（members の staff 列が 1）の預かり・払い出し・退店は、本人ではなくここを増減させる
  function isStaffM(x) { return !!x && String(x.staff) === '1'; }
  function pool() { var p = db.pool ? db.pool() : ''; return p === '' || p == null ? CASA_RULES.staffPoolStart : Number(p) || 0; }
  function chipsOf(x) { return isStaffM(x) ? pool() : Number(x.chips) || 0; }
  function addChips(x, a) { // 足りなければ止める。新しい残りを返す
    var now = chipsOf(x), nx = now + a;
    if (nx < 0) throw new Error((isStaffM(x) ? 'スタッフ共通の残りが足りません（残り ' : '残りが足りません（残り ') + now + '）');
    if (isStaffM(x)) db.setPool(nx); else x.chips = nx;
    return nx;
  }
  function staffBoard() {
    return {
      pool: pool(), start: CASA_RULES.staffPoolStart,
      staff: d.members.filter(isStaffM).map(function (x) { return { no: Number(x.no), name: x.name || 'ゲスト', bounty: Number(x.bounty) || 0 }; })
        .sort(function (a, b) { return a.no - b.no; })
    };
  }
  function view(m) {
    var open = [];
    for (var i = 0; i < d.rewards.length; i++) {
      var r = d.rewards[i];
      if (String(r.userId) === String(m.userId) && !r.usedAt) open.push({ id: String(r.id), title: r.title, issuedAt: r.issuedAt });
    }
    // ランキング（Ring Bounty の多い順。同じ数は同じ順位）
    var list = d.members.filter(function (x) { return Number(x.bounty) > 0; })
      .sort(function (a, b) { return Number(b.bounty) - Number(a.bounty) || Number(a.no) - Number(b.no); });
    var rank = [], myRank = 0;
    for (var q = 0; q < list.length; q++) {
      var pos = q > 0 && Number(list[q].bounty) === Number(list[q - 1].bounty) ? rank[q - 1].rank : q + 1;
      var mine = String(list[q].userId) === String(m.userId);
      if (mine) myRank = pos;
      rank.push({ rank: pos, name: list[q].name || 'ゲスト', bounty: Number(list[q].bounty), me: mine });
    }
    var top = rank.filter(function (x, idx) { return idx < 10 || x.me; });
    // チップの増減（自分の預かり・払い出しだけ）
    var moves = db.history(m.no, 60).filter(function (x) { return x.type === '預かり' || x.type === '払い出し' || (x.type === '退店' && CASA_RULES.chipOnLeave); }).slice(0, 20)
      .map(function (x) { return { at: x.at, type: x.type, amount: Number(x.amount), note: x.note }; });
    return {
      no: Number(m.no), name: m.name, chips: chipsOf(m), staffShared: isStaffM(m),
      bounty: Number(m.bounty) || 0, myRank: myRank, ranking: top, moves: moves,
      stamps: Number(m.stamps) || 0, visits: Number(m.visits) || 0,
      stampedToday: String(m.lastStamp) === ctx.today,
      goal: CASA_RULES.goal, milestones: CASA_RULES.milestones, rewards: open
    };
  }
  function staffView(m) { var o = view(m); o.phone = String(m.phone || ''); o.history = db.history(m.no, 30); return o; }
  function presentList() { // 在店中の人（来店の古い順）
    var out = [];
    for (var i = 0; i < vis().length; i++) {
      var v = vis()[i]; if (v.outAt) continue;
      var mm = byNo(v.no);
      out.push({ id: String(v.id), no: Number(v.no), name: mm ? (mm.name || 'ゲスト') : '?', kind: v.kind, inAt: v.inAt, chips: mm ? chipsOf(mm) : 0, staffShared: isStaffM(mm) });
    }
    return out.sort(function (a, b) { return String(a.inAt) < String(b.inAt) ? -1 : 1; });
  }
  function needStaff() { if (!ctx.isStaff) throw new Error('スタッフ用の合言葉が違います'); }
  function needMember(m) { if (!m) throw new Error('会員が見つかりません'); return m; }

  var m, out;
  switch (req.op) {
    case 'me': // お客さん：自分の会員証（初回は登録）
      if (!ctx.userId) throw new Error('LINEの確認ができませんでした');
      m = byUser(ctx.userId);
      var phone = String(req.phone || '').replace(/[^0-9]/g, '');
      if (!m || !m.phone) { // 初回は電話番号だけ登録してもらう
        if (!phone) return { needPhone: true };
        if (!/^0[0-9]{9,10}$/.test(phone)) throw new Error('電話番号を確かめてください');
      }
      if (m && !m.phone) { m.phone = phone; db.save(d); }
      if (!m) {
        var max = 1000;
        for (var i = 0; i < d.members.length; i++) max = Math.max(max, Number(d.members[i].no) || 0);
        m = { userId: ctx.userId, no: max + 1, name: ctx.name || '', chips: 0, stamps: 0, visits: 0, lastStamp: '', createdAt: ctx.now, phone: phone, bounty: 0 };
        d.members.push(m);
        db.save(d);
        db.log({ at: ctx.now, staff: '', no: m.no, type: '登録', amount: '', note: '' });
      }
      return view(m);

    case 'redeem': // お客さん：特典を使う
      m = needMember(byUser(ctx.userId));
      for (var j = 0; j < d.rewards.length; j++) {
        var r = d.rewards[j];
        if (String(r.id) === String(req.rewardId) && String(r.userId) === String(m.userId)) {
          if (r.usedAt) throw new Error('この特典は使用済みです');
          r.usedAt = ctx.now;
          db.save(d);
          db.log({ at: ctx.now, staff: '', no: m.no, type: '特典を使用', amount: '', note: r.title });
          out = view(m); out.used = { title: r.title, at: ctx.now };
          return out;
        }
      }
      throw new Error('特典が見つかりません');

    case 'staffGet': // スタッフ：会員を開く
      needStaff();
      return staffView(needMember(byNo(req.no)));

    case 'stamp': // スタッフ：来店スタンプ（1日1個）
      needStaff();
      m = needMember(byNo(req.no));
      if (String(m.lastStamp) === ctx.today) throw new Error('今日はもう押してあります');
      var s = Number(m.stamps) || 0;
      if (s >= CASA_RULES.goal) s = 0; // いっぱいなら新しい台紙へ
      s += 1;
      m.stamps = s; m.visits = (Number(m.visits) || 0) + 1; m.lastStamp = ctx.today;
      var got = [];
      for (var k = 0; k < CASA_RULES.milestones.length; k++) {
        var ms = CASA_RULES.milestones[k];
        if (ms.at === s) {
          d.rewards.push({ id: 'r' + Date.now() + '_' + k, userId: m.userId, title: ms.title, issuedAt: ctx.now, usedAt: '' });
          got.push(ms.title);
        }
      }
      db.save(d);
      db.log({ at: ctx.now, staff: req.staff || '', no: m.no, type: 'スタンプ', amount: 1, note: got.join('、') });
      out = staffView(m); out.got = got;
      return out;

    case 'overview': // スタッフ：店全体を見るだけ（会員の一覧と、新しい順の履歴。書き換えはしない）
      needStaff();
      var nm = {};
      for (var o1 = 0; o1 < d.members.length; o1++) nm[Number(d.members[o1].no)] = d.members[o1].name || 'ゲスト';
      return {
        members: d.members.map(function (x) { return { no: Number(x.no), name: x.name || 'ゲスト', chips: chipsOf(x), bounty: Number(x.bounty) || 0, staffShared: isStaffM(x) }; })
          .sort(function (a, b) { return a.no - b.no; }),
        log: (db.recent ? db.recent(300) : []).map(function (x) {
          return { at: x.at, staff: x.staff, no: Number(x.no), name: nm[Number(x.no)] || '', type: x.type, amount: x.amount, note: x.note };
        })
      };

    case 'present': // スタッフ：いま在店中の人
      needStaff();
      return { present: presentList() };

    case 'arrive': // スタッフ：来店（リング／トナメ）
      needStaff();
      m = needMember(byNo(req.no));
      for (var p = 0; p < vis().length; p++) if (Number(vis()[p].no) === Number(m.no) && !vis()[p].outAt) throw new Error('この方はもう在店中です');
      vis().push({ id: 'v' + Date.now(), no: m.no, kind: 'アミューズリング', // この LINE はアミューズリング専用。ゲームの選択はない（2026-11-24 オーナー）
        inAt: ctx.now, outAt: '', buyin: '', out: '', bounty: '', staff: req.staff || '' });
      m.visits = (Number(m.visits) || 0) + 1;
      db.save(d);
      db.log({ at: ctx.now, staff: req.staff || '', no: m.no, type: '来店', amount: '', note: '' });
      return { present: presentList(), name: m.name, no: Number(m.no) };

    case 'leave': // スタッフ：退店（総イン・アウト・バウンティ）
      needStaff();
      var vt = null;
      for (var q2 = 0; q2 < vis().length; q2++) if (String(vis()[q2].id) === String(req.visitId)) vt = vis()[q2];
      if (!vt || vt.outAt) throw new Error('在店中の記録が見つかりません');
      m = needMember(byNo(vt.no));
      var bi = Math.round(Number(req.buyin) || 0), ou = Math.round(Number(req.out) || 0), bo = Math.round(Number(req.bounty) || 0);
      if (bi < 0 || ou < 0 || bo < 0) throw new Error('数を確かめてください');
      vt.outAt = ctx.now; vt.buyin = bi; vt.out = ou; vt.bounty = bo; vt.staff = req.staff || vt.staff;
      if (bo) m.bounty = (Number(m.bounty) || 0) + bo;
      if (CASA_RULES.chipOnLeave) addChips(m, ou - bi);
      db.save(d);
      db.log({ at: ctx.now, staff: req.staff || '', no: m.no, type: '退店', amount: ou - bi, note: 'IN ' + bi + ' / OUT ' + ou + ' / Bounty ' + bo + (CASA_RULES.chipOnLeave ? (isStaffM(m) ? ' / スタッフ共通 残り ' : ' / 残り ') + chipsOf(m) : '') });
      return { present: presentList(), name: m.name, no: Number(m.no), bounty: Number(m.bounty) || 0, chips: chipsOf(m), staffShared: isStaffM(m) };

    case 'chip': // スタッフ：チップを預かる（＋）／払い出す（−）
      needStaff();
      m = needMember(byNo(req.no));
      var a = Math.round(Number(req.amount));
      if (!a || !isFinite(a)) throw new Error('数を入れてください');
      var next = addChips(m, a);
      db.save(d);
      db.log({ at: ctx.now, staff: req.staff || '', no: m.no, type: a > 0 ? '預かり' : '払い出し', amount: a, note: (isStaffM(m) ? 'スタッフ共通 残り ' : '残り ') + next });
      return staffView(m);

    case 'bounty': // スタッフ：Ring Bounty を足す（＋）／引く（−）
      needStaff();
      m = needMember(byNo(req.no));
      var b = Math.round(Number(req.amount));
      if (!b || !isFinite(b)) throw new Error('数を入れてください');
      var nb = (Number(m.bounty) || 0) + b;
      if (nb < 0) throw new Error('Bounty が足りません（今 ' + (Number(m.bounty) || 0) + '）');
      m.bounty = nb;
      db.save(d);
      db.log({ at: ctx.now, staff: req.staff || '', no: m.no, type: 'Bounty', amount: b, note: '合計 ' + nb });
      return staffView(m);

    case 'staffBoard': // スタッフ管理：共通の残りとスタッフの一覧
      needStaff();
      return staffBoard();

    case 'staffAdd': // スタッフ管理：会員証QRでスタッフにする（本人の預入チップは触らず取っておく。外すと戻る）
      needStaff();
      m = needMember(byNo(req.no));
      if (isStaffM(m)) throw new Error('もうスタッフです');
      m.staff = '1';
      db.save(d);
      db.log({ at: ctx.now, staff: req.staff || '', no: m.no, type: 'スタッフ登録', amount: '', note: '' });
      out = staffBoard(); out.added = { no: Number(m.no), name: m.name || 'ゲスト' };
      return out;

    case 'staffRemove': // スタッフ管理：スタッフから外す
      needStaff();
      m = needMember(byNo(req.no));
      if (!isStaffM(m)) throw new Error('スタッフではありません');
      m.staff = '';
      db.save(d);
      db.log({ at: ctx.now, staff: req.staff || '', no: m.no, type: 'スタッフ解除', amount: '', note: '' });
      return staffBoard();

    case 'staffPoolReset': // スタッフ管理：共通の残りを最初の数（50,000）に戻す
      needStaff();
      var before = pool();
      db.setPool(CASA_RULES.staffPoolStart);
      db.log({ at: ctx.now, staff: req.staff || '', no: 0, type: 'スタッフ共通', amount: CASA_RULES.staffPoolStart - before, note: before + ' → ' + CASA_RULES.staffPoolStart + ' に戻した' });
      return staffBoard();
  }
  throw new Error('不明な操作です');
}
