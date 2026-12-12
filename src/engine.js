// Sub planner engine: port of the POC sub_plan.py. No dependencies.
// players: [{name, bh, sc, reb, def, pos: {"1":0|1|undefined,...}}]  (0 = main position, 1 = can play)
// opts: {quarterMinutes (period length), periods (4 quarters or 2 halves), spq (stints per quarter-equivalent: 2 or 3), groups:[[names]], mustStart:[names], avoid:[[a,b]],
//        overrides:[{when:[names], positions:{name:"3"}}], seasonExtra:{name:int},
//        boost:[names], boostEven:bool, seed:string, timeMs}
const SubEngine = (() => {
  const CATS = ["bh", "sc", "reb", "def"];
  const W_OOP = 15;

  function hash(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
  function rng(seed) { let a = hash(String(seed)) || 1; return () => { a ^= a << 13; a ^= a >>> 17; a ^= a << 5; return (a >>> 0) / 4294967296; }; }
  function shuffle(arr, r) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }
  function combos(arr, k) {
    const out = [], cur = [];
    (function go(s) { if (cur.length === k) { out.push(cur.slice()); return; } for (let i = s; i < arr.length; i++) { cur.push(arr[i]); go(i + 1); cur.pop(); } })(0);
    return out;
  }
  function perms(arr) {
    if (arr.length <= 1) return [arr.slice()];
    const out = [];
    arr.forEach((x, i) => { for (const p of perms(arr.slice(0, i).concat(arr.slice(i + 1)))) out.push([x, ...p]); });
    return out;
  }

  function pickStints(n, override) {
    if (override) return override;
    let best = null;
    for (const s of [2, 3]) {
      const off = 4 * s * (n - 5);
      const key = [off % n === 0 ? 0 : 1, s];
      if (!best || key[0] < best[0][0] || (key[0] === best[0][0] && key[1] < best[0][1])) best = [key, s];
    }
    return best[1];
  }

  // How many stints each player SITS. Fairness first: boost, then fewest season extra stints.
  function sitTargets(names, k, off, o) {
    const n = names.length, total = k * off, lo = Math.floor(total / n);
    const nMore = total % n ? n * (lo + 1) - total : 0; // players who sit only lo (play extra)
    const extra = o.seasonExtra || {}, boost = (o.boost || []).filter(p => names.includes(p));
    const key = p => [boost.includes(p) ? 0 : 1, extra[p] || 0];
    const cmp = (a, b) => { const x = key(a), y = key(b); return x[0] - y[0] || x[1] - y[1] || (hash((o.seed || "") + a) - hash((o.seed || "") + b)); };
    const order = names.slice().sort(cmp);
    const target = {};
    let tie = null;
    if (total % n) {
      order.forEach((p, i) => target[p] = i < nMore ? lo : lo + 1);
      const same = (a, b) => key(a)[0] === key(b)[0] && key(a)[1] === key(b)[1];
      const cut = order[nMore - 1];
      const tied = order.filter(p => same(p, cut));
      const sure = order.slice(0, nMore).filter(p => !same(p, cut));
      if (tied.length > nMore - sure.length) tie = { tied, slots: nMore - sure.length, lo };
    } else {
      names.forEach(p => target[p] = lo);
      if (boost.length && o.boostEven) {
        const givers = order.slice().reverse().filter(p => !boost.includes(p)).slice(0, boost.length);
        boost.slice(0, givers.length).forEach(p => target[p] -= 1);
        givers.forEach(p => target[p] += 1);
      }
    }
    return { target, tie };
  }

  function fixedFor(on, overrides) {
    const fixed = {};
    for (const ov of overrides || []) if (ov.when.length && ov.when.every(p => on.includes(p))) Object.assign(fixed, ov.positions);
    return fixed;
  }

  // Best position assignment for 5 on-court players. Returns [p1..p5].
  function assignPositions(on, P, overrides) {
    const fixed = fixedFor(on, overrides);
    let best = null, bc = Infinity;
    for (const perm of perms(on)) {
      if (Object.entries(fixed).some(([p, pos]) => perm[+pos - 1] !== p)) continue;
      let c = 0;
      perm.forEach((p, i) => {
        const r = P[p].pos[i + 1];
        if (r !== undefined && r !== null) c += r;
        else {
          const listed = Object.keys(P[p].pos).filter(k => P[p].pos[k] !== undefined && P[p].pos[k] !== null).map(Number);
          c += 9 + (listed.length ? 5 * Math.min(...listed.map(x => Math.abs(i + 1 - x))) : 0);
        }
      });
      if (c < bc) { bc = c; best = perm; }
    }
    return best || on.slice();
  }

  function posFit(on, P, overrides) {
    const lineup = assignPositions(on, P, overrides), fixed = fixedFor(on, overrides);
    let oop = 0, rank = 0;
    lineup.forEach((p, i) => {
      if (fixed[p] === String(i + 1)) return;
      const r = P[p].pos[i + 1];
      if (r !== undefined && r !== null) rank += r; else oop++;
    });
    return [oop, rank];
  }

  const cache = { key: null, C: null };
  // Most sits possible in r stints with no 3 in a row, after a current sitting run of `run`.
  function maxSits(r, run) { let s = 0; for (let i = 0; i < r; i++) { if (run < 2) { s++; run++; } else run = 0; } return s; }
  const total = p => CATS.reduce((s, c) => s + (+p[c] || 0), 0);

  function solve(players, o, target, timeMs) {
    const P = Object.fromEntries(players.map(p => [p.name, p]));
    const names = players.map(p => p.name), n = names.length;
    const spq = pickStints(n, o.spq), k = 4 * spq, off = n - 5;
    if (off <= 0) return { sits: Array.from({ length: k }, () => []), spq, score: 0 };
    const groups = (o.groups || []).map(g => g.filter(p => P[p])).filter(g => g.length);
    const avoid = (o.avoid || []).filter(pr => pr.length === 2 && pr.every(p => P[p]));
    const starters = new Set((o.mustStart || []).filter(p => P[p]));
    const idx = Object.fromEntries(names.map((p, i) => [p, i]));
    const ck = names.join("|") + JSON.stringify([groups, avoid, o.overrides || []]);
    let C = cache.key === ck ? cache.C.slice() : [];
    if (cache.key !== ck) for (const bench of combos(names, off)) {
      const on = names.filter(p => !bench.includes(p));
      if (groups.some(g => !g.some(p => on.includes(p)))) continue;
      const fit = posFit(on, P, o.overrides);
      C.push({ bench, mask: bench.reduce((m, p) => m | (1 << idx[p]), 0), bi: bench.map(p => idx[p]),
        tot: on.reduce((s, p) => s + total(P[p]), 0), reb: on.reduce((s, p) => s + (+P[p].reb || 0), 0),
        bh: on.reduce((s, p) => s + (+P[p].bh || 0), 0), av: avoid.filter(([a, b]) => on.includes(a) && on.includes(b)).length,
        fit: W_OOP * fit[0] + fit[1] });
    }
    cache.key = ck; cache.C = C.slice();
    if (!C.length) return null;
    const r = rng((o.seed || "") + "|" + JSON.stringify(target));
    shuffle(C, r);
    const startMask = [...starters].reduce((m, p) => m | (1 << idx[p]), 0);
    const tgt = names.map(p => target[p]), cnt = names.map(() => 0);
    const path = [];
    let best = null, bestScore = Infinity;
    const t0 = Date.now();
    let nodes = 0, timedOut = false;

    const score = () => {
      let mxT = -1e9, mnT = 1e9, mxR = -1e9, mnR = 1e9, mxB = -1e9, mnB = 1e9, av = 0, fit = 0;
      for (const c of path) {
        mxT = Math.max(mxT, c.tot); mnT = Math.min(mnT, c.tot); mxR = Math.max(mxR, c.reb); mnR = Math.min(mnR, c.reb);
        mxB = Math.max(mxB, c.bh); mnB = Math.min(mnB, c.bh); av += c.av; fit += c.fit;
      }
      return 10 * (mxT - mnT) - 5 * mnT + 4 * (mxR - mnR) - 3 * mnR + 3 * (mxB - mnB) - 2 * mnB
        + 12 * av - 2 * path[k - 1].tot - path[0].tot + fit;
    };

    const strict = off <= 5; // 11+ players: someone must sit back-to-back; then cap it at 2 in a row
    function dfs(i, prevMask, prev2 = 0) {
      if ((++nodes & (strict ? 1023 : 15)) === 0 && Date.now() - t0 > timeMs) timedOut = true;
      if (timedOut) return;
      if (i === k) {
        for (let j = 0; j < n; j++) if (cnt[j] !== tgt[j]) return;
        const s = score();
        if (s < bestScore) { bestScore = s; best = path.map(c => c.bench.slice().sort()); }
        return;
      }
      const remAfter = k - i - 1;
      let list = C;
      if (!strict) { // most-needed first, so a valid rotation turns up fast
        const need = c => c.bi.reduce((s, j) => s + tgt[j] - cnt[j], 0);
        list = C.map(c => [need(c), c]).sort((a, b) => b[0] - a[0]).map(x => x[1]);
      }
      for (const c of list) {
        if (strict ? (c.mask & prevMask) : (c.mask & prevMask & prev2)) continue;
        if (i === 0 && (c.mask & startMask)) continue;
        let ok = true;
        for (const j of c.bi) if (cnt[j] + 1 > tgt[j]) { ok = false; break; }
        if (!ok) continue;
        for (const j of c.bi) cnt[j]++;
        let feasible = true;
        for (let j = 0; j < n; j++) {
          const benchNow = (c.mask >> j) & 1;
          const cap = strict ? Math.floor((remAfter + (benchNow ? 0 : 1)) / 2)
            : maxSits(remAfter, benchNow ? (((prevMask >> j) & 1) ? 2 : 1) : 0);
          if (tgt[j] - cnt[j] > cap) { feasible = false; break; }
        }
        if (feasible) { path.push(c); dfs(i + 1, c.mask, prevMask); path.pop(); }
        for (const j of c.bi) cnt[j]--;
        if (timedOut) return;
      }
    }
    dfs(0, 0);
    if (!best) return null;
    return { sits: best, spq, score: bestScore, complete: !timedOut };
  }

  function plan(players, o) {
    const names = players.map(p => p.name), n = names.length;
    if (n < 5) throw new Error("You need at least 5 available players.");
    if (n > 15) throw new Error("This planner handles up to 15 available players.");
    const spq = pickStints(n, o.spq), k = 4 * spq, off = n - 5;
    const budget = o.timeMs || 4000;
    // Equal time comes first: a group with only one player here would force him to play the whole game.
    const warnings = [];
    const gn = o.groupNames || [], keepG = (o.groups || []).map((g, gi) => {
      const here = g.filter(p => names.includes(p)), nm = (gn[gi] || "").trim(), lbl = nm ? `the ${nm} rule (${g.join(" or ")})` : `"${g.join(" or ")}"`;
      if (here.length === 1) warnings.push(`Only ${here[0]} is here from ${lbl}, so that rule is off for this game (keeps playing time equal).`);
      if (here.length > 1 && here.length * Math.ceil(k * 5 / n) < k) {
        warnings.push(`With ${n} players, ${here.join(" and ")} can't cover every stint on equal time, so ${lbl} is off for this game.`);
        return false;
      }
      return here.length !== 1;
    });
    o = { ...o, groups: (o.groups || []).filter((_, i) => keepG[i]), groupNames: (o.groups || []).map((_, i) => gn[i] || "").filter((_, i) => keepG[i]) };
    let res = null;
    const { target, tie } = sitTargets(names, k, off, o);
    let targetUsed = target;
    if (tie && off > 0) {
      let options = combos(tie.tied, tie.slots);
      if (options.length > 200) options = shuffle(options, rng(o.seed || "")).slice(0, 200);
      {
        const each = Math.max(10, Math.floor(budget / options.length));
        for (const pick of options) {
          const t = { ...target };
          tie.tied.forEach(p => t[p] = pick.includes(p) ? tie.lo : tie.lo + 1);
          const r = solve(players, o, t, each);
          if (r && (!res || r.score < res.score)) { res = r; targetUsed = t; }
        }
      }
    }
    if (!res) res = solve(players, o, target, budget);
    if (!res) throw new Error("No rotation fits all the rules. Try removing a must-start player or an \"at least one of\" group, then plan again.");
    const out = build(players, o, res, targetUsed, tie); out.warnings = warnings; out.opts = o; out.tie = tie; out.players = players; return out;
  }

  function fmt(m) { const mm = Math.floor(m + 1e-9), ss = Math.round((m - mm) * 60); return ss === 60 ? `${mm + 1}:00` : `${mm}:${String(ss).padStart(2, "0")}`; }

  function build(players, o, res, target, tie, lineups) {
    const P = Object.fromEntries(players.map(p => [p.name, p]));
    const periods = o.periods === 2 ? 2 : 4, spp = res.spq * 4 / periods; // stints per period
    const names = players.map(p => p.name), qm = o.quarterMinutes, spq = spp, len = qm / spp;
    const rows = [], mins = Object.fromEntries(names.map(p => [p, 0])), stints = Object.fromEntries(names.map(p => [p, 0]));
    res.sits.forEach((bench, i) => {
      const q = Math.floor(i / spq) + 1, start = qm - (i % spq) * len;
      const on = names.filter(p => !bench.includes(p));
      const lineup = lineups ? lineups[i].slice() : assignPositions(on, P, o.overrides);
      on.forEach(p => { mins[p] += len; stints[p]++; });
      const prev = rows.length ? rows[rows.length - 1].on : null;
      const oop = lineup.filter((p, j) => { const r = P[p].pos[j + 1]; return (r === undefined || r === null) && fixedFor(on, o.overrides)[p] !== String(j + 1); });
      rows.push({ q, from: fmt(start), to: fmt(start - len), on, lineup, bench: bench.slice(),
        in: prev ? on.filter(p => !prev.includes(p)) : [], out: prev ? prev.filter(p => !on.includes(p)) : [],
        rating: on.reduce((s, p) => s + total(P[p]), 0), oop });
    });
    // This game / season columns
    const prior = o.seasonExtra || {}, boost = o.boost || [];
    const counts = {}; names.forEach(p => counts[stints[p]] = (counts[stints[p]] || 0) + 1);
    const typical = +Object.entries(counts).sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
    const median = arr => { const v = arr.slice().sort((a, b) => a - b); return v[Math.floor((v.length - 1) / 2)]; };
    const priorMid = median(names.map(p => prior[p] || 0));
    const gameMid = median(names.map(p => stints[p]));
    const after = Object.fromEntries(names.map(p => [p, (prior[p] || 0) + stints[p] - gameMid]));
    const tied = tie ? tie.tied : [];
    const roster = names.map(p => {
      const d = stints[p] - typical;
      let why = "";
      if (d > 0) why = boost.includes(p) ? "Boost" : ((prior[p] || 0) < priorMid ? "Catch-up" : (tied.includes(p) ? "Tie-break" : "Rotation"));
      if (d < 0) why = boost.length ? "for boost" : "rotation";
      const s = after[p];
      const positions = [...new Set(rows.flatMap(r => r.lineup.map((x, j) => x === p ? String(j + 1) : null)).filter(Boolean))].sort();
      return { name: p, minutes: mins[p], stints: stints[p], positions,
        thisGame: d ? `${d > 0 ? "+" : ""}${d} stint${Math.abs(d) > 1 ? "s" : ""} (${why})` : "",
        season: s === 0 ? "Even" : `${s > 0 ? "+" : ""}${s} stint${Math.abs(s) > 1 ? "s" : ""}` };
    });
    return { rows, roster, spq, periods, stintMinutes: len, score: res.score, complete: res.complete, fmt };
  }

  // Season extra stints from saved games, as in the POC Minutes Log.
  // games: [{stints:{name:n}, adj:{name:-1|0|1}}]
  function seasonExtra(games) {
    const extra = {};
    for (const g of games) {
      const s = {};
      for (const [p, n] of Object.entries(g.stints)) s[p] = n + ((g.adj || {})[p] || 0);
      const vals = Object.values(s); if (!vals.length) continue;
      // Compare each player only with teammates in the games he played: stints minus that game's typical (median) stints.
      // Missed games count 0, so being absent never puts anyone behind.
      const v = vals.slice().sort((a, b) => a - b), mid = v[Math.floor((v.length - 1) / 2)];
      for (const [p, n] of Object.entries(s)) extra[p] = (extra[p] || 0) + n - mid;
    }
    return extra;
  }

  // Rebuild a plan after a coach edits lineups by hand. lineups: [[p1..p5] per stint]
  function rebuild(prev, lineups) {
    const names = prev.players.map(p => p.name);
    const sits = lineups.map(l => names.filter(n => !l.includes(n)));
    const out = build(prev.players, prev.opts, { sits, spq: prev.spq * prev.periods / 4, score: prev.score, complete: true }, null, prev.tie, lineups);
    out.warnings = prev.warnings; out.opts = prev.opts; out.tie = prev.tie; out.players = prev.players;
    return out;
  }

  return { plan, rebuild, seasonExtra, fmt, pickStints };
})();
if (typeof module !== "undefined") module.exports = SubEngine;
