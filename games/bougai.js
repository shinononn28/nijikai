// 妨害お絵描き(3〜4人)
// 毎ラウンド役が回る:描く人 → 妨害する人 → 回答者(4人なら4人目は出題役、お題がランダムなら2人目の回答者)。
// 1. お題を決める(ランダム、または出題役が書く。3人で「プレイヤーが出す」なら妨害する人が書く)
// 2. 描く人がお題の絵を描く
// 3. 妨害する人が、分からなくなるように上から線を足す。元の線は消せない(消しゴム・白なし)。インクに上限あり
// 4. 回答者が答える(3回まで)。当たれば回答者と描いた人に得点、誰も当てられなければ妨害した人に得点
// 判定は表記かよみの完全一致(public/games/shibari-rules.js の sameAnswer)。言い回し違いはホストが結果画面で正解にできる。
const TOPICS = require('./shibari-topics');
const R = require('../public/games/shibari-rules.js');
const { paceMs } = require('./pace');

const TOPIC_MS = 45000;
const GUESS_MS = 45000;
const GRACE_MS = 2500; // 締め切り直前の自動提出を待つ
const MAX_TRIES = 3;
const SAB_SIZES = [3, 7]; // 妨害は細・中だけ
const INK = { few: 3, normal: 5, many: 8 }; // 妨害のインク(キャンバスの横幅何本ぶんの線か)
const PTS = { guess: 2, guess2: 1, drawer: 2, setter: 1, saboteur: 3 };

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 線の長さ(横幅=1。縦は 3/4 の比率で数える)
function strokeLen(s) {
  let len = 0;
  for (let i = 1; i < s.pts.length; i++) {
    const dx = s.pts[i][0] - s.pts[i - 1][0];
    const dy = (s.pts[i][1] - s.pts[i - 1][1]) * 0.75;
    len += Math.hypot(dx, dy);
  }
  return len;
}

function cleanStrokes(list, { sab = false, ink = Infinity } = {}) {
  if (!Array.isArray(list)) return [];
  let total = 0;
  let used = 0;
  const out = [];
  for (const s of list.slice(0, 400)) {
    let pts = Array.isArray(s?.pts) ? s.pts.slice(0, 600).map(([x, y]) => [Math.max(0, Math.min(1, +x || 0)), Math.max(0, Math.min(1, +y || 0))]) : [];
    if (!pts.length) continue;
    let color = /^#[0-9a-f]{6}$/i.test(s.color) ? s.color.toLowerCase() : '#15211d';
    let size = Math.max(1, Math.min(40, +s.size || 4));
    if (sab) {
      // 妨害:白(=消しゴム代わり)は使えない、太さは細・中まで、インクの上限で打ち切り
      if (color === '#ffffff') color = '#15211d';
      size = SAB_SIZES.reduce((a, b) => (Math.abs(b - size) < Math.abs(a - size) ? b : a));
      if (used >= ink) break;
      const kept = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        const d = Math.hypot(pts[i][0] - pts[i - 1][0], (pts[i][1] - pts[i - 1][1]) * 0.75);
        if (used + d > ink) break;
        used += d;
        kept.push(pts[i]);
      }
      pts = kept;
    }
    total += pts.length;
    if (total > 12000) break;
    out.push({ color, size, pts });
  }
  return out;
}

class BougaiGame {
  constructor(ctx, settings, humanIds) {
    this.ctx = ctx;
    this.s = settings;
    this.timers = new Set();
    this.order = shuffle(humanIds);
    this.N = this.order.length;
    this.scores = Object.fromEntries(humanIds.map((id) => [id, 0]));
    this.rounds = this.N * (Number(settings.laps) || 1);
    this.round = -1;
    this.seq = 0;
    this.used = new Set();
    this.gallery = [];
    this.ink = INK[settings.ink] || INK.normal;
    this.ctx.system(`妨害お絵描き。描く→妨害する→当てる、の役が毎回回ります。全${this.rounds}ラウンド`);
    this.nextRound();
  }

  later(ms, fn) {
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, Math.max(0, ms));
    this.timers.add(t);
    return t;
  }
  clearTimers() {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }
  dispose() {
    this.clearTimers();
  }
  name(id) {
    return id ? this.ctx.nameOf(id) : '';
  }
  on(id) {
    return !!id && this.ctx.isConnected(id);
  }
  setPhase(phase, ms = null) {
    this.phase = phase;
    this.endsAt = ms ? Date.now() + ms : null;
    this.seq++;
  }
  randomTopic() {
    let t = pick(TOPICS);
    for (let i = 0; i < 30 && this.used.has(t[0]); i++) t = pick(TOPICS);
    this.used.add(t[0]);
    return { text: t[0], yomi: t[1] };
  }
  roleOf(pid) {
    const r = this.roles;
    if (!r) return null;
    if (pid === r.drawer) return 'drawer';
    if (pid === r.saboteur) return 'saboteur';
    if (r.guessers.includes(pid)) return 'guesser';
    if (pid === r.setter) return 'setter';
    return null;
  }

  // ---------- 進行 ----------
  nextRound() {
    this.clearTimers();
    if (this.result) this.finalizeScores();
    this.round++;
    if (this.round >= this.rounds) return this.finish();
    const o = this.order;
    const at = (k) => o[(this.round + k) % this.N];
    const playerTopic = this.s.topic === 'player';
    this.roles = { drawer: at(0), saboteur: at(1), guessers: [at(2)], setter: null };
    if (this.N >= 4) {
      if (playerTopic) this.roles.setter = at(3);
      else this.roles.guessers.push(at(3));
    }
    this.topic = null;
    this.drawing = null;
    this.sabotage = null;
    this.guesses = {}; // pid → [{ text, ok }]
    this.correctOrder = []; // 正解した順
    this.result = null;
    this.override = {}; // ホストが「正解にする」にした回答者
    if (playerTopic) {
      // 出題役(3人のときは妨害する人)がお題を書く
      this.topicBy = this.roles.setter || this.roles.saboteur;
      this.suggest = [0, 1, 2].map(() => this.randomTopic());
      const ms = paceMs(this.s, TOPIC_MS);
      this.setPhase('topic', ms);
      this.later(ms, () => this.setTopic(this.suggest[0]));
      this.ctx.update();
      return;
    }
    this.topicBy = null;
    this.setTopic(this.randomTopic());
  }

  setTopic(topic) {
    if (this.phase === 'draw') return;
    this.clearTimers();
    this.topic = topic;
    const ms = (Number(this.s.drawSec) || 30) * 1000;
    this.setPhase('draw', ms);
    this.later(ms + GRACE_MS, () => this.submitDrawing(this.roles.drawer, { strokes: [] }, true));
    this.ctx.update();
  }

  submitTopic(pid, payload) {
    if (this.phase !== 'topic' || pid !== this.topicBy) return;
    const text = clean(payload.text, 20);
    let yomi = clean(payload.yomi, 30);
    if (!yomi && R.kanaOnly(text)) yomi = text;
    if (!text) return this.ctx.emitTo(pid, 'error', { error: 'お題を入れてください' });
    if (yomi && !R.kanaOnly(yomi)) return this.ctx.emitTo(pid, 'error', { error: 'よみはひらがな(カタカナ)で入れてください' });
    this.setTopic({ text, yomi: yomi || text });
  }

  submitDrawing(pid, payload, timeUp = false) {
    if (this.phase !== 'draw' || pid !== this.roles.drawer) return;
    if (payload.auto) {
      this.pendingDraw = payload.strokes;
      return;
    }
    this.clearTimers();
    this.drawing = cleanStrokes(timeUp ? this.pendingDraw || payload.strokes : payload.strokes);
    this.pendingDraw = null;
    const ms = (Number(this.s.sabSec) || 45) * 1000;
    this.setPhase('sabotage', ms);
    this.later(ms + GRACE_MS, () => this.submitSabotage(this.roles.saboteur, { strokes: [] }, true));
    this.ctx.update();
  }

  submitSabotage(pid, payload, timeUp = false) {
    if (this.phase !== 'sabotage' || pid !== this.roles.saboteur) return;
    if (payload.auto) {
      this.pendingSab = payload.strokes;
      return;
    }
    this.clearTimers();
    this.sabotage = cleanStrokes(timeUp ? this.pendingSab || payload.strokes : payload.strokes, { sab: true, ink: this.ink });
    this.pendingSab = null;
    const ms = paceMs(this.s, GUESS_MS);
    this.setPhase('guess', ms);
    this.later(ms, () => this.showResult());
    this.ctx.update();
  }

  guess(pid, payload) {
    if (this.phase !== 'guess' || !this.roles.guessers.includes(pid)) return;
    const list = (this.guesses[pid] ||= []);
    if (list.length >= MAX_TRIES || list.some((g) => g.ok)) return;
    const text = clean(payload.text, 30);
    if (!text) return;
    const ok = R.sameAnswer(text, this.topic.text) || R.sameAnswer(text, this.topic.yomi);
    list.push({ text, ok });
    if (ok) this.correctOrder.push(pid);
    // 回答者全員が当てたか、回数を使い切ったら結果へ
    const done = this.roles.guessers.every((g) => !this.on(g) || (this.guesses[g] || []).some((x) => x.ok) || (this.guesses[g] || []).length >= MAX_TRIES);
    if (done) return this.showResult();
    this.ctx.update();
  }

  showResult() {
    if (this.phase !== 'guess') return;
    this.clearTimers();
    this.result = true;
    this.setPhase('result');
    const anyOk = this.correctOrder.length > 0;
    this.ctx.system(`お題は「${this.topic.text}」。${anyOk ? `${this.correctOrder.map((id) => `${this.name(id)}さん`).join('・')}が正解!` : `誰も当てられず、${this.name(this.roles.saboteur)}さんの妨害成功`}`);
    this.ctx.update();
  }

  // 結果画面での人の判定:ホストが回答者を「正解にする/戻す」
  setOverride(pid, target, ok, isHost) {
    if (this.phase !== 'result' || !isHost || !this.roles.guessers.includes(target)) return;
    if (ok) this.override[target] = true;
    else delete this.override[target];
  }

  // 正解した人(自動判定 + ホストの判定)。順番は自動判定で当てた順、そのあとにホスト判定
  winners() {
    const list = [...this.correctOrder];
    for (const g of this.roles.guessers) if (this.override[g] && !list.includes(g)) list.push(g);
    return list;
  }
  // このラウンドの得点
  roundPoints() {
    const pts = {};
    const add = (id, n) => { if (id) pts[id] = (pts[id] || 0) + n; };
    const w = this.winners();
    if (w.length) {
      w.forEach((id, i) => add(id, i === 0 ? PTS.guess : PTS.guess2));
      add(this.roles.drawer, PTS.drawer);
      add(this.roles.setter, PTS.setter);
    } else add(this.roles.saboteur, PTS.saboteur);
    return pts;
  }
  finalizeScores() {
    const pts = this.roundPoints();
    for (const [id, n] of Object.entries(pts)) if (id in this.scores) this.scores[id] += n;
    this.gallery.push({
      topic: this.topic,
      drawer: this.roles.drawer,
      saboteur: this.roles.saboteur,
      drawing: this.drawing,
      sabotage: this.sabotage,
      ok: this.winners().length > 0,
    });
    this.result = null;
  }

  finish() {
    this.clearTimers();
    this.setPhase('ended');
    const top = Math.max(...Object.values(this.scores));
    const winners = Object.keys(this.scores).filter((id) => this.scores[id] === top);
    this.ctx.system(`ゲーム終了。優勝は${winners.map((id) => `${this.name(id)}さん`).join('・')}(${top}点)`);
    this.ctx.update();
  }

  action(pid, type, payload, { isHost }) {
    payload = payload || {};
    if (type === 'topic') return this.submitTopic(pid, payload);
    if (type === 'draw') return this.submitDrawing(pid, payload);
    if (type === 'sabotage') return this.submitSabotage(pid, payload);
    if (type === 'guess') return this.guess(pid, payload);
    if (type === 'override') { this.setOverride(pid, payload.target, !!payload.ok, isHost); return this.ctx.update(); }
    if (type === 'next' && isHost && this.phase === 'result') return this.nextRound();
    if (type === 'finish' && isHost && this.phase === 'ended') return this.ctx.finish();
  }

  onJoin() {
    this.ctx.update();
  }
  onLeave() {
    this.onConnectionChange();
  }
  // 担当の人がいなくなったら、空のまま先へ進める
  onConnectionChange() {
    const r = this.roles;
    if (!r) return;
    if (this.phase === 'topic' && !this.on(this.topicBy)) this.setTopic(this.suggest[0]);
    else if (this.phase === 'draw' && !this.on(r.drawer)) this.submitDrawing(r.drawer, { strokes: [] }, true);
    else if (this.phase === 'sabotage' && !this.on(r.saboteur)) this.submitSabotage(r.saboteur, { strokes: [] }, true);
    else if (this.phase === 'guess' && !r.guessers.some((g) => this.on(g))) this.showResult();
    this.ctx.update();
  }

  // ---------- 見せる情報 ----------
  view(pid) {
    const ph = this.phase;
    const role = this.roleOf(pid);
    const r = this.roles || {};
    const isGuesser = role === 'guesser';
    const open = ph === 'result' || ph === 'ended';
    const v = {
      phase: ph,
      seq: this.seq,
      endsAt: this.endsAt,
      round: Math.min(this.round + 1, this.rounds),
      rounds: this.rounds,
      role,
      roles: this.roles
        ? { drawer: this.name(r.drawer), saboteur: this.name(r.saboteur), guessers: r.guessers.map((g) => this.name(g)), setter: r.setter ? this.name(r.setter) : null }
        : null,
      topicByName: this.topicBy ? this.name(this.topicBy) : null,
      isTopicBy: pid === this.topicBy && ph === 'topic',
      suggest: pid === this.topicBy && ph === 'topic' ? this.suggest : null,
      // お題は回答者には結果まで見せない
      topic: this.topic && (!isGuesser || open) ? this.topic : null,
      ink: this.ink,
      maxTries: MAX_TRIES,
      // 描いている途中の絵は、描く人の手元だけ。妨害の段階からは元の絵を、回答の段階からは妨害後の絵を見せる
      drawing: (ph === 'sabotage' && role === 'saboteur') || ((ph === 'guess' || open) && this.drawing) ? this.drawing : null,
      sabotage: (ph === 'guess' || open) ? this.sabotage : null,
      // 元の絵(妨害なし)は結果で全員に見せる
      showOriginal: open,
      guesses: ph === 'guess' || open
        ? (r.guessers || []).map((g) => ({ id: g, name: this.name(g), list: this.guesses[g] || [], override: !!this.override?.[g] }))
        : null,
      myTries: isGuesser ? (this.guesses[pid] || []).length : 0,
      myOk: isGuesser ? (this.guesses[pid] || []).some((x) => x.ok) : false,
      points: ph === 'result' ? this.roundPoints() : null,
      scores: Object.keys(this.scores)
        .map((id) => ({ id, name: this.name(id), score: this.scores[id], connected: this.on(id), role: this.roleOf(id) }))
        .sort((a, b) => b.score - a.score),
    };
    if (ph === 'ended') {
      v.gallery = this.gallery.map((g) => ({ topic: g.topic, drawer: this.name(g.drawer), saboteur: this.name(g.saboteur), drawing: g.drawing, sabotage: g.sabotage, ok: g.ok }));
    }
    return v;
  }
}

module.exports = {
  id: 'bougai',
  name: '妨害お絵描き',
  tagline: '描いた絵に、次の人がわざと線を足して分からなくする。消せないから、描く側も工夫がいる。',
  description:
    '3〜4人で役を回します。描く人がお題の絵を描き、妨害する人がそれが分からなくなるように上から線を足し、回答者が当てます(3回まで)。' +
    '妨害は元の線を消せず(消しゴム・白なし)、インクにも上限があります。当たれば回答者と描いた人に、誰も当てられなければ妨害した人に得点。4人ならお題を書く出題役(ランダムのときは2人目の回答者)が加わります。',
  minPlayers: 3,
  maxPlayers: 4,
  settings: [
    {
      key: 'topic',
      label: 'お題',
      default: 'random',
      options: [
        { value: 'random', label: 'ランダム(4人なら回答者2人)' },
        { value: 'player', label: 'プレイヤーが出す(4人なら出題役、3人なら妨害する人)' },
      ],
    },
    { key: 'laps', label: '役が何周するか', default: 1, options: [1, 2].map((n) => ({ value: n, label: `${n}周` })) },
    { key: 'drawSec', label: '描く時間', default: 30, options: [20, 30, 45, 60].map((n) => ({ value: n, label: `${n}秒` })) },
    { key: 'sabSec', label: '妨害する時間', default: 45, options: [30, 45, 60, 90].map((n) => ({ value: n, label: `${n}秒` })) },
    {
      key: 'ink',
      label: '妨害のインク',
      default: 'normal',
      options: [
        { value: 'few', label: '少なめ(描く人有利)' },
        { value: 'normal', label: 'ふつう' },
        { value: 'many', label: '多め(妨害有利)' },
      ],
    },
  ],
  client: ['bougai.js'],
  create: (ctx, settings, playerIds) => new BougaiGame(ctx, settings, playerIds),
  _internal: { cleanStrokes, strokeLen, INK, BougaiGame },
};
