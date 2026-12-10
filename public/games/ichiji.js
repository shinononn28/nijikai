(() => {
  'use strict';

  // 一字縛り伝言の画面。
  // 伝える側:お題と使えない文字を見ながら1文字を出す(仲間の文字も見える。相談は「作戦」チャット)。
  // 回答者:並べ替えられた文字だけを見て、1回だけ答える。

  const R = window.ShibariRules;
  const FOLD = { fold: true, base: false };

  class IchijiClient {
    constructor(root, api) {
      this.root = root;
      this.api = api;
      this.esc = api.esc;
      this.key = null;
      this.onClickBound = (e) => this.onClick(e);
      this.onInputBound = (e) => { if (e.target.id === 'ij-char') this.checkChar(); };
      root.addEventListener('click', this.onClickBound);
      root.addEventListener('input', this.onInputBound);
    }

    destroy() {
      this.root.removeEventListener('click', this.onClickBound);
      this.root.removeEventListener('input', this.onInputBound);
    }

    onEvent(type, data) {
      if (type === 'error') {
        const el = this.root.querySelector('#ij-error');
        if (el) el.textContent = data?.error || '';
      }
    }

    update(v) {
      this.v = v;
      const key = `${v.phase}:${v.seq}`;
      if (key !== this.key) {
        this.key = key;
        this.build(v);
      }
      this.refresh(v);
    }

    // ---------- 組み立て ----------
    build(v) {
      const e = this.esc;
      const label = { topic: 'お題決め', hint: '1文字ずつ出す', answer: '回答', judge: '判定', result: '結果', ended: '最終結果' }[v.phase];
      this.root.innerHTML = `
        <div class="kb ij">
          <div class="kb-head">
            <span class="kb-round">${v.phase === 'ended' ? '全問終了' : `第${v.round}問 / ${v.rounds}`}</span>
            <span class="kb-phase">${label}</span>
            <span class="ij-score">正解 ${v.score.correct} / ${v.score.done}</span>
            ${v.endsAt ? `<span class="timer" data-ends-at="${v.endsAt}"></span>` : ''}
          </div>
          ${v.phase === 'ended' ? this.endedHtml(v) : `
            <p class="ij-who">回答者:<b>${e(v.answererName)}</b>${v.role === 'answerer' ? '(あなた)' : ''}</p>
            <section class="kt-panel ij-main" id="ij-main">${this.mainHtml(v)}</section>`}
          <section class="kt-panel" id="ij-players"></section>
        </div>`;
      const input = this.root.querySelector('#ij-char, #ij-answer, #ij-topic');
      if (input) {
        const send = { 'ij-char': () => this.sendChar(), 'ij-answer': () => this.sendAnswer(), 'ij-topic': () => this.sendTopic() }[input.id];
        this.api.onEnter(input, send);
        const yomi = this.root.querySelector('#ij-yomi');
        if (yomi) this.api.onEnter(yomi, () => this.sendTopic());
        if (!matchMedia('(pointer: coarse)').matches || input.id === 'ij-answer') setTimeout(() => input.focus(), 30);
      }
    }

    topicHtml(t) {
      const e = this.esc;
      return `<p class="ij-topic"><span class="kj-label">お題</span><b>${e(t.text)}</b>${t.yomi && t.yomi !== t.text ? `<small>(${e(t.yomi)})</small>` : ''}</p>`;
    }

    tilesHtml(list, withBy = false) {
      const e = this.esc;
      if (!list?.length) return '<p class="kt-note">(文字が1つも届きませんでした)</p>';
      return `<div class="ij-tiles">${list.map((x) => `<span class="ij-tile"><b>${e(x.ch)}</b>${withBy && x.by ? `<small>${e(x.by)}</small>` : ''}</span>`).join('')}</div>`;
    }

    mainHtml(v) {
      const e = this.esc;
      if (v.phase === 'topic') {
        if (v.role !== 'team') return `<p class="nz-wait">伝える側がお題を決めています…</p>`;
        return `
          <h3 class="kb-sub">お題を決めてください(${e(v.answererName)}さんには見えません)</h3>
          <div class="sb-topic-form">
            <label><span class="kt-note">お題</span><input id="ij-topic" maxlength="20" placeholder="例:冷蔵庫" autocomplete="off"></label>
            <label><span class="kt-note">よみ(ひらがな)</span><input id="ij-yomi" maxlength="30" placeholder="例:れいぞうこ" autocomplete="off"></label>
            <button class="btn btn-primary" data-act="topic" type="button">決定</button>
          </div>
          <div class="dg-suggest"><span class="kt-note">候補:</span>${(v.suggest || []).map((s) => `<button class="btn btn-small" type="button" data-suggest="${e(s.text)}" data-yomi="${e(s.yomi)}">${e(s.text)}</button>`).join('')}</div>
          <p class="kt-note">伝える側の誰かが決めたら、それがお題になります。「作戦」チャットで相談してから決めてもOK。</p>
          <p class="kt-hint" id="ij-error"></p>`;
      }
      if (v.phase === 'hint') {
        if (v.role !== 'team') {
          return `<p class="nz-wait">伝える側が相談しながら1文字ずつ選んでいます…</p>
                  <p class="kt-note ij-count" id="ij-count"></p>`;
        }
        return `
          ${this.topicHtml(v.topic)}
          <h3 class="kb-sub">あなたの1文字</h3>
          <div class="ij-char-row">
            <input id="ij-char" maxlength="4" placeholder="1文字" autocomplete="off" value="${e(v.myChar || '')}">
            <button class="btn btn-primary" data-act="char" id="ij-char-send" type="button">出す</button>
            <button class="btn" data-act="ready" id="ij-ready" type="button">これで確定</button>
          </div>
          <p class="sb-preview" id="ij-preview"></p>
          <p class="kt-hint" id="ij-error"></p>
          <div class="ij-banned"><span class="kt-note">使えない文字(お題の表記とよみ):</span>${(v.banned || []).map((c) => `<span class="sb-chip">${e(c)}</span>`).join('')}</div>
          <h3 class="kb-sub">みんなの文字</h3>
          <ul class="kt-team" id="ij-team"></ul>
          <p class="kt-note">漢字・かな・英字など何でも1文字。ひらがなとカタカナは同じ文字として数えます。相談は「作戦」チャットで(${e(v.answererName)}さんには見えません)。全員が「確定」したら、時間を待たずに回答へ進みます。文字は順番をばらばらにして届きます。</p>`;
      }
      if (v.phase === 'answer') {
        const tiles = this.tilesHtml(v.reveal);
        if (v.role === 'answerer') {
          return `<h3 class="kb-sub">届いた文字(順番はばらばら)</h3>${tiles}
                  <h3 class="kb-sub">お題は何?(1回きり)</h3>
                  <div class="answer-entry"><input id="ij-answer" maxlength="20" placeholder="答え" autocomplete="off"><button class="btn btn-primary" data-act="answer" type="button">答える</button></div>`;
        }
        return `${v.topic ? this.topicHtml(v.topic) : ''}<h3 class="kb-sub">${e(v.answererName)}さんに届いた文字</h3>${tiles}
                <p class="nz-wait">${e(v.answererName)}さんが考えています…</p>`;
      }
      if (v.phase === 'judge' && v.judge) {
        const j = v.judge;
        return `${this.topicHtml(v.topic)}
          <div class="nz-judge"><div><span class="kt-note">${e(v.answererName)}さんの答え</span><b>${e(v.answer)}</b></div><div><span class="kt-note">お題</span><b>${e(v.topic.text)}</b></div></div>
          ${j.canVote ? `<div class="nz-vote"><button class="btn btn-primary" type="button" data-vote="1">◯ 正解にする</button><button class="btn" type="button" data-vote="0">✕ 不正解</button></div>
          ${j.hostDecides ? '<p class="kt-note">ホストが押すとその場で決まります。</p>' : ''}` : '<p class="nz-wait">伝える側が判定しています</p>'}
          <p class="kt-note" id="ij-tally"></p>`;
      }
      if (v.phase === 'result' && v.result) {
        return `
          <p class="nz-big">${v.result.correct ? '正解!' : 'ざんねん…'}</p>
          ${this.topicHtml(v.topic)}
          <p class="ij-ans">答え:<b>${e(v.answer || '(時間切れ)')}</b>${v.result.correct && v.result.how === 'vote' ? '(みんなの判定)' : v.result.correct && v.result.how === 'host' ? '(ホスト判定)' : ''}</p>
          <h3 class="kb-sub">届いた文字と出した人</h3>${this.tilesHtml(v.reveal, true)}
          ${this.api.isHost() ? '<button class="btn btn-primary" data-act="next" type="button">次の問題へ</button>' : '<p class="hint wait">ホストが次へ進めるのを待っています</p>'}`;
      }
      return '';
    }

    endedHtml(v) {
      const e = this.esc;
      return `
        <div class="kt-panel hy-end">
          <h2 class="kt-result">${v.score.done}問中 ${v.score.correct}問正解</h2>
          ${this.api.isHost() ? '<button class="btn btn-primary" data-act="finish" type="button">ロビーに戻る</button>' : '<p class="hint wait">ホストがロビーに戻すのを待っています</p>'}
        </div>
        <section class="kt-panel">
          <h3 class="kb-sub">ふりかえり</h3>
          <ul class="ij-hist">${(v.history || []).map((h) => `
            <li class="${h.correct ? 'is-ok' : ''}">
              <div><b>${e(h.topic.text)}</b> → ${e(h.answerer)}さん「${e(h.answer || '(なし)')}」 ${h.correct ? '<span class="tag tag-done">正解</span>' : '<span class="tag">✕</span>'}</div>
              ${this.tilesHtml(h.chars, true)}
            </li>`).join('')}</ul>
        </section>`;
    }

    // ---------- 毎回の更新 ----------
    refresh(v) {
      const e = this.esc;
      const pl = this.root.querySelector('#ij-players');
      if (pl) {
        pl.innerHTML = `<h3 class="kb-sub">参加者</h3><ul class="kt-team">${v.players.map((p) => `
          <li class="${p.connected ? '' : 'is-away'}"><span class="player-name">${e(p.name)}</span>${p.answerer && v.phase !== 'ended' ? '<span class="tag tag-host">回答者</span>' : ''}${p.id === this.api.myId() ? '<span class="tag">あなた</span>' : ''}</li>`).join('')}</ul>`;
      }
      if (v.phase === 'hint') {
        const cnt = this.root.querySelector('#ij-count');
        if (cnt) cnt.textContent = `${v.submitted} / ${v.teamSize}人が文字を出しました`;
        const team = this.root.querySelector('#ij-team');
        if (team && v.teamChars) {
          team.innerHTML = v.teamChars.map((t) => `
            <li class="${t.connected ? '' : 'is-away'}"><span class="player-name">${e(t.name)}</span>
              <span class="ij-mini">${t.ch ? e(t.ch) : '…'}</span>${t.ready ? '<span class="tag tag-done">確定</span>' : ''}</li>`).join('');
        }
        const ready = this.root.querySelector('#ij-ready');
        if (ready) {
          ready.disabled = !v.myChar;
          ready.textContent = v.myReady ? '確定を取り消す' : 'これで確定';
          ready.classList.toggle('is-on', v.myReady);
        }
        this.checkChar();
      }
      if (v.phase === 'judge' && v.judge) {
        const t = this.root.querySelector('#ij-tally');
        if (t) t.textContent = `◯ ${v.judge.yes} ・ ✕ ${v.judge.no}(判定する人 ${v.judge.voters}人、過半数で決定)`;
      }
    }

    // 入力中の文字が使えるかをその場で見せる
    checkChar() {
      const v = this.v;
      const input = this.root.querySelector('#ij-char');
      const prev = this.root.querySelector('#ij-preview');
      if (!input || !prev || !v?.banned) return;
      const list = Array.from(input.value.normalize('NFC').replace(/\s+/g, ''));
      let msg = '';
      let bad = false;
      if (list.length > 1) { msg = '1文字だけです'; bad = true; }
      else if (list.length === 1) {
        const key = R.keyOf(list[0], FOLD);
        if (v.banned.includes(key)) { msg = `「${list[0]}」はお題の文字なので使えません`; bad = true; }
        else msg = list[0] === v.myChar ? '出しました' : 'OK';
      }
      prev.innerHTML = msg ? `<span class="${bad ? 'sb-bad' : 'sb-ok'}">${this.esc(msg)}</span>` : '';
      const btn = this.root.querySelector('#ij-char-send');
      if (btn) btn.disabled = bad || !list.length;
    }

    // ---------- 操作 ----------
    sendChar() {
      const input = this.root.querySelector('#ij-char');
      const ch = input?.value.trim();
      if (!ch) return input?.focus();
      const err = this.root.querySelector('#ij-error');
      if (err) err.textContent = '';
      this.api.send('char', { ch });
    }
    sendAnswer() {
      const input = this.root.querySelector('#ij-answer');
      const text = input?.value.trim();
      if (!text) return input?.focus();
      if (!confirm(`「${text}」で答えますか?(1回きりです)`)) return;
      this.root.querySelectorAll('#ij-answer, [data-act="answer"]').forEach((x) => { x.disabled = true; });
      this.api.send('answer', { text });
    }
    sendTopic() {
      const text = this.root.querySelector('#ij-topic')?.value.trim();
      const yomi = this.root.querySelector('#ij-yomi')?.value.trim() || '';
      const err = this.root.querySelector('#ij-error');
      if (!text) { if (err) err.textContent = 'お題を入れてください'; return; }
      if (!(yomi ? R.kanaOnly(yomi) : R.kanaOnly(text))) {
        if (err) err.textContent = yomi ? 'よみはひらがな(カタカナ)だけで書いてください' : 'お題に漢字などがあるときは、よみも入れてください';
        return;
      }
      this.api.send('topic', { text, yomi });
    }

    onClick(ev) {
      const t = ev.target.closest('button');
      if (!t || t.disabled) return;
      if (t.dataset.suggest) {
        const a = this.root.querySelector('#ij-topic');
        const b = this.root.querySelector('#ij-yomi');
        if (a) a.value = t.dataset.suggest;
        if (b) b.value = t.dataset.yomi || '';
        return;
      }
      const act = t.dataset.act;
      if (act === 'char') return this.sendChar();
      if (act === 'ready') return this.api.send('ready', { ready: !this.v?.myReady });
      if (act === 'answer') return this.sendAnswer();
      if (act === 'topic') return this.sendTopic();
      if (act === 'next') return this.api.send('next');
      if (act === 'finish') return this.api.send('finish');
      if (t.dataset.vote != null) return this.api.send('vote', { ok: t.dataset.vote === '1' });
    }
  }

  window.GameClients = window.GameClients || {};
  window.GameClients.ichiji = { create: (root, api) => new IchijiClient(root, api) };
})();
