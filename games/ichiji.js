// 一字縛り伝言(協力)
// 毎ラウンド1人が回答者、残りが伝える側。伝える側は1人1文字だけ出して、回答者にお題を当ててもらう。
// - お題はランダム(表記+よみのリスト)か、伝える側が入力する。お題の文字(表記とよみの両方)は使えない
//   (1人1文字だと、人数がお題の文字数以上なら、そのまま1文字ずつ書けてしまうため)
// - 伝える側だけの「作戦」チャットで相談できる。回答者には見えない
// - 出た文字は並べ替えて(順番はランダム)、誰が出したかも伏せて回答者に見せる。回答は1回きり
// - 全員が1回ずつ(設定で2回ずつ)回答者をやり、何問当てられたかを数える
//
// 「同じ文字」の判定は public/games/shibari-rules.js(ひらがなとカタカナは同じ、全角/半角も同じ)。
const TOPICS = require('./shibari-topics');
const R = require('../public/games/shibari-rules.js');
const { paceMs } = require('./pace');

const TOPIC_MS = 45000;
const JUDGE_MS = 20000;
const GRACE_MS = 1500; // 締め切り直前の提出を拾う
const MAX_TOPIC = 20;
const FOLD = { fold: true, base: false };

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

// お題から使えない文字の集合を作る(表記とよみの両方)
function bannedOf(topic) {
  const set = new Set();
  R.addAll(set, topic.text, FOLD);
  R.addAll(set, topic.yomi, FOLD);
  return set;
}

// 1文字かどうか・使える文字かを調べる。{ ok, ch, error }
function checkChar(raw, banned) {
  const s = String(raw ?? '').normalize('NFC').replace(/\s+/g, '');
  const list = Array.from(s);
  if (list.length === 0) return { ok: false, error: '1文字入れてください' };
  if (list.length > 1) return { ok: false, error: '1文字だけです' };
  const ch = list[0];
  const key = R.keyOf(ch, FOLD);
  if (banned.has(key)) return { ok: false, error: `「${ch}」はお題の文字なので使えません` };
  return { ok: true, ch };
}

class IchijiGame {
  constructor(ctx, settings, humanIds) {
    this.ctx = ctx;
    this.s = settings;
    this.timers = new Set();
    this.left = new Set();
    this.players = [...humanIds];
    this.order = [];
    for (let l = 0; l < (Number(settings.laps) || 1); l++) this.order.push(...shuffle(humanIds));
    this.turn = -1;
    this.seq = 0;
    this.history = []; // { answerer, topic, chars: [{ by, ch }], answer, correct, how }
    this.used = new Set(); // ランダムのお題がかぶらないように
    this.ctx.system(
      `一字縛り伝言。回答者以外は1人1文字だけで伝えます(お題の文字は使えない)。伝える側は「作戦」チャットで相談できます。全${this.order.length}問`,
    );
    this.nextRound();
  }

  // ---------- 小道具 ----------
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
    return this.ctx.nameOf(id);
  }
  on(id) {
    return !this.left.has(id) && this.ctx.isConnected(id);
  }
  setPhase(phase, ms = null) {
    this.phase = phase;
    this.endsAt = ms ? Date.now() + ms : null;
    this.seq++;
  }
  // 伝える側(このラウンドの回答者以外で、抜けていない人)
  team() {
    return this.players.filter((id) => id !== this.answerer && !this.left.has(id));
  }
  randomTopic() {
    let t = pick(TOPICS);
    for (let i = 0; i < 30 && this.used.has(t[0]); i++) t = pick(TOPICS);
    this.used.add(t[0]);
    return { text: t[0], yomi: t[1] };
  }

  // ---------- 進行 ----------
  nextRound() {
    this.clearTimers();
    this.turn++;
    // 抜けた人の番は飛ばす
    while (this.turn < this.order.length && this.left.has(this.order[this.turn])) this.turn++;
    if (this.turn >= this.order.length) return this.finish();
    this.answerer = this.order[this.turn];
    this.topic = null;
    this.banned = new Set();
    this.chars = {}; // pid → 文字
    this.reveal = null;
    this.answer = null;
    this.judge = null;
    this.result = null;
    if (this.s.topic === 'custom') {
      this.suggest = [0, 1, 2].map(() => this.randomTopic());
      this.setPhase('topic', paceMs(this.s, TOPIC_MS));
      this.later(paceMs(this.s, TOPIC_MS), () => this.setTopic(this.suggest[0], null));
      this.ctx.update();
      return;
    }
    this.setTopic(this.randomTopic(), null);
  }

  // お題を決めて「1文字ずつ出す」へ
  setTopic(topic, by) {
    if (this.phase === 'hint' || this.phase === 'answer') return;
    this.clearTimers();
    this.topic = { ...topic, by };
    this.banned = bannedOf(this.topic);
    const ms = (Number(this.s.hintSec) || 90) * 1000;
    this.setPhase('hint', ms);
    this.later(ms + GRACE_MS, () => this.startAnswer());
    if (by) this.ctx.post({ type: 'tip', channel: 'team', channelLabel: '作戦', text: `${this.name(by)}さんがお題を決めました:${topic.text}(${topic.yomi})` }, this.team());
    this.ctx.update();
  }

  submitTopic(pid, payload) {
    if (this.phase !== 'topic' || !this.team().includes(pid)) return;
    const text = clean(payload.text, MAX_TOPIC);
    let yomi = clean(payload.yomi, 30);
    if (!yomi && R.kanaOnly(text)) yomi = text;
    if (!text) return this.ctx.emitTo(pid, 'error', { error: 'お題を入れてください' });
    if (!R.kanaOnly(yomi)) return this.ctx.emitTo(pid, 'error', { error: 'よみをひらがな(カタカナ)で入れてください' });
    this.setTopic({ text, yomi }, pid);
  }

  submitChar(pid, payload) {
    if (this.phase !== 'hint' || !this.team().includes(pid)) return;
    if (payload.clear) {
      delete this.chars[pid];
      return this.ctx.update();
    }
    const r = checkChar(payload.ch, this.banned);
    if (!r.ok) return this.ctx.emitTo(pid, 'error', { error: r.error });
    this.chars[pid] = r.ch;
    // 全員が出して「確定」したら早めに進む
    if (payload.done) (this.ready ||= new Set()).add(pid);
    this.checkAllReady();
    this.ctx.update();
  }

  setReady(pid, ready) {
    if (this.phase !== 'hint' || !this.team().includes(pid)) return;
    this.ready ||= new Set();
    if (ready && this.chars[pid]) this.ready.add(pid);
    else this.ready.delete(pid);
    this.checkAllReady();
    this.ctx.update();
  }

  checkAllReady() {
    const team = this.team().filter((id) => this.on(id));
    if (team.length && team.every((id) => this.ready?.has(id) && this.chars[id])) this.startAnswer();
  }

  startAnswer() {
    if (this.phase !== 'hint') return;
    this.clearTimers();
    this.ready = null;
    // 並びはランダム。誰が出したかは回答者には見せない
    this.reveal = shuffle(this.team().filter((id) => this.chars[id]).map((id) => ({ by: id, ch: this.chars[id] })));
    if (!this.on(this.answerer)) return this.closeAnswer('');
    const ms = (Number(this.s.answerSec) || 45) * 1000;
    this.setPhase('answer', ms);
    this.later(ms + GRACE_MS, () => this.closeAnswer(''));
    this.ctx.system(`${this.reveal.length}文字が${this.name(this.answerer)}さんに届きました`);
    this.ctx.update();
  }

  submitAnswer(pid, payload) {
    if (this.phase !== 'answer' || pid !== this.answerer) return;
    const text = clean(payload.text, MAX_TOPIC);
    if (!text) return;
    this.closeAnswer(text);
  }

  closeAnswer(text) {
    if (this.phase !== 'answer' && this.phase !== 'hint') return;
    this.clearTimers();
    this.answer = text;
    const ok = !!text && (R.sameAnswer(text, this.topic.text) || R.sameAnswer(text, this.topic.yomi));
    if (ok) return this.showResult(true, 'auto');
    if (text && this.s.judge === 'human' && this.team().some((id) => this.on(id))) return this.startJudge();
    this.showResult(false, text ? 'auto' : 'timeout');
  }

  // 言い回し違いの判定:伝える側の多数決(ホストは即決できる)
  startJudge() {
    this.judge = { votes: new Map() };
    const ms = paceMs(this.s, JUDGE_MS);
    this.setPhase('judge', ms);
    this.later(ms, () => this.closeJudge(true));
    this.ctx.update();
  }
  voters() {
    return this.team().filter((id) => this.on(id));
  }
  vote(pid, ok, isHost) {
    if (this.phase !== 'judge') return;
    if (isHost && pid !== this.answerer && this.s.judgeBy === 'host') return this.showResult(!!ok, 'host');
    if (!this.voters().includes(pid)) return;
    this.judge.votes.set(pid, !!ok);
    this.closeJudge(false);
    this.ctx.update();
  }
  closeJudge(timeUp) {
    if (this.phase !== 'judge') return;
    const voters = this.voters();
    const votes = [...this.judge.votes.entries()].filter(([id]) => voters.includes(id));
    const yes = votes.filter(([, v]) => v).length;
    const no = votes.length - yes;
    const need = Math.floor(voters.length / 2) + 1;
    if (yes >= need) return this.showResult(true, 'vote');
    if (no >= voters.length - need + 1 || !voters.length) return this.showResult(false, 'vote');
    if (timeUp || votes.length >= voters.length) return this.showResult(yes > no, 'vote');
  }

  showResult(correct, how) {
    this.clearTimers();
    this.judge = null;
    this.result = { correct, how };
    this.history.push({
      answerer: this.answerer,
      topic: this.topic,
      chars: this.reveal || [],
      answer: this.answer,
      correct,
      how,
    });
    this.ctx.system(
      `お題は「${this.topic.text}」。${this.name(this.answerer)}さんの答え「${this.answer || '(なし)'}」→ ${correct ? '正解!' : 'ざんねん'}${how === 'vote' && correct ? '(みんなの判定)' : how === 'host' && correct ? '(ホスト判定)' : ''}`,
    );
    this.setPhase('result');
    this.ctx.update();
  }

  finish() {
    this.clearTimers();
    this.setPhase('ended');
    const ok = this.history.filter((h) => h.correct).length;
    this.ctx.system(`ゲーム終了。${this.history.length}問中${ok}問正解`);
    this.ctx.update();
  }

  // ---------- 操作 ----------
  action(pid, type, payload, { isHost }) {
    if (type === 'topic') return this.submitTopic(pid, payload || {});
    if (type === 'char') return this.submitChar(pid, payload || {});
    if (type === 'ready') return this.setReady(pid, !!payload?.ready);
    if (type === 'answer') return this.submitAnswer(pid, payload || {});
    if (type === 'vote') return this.vote(pid, payload?.ok, isHost);
    if (type === 'next' && isHost && this.phase === 'result') return this.nextRound();
    if (type === 'finish' && isHost && this.phase === 'ended') return this.ctx.finish();
  }

  onJoin(id) {
    this.left.delete(id);
    if (!this.players.includes(id)) this.players.push(id); // 途中参加は伝える側として入る(回答者の順番には入らない)
    this.ctx.update();
  }
  onLeave(id) {
    this.left.add(id);
    this.onConnectionChange();
  }
  onConnectionChange() {
    if (this.phase === 'hint') this.checkAllReady();
    if (this.phase === 'answer' && !this.on(this.answerer)) return this.closeAnswer('');
    if (this.phase === 'judge') this.closeJudge(false);
    this.ctx.update();
  }

  // ---------- チャット(伝える側だけの「作戦」) ----------
  chatChannels(pid) {
    const base = [{ id: 'all', label: '全体' }];
    if (this.phase !== 'ended' && this.team().includes(pid)) base.push({ id: 'team', label: '作戦', default: true });
    return base;
  }
  chatChannel(pid, channel) {
    if (channel !== 'team' || this.phase === 'ended' || !this.team().includes(pid)) return null;
    return { label: '作戦', readers: this.team() };
  }

  // ---------- 見せる情報 ----------
  view(pid) {
    const ph = this.phase;
    const role = this.players.includes(pid) ? (pid === this.answerer ? 'answerer' : 'team') : 'none';
    const isTeam = role === 'team' && this.team().includes(pid);
    const open = ph === 'result' || ph === 'ended' || ph === 'judge';
    const v = {
      phase: ph,
      seq: this.seq,
      endsAt: this.endsAt,
      round: Math.min(this.turn + 1, this.order.length),
      rounds: this.order.length,
      answerer: this.answerer,
      answererName: this.answerer ? this.name(this.answerer) : '',
      role: isTeam ? 'team' : role === 'answerer' ? 'answerer' : 'none',
      custom: this.s.topic === 'custom',
      // お題と使えない文字は伝える側だけ(結果では全員)
      topic: (isTeam || open) && this.topic ? { text: this.topic.text, yomi: this.topic.yomi } : null,
      banned: isTeam && this.topic ? [...this.banned].sort((a, b) => a.localeCompare(b, 'ja')) : null,
      suggest: isTeam && ph === 'topic' ? this.suggest : null,
      myChar: isTeam ? this.chars?.[pid] ?? null : null,
      myReady: isTeam ? !!this.ready?.has(pid) : false,
      // 伝える側には、仲間の出した文字が見える(相談用)
      teamChars: isTeam && ph === 'hint'
        ? this.team().map((id) => ({ id, name: this.name(id), ch: this.chars[id] ?? null, ready: !!this.ready?.has(id), connected: this.on(id) }))
        : null,
      submitted: ph === 'hint' ? this.team().filter((id) => this.chars[id]).length : null,
      teamSize: this.team().length,
      // 回答者に届いた文字(並びはランダム。誰が出したかは結果まで伏せる)
      reveal: this.reveal && ph !== 'hint' ? this.reveal.map((x) => ({ ch: x.ch, by: open ? this.name(x.by) : null })) : null,
      answer: open ? this.answer : null,
      result: this.result,
      judge: null,
      score: { correct: this.history.filter((h) => h.correct).length, done: this.history.length },
      players: this.players.map((id) => ({ id, name: this.name(id), connected: this.on(id), answerer: id === this.answerer })),
    };
    if (ph === 'judge' && this.judge) {
      const voters = this.voters();
      v.judge = {
        canVote: voters.includes(pid) || (this.s.judgeBy === 'host' && this.ctx.hostId() === pid && pid !== this.answerer),
        hostDecides: this.s.judgeBy === 'host' && this.ctx.hostId() === pid && pid !== this.answerer,
        myVote: this.judge.votes.has(pid) ? this.judge.votes.get(pid) : null,
        yes: [...this.judge.votes.values()].filter(Boolean).length,
        no: [...this.judge.votes.values()].filter((x) => !x).length,
        voters: voters.length,
      };
    }
    if (ph === 'ended') {
      v.history = this.history.map((h) => ({
        answerer: this.name(h.answerer),
        topic: h.topic,
        chars: h.chars.map((x) => ({ ch: x.ch, by: this.name(x.by) })),
        answer: h.answer,
        correct: h.correct,
      }));
    }
    return v;
  }
}

module.exports = {
  id: 'ichiji',
  name: '一字縛り伝言',
  tagline: '回答者以外は1人1文字だけ。お題の文字は使えない。作戦チャットで相談して伝えきれ。',
  description:
    '毎回1人が回答者、残りが伝える側(協力)。伝える側は1人1文字だけ出して、お題を伝えます。お題の文字(表記とよみの両方)は使えません。' +
    '伝える側だけの「作戦」チャットで、誰がどの文字を出すか相談できます。出た文字は順番をばらばらにして回答者に見せ、回答は1回きり。全員が回答者をやって、何問当てられたかを数えます。',
  minPlayers: 3,
  maxPlayers: 10,
  settings: [
    {
      key: 'topic',
      label: 'お題',
      default: 'random',
      options: [
        { value: 'random', label: 'ランダム' },
        { value: 'custom', label: '伝える側が入力する' },
      ],
    },
    { key: 'laps', label: '回答者になる回数', default: 1, options: [1, 2].map((n) => ({ value: n, label: `1人${n}回` })) },
    { key: 'hintSec', label: '相談して文字を出す時間', default: 90, options: [60, 90, 120, 180].map((n) => ({ value: n, label: `${n}秒` })) },
    { key: 'answerSec', label: '答える時間', default: 45, options: [30, 45, 60].map((n) => ({ value: n, label: `${n}秒` })) },
    {
      key: 'judge',
      label: '判定',
      default: 'human',
      options: [
        { value: 'human', label: '一致しなければ人が判定する' },
        { value: 'auto', label: '完全一致だけ(自動)' },
      ],
    },
    {
      key: 'judgeBy',
      label: '人の判定',
      default: 'vote',
      options: [
        { value: 'vote', label: '伝える側の多数決' },
        { value: 'host', label: 'ホストが決める(多数決も可)' },
      ],
    },
  ],
  client: ['shibari-rules.js', 'ichiji.js'],
  create: (ctx, settings, playerIds) => new IchijiGame(ctx, settings, playerIds),
  _internal: { checkChar, bannedOf, IchijiGame },
};
