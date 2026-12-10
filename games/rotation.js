// 全員同時に回す伝言系ゲーム(伝言お絵描き・文字しばり伝言)の「誰がどの伝言をいつ担当するか」の表。
//
// table[c][r] = 伝言 c をラウンド r に担当する人の番号(order の添字)。table[c][0] = c(最初は持ち主)。
// - どのラウンドでも全員がちょうど1本ずつ担当する
// - 1本の伝言に同じ人は2回入らない(作った人に戻ってこない)
// - 「AさんからBさんへ渡す」組み合わせがなるべく重ならないよう、ランダムに何通りも作って一番散らばったものを選ぶ
//   (固定の「隣へ回す」だと、毎回同じ人から受け取って同じ人へ渡すことになる)
// 3人のときは数学的に「毎回同じ人から受け取る」形しか作れないので、回る向きだけランダムになる。

function shuffle(a, rng) {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [x[i], x[j]] = [x[j], x[i]];
  }
  return x;
}

// ラウンド r の列を、行ごとに「まだその伝言を担当していない人」から選んで埋める(バックトラック)
function fillColumn(table, r, n, rng) {
  const used = new Set();
  const col = new Array(n);
  const rows = shuffle([...Array(n).keys()], rng);
  let steps = 0;
  const go = (k) => {
    if (++steps > 20000) return false;
    if (k === n) return true;
    const c = rows[k];
    for (const p of shuffle([...Array(n).keys()], rng)) {
      if (used.has(p)) continue;
      let seen = false;
      for (let q = 0; q < r; q++) if (table[c][q] === p) { seen = true; break; }
      if (seen) continue;
      used.add(p);
      col[c] = p;
      if (go(k + 1)) return true;
      used.delete(p);
    }
    return false;
  };
  if (!go(0)) return false;
  for (let c = 0; c < n; c++) table[c][r] = col[c];
  return true;
}

// 渡す組み合わせの重なり具合(小さいほどよい)
function badness(table, n, rounds) {
  const pair = new Map();
  let bad = 0;
  for (let c = 0; c < n; c++) {
    for (let r = 1; r < rounds; r++) {
      const k = `${table[c][r - 1]}>${table[c][r]}`;
      const m = (pair.get(k) || 0) + 1;
      pair.set(k, m);
      if (m > 1) bad += 1;
      // すぐ送り返す(A→B のあと B→A)のも少し減点
      if (r >= 2 && table[c][r - 2] === table[c][r]) bad += 0.5;
    }
  }
  return bad;
}

function makeTable(n, rounds, rng = Math.random, tries = 200) {
  rounds = Math.max(1, Math.min(n, rounds));
  let best = null;
  let bestBad = Infinity;
  for (let t = 0; t < tries && bestBad > 0; t++) {
    const table = Array.from({ length: n }, (_, c) => { const row = new Array(rounds); row[0] = c; return row; });
    let ok = true;
    for (let r = 1; r < rounds && ok; r++) ok = fillColumn(table, r, n, rng);
    if (!ok) continue;
    const b = badness(table, n, rounds);
    if (b < bestBad) { best = table; bestBad = b; }
  }
  // 念のため(ふつうは起きない):作れなければ従来の「隣へ回す」
  if (!best) best = Array.from({ length: n }, (_, c) => Array.from({ length: rounds }, (_, r) => (c + r) % n));
  return best;
}

// 表を引きやすくしたもの
class Rotation {
  constructor(n, rounds, rng = Math.random) {
    this.n = n;
    this.rounds = Math.max(1, Math.min(n, rounds));
    this.table = makeTable(n, this.rounds, rng);
    // byRound[r][p] = ラウンド r に p 番目の人が担当する伝言
    this.byRound = Array.from({ length: this.rounds }, (_, r) => {
      const m = new Array(n);
      for (let c = 0; c < n; c++) m[this.table[c][r]] = c;
      return m;
    });
  }
  chainOf(p, r) {
    return this.byRound[r]?.[p] ?? null;
  }
  // 伝言 c のラウンド r の担当者(範囲外は null)
  holder(c, r) {
    return r >= 0 && r < this.rounds ? this.table[c][r] : null;
  }
}

module.exports = { Rotation, makeTable, badness };
