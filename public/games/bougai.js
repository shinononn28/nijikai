(() => {
  'use strict';

  // 妨害お絵描きの画面。
  // 描く人:ふつうのお絵描き(消しゴムあり)。
  // 妨害する人:元の絵の上に線を足すだけ。元の線は消せない(消しゴム・白なし)。インクに上限があり、残りをゲージで見せる。
  // 回答者:妨害後の絵だけを見て、3回まで答える。

  const COLORS = ['#15211d', '#c8323c', '#2f6fb0', '#2f8a5a', '#e0b020', '#8b5a2b', '#e8703a', '#e27fb0'];
  const SIZES = [3, 7, 16];
  const SAB_SIZES = [3, 7];
  const W = 800;
  const H = 600;

  function paint(ctx, s, pts) {
    if (!pts.length) return;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.size * (W / 600);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0][0] * W, pts[0][1] * H);
    for (const p of pts.length === 1 ? [pts[0], pts[0]] : pts.slice(1)) ctx.lineTo(p[0] * W, p[1] * H);
    ctx.stroke();
  }
  function render(canvas, ...layers) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    for (const layer of layers) for (const s of layer || []) paint(ctx, s, s.pts);
  }
  // 線の長さ(サーバーと同じ数え方:横幅=1、縦は 3/4)
  const segLen = (a, b) => Math.hypot(b[0] - a[0], (b[1] - a[1]) * 0.75);
  const strokeLen = (s) => s.pts.slice(1).reduce((n, p, i) => n + segLen(s.pts[i], p), 0);

  class BougaiClient {
    constructor(root, api) {
      this.root = root;
      this.api = api;
      this.esc = api.esc;
      this.key = null;
      this.strokes = [];
      this.onClickBound = (e) => this.onClick(e);
      root.addEventListener('click', this.onClickBound);
      this.tick = setInterval(() => this.autoSubmit(), 300);
    }

    destroy() {
      this.root.removeEventListener('click', this.onClickBound);
      clearInterval(this.tick);
    }

    onEvent(type, data) {
      if (type === 'error') {
        const el = this.root.querySelector('#bg-error');
        if (el) el.textContent = data?.error || '';
      }
    }

    update(v) {
      this.v = v;
      const key = `${v.phase}:${v.seq}`;
      if (key !== this.key) {
        this.key = key;
        this.strokes = [];
        this.color = COLORS[0];
        this.size = v.phase === 'sabotage' ? SAB_SIZES[1] : SIZES[1];
        this.eraser = false;
        this.sent = false;
        this.build(v);
      }
      this.refresh(v);
    }

    sab() {
      return this.v?.phase === 'sabotage' && this.v.role === 'saboteur';
    }
    inkLeft() {
      if (!this.sab()) return Infinity;
      return Math.max(0, this.v.ink - this.strokes.reduce((n, s) => n + strokeLen(s), 0));
    }

    // ---------- 組み立て ----------
    build(v) {
      const e = this.esc;
      const label = { topic: 'お題決め', draw: '描く', sabotage: '妨害', guess: '回答', result: '結果', ended: '最終結果' }[v.phase];
      const roleName = { drawer: '描く人', saboteur: '妨害する人', guesser: '回答者', setter: '出題役' }[v.role] || '見学';
      this.root.innerHTML = `
        <div class="kb bg">
          <div class="kb-head">
            <span class="kb-round">${v.phase === 'ended' ? '全ラウンド終了' : `ラウンド ${v.round} / ${v.rounds}`}</span>
            <span class="kb-phase">${label}</span>
            ${v.phase !== 'ended' ? `<span class="bg-role">あなた:<b>${roleName}</b></span>` : ''}
            ${v.endsAt ? `<span class="timer" data-ends-at="${v.endsAt}"></span>` : ''}
          </div>
          ${v.phase === 'ended' ? this.endedHtml(v) : `
            ${v.roles ? `<p class="bg-roles">描く:<b>${e(v.roles.drawer)}</b> → 妨害:<b>${e(v.roles.saboteur)}</b> → 回答:<b>${v.roles.guessers.map(e).join('・')}</b>${v.roles.setter ? ` / 出題:<b>${e(v.roles.setter)}</b>` : ''}</p>` : ''}
            <section class="kt-panel bg-main" id="bg-main">${this.mainHtml(v)}</section>`}
          <section class="kt-panel" id="bg-scores"></section>
        </div>`;
      const cv = this.root.querySelector('#bg-canvas');
      if (cv) {
        render(cv, v.phase === 'sabotage' ? v.drawing : null);
        this.bindDraw(cv);
      }
      render(this.root.querySelector('#bg-view'), v.drawing, v.sabotage);
      render(this.root.querySelector('#bg-orig'), v.drawing);
      this.root.querySelectorAll('[data-gal]').forEach((c) => {
        const [i, which] = c.dataset.gal.split('-');
        const g = v.gallery[Number(i)];
        render(c, g.drawing, which === 'after' ? g.sabotage : null);
      });
      const input = this.root.querySelector('#bg-guess, #bg-topic');
      if (input) {
        this.api.onEnter(input, () => (input.id === 'bg-guess' ? this.sendGuess() : this.sendTopic()));
        const yomi = this.root.querySelector('#bg-yomi');
        if (yomi) this.api.onEnter(yomi, () => this.sendTopic());
        if (!matchMedia('(pointer: coarse)').matches || input.id === 'bg-guess') setTimeout(() => input.focus(), 30);
      }
    }

    topicLine(v) {
      return v.topic ? `<p class="bg-topic"><span class="kj-label">お題</span><b>${this.esc(v.topic.text)}</b>${v.topic.yomi && v.topic.yomi !== v.topic.text ? `<small>(${this.esc(v.topic.yomi)})</small>` : ''}</p>` : '';
    }

    toolsHtml(sab) {
      const colors = COLORS.map((c) => `<button class="ok-color" style="background:${c}" data-color="${c}" aria-label="色" type="button"></button>`).join('');
      const sizes = (sab ? SAB_SIZES : SIZES).map((s, i) => `<button class="btn btn-small" data-size="${s}" type="button">${['細', '中', '太'][i]}</button>`).join('');
      return `
        <div class="ok-colors">${colors}${sab ? '' : '<button class="btn btn-small" data-act="eraser" type="button">消しゴム</button>'}</div>
        <div class="ok-sizes">${sizes}
          <button class="btn btn-small btn-quiet" data-act="undo" type="button">1つ戻す</button>
          <button class="btn btn-small btn-quiet" data-act="clear" type="button">${sab ? '足した線を全部消す' : '全部消す'}</button></div>`;
    }

    mainHtml(v) {
      const e = this.esc;
      if (v.phase === 'topic') {
        if (!v.isTopicBy) return `<p class="nz-wait">${e(v.topicByName)}さんがお題を考えています…</p>`;
        return `
          <h3 class="kb-sub">お題を決めてください(回答者には見えません)</h3>
          <div class="sb-topic-form">
            <label><span class="kt-note">お題</span><input id="bg-topic" maxlength="20" placeholder="例:ペンギン" autocomplete="off"></label>
            <label><span class="kt-note">よみ(漢字があれば)</span><input id="bg-yomi" maxlength="30" placeholder="例:ぺんぎん" autocomplete="off"></label>
            <button class="btn btn-primary" data-act="topic" type="button">決定</button>
          </div>
          <div class="dg-suggest"><span class="kt-note">候補:</span>${(v.suggest || []).map((s) => `<button class="btn btn-small" type="button" data-suggest="${e(s.text)}" data-yomi="${e(s.yomi)}">${e(s.text)}</button>`).join('')}</div>
          <p class="kt-note">描きやすいけど、妨害されると分からなくなりそうなお題が面白いです。</p>
          <p class="kt-hint" id="bg-error"></p>`;
      }
      if (v.phase === 'draw') {
        if (v.role !== 'drawer') return `${this.topicLine(v)}<p class="nz-wait">${e(v.roles.drawer)}さんが描いています…</p>`;
        return `${this.topicLine(v)}
          <div class="ok-canvas-wrap"><canvas id="bg-canvas" width="${W}" height="${H}"></canvas></div>
          ${this.toolsHtml(false)}
          <button class="btn btn-primary btn-block" data-act="submit" type="button">描けた!(妨害する人に渡す)</button>
          <p class="kt-note">このあと${e(v.roles.saboteur)}さんが上から線を足して邪魔をします。消されることはないので、邪魔されても分かる特徴をはっきり描くのがコツ。</p>`;
      }
      if (v.phase === 'sabotage') {
        if (v.role !== 'saboteur') return `${this.topicLine(v)}<p class="nz-wait">${e(v.roles.saboteur)}さんが妨害しています…</p>`;
        return `${this.topicLine(v)}
          <div class="ok-canvas-wrap"><canvas id="bg-canvas" width="${W}" height="${H}"></canvas></div>
          <div class="bg-ink"><span>インク</span><div class="bg-ink-bar"><i id="bg-ink"></i></div></div>
          ${this.toolsHtml(true)}
          <button class="btn btn-primary btn-block" data-act="submit" type="button">妨害完了(回答者に見せる)</button>
          <p class="kt-note">元の線は消せません(消しゴム・白なし)。足せるのは細・中の線だけで、インクがなくなるとそれ以上描けません。</p>`;
      }
      if (v.phase === 'guess') {
        const mine = v.role === 'guesser';
        const left = v.maxTries - v.myTries;
        return `${mine ? '' : this.topicLine(v)}
          <div class="ok-canvas-wrap"><canvas id="bg-view" width="${W}" height="${H}"></canvas></div>
          ${mine ? `
            <h3 class="kb-sub">これは何?(あと${left}回)</h3>
            <div class="answer-entry"><input id="bg-guess" maxlength="30" placeholder="答え" autocomplete="off" ${v.myOk || left <= 0 ? 'disabled' : ''}><button class="btn btn-primary" data-act="guess" type="button" ${v.myOk || left <= 0 ? 'disabled' : ''}>答える</button></div>` : ''}
          <div id="bg-guesses"></div>`;
      }
      if (v.phase === 'result') {
        const host = this.api.isHost();
        return `${this.topicLine(v)}
          <div class="bg-pair">
            <figure><figcaption>妨害後</figcaption><canvas id="bg-view" width="${W}" height="${H}"></canvas></figure>
            <figure><figcaption>元の絵(${e(v.roles.drawer)}さん)</figcaption><canvas id="bg-orig" width="${W}" height="${H}"></canvas></figure>
          </div>
          <div id="bg-guesses"></div>
          <div id="bg-points"></div>
          ${host ? '<button class="btn btn-primary btn-block" data-act="next" type="button">次のラウンドへ</button>' : '<p class="hint wait">ホストが次へ進めるのを待っています</p>'}`;
      }
      return '';
    }

    endedHtml(v) {
      const e = this.esc;
      const top = v.scores[0];
      return `
        <div class="kt-panel hy-end">
          <h2 class="kt-result">${e(top.name)}さんの優勝(${top.score}点)</h2>
          ${this.api.isHost() ? '<button class="btn btn-primary" data-act="finish" type="button">ロビーに戻る</button>' : '<p class="hint wait">ホストがロビーに戻すのを待っています</p>'}
        </div>
        <section class="kt-panel">
          <h3 class="kb-sub">ギャラリー</h3>
          <div class="bg-gallery">${v.gallery.map((g, i) => `
            <div class="bg-gcell">
              <p><b>${e(g.topic.text)}</b> ${g.ok ? '<span class="tag tag-done">正解</span>' : '<span class="tag">妨害成功</span>'}</p>
              <div class="bg-pair">
                <figure><figcaption>${e(g.drawer)}さん</figcaption><canvas width="${W}" height="${H}" data-gal="${i}-before"></canvas></figure>
                <figure><figcaption>+ ${e(g.saboteur)}さんの妨害</figcaption><canvas width="${W}" height="${H}" data-gal="${i}-after"></canvas></figure>
              </div>
            </div>`).join('')}</div>
        </section>`;
    }

    // ---------- 毎回の更新 ----------
    refresh(v) {
      const e = this.esc;
      const sc = this.root.querySelector('#bg-scores');
      const roleTag = { drawer: '描く', saboteur: '妨害', guesser: '回答', setter: '出題' };
      if (sc) {
        sc.innerHTML = `<h3 class="kb-sub">得点</h3><ul class="kt-team">${v.scores.map((p) => `
          <li class="${p.connected ? '' : 'is-away'}"><span class="player-name">${e(p.name)}</span>${p.role && v.phase !== 'ended' ? `<span class="tag">${roleTag[p.role]}</span>` : ''}${p.id === this.api.myId() ? '<span class="tag">あなた</span>' : ''}
          <span class="kt-tickets"><b class="nz-score">${p.score}</b>点${v.points?.[p.id] ? ` <b class="ts-gain">+${v.points[p.id]}</b>` : ''}</span></li>`).join('')}</ul>`;
      }
      const gl = this.root.querySelector('#bg-guesses');
      if (gl && v.guesses) {
        const host = this.api.isHost() && v.phase === 'result';
        gl.innerHTML = v.guesses.map((g) => {
          const ok = g.list.some((x) => x.ok);
          return `<div class="bg-glist"><b>${e(g.name)}</b>
            ${g.list.length ? g.list.map((x) => `<span class="bg-try ${x.ok ? 'is-ok' : ''}">${e(x.text)} ${x.ok ? '◯' : '✕'}</span>`).join('') : '<span class="kt-note">(まだ答えていません)</span>'}
            ${g.override ? '<span class="tag tag-done">ホスト判定で正解</span>' : ''}
            ${host && !ok ? `<button class="btn btn-small" data-override="${e(g.id)}" data-ok="${g.override ? 0 : 1}" type="button">${g.override ? '正解を取り消す' : '正解にする'}</button>` : ''}</div>`;
        }).join('');
      }
      const pts = this.root.querySelector('#bg-points');
      if (pts && v.points) {
        const list = Object.entries(v.points).map(([id, n]) => `${e(v.scores.find((s) => s.id === id)?.name || '')}さん +${n}`);
        pts.innerHTML = `<p class="nz-gain">${list.length ? list.join('・') : '得点なし'}</p>`;
      }
      this.renderTools();
    }

    renderTools() {
      this.root.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('is-on', !this.eraser && b.dataset.color === this.color));
      this.root.querySelectorAll('[data-size]').forEach((b) => b.classList.toggle('btn-primary', Number(b.dataset.size) === this.size));
      this.root.querySelector('[data-act="eraser"]')?.classList.toggle('btn-primary', this.eraser);
      const ink = this.root.querySelector('#bg-ink');
      if (ink && this.sab()) {
        const ratio = this.inkLeft() / this.v.ink;
        ink.style.width = `${Math.round(ratio * 100)}%`;
        ink.parentElement.classList.toggle('is-low', ratio < 0.2);
      }
    }

    redraw() {
      const v = this.v;
      render(this.root.querySelector('#bg-canvas'), v.phase === 'sabotage' ? v.drawing : null, this.strokes);
      this.renderTools();
    }

    bindDraw(cv) {
      const ctx = cv.getContext('2d');
      const pos = (ev) => {
        const r = cv.getBoundingClientRect();
        return [Math.round(((ev.clientX - r.left) / r.width) * 1000) / 1000, Math.round(((ev.clientY - r.top) / r.height) * 1000) / 1000];
      };
      let cur = null;
      cv.addEventListener('pointerdown', (ev) => {
        if (this.sent) return;
        if (this.sab() && this.inkLeft() <= 0) return;
        ev.preventDefault();
        cv.setPointerCapture(ev.pointerId);
        cur = { color: this.eraser ? '#ffffff' : this.color, size: this.eraser ? 26 : this.size, pts: [pos(ev)] };
        this.strokes.push(cur);
        paint(ctx, cur, [cur.pts[0], cur.pts[0]]);
      });
      cv.addEventListener('pointermove', (ev) => {
        if (!cur) return;
        const p = pos(ev);
        const last = cur.pts[cur.pts.length - 1];
        if (Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) < 0.003) return;
        if (this.sab() && segLen(last, p) > this.inkLeft()) { cur = null; this.renderTools(); return; } // インク切れ
        cur.pts.push(p);
        paint(ctx, cur, [last, p]);
        if (this.sab()) this.renderTools();
      });
      const end = () => { cur = null; };
      cv.addEventListener('pointerup', end);
      cv.addEventListener('pointercancel', end);
    }

    // ---------- 操作 ----------
    submitDrawing(auto = false) {
      const v = this.v;
      if (!v || this.sent) return;
      const type = v.phase === 'draw' && v.role === 'drawer' ? 'draw' : this.sab() ? 'sabotage' : null;
      if (!type) return;
      if (!auto) this.sent = true;
      this.api.send(type, { strokes: this.strokes, auto });
      if (!auto) this.root.querySelectorAll('[data-act="submit"]').forEach((b) => { b.disabled = true; b.textContent = '渡しました'; });
    }
    // 締め切り直前に、描きかけを自動で送っておく
    autoSubmit() {
      const v = this.v;
      if (!v || !v.endsAt || this.sent || this.autoKey === this.key) return;
      if (!((v.phase === 'draw' && v.role === 'drawer') || this.sab())) return;
      if (this.api.remaining(v.endsAt) > 700) return;
      this.autoKey = this.key;
      this.submitDrawing(true);
    }
    sendGuess() {
      const input = this.root.querySelector('#bg-guess');
      const text = input?.value.trim();
      if (!text) return input?.focus();
      input.value = '';
      this.api.send('guess', { text });
    }
    sendTopic() {
      const text = this.root.querySelector('#bg-topic')?.value.trim();
      const yomi = this.root.querySelector('#bg-yomi')?.value.trim() || '';
      const err = this.root.querySelector('#bg-error');
      if (!text) { if (err) err.textContent = 'お題を入れてください'; return; }
      this.api.send('topic', { text, yomi });
    }

    onClick(ev) {
      const t = ev.target.closest('button');
      if (!t || t.disabled) return;
      if (t.dataset.color) { this.color = t.dataset.color; this.eraser = false; return this.renderTools(); }
      if (t.dataset.size) { this.size = Number(t.dataset.size); return this.renderTools(); }
      if (t.dataset.suggest) {
        const a = this.root.querySelector('#bg-topic');
        const b = this.root.querySelector('#bg-yomi');
        if (a) a.value = t.dataset.suggest;
        if (b) b.value = t.dataset.yomi || '';
        return;
      }
      if (t.dataset.override) return this.api.send('override', { target: t.dataset.override, ok: t.dataset.ok === '1' });
      switch (t.dataset.act) {
        case 'eraser': this.eraser = !this.eraser; return this.renderTools();
        case 'undo': if (!this.sent) { this.strokes.pop(); this.redraw(); } return;
        case 'clear': if (!this.sent && confirm(this.sab() ? '足した線を全部消しますか?' : '全部消しますか?')) { this.strokes = []; this.redraw(); } return;
        case 'submit': return this.submitDrawing(false);
        case 'guess': return this.sendGuess();
        case 'topic': return this.sendTopic();
        case 'next': return this.api.send('next');
        case 'finish': return this.api.send('finish');
        default:
      }
    }
  }

  window.GameClients = window.GameClients || {};
  window.GameClients.bougai = { create: (root, api) => new BougaiClient(root, api) };
})();
