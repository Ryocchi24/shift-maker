// シフト自動作成エンジン(画面に依存しない。ブラウザでも Node でも動く)
//
// 考え方
// - ルールは「1つの部品」として RULES に並べる。足すときは RULES に1つ追加するだけ
//   - kind: 'hard' … 破ったら入れない(候補から外す)
//   - kind: 'soft' … 破ってもよいが減点。点が小さい組み合わせを選ぶ
// - 割り当ては「1日目から順に、人が足りなくなりやすい区分から埋める」貪欲法を、
//   乱数を変えて何百回か試し、いちばん点のよいものを残す
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ShiftEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- 既定の設定(時間は 2026-11-30 にりょっちさんから。設定画面で変えられる) ----------
  function defaultConfig() {
    return {
      year: 2027,
      month: 1, // 1〜12
      shiftTypes: [
        { id: 'E', name: '早番', short: '早', start: '09:30', end: '18:30' },
        { id: 'M', name: '中番', short: '中', start: '10:00', end: '19:00' },
        { id: 'L', name: '遅番', short: '遅', start: '11:00', end: '20:00' },
      ],
      // 必要人数。平日と土日祝で分ける(2026-12-14 りょっちさんから)
      demand: {
        weekday: { E: 1, M: 1, L: 1 },
        weekend: { E: 1, M: 1, L: 3 },
      },
      // 平日の人数は「最低」。多く入れても違反にしない(土日祝はちょうど)
      weekdayIsMinimum: true,
      // 土日祝は5人が理想。必ず守るルールのためなら4人まで下げてよい(2026-12-14)
      restDayMinTotal: 4,
      // みんな(休みの日数を個別に決めた人以外)の月の休み。キーは月の日数。店休日も含む(2026-12-14: 31日の月は12日)
      othersOff: { 31: 12 },
      // 祝日。月ごとに画面で足したり消したりできる。キーは '2027-1'
      // 店休日(誰も出ない日)。キーは '2027-1'。未設定なら毎年 1/1
      closed: {
      },
      holidays: {
      },
      // ルールごとの ON/OFF と数値
      rules: {
        unavailable: { on: true },
        canDoShift: { on: true },
        noEarlyAfterLate: { on: true },
        minRestHours: { on: true, hours: 10 },
        maxConsecutive: { on: true, days: 4 },
        preferConsecutive: { on: true, days: 3, weight: 60 },
        groupCoverage: { on: true, weight: 200 },
        leaderCover: { on: true, weight: 900 },
        equalOff: { on: true },
        closedDay: { on: true },
        maxShiftsPerMonth: { on: true },
        preferRequested: { on: true, weight: 30 },
        minShiftsPerMonth: { on: true, weight: 400 },
        fairness: { on: true, weight: 3 },
        balanceTypes: { on: true, weight: 15 },
        fairTypes: { on: true, weight: 40 },
        fairRestOff: { on: true, weight: 50 },
        personal: { on: true, weight: 80 },
      },
      tries: 300,
    };
  }

  // ---------- 小道具 ----------
  const toMin = (hhmm) => {
    const [h, m] = String(hhmm).split(':').map(Number);
    return h * 60 + (m || 0);
  };
  const daysInMonth = (y, m) => new Date(y, m, 0).getDate();
  const weekdayOf = (y, m, d) => new Date(y, m - 1, d).getDay(); // 0=日
  const isWeekend = (y, m, d) => {
    const w = weekdayOf(y, m, d);
    return w === 0 || w === 6;
  };
  function shiftById(cfg, id) {
    return cfg.shiftTypes.find((s) => s.id === id);
  }
  // 日本の祝日(振替休日・国民の休日を含む)。外れていたら画面で直せる
  const JP_HOLIDAYS = {
    2026: '1/1 1/12 2/11 2/23 3/20 4/29 5/3 5/4 5/5 5/6 7/20 8/11 9/21 9/22 9/23 10/12 11/3 11/23',
    2027: '1/1 1/11 2/11 2/23 3/21 3/22 4/29 5/3 5/4 5/5 7/19 8/11 9/20 9/23 10/11 11/3 11/23',
    2028: '1/1 1/10 2/11 2/23 3/20 4/29 5/3 5/4 5/5 7/17 8/11 9/18 9/22 10/9 11/3 11/23',
  };
  function holidaysOf(cfg) {
    const key = cfg.year + '-' + cfg.month;
    if (cfg.holidays && Array.isArray(cfg.holidays[key])) return cfg.holidays[key];
    return (JP_HOLIDAYS[cfg.year] || '').split(' ').filter(Boolean)
      .map((x) => x.split('/').map(Number)).filter(([m]) => m === cfg.month).map(([, d]) => d);
  }
  function isHoliday(cfg, day) { return holidaysOf(cfg).includes(day); }
  // 土日祝(人数の決まりが「土日祝」になる日)
  function closedOf(cfg) {
    const key = cfg.year + '-' + cfg.month;
    if (cfg.closed && Array.isArray(cfg.closed[key])) return cfg.closed[key];
    return cfg.month === 1 ? [1] : [];
  }
  function isClosed(cfg, day) { return closedOf(cfg).includes(day); }
  function isRestDay(cfg, day) { return isWeekend(cfg.year, cfg.month, day) || isHoliday(cfg, day); }
  function demandOf(cfg, day) {
    if (isClosed(cfg, day)) return Object.fromEntries(cfg.shiftTypes.map((t) => [t.id, 0]));
    return isRestDay(cfg, day) ? cfg.demand.weekend : cfg.demand.weekday;
  }
  // 前日の区分 prev の終わりから、当日の区分 cur の始まりまでの時間
  function restHours(cfg, prevId, curId) {
    const p = shiftById(cfg, prevId), c = shiftById(cfg, curId);
    if (!p || !c) return Infinity;
    let end = toMin(p.end);
    if (end <= toMin(p.start)) end += 24 * 60; // 日をまたぐ勤務
    return (24 * 60 + toMin(c.start) - end) / 60;
  }

  // 希望の書き方: '×' 出勤不可 / '休' 休み希望 / '早' '中' '遅' その区分を希望 / '' どれでも
  function isOff(req) {
    return req === '×' || req === 'x' || req === 'X' || req === '休' || req === '有' || req === '有休';
  }
  function requestedShift(cfg, req) {
    if (!req) return null;
    const s = cfg.shiftTypes.find((t) => t.short === req || t.id === req || t.name === req);
    return s ? s.id : null;
  }

  // ---------- ルール ----------
  // ctx: { cfg, staff, requests, schedule, days }
  //   schedule[staffId][day] = 区分ID または ''
  // hard ルール: check(ctx, s, day, shiftId) → 入れてよければ true
  // soft ルール: penalty(ctx, s, day, shiftId) → 減点(候補選び用)
  //             total(ctx) → 表全体の減点(結果の比較用)
  // validate(ctx) → 表全体の違反を [{staffId, day, msg}] で返す(手で直したあとの確認用)
  const RULES = [
    {
      id: 'closedDay', kind: 'hard', label: '店休日には誰も入れない',
      check: (ctx, s, day) => !isClosed(ctx.cfg, day),
    },
    {
      id: 'unavailable', kind: 'hard', label: '出勤不可・休み希望の日には入れない',
      check: (ctx, s, day) => !isOff(req(ctx, s, day)),
    },
    {
      id: 'canDoShift', kind: 'hard', label: 'その人ができる区分だけ入れる',
      check: (ctx, s, day, sh) => !s.canDo || s.canDo.length === 0 || s.canDo.includes(sh),
    },
    {
      id: 'noEarlyAfterLate', kind: 'hard', label: '遅番の翌日に早番を入れない',
      check: (ctx, s, day, sh) => {
        if (sh === 'E' && at(ctx, s, day - 1) === 'L') return false;
        if (sh === 'L' && at(ctx, s, day + 1) === 'E') return false;
        return true;
      },
    },
    {
      id: 'minRestHours', kind: 'hard', label: '勤務と勤務のあいだを {hours} 時間以上あける',
      check: (ctx, s, day, sh) => {
        const h = ctx.cfg.rules.minRestHours.hours;
        const p = at(ctx, s, day - 1), n = at(ctx, s, day + 1);
        if (p && restHours(ctx.cfg, p, sh) < h) return false;
        if (n && restHours(ctx.cfg, sh, n) < h) return false;
        return true;
      },
    },
    {
      id: 'maxConsecutive', kind: 'hard', label: '連続勤務はどうしても {days} 日まで',
      check: (ctx, s, day) => {
        const max = ctx.cfg.rules.maxConsecutive.days;
        let run = 1;
        for (let d = day - 1; d >= 1 && at(ctx, s, d); d--) run++;
        for (let d = day + 1; d <= ctx.days && at(ctx, s, d); d++) run++;
        return run <= max;
      },
    },
    {
      id: 'preferConsecutive', kind: 'soft', label: '連続勤務はなるべく {days} 日まで',
      penalty: (ctx, s, day) => {
        const r = ctx.cfg.rules.preferConsecutive;
        let run = 1;
        for (let d = day - 1; d >= 1 && at(ctx, s, d); d--) run++;
        for (let d = day + 1; d <= ctx.days && at(ctx, s, d); d++) run++;
        return run > r.days ? r.weight * (run - r.days) : 0;
      },
      total: (ctx) => {
        const r = ctx.cfg.rules.preferConsecutive;
        let p = 0;
        for (const s of ctx.staff) {
          let run = 0;
          for (let d = 1; d <= ctx.days + 1; d++) {
            if (d <= ctx.days && at(ctx, s, d)) run++;
            else { if (run > r.days) p += r.weight * (run - r.days); run = 0; }
          }
        }
        return p;
      },
    },
    {
      // 例: 西尾・横山 / 小林・髙松 / 内海・高島 の組から、毎日1人ずつは出る
      id: 'groupCoverage', kind: 'soft', label: '決まったペアは同じ日にかぶらない',
      penalty: (ctx, s, day) => {
        if (!s.group) return 0;
        const same = ctx.staff.filter((o) => o !== s && o.group === s.group && at(ctx, o, day)).length;
        return same * ctx.cfg.rules.groupCoverage.weight;
      },
      total: (ctx) => {
        const groups = coverGroupsOf(ctx.cfg, ctx.staff);
        let p = 0;
        for (let d = 1; d <= ctx.days; d++) for (const g of groups)
          if (!ctx.staff.some((s) => s.group === g && at(ctx, s, d))) p += ctx.cfg.rules.groupCoverage.weight;
        return p;
      },
    },
    {
      // 決まった組(cfg.leaderGroups、例: 西尾・横山)は、毎日どちらかが必ず出る。どうしても無理な日だけ「気づいた点」に出す
      id: 'leaderCover', kind: 'soft', label: '決まった組のどちらかは毎日必ず出る',
      penalty: () => 0,
      total: (ctx) => {
        const gs = Array.isArray(ctx.cfg.leaderGroups) ? ctx.cfg.leaderGroups : [];
        let p = 0;
        for (let d = 1; d <= ctx.days; d++) {
          if (isClosed(ctx.cfg, d)) continue;
          for (const g of gs) if (ctx.staff.some((s) => s.group === g) && !ctx.staff.some((s) => s.group === g && at(ctx, s, d))) p += ctx.cfg.rules.leaderCover.weight;
        }
        return p;
      },
    },
    {
      // 早・中・遅の回数を、みんなで出勤日数に見合った数にそろえる
      id: 'fairTypes', kind: 'soft', label: '早・中・遅の回数をみんなでなるべく平等にする',
      penalty: (ctx, s, day, sh) => {
        const tg = typeTarget(ctx, s, sh);
        return tg === null ? 0 : Math.max(0, countOf(ctx, s, sh) + 1 - tg) * ctx.cfg.rules.fairTypes.weight;
      },
      total: (ctx) => fairTypesPenalty(ctx),
    },
    {
      // 土日祝の休みの回数を、みんなでなるべく平等にする(休みの日数が少ない人はそのぶん少なめ)
      id: 'fairRestOff', kind: 'soft', label: '土日祝の休みの回数をみんなでなるべく平等にする',
      penalty: (ctx, s, day) => {
        if (!isRestDay(ctx.cfg, day) || isClosed(ctx.cfg, day)) return 0;
        const r = restInfo(ctx);
        const worked = restWorked(ctx, s);
        const maxWork = r.restDays - restOffTarget(ctx, s);
        return Math.max(0, worked + 1 - maxWork) * ctx.cfg.rules.fairRestOff.weight;
      },
      total: (ctx) => {
        const r = restInfo(ctx);
        let p = 0;
        for (const s of ctx.staff) p += Math.abs((r.restDays - restWorked(ctx, s)) - restOffTarget(ctx, s));
        return p * ctx.cfg.rules.fairRestOff.weight;
      },
    },
    {
      // 人ごとの決まり(できれば): s.weekOffOneOf = [2,3] なら毎週 火・水 のどちらかは休み。
      // s.maxPerWeek = { L: 3 } なら遅番は週3回まで。週は月曜はじまり
      id: 'personal', kind: 'soft', label: '人ごとの決まり(できれば)',
      penalty: (ctx, s, day, sh) => {
        const w = ctx.cfg.rules.personal.weight;
        let p = 0;
        const wd = weekdayOf(ctx.cfg.year, ctx.cfg.month, day);
        if (s.weekOffOneOf && s.weekOffOneOf.includes(wd)) {
          const others = weekDays(ctx, day).filter((d) => d !== day && s.weekOffOneOf.includes(weekdayOf(ctx.cfg.year, ctx.cfg.month, d)));
          if (others.length && others.every((d) => at(ctx, s, d))) p += w;
          if (!others.length) p += w; // その週に候補日が1日しかない
        }
        if (s.maxPerWeek && s.maxPerWeek[sh] !== undefined) {
          const n = weekDays(ctx, day).filter((d) => at(ctx, s, d) === sh).length;
          if (n >= s.maxPerWeek[sh]) p += w;
        }
        return p;
      },
      total: (ctx) => personalIssues(ctx).length * ctx.cfg.rules.personal.weight,
    },
    {
      id: 'maxShiftsPerMonth', kind: 'hard', label: '月の出勤はその人の上限まで(休みの日数を決めた人は、その日数より多く出さない)',
      check: (ctx, s) => !s.maxShifts || countOf(ctx, s) < s.maxShifts,
      validateExtra: (ctx, s) => (s.maxShifts && countOf(ctx, s) > s.maxShifts
        ? `出勤 ${countOf(ctx, s)} 日(上限 ${s.maxShifts})` : null),
    },
    {
      id: 'preferRequested', kind: 'soft', label: '区分の希望(早・中・遅)をなるべくかなえる',
      penalty: (ctx, s, day, sh) => {
        const want = requestedShift(ctx.cfg, req(ctx, s, day));
        if (!want) return 0;
        return want === sh ? -ctx.cfg.rules.preferRequested.weight : ctx.cfg.rules.preferRequested.weight;
      },
      total: (ctx) => {
        let p = 0;
        for (const s of ctx.staff) for (let d = 1; d <= ctx.days; d++) {
          const want = requestedShift(ctx.cfg, req(ctx, s, d));
          if (want && at(ctx, s, d) !== want) p += ctx.cfg.rules.preferRequested.weight;
        }
        return p;
      },
    },
    {
      id: 'minShiftsPerMonth', kind: 'soft', label: '月の出勤をその人の下限までは入れる(休みの日数を決めた人は、休みをその日数ちょうどに)',
      penalty: (ctx, s) => (s.minShifts && countOf(ctx, s) < s.minShifts ? -ctx.cfg.rules.minShiftsPerMonth.weight : 0),
      total: (ctx) => ctx.staff.reduce((p, s) =>
        p + (s.minShifts ? Math.max(0, s.minShifts - countOf(ctx, s)) * ctx.cfg.rules.minShiftsPerMonth.weight : 0), 0),
    },
    {
      id: 'fairness', kind: 'soft', label: '出勤日数をなるべく平らにする',
      penalty: (ctx, s) => countOf(ctx, s) * ctx.cfg.rules.fairness.weight,
      total: (ctx) => {
        const c = ctx.staff.map((s) => countOf(ctx, s));
        const avg = c.reduce((a, b) => a + b, 0) / (c.length || 1);
        return c.reduce((p, x) => p + Math.abs(x - avg), 0) * ctx.cfg.rules.fairness.weight;
      },
    },
    {
      id: 'balanceTypes', kind: 'soft', label: '早・中・遅の回数を人ごとにかたよらせない',
      penalty: (ctx, s, day, sh) => countOf(ctx, s, sh) * ctx.cfg.rules.balanceTypes.weight,
      total: (ctx) => {
        let p = 0;
        for (const s of ctx.staff) {
          const types = ctx.cfg.shiftTypes.map((t) => t.id).filter((id) => !s.canDo || s.canDo.includes(id));
          const cs = types.map((id) => countOf(ctx, s, id));
          if (cs.length > 1) p += (Math.max(...cs) - Math.min(...cs)) * ctx.cfg.rules.balanceTypes.weight;
        }
        return p;
      },
    },
  ];

  function req(ctx, s, day) {
    return (ctx.requests[s.id] && ctx.requests[s.id][day]) || '';
  }
  function at(ctx, s, day) {
    return (ctx.schedule[s.id] && ctx.schedule[s.id][day]) || '';
  }
  function countOf(ctx, s, shiftId) {
    let n = 0;
    const row = ctx.schedule[s.id] || {};
    for (let d = 1; d <= ctx.days; d++) if (row[d] && (!shiftId || row[d] === shiftId)) n++;
    return n;
  }
  const ruleOn = (cfg, r) => !cfg.rules[r.id] || cfg.rules[r.id].on !== false;
  function ruleLabel(cfg, r) {
    const p = cfg.rules[r.id] || {};
    return r.label.replace(/\{(\w+)\}/g, (_, k) => p[k]);
  }

  function canAssign(ctx, s, day, sh) {
    if (at(ctx, s, day)) return false; // 1日1区分
    for (const r of RULES) if (r.kind === 'hard' && ruleOn(ctx.cfg, r) && !r.check(ctx, s, day, sh)) return false;
    return true;
  }
  function softPenalty(ctx, s, day, sh) {
    let p = 0;
    for (const r of RULES) if (r.kind === 'soft' && ruleOn(ctx.cfg, r)) p += r.penalty(ctx, s, day, sh);
    return p;
  }

  // ---------- 乱数(結果を再現できるよう種つき) ----------
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------- 1回分の割り当て ----------
  function buildOnce(cfg, staff, requests, rand, locked) {
    const days = daysInMonth(cfg.year, cfg.month);
    const schedule = {};
    for (const s of staff) schedule[s.id] = Object.assign({}, (locked && locked[s.id]) || {});
    const ctx = { cfg, staff, requests, schedule, days };
    const shortages = [];

    for (let day = 1; day <= days; day++) {
      const need = Object.assign({}, demandOf(cfg, day));
      // 手で固定したぶんを先に差し引く
      for (const s of staff) { const v = schedule[s.id][day]; if (v && need[v]) need[v]--; }
      // 人が集まりにくい区分から埋める
      const order = cfg.shiftTypes.map((t) => t.id).filter((id) => need[id] > 0);
      while (order.length) {
        const pool = order.map((id) => ({ id, n: staff.filter((s) => canAssign(ctx, s, day, id)).length }));
        pool.sort((a, b) => a.n - b.n || rand() - 0.5);
        const sh = pool[0].id;
        const cands = staff.filter((s) => canAssign(ctx, s, day, sh));
        if (cands.length === 0) {
          shortages.push({ day, shiftId: sh, missing: need[sh] });
          order.splice(order.indexOf(sh), 1);
          continue;
        }
        let best = null, bestScore = Infinity;
        for (const s of cands) {
          const score = softPenalty(ctx, s, day, sh) + rand() * 4; // 少しゆらす
          if (score < bestScore) { bestScore = score; best = s; }
        }
        schedule[best.id][day] = sh;
        if (--need[sh] === 0) order.splice(order.indexOf(sh), 1);
      }
    }
    // 足りない枠の手直し: 入れる人がいない日は、誰かを別の日から移して、空いた日を出勤の少ない人で埋める
    for (let k = 0; k < shortages.length; k++) {
      const sh = shortages[k];
      while (sh.missing > 0 && repairOne(ctx, sh.day, sh.shiftId)) sh.missing--;
      if (sh.missing === 0) { shortages.splice(k, 1); k--; }
    }
    // 月の出勤日数が決まっている人で足りない人は、平日(最低人数の日)に追加で入れる
    if (cfg.weekdayIsMinimum) {
      for (const s of staff.slice().sort(() => rand() - 0.5)) {
        if (!s.minShifts) continue;
        const ds = [];
        for (let d = 1; d <= days; d++) if (!isRestDay(cfg, d) && !isClosed(cfg, d)) ds.push(d);
        ds.sort(() => rand() - 0.5);
        for (const d of ds) {
          if (countOf(ctx, s) >= s.minShifts) break;
          let best = null, bestScore = Infinity;
          for (const t of cfg.shiftTypes) {
            if (!canAssign(ctx, s, d, t.id)) continue;
            const sc = softPenalty(ctx, s, d, t.id);
            if (sc < bestScore) { bestScore = sc; best = t.id; }
          }
          if (best) schedule[s.id][d] = best;
        }
      }
    }
    // まだ足りない人 u は、ほかの人 w の勤務を1日もらい、w には平日に1日追加で入ってもらう
    if (cfg.weekdayIsMinimum) {
      for (const u of staff) {
        let guard = 0;
        while (u.minShifts && countOf(ctx, u) < u.minShifts && guard++ < 10) {
          let moved = false;
          for (let d = 1; d <= days && !moved; d++) {
            if (at(ctx, u, d) || isClosed(cfg, d)) continue;
            for (const w of staff) {
              const x = at(ctx, w, d);
              if (w === u || !x) continue;
              schedule[w.id][d] = '';
              if (canAssign(ctx, u, d, x)) {
                schedule[u.id][d] = x;
                // w を平日に追加
                for (let d2 = 1; d2 <= days && !moved; d2++) {
                  if (d2 === d || isRestDay(cfg, d2) || isClosed(cfg, d2) || at(ctx, w, d2)) continue;
                  for (const t of cfg.shiftTypes) if (canAssign(ctx, w, d2, t.id)) { schedule[w.id][d2] = t.id; moved = true; break; }
                }
                if (moved) break;
                schedule[u.id][d] = '';
              }
              schedule[w.id][d] = x;
            }
          }
          if (!moved) break;
        }
      }
    }
    if (ruleOn(cfg, RULES.find((r) => r.id === 'fairTypes'))) improveTypes(ctx);
    return { ctx, shortages };
  }

  // day と同じ週(月曜はじまり)の、その月の中の日にち
  function weekDays(ctx, day) {
    const wd = (weekdayOf(ctx.cfg.year, ctx.cfg.month, day) + 6) % 7; // 月=0
    const res = [];
    for (let d = day - wd; d < day - wd + 7; d++) if (d >= 1 && d <= ctx.days) res.push(d);
    return res;
  }
  function personalIssues(ctx) {
    const out = [];
    const WDN = '日月火水木金土';
    for (const s of ctx.staff) {
      if (!s.weekOffOneOf && !s.maxPerWeek) continue;
      const seen = new Set();
      for (let d = 1; d <= ctx.days; d++) {
        const wk = weekDays(ctx, d); const key = wk[0];
        if (seen.has(key)) continue; seen.add(key);
        if (s.weekOffOneOf) {
          const cand = wk.filter((x) => s.weekOffOneOf.includes(weekdayOf(ctx.cfg.year, ctx.cfg.month, x)));
          if (cand.length && cand.every((x) => at(ctx, s, x)))
            out.push({ staffId: s.id, day: key, msg: `${ctx.cfg.month}/${key}の週は${s.weekOffOneOf.map((i) => WDN[i]).join('・')}どちらも出勤` });
        }
        if (s.maxPerWeek) for (const sh in s.maxPerWeek) {
          const n = wk.filter((x) => at(ctx, s, x) === sh).length;
          const t = shiftById(ctx.cfg, sh);
          if (n > s.maxPerWeek[sh]) out.push({ staffId: s.id, day: key, msg: `${ctx.cfg.month}/${key}の週は${t ? t.name : sh}が${n}回(${s.maxPerWeek[sh]}回まで)` });
        }
      }
    }
    return out;
  }

  // その人のその区分の目安回数 = その区分の月の延べ人数 × (その人の出勤 / みんなの出勤)
  function restInfo(ctx) {
    if (!ctx.restInfo) {
      let restDays = 0, slots = 0;
      for (let d = 1; d <= ctx.days; d++) {
        if (!isRestDay(ctx.cfg, d) || isClosed(ctx.cfg, d)) continue;
        restDays++;
        const dm = demandOf(ctx.cfg, d); let need = 0; for (const k in dm) need += dm[k];
        slots += Math.max(0, ctx.staff.length - need);
      }
      const offTotal = ctx.staff.reduce((a, x) => a + Math.max(0, ctx.days - (x.minShifts || 0)), 0);
      ctx.restInfo = { restDays, slots, offTotal };
    }
    return ctx.restInfo;
  }
  function restOffTarget(ctx, s) {
    const r = restInfo(ctx);
    const share = r.offTotal ? Math.max(0, ctx.days - (s.minShifts || 0)) / r.offTotal : 1 / ctx.staff.length;
    return r.slots * share;
  }
  function restWorked(ctx, s) {
    let n = 0;
    for (let d = 1; d <= ctx.days; d++) if (isRestDay(ctx.cfg, d) && !isClosed(ctx.cfg, d) && at(ctx, s, d)) n++;
    return n;
  }
  function typeTarget(ctx, s, sh) {
    if (!ctx.typeTotals) {
      ctx.typeTotals = {};
      for (let d = 1; d <= ctx.days; d++) {
        const dm = demandOf(ctx.cfg, d);
        for (const k in dm) ctx.typeTotals[k] = (ctx.typeTotals[k] || 0) + dm[k];
      }
      ctx.workTotal = ctx.staff.reduce((a, x) => a + (x.minShifts || 0), 0);
    }
    const share = ctx.workTotal ? (s.minShifts || 0) / ctx.workTotal : 1 / ctx.staff.length;
    return (ctx.typeTotals[sh] || 0) * share;
  }
  function fairTypesPenalty(ctx) {
    let p = 0;
    for (const s of ctx.staff) for (const t of ctx.cfg.shiftTypes)
      p += Math.abs(countOf(ctx, s, t.id) - typeTarget(ctx, s, t.id));
    return p * ctx.cfg.rules.fairTypes.weight;
  }
  // 同じ日に出ている2人の区分を入れかえて、早・中・遅の回数をそろえる(必ず守るルールは崩さない)
  function improveTypes(ctx) {
    const { staff, schedule, days } = ctx;
    let improved = true, rounds = 0;
    while (improved && rounds++ < 8) {
      improved = false;
      for (let d = 1; d <= days; d++) {
        const on = staff.filter((s) => at(ctx, s, d));
        for (let i = 0; i < on.length; i++) for (let j = i + 1; j < on.length; j++) {
          const a = on[i], b = on[j], x = at(ctx, a, d), y = at(ctx, b, d);
          if (x === y) continue;
          const before = fairTypesPenalty(ctx) + groupAndRunPenalty(ctx);
          schedule[a.id][d] = ''; schedule[b.id][d] = '';
          const ok = canAssign(ctx, a, d, y) && (schedule[a.id][d] = y, canAssign(ctx, b, d, x));
          if (ok) {
            schedule[b.id][d] = x;
            if (fairTypesPenalty(ctx) + groupAndRunPenalty(ctx) < before - 1e-9) { improved = true; continue; }
          }
          schedule[a.id][d] = x; schedule[b.id][d] = y;
        }
      }
    }
  }
  function groupAndRunPenalty(ctx) {
    let p = 0;
    for (const r of RULES) if (r.kind === 'soft' && r.id !== 'fairTypes' && ruleOn(ctx.cfg, r)) p += r.total(ctx);
    return p;
  }

  // 組から誰も出ていない日の手直し: その組の人 u と、その日に出ている別の組の人 w で、
  // 「その日」と「u が出ている別の日」の勤務をそっくり入れかえる(出勤日数は変わらない)
  // 2人とも休みを避けたい組(cfg.coverGroups)。なければ全部の組
  function coverGroupsOf(cfg, staff) {
    const all = [...new Set(staff.map((s) => s.group).filter(Boolean))];
    return Array.isArray(cfg.coverGroups) ? all.filter((g) => cfg.coverGroups.includes(g)) : all;
  }

  function fixGroups(ctx) {
    if (!ruleOn(ctx.cfg, RULES.find((r) => r.id === 'groupCoverage')) && !ruleOn(ctx.cfg, RULES.find((r) => r.id === 'leaderCover'))) return;
    const { staff, schedule, days, cfg } = ctx;
    const groups = [...new Set([...coverGroupsOf(cfg, staff), ...(Array.isArray(cfg.leaderGroups) ? cfg.leaderGroups : [])])];
    const allSoft = () => { let p = 0; for (const r of RULES) if (r.kind === 'soft' && ruleOn(cfg, r)) p += r.total(ctx); return p; };
    for (let d = 1; d <= days; d++) {
      if (isClosed(cfg, d)) continue;
      for (const g of groups) {
        if (staff.some((s) => s.group === g && at(ctx, s, d))) continue;
        let done = false;
        const before = allSoft();
        for (const u of staff.filter((s) => s.group === g)) {
          for (const w of staff.filter((s) => s.group !== g && at(ctx, s, d))) {
            const x = at(ctx, w, d);
            for (let d2 = 1; d2 <= days && !done; d2++) {
              const y = at(ctx, u, d2);
              if (d2 === d || !y || at(ctx, w, d2)) continue;
              schedule[w.id][d] = ''; schedule[u.id][d2] = '';
              let ok = canAssign(ctx, u, d, x);
              if (ok) { schedule[u.id][d] = x; ok = canAssign(ctx, w, d2, y); }
              if (ok) { schedule[w.id][d2] = y; if (allSoft() < before) { done = true; break; } schedule[w.id][d2] = ''; }
              schedule[u.id][d] = ''; schedule[w.id][d] = x; schedule[u.id][d2] = y;
            }
            if (done) break;
          }
          if (done) break;
        }
      }
    }
  }

  function repairOne(ctx, day, shiftId) {
    const { staff, schedule } = ctx;
    const under = staff.filter((u) => !u.maxShifts || countOf(ctx, u) < u.maxShifts);
    for (const s of staff) {
      if (at(ctx, s, day)) continue;
      for (let d2 = 1; d2 <= ctx.days; d2++) {
        const x = at(ctx, s, d2);
        if (!x || d2 === day) continue;
        schedule[s.id][d2] = '';
        if (canAssign(ctx, s, day, shiftId)) {
          schedule[s.id][day] = shiftId;
          const u = under.find((u) => u !== s && canAssign(ctx, u, d2, x));
          if (u) { schedule[u.id][d2] = x; return true; }
          // その日に出ている別の人 w の区分を x に替えて、u に w の区分を入れる
          for (const w of staff) {
            const y = at(ctx, w, d2);
            if (!y || y === x || w === s) continue;
            schedule[w.id][d2] = '';
            if (canAssign(ctx, w, d2, x)) {
              schedule[w.id][d2] = x;
              const u2 = under.find((u) => u !== s && u !== w && canAssign(ctx, u, d2, y));
              if (u2) { schedule[u2.id][d2] = y; return true; }
            }
            schedule[w.id][d2] = y;
          }
          schedule[s.id][day] = '';
        }
        schedule[s.id][d2] = x;
      }
    }
    return false;
  }

  function scoreOf(ctx, shortages) {
    let p = shortages.reduce((a, x) => a + x.missing, 0) * 1000;
    for (const r of RULES) if (r.kind === 'soft' && ruleOn(ctx.cfg, r)) p += r.total(ctx);
    return p;
  }

  // ---------- 外から呼ぶもの ----------
  // locked: { staffId: { day: 区分ID } } 手で固定したマス(省略可)
  function generate(cfg, staff, requests, opts) {
    opts = opts || {};
    const days = daysInMonth(cfg.year, cfg.month);
    const once = (Wover) => {
      const st = planWorkDays(cfg, staff, Wover);
      const rand = rng(opts.seed || 12345);
      let best = null;
      const tries = opts.tries || cfg.tries || 300;
      for (let i = 0; i < tries; i++) {
        const r = buildOnce(cfg, st, requests, rand, opts.locked);
        const score = scoreOf(r.ctx, r.shortages);
        if (!best || score < best.score) best = { schedule: r.ctx.schedule, shortages: r.shortages, score };
      }
      fixGroups({ cfg, staff: st, requests, schedule: best.schedule, days });
      best.staff = st;
      return best;
    };
    let best = once();
    // 休みをみんな同じにできなかったとき(希望休などで出勤日数が届かない人がいる)は、
    // みんなの出勤をその人に合わせて減らし、休みの数をそろえる。土日祝は 4 人になってもよい
    const planned = best.staff.filter((s) => s.planned);
    if (planned.length) {
      const W = planned[0].baseW;
      const short = Math.max(...planned.map((s) => s.minShifts - Object.values(best.schedule[s.id]).filter(Boolean).length));
      const got = W - short;
      if (short > 0) {
        const again = once(got);
        again.offAdjusted = { wanted: days - W, used: days - got };
        best = again;
      }
    }
    best.issues = validate(cfg, staff, requests, best.schedule, best.offAdjusted ? days - best.offAdjusted.used : undefined);
    return best;
  }

  // 休みの合計をみんな同じにする(休みの日数を決めた人は除く)。
  // その月に必要な延べ人数から、ほかの人が出る日数 W を決める。割り切れないぶんは平日に1人多く入れる
  function planWorkDays(cfg, staff, Wover) {
    if (!cfg.rules.equalOff || cfg.rules.equalOff.on === false) return staff;
    const days = daysInMonth(cfg.year, cfg.month);
    let total = 0;
    for (let d = 1; d <= days; d++) total += Object.values(demandOf(cfg, d)).reduce((a, b) => a + b, 0);
    const fixed = staff.filter((s) => s.fixedOff);
    const free = staff.filter((s) => !s.fixedOff);
    if (!free.length) return staff;
    const paid = free.reduce((a, s) => a + (s.paid || 0), 0);
    const rest = total - fixed.reduce((a, s) => a + s.minShifts, 0);
    let W = Math.max(0, Math.ceil((rest + paid) / free.length));
    const set = cfg.othersOff && cfg.othersOff[days];
    if (set !== undefined && set !== null && set !== '') W = Math.max(0, days - set);
    if (Wover !== undefined) W = Wover;
    return staff.map((s) => (s.fixedOff ? s : Object.assign({}, s, { maxShifts: Math.max(0, W - (s.paid || 0)), minShifts: Math.max(0, W - (s.paid || 0)), planned: true, baseW: W })));
  }

  // 表全体を見て、ルール違反と人数の過不足を返す(手で直したあとにも使う)
  function validate(cfg, staff, requests, schedule, Wover) {
    staff = planWorkDays(cfg, staff, Wover);
    const days = daysInMonth(cfg.year, cfg.month);
    const ctx = { cfg, staff, requests, schedule, days };
    const issues = [];
    for (const r of RULES) {
      if (r.kind !== 'hard' || !ruleOn(cfg, r)) continue;
      for (const s of staff) {
        if (r.validateExtra) {
          const msg = r.validateExtra(ctx, s);
          if (msg) issues.push({ rule: r.id, staffId: s.id, day: null, msg: `${ruleLabel(cfg, r)}: ${msg}` });
          continue;
        }
        for (let d = 1; d <= days; d++) {
          const sh = at(ctx, s, d);
          if (!sh) continue;
          schedule[s.id][d] = ''; // 自分自身を外して判定する
          const ok = r.check(ctx, s, d, sh);
          schedule[s.id][d] = sh;
          if (!ok) issues.push({ rule: r.id, staffId: s.id, day: d, msg: ruleLabel(cfg, r) });
        }
      }
    }
    for (let d = 1; d <= days; d++) {
      const need = demandOf(cfg, d);
      for (const t of cfg.shiftTypes) {
        const have = staff.filter((s) => at(ctx, s, d) === t.id).length;
        if (have < (need[t.id] || 0) && isRestDay(cfg, d) && !isClosed(cfg, d)
          && staff.filter((s) => at(ctx, s, d)).length >= (cfg.restDayMinTotal || 4)
          && Object.values(need).reduce((a, b) => a + b, 0) - staff.filter((s) => at(ctx, s, d)).length === 1)
          issues.push({ rule: 'restDayFour', staffId: null, day: d, msg: `${t.name}が1人少ない(土日祝で4人。理想は5人)` });
        else if (have < (need[t.id] || 0)) issues.push({ rule: 'demand', staffId: null, day: d, msg: `${t.name}が ${need[t.id] - have} 人足りない` });
        if (have > (need[t.id] || 0) && !(cfg.weekdayIsMinimum && !isRestDay(cfg, d))) issues.push({ rule: 'demand', staffId: null, day: d, msg: `${t.name}が ${have - need[t.id]} 人多い` });
      }
    }
    return issues;
  }

  // ---------- CSV ----------
  // 1行1人: 名前,できる区分,月の上限,月の下限,1,2,...,31
  //   できる区分: 「早中遅」のように並べる(空ならすべて)
  //   日付の欄:   × 出勤不可 / 休 休み希望 / 早・中・遅 その区分を希望 / 空 どれでも
  function parseCSV(text) {
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((x) => x.trim() !== ''));
  }

  function importStaffCSV(cfg, text) {
    const rows = parseCSV(text.replace(/^\uFEFF/, ''));
    if (!rows.length) return { staff: [], requests: {} };
    const header = rows[0].map((h) => h.trim());
    const dayCol = {};
    header.forEach((h, i) => { const n = parseInt(h, 10); if (String(n) === h && n >= 1 && n <= 31) dayCol[n] = i; });
    const staff = [], requests = {};
    rows.slice(1).forEach((r, idx) => {
      const name = (r[0] || '').trim();
      if (!name) return;
      const id = 's' + (idx + 1);
      const canDo = (r[1] || '').trim()
        ? cfg.shiftTypes.filter((t) => r[1].includes(t.short) || r[1].includes(t.id)).map((t) => t.id)
        : [];
      staff.push({
        id, name, canDo,
        maxShifts: parseInt(r[2], 10) || 0,
        minShifts: parseInt(r[3], 10) || 0,
      });
      requests[id] = {};
      for (const d in dayCol) { const v = (r[dayCol[d]] || '').trim(); if (v) requests[id][d] = v; }
    });
    return { staff, requests };
  }

  function exportScheduleCSV(cfg, staff, schedule) {
    const days = daysInMonth(cfg.year, cfg.month);
    const wd = '日月火水木金土';
    const head = ['名前'];
    for (let d = 1; d <= days; d++) head.push(`${d}(${wd[weekdayOf(cfg.year, cfg.month, d)]})`);
    cfg.shiftTypes.forEach((t) => head.push(t.name + '回数'));
    head.push('出勤日数', '休み日数');
    const lines = [head.join(',')];
    for (const s of staff) {
      const row = [s.name];
      let total = 0;
      const cnt = {};
      for (let d = 1; d <= days; d++) {
        const v = schedule[s.id][d] || '';
        const t = shiftById(cfg, v);
        row.push(t ? t.short : '休');
        if (t) { total++; cnt[v] = (cnt[v] || 0) + 1; }
      }
      cfg.shiftTypes.forEach((t) => row.push(cnt[t.id] || 0));
      row.push(total, days - total);
      lines.push(row.map((x) => (/[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : x)).join(','));
    }
    return lines.join('\n');
  }

  return {
    defaultConfig, generate, validate, importStaffCSV, exportScheduleCSV, parseCSV,
    RULES, ruleLabel, planWorkDays, coverGroupsOf, personalIssues, weekDays, isClosed, closedOf, daysInMonth, weekdayOf, isWeekend, isHoliday, isRestDay, holidaysOf, demandOf, shiftById, isOff, requestedShift, restHours,
  };
});
