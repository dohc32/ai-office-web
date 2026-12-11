/* AI 비서실 대시보드 — app.js
 * 정적 프런트엔드. 비밀값은 이 파일에 두지 않는다.
 * - 설정값은 config.js 의 window.AI_OFFICE_CONFIG (GOOGLE_CLIENT_ID, RELAY_URL) 만 사용.
 * - 세션 토큰은 sessionStorage 에만 저장하고, 401 이 오면 지우고 로그아웃 화면으로 돌아간다.
 */
(function () {
  'use strict';

  var CFG = window.AI_OFFICE_CONFIG || {};
  var BASE = String(CFG.RELAY_URL || '').replace(/\/+$/, '');

  var KEY = {
    token: 'ai_office.token',
    email: 'ai_office.email',
    mode: 'ai_office.mode',
    turns: 'ai_office.turns',
    target: 'ai_office.target'
  };

  var POLL_REPLIES_MS = 25000; // 비서실 지시 탭
  var POLL_FEED_MS = 28000;    // 에이전트 채팅방 탭
  var TURN_OPTIONS = [4, 6, 8];

  var state = {
    token: safeGet(KEY.token) || '',
    email: safeGet(KEY.email) || '',
    tab: 'instr',
    target: safeGet(KEY.target) === 'pickle' ? 'pickle' : 'web',
    mode: safeGet(KEY.mode) === 'meeting' ? 'meeting' : 'single',
    turns: TURN_OPTIONS.indexOf(Number(safeGet(KEY.turns))) >= 0 ? Number(safeGet(KEY.turns)) : 4,
    instr: [],           // 비서실 지시 항목
    feed: [],            // 채팅방 피드 항목
    acked: {},           // 이미 ack 한 id
    cleared: false,      // 채팅방 화면 정리 상태 (서버 데이터는 그대로)
    repliesTimer: null,
    feedTimer: null,
    lastSyncAt: null,
    busy: { instr: false, room: false },
    stickBottom: true
  };

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ────────────────────────── 공통 유틸 ────────────────────────── */

  function safeGet(k) { try { return window.sessionStorage.getItem(k); } catch (_) { return null; } }
  function safeSet(k, v) { try { window.sessionStorage.setItem(k, v); } catch (_) {} }
  function safeDel(k) { try { window.sessionStorage.removeItem(k); } catch (_) {} }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function fmtTime(value) {
    if (!value) return '';
    var d = new Date(value);
    if (isNaN(d.getTime())) return '';
    var now = new Date();
    var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    var hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    return sameDay ? hm : (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
  }

  function toArray(payload) {
    if (!payload) return [];
    if (Array.isArray(payload)) return payload;
    if (typeof payload !== 'object') return [];
    var keys = ['items', 'replies', 'data', 'results', 'list'];
    for (var i = 0; i < keys.length; i++) {
      if (Array.isArray(payload[keys[i]])) return payload[keys[i]];
    }
    if (Array.isArray(payload.pending) || Array.isArray(payload.done)) {
      return (payload.pending || []).concat(payload.done || []);
    }
    return [];
  }

  function sortByTime(items) {
    return items.slice().sort(function (a, b) {
      var ta = Date.parse(a.created_at || a.replied_at || 0) || 0;
      var tb = Date.parse(b.created_at || b.replied_at || 0) || 0;
      return ta - tb;
    });
  }

  function sourceLabel(source) {
    if (source === 'pickle') return '피클AI';
    return '메타 뮤즈';
  }

  function sourceClass(source) {
    return source === 'pickle' ? 'pickle' : 'muse';
  }

  function sourceAvatar(source) {
    return source === 'pickle' ? '🥒' : '🎼';
  }

  /** 1턴 머리말([자동 회의 n/m] 주제:)을 떼고 주제 원문만 남긴다. */
  function stripTurnHeader(text) {
    if (typeof text !== 'string') return '';
    return text
      .replace(/^\s*\[?\s*자동\s*회의\s*\d+\s*\/\s*\d+\s*\]?\s*[:：]?\s*/i, '')
      .replace(/^\s*주제\s*[:：]\s*/i, '')
      .trim();
  }

  function toast(message, ms) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
    window.clearTimeout(toast._t);
    toast._t = window.setTimeout(function () { el.hidden = true; }, ms || 3800);
  }

  function setConn(ok, text) {
    var el = $('#conn-state');
    if (!el) return;
    el.dataset.state = ok ? 'ok' : 'err';
    $('#conn-text').textContent = ok ? (text || '연결됨') : (text || '연결 실패');
  }

  /* ────────────────────────── API ────────────────────────── */

  function api(path, opts) {
    opts = opts || {};
    if (!BASE) return Promise.reject(new Error('RELAY_URL이 설정되지 않았어요.'));

    var controller = new AbortController();
    var timer = window.setTimeout(function () { controller.abort(); }, opts.timeout || 20000);
    var headers = { 'Accept': 'application/json' };
    if (opts.body) headers['Content-Type'] = 'application/json';
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token;

    return window.fetch(BASE + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
      cache: 'no-store',
      mode: 'cors'
    }).then(function (res) {
      window.clearTimeout(timer);
      if (res.status === 401) {
        forceLogout('세션이 만료됐어요. 다시 로그인해 주세요.');
        return Promise.reject(new Error('unauthorized'));
      }
      return res.text().then(function (text) {
        var payload = null;
        if (text) { try { payload = JSON.parse(text); } catch (_) { payload = null; } }
        if (!res.ok) {
          var detail = payload && (payload.detail || payload.message || payload.error);
          if (detail && typeof detail !== 'string') detail = JSON.stringify(detail);
          throw new Error(detail || ('요청을 처리하지 못했어요 (' + res.status + ')'));
        }
        return payload;
      });
    }, function (err) {
      window.clearTimeout(timer);
      if (err && err.name === 'AbortError') throw new Error('서버 응답이 느려요. 잠시 후 다시 시도할게요.');
      throw new Error('릴레이 서버에 연결하지 못했어요.');
    });
  }

  /* ────────────────────────── 화면 전환 ────────────────────────── */

  function show(el) { if (el) el.hidden = false; }
  function hide(el) { if (el) el.hidden = true; }

  function showLogin(statusText, isError) {
    hide($('#boot-view'));
    hide($('#app-view'));
    show($('#login-view'));
    var st = $('#login-status');
    if (statusText) {
      st.textContent = statusText;
      st.hidden = false;
      st.className = 'login-status' + (isError === false ? ' info' : '');
    } else {
      st.hidden = true;
    }
  }

  function showApp() {
    hide($('#boot-view'));
    hide($('#login-view'));
    show($('#app-view'));
    $('#user-email').textContent = state.email || '';
    setConn(true, '연결됨');
  }

  function boot() {
    renderTabs();
    bindEvents();

    if (!BASE || !CFG.GOOGLE_CLIENT_ID) {
      renderSetupHint();
      showLogin();
      return;
    }
    if (state.token) {
      showApp();
      startPolling();
      refreshInstr(true);
      refreshFeed(true);
      return;
    }
    showLogin();
    initGoogleLogin();
  }

  function renderSetupHint() {
    var missing = [];
    if (!BASE) missing.push('RELAY_URL — Render(또는 배포한) 릴레이 주소');
    if (!CFG.GOOGLE_CLIENT_ID) missing.push('GOOGLE_CLIENT_ID — Google OAuth 웹 클라이언트 ID');

    var hint = $('#setup-hint');
    var list = $('#setup-list');
    list.innerHTML = '';
    missing.forEach(function (m) {
      var li = document.createElement('li');
      li.textContent = m;
      list.appendChild(li);
    });
    show(hint);
    hide($('#gsi-button'));
  }

  /* ────────────────────────── Google 로그인 ────────────────────────── */

  function initGoogleLogin() {
    show($('#gsi-button'));
    hide($('#setup-hint'));
    loadGis().then(function () {
      return window.google.accounts.id.initialize({
        client_id: CFG.GOOGLE_CLIENT_ID,
        callback: onGoogleCredential,
        auto_select: false,
        cancel_on_tap_outside: true,
        ux_mode: 'popup'
      });
    }).then(function () {
      window.google.accounts.id.renderButton($('#gsi-button'), {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        logo_alignment: 'left',
        locale: 'ko',
        width: 280
      });
    }).catch(function () {
      showLogin('Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인하고 새로 고쳐 주세요.');
    });
  }

  var gisPromise = null;
  function loadGis() {
    if (window.google && window.google.accounts && window.google.accounts.id) return Promise.resolve();
    if (gisPromise) return gisPromise;
    gisPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.defer = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('gis load failed')); };
      document.head.appendChild(s);
    });
    return gisPromise;
  }

  function onGoogleCredential(response) {
    if (!response || !response.credential) {
      showLogin('로그인 정보를 받지 못했어요. 다시 시도해 주세요.');
      return;
    }
    showLogin('로그인 확인 중…', false);
    // 릴레이는 id_token·credential 두 이름을 모두 받는다.
    api('/api/auth/google', { method: 'POST', body: { id_token: response.credential, credential: response.credential } })
      .then(function (payload) {
        var token = payload && (payload.token || payload.session_token || payload.access_token);
        if (!token) throw new Error('세션 토큰을 받지 못했어요.');
        state.token = token;
        state.email = (payload && (payload.email || payload.user && payload.user.email)) || '';
        safeSet(KEY.token, token);
        if (state.email) safeSet(KEY.email, state.email);
        showApp();
        startPolling();
        refreshInstr(true);
        refreshFeed(true);
      })
      .catch(function (err) {
        showLogin(err.message || '로그인에 실패했어요.');
      });
  }

  function forceLogout(message) {
    stopPolling();
    state.token = '';
    state.instr = [];
    state.feed = [];
    state.acked = {};
    safeDel(KEY.token);
    showLogin(message || '로그아웃했어요.', false);
  }

  /* ────────────────────────── 탭 ────────────────────────── */

  function renderTabs() {
    $$('.tab').forEach(function (tab) {
      var on = tab.dataset.tab === state.tab;
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.tabIndex = on ? 0 : -1;
    });
    $('#pane-instr').hidden = state.tab !== 'instr';
    $('#pane-room').hidden = state.tab !== 'room';
  }

  function switchTab(tab) {
    if (tab === state.tab) return;
    state.tab = tab;
    renderTabs();
    if (tab === 'instr') refreshInstr(true);
    else refreshFeed(true);
  }

  /* ────────────────────────── 폴링 ────────────────────────── */

  function startPolling() {
    stopPolling();
    state.repliesTimer = window.setInterval(function () {
      if (state.tab === 'instr' && !document.hidden) refreshInstr(false);
    }, POLL_REPLIES_MS);
    state.feedTimer = window.setInterval(function () {
      if (state.tab === 'room' && !document.hidden) refreshFeed(false);
    }, POLL_FEED_MS);
  }

  function stopPolling() {
    if (state.repliesTimer) window.clearInterval(state.repliesTimer);
    if (state.feedTimer) window.clearInterval(state.feedTimer);
    state.repliesTimer = null;
    state.feedTimer = null;
  }

  /* ────────────────────────── 탭 1 : 비서실 지시 ────────────────────────── */

  function mergeInstr(items) {
    var byId = {};
    state.instr.forEach(function (it) { byId[String(it.id)] = it; });

    items.forEach(function (raw) {
      if (!raw || raw.id === undefined || raw.id === null) return;
      var id = String(raw.id);
      var prev = byId[id] || {};
      var keepLocal = prev.local && !raw.id;
      byId[id] = {
        id: raw.id,
        message: raw.message || prev.message || '',
        source: raw.source || prev.source || state.target,
        status: raw.status || prev.status || 'pending',
        reply: raw.reply || prev.reply || '',
        created_at: raw.created_at || prev.created_at || null,
        replied_at: raw.replied_at || prev.replied_at || null,
        acked: raw.acked === true || prev.acked === true || !!state.acked[id],
        meeting_id: raw.meeting_id || prev.meeting_id || null,
        turn_index: raw.turn_index || prev.turn_index || 1,
        max_turns: raw.max_turns || prev.max_turns || 1,
        local: keepLocal
      };
    });

    state.instr = Object.keys(byId).map(function (k) { return byId[k]; })
      .sort(function (a, b) {
        return (Date.parse(b.created_at || 0) || 0) - (Date.parse(a.created_at || 0) || 0);
      });
  }

  function refreshInstr(showErrors) {
    return api('/api/muse-chat/replies').then(function (payload) {
      // 회의 턴은 채팅방에서 보여 주므로, 지시 탭에는 1회 지시만 남긴다.
      var items = toArray(payload).filter(function (it) { return it && !it.meeting_id; });
      if (items.length) mergeInstr(items);
      setConn(true, '연결됨');
      renderInstr();
      ackRendered();
    }).catch(function (err) {
      if (err.message === 'unauthorized') return;
      setConn(false, '연결 실패');
      if (showErrors) toast(err.message);
    });
  }

  /** 화면에 띄운 답변은 즉시 확인 처리한다. */
  function ackRendered() {
    var ids = state.instr.filter(function (it) {
      return it.reply && !it.acked && it.id !== undefined && it.id !== null && !state.acked[String(it.id)];
    }).map(function (it) { return it.id; });

    if (!ids.length) return;
    ids.forEach(function (id) { state.acked[String(id)] = true; });

    api('/api/muse-chat/ack', { method: 'POST', body: { ids: ids, id: ids[0] } })
      .then(function () {
        state.instr.forEach(function (it) {
          if (ids.indexOf(it.id) >= 0) it.acked = true;
        });
        renderInstr();
      })
      .catch(function () {
        // ack 실패는 조용히 넘긴다. 다음 폴링에서 다시 띄우고 다시 ack 한다.
        ids.forEach(function (id) { delete state.acked[String(id)]; });
      });
  }

  function renderInstr() {
    var list = $('#instr-list');
    list.innerHTML = '';

    if (!state.instr.length) {
      var empty = document.createElement('div');
      empty.className = 'instr-empty';
      empty.innerHTML = '아직 지시가 없어요.<br>대상과 내용을 정해 첫 지시를 보내 보세요.';
      list.appendChild(empty);
      return;
    }

    state.instr.forEach(function (it) {
      var card = document.createElement('article');
      card.className = 'instr-card';

      var top = document.createElement('div');
      top.className = 'instr-top';

      var target = document.createElement('span');
      target.className = 'chip ' + sourceClass(it.source);
      target.textContent = sourceAvatar(it.source) + ' ' + sourceLabel(it.source);
      top.appendChild(target);

      var status = document.createElement('span');
      var st = it.status === 'done' ? (it.acked ? 'acked' : 'done') : 'pending';
      status.className = 'chip status-' + st;
      status.textContent = st === 'pending' ? '대기 중' : (st === 'done' ? '답변 도착' : '확인함');
      top.appendChild(status);

      var time = document.createElement('span');
      time.className = 'instr-time';
      time.textContent = fmtTime(it.replied_at || it.created_at);
      top.appendChild(time);
      card.appendChild(top);

      var msg = document.createElement('p');
      msg.className = 'instr-msg';
      msg.textContent = stripTurnHeader(it.message);
      card.appendChild(msg);

      if (it.reply) {
        var reply = document.createElement('div');
        reply.className = 'instr-reply ' + sourceClass(it.source);
        reply.textContent = it.reply;
        card.appendChild(reply);
      } else {
        var waiting = document.createElement('div');
        waiting.className = 'instr-pending';
        waiting.innerHTML = '<span class="typing"><i></i><i></i><i></i></span> 답변을 기다리는 중이에요';
        card.appendChild(waiting);
      }

      list.appendChild(card);
    });
  }

  function sendInstr() {
    var box = $('#instr-text');
    var text = (box.value || '').trim();
    if (!text || state.busy.instr) return;

    state.busy.instr = true;
    $('#instr-send').disabled = true;

    var body = { message: text, source: state.target, meeting_turns: 1 };

    api('/api/muse-chat/send', { method: 'POST', body: body })
      .then(function (payload) {
        var item = payload && (payload.item || payload);
        if (item && item.id !== undefined && item.id !== null) {
          mergeInstr([item]);
        } else {
          mergeInstr([{
            id: 'local-' + Date.now(),
            message: text,
            source: state.target,
            status: 'pending',
            created_at: new Date().toISOString(),
            local: true
          }]);
        }
        box.value = '';
        renderInstr();
        toast('보냈어요. 25초마다 새 답변을 확인할게요.', 2600);
      })
      .catch(function (err) {
        if (err.message !== 'unauthorized') toast(err.message);
      })
      .then(function () {
        state.busy.instr = false;
        $('#instr-send').disabled = false;
      });
  }

  /* ────────────────────────── 탭 2 : 에이전트 채팅방 ────────────────────────── */

  function normalizeFeed(payload) {
    var items = toArray(payload).filter(function (x) { return x && typeof x === 'object'; });
    var seen = {};
    var out = [];
    sortByTime(items).forEach(function (it) {
      var id = it.id === undefined || it.id === null ? '' : String(it.id);
      if (id && seen[id]) return;
      if (id) seen[id] = true;
      out.push(it);
    });
    return out;
  }

  function refreshFeed(showErrors) {
    return api('/api/agent-chat/feed').then(function (payload) {
      state.feed = normalizeFeed(payload);
      state.lastSyncAt = new Date();
      setConn(true, '연결됨');
      renderChat();
    }).catch(function (err) {
      if (err.message === 'unauthorized') return;
      setConn(false, '연결 실패');
      setRoomStatus('err', '피드를 불러오지 못했어요');
      if (showErrors) toast(err.message);
    });
  }

  function pendingCount() {
    return state.feed.filter(function (it) {
      var st = it.status || (it.reply ? 'done' : 'pending');
      return st === 'pending';
    }).length;
  }

  function setRoomStatus(kind, text) {
    var el = $('#room-status');
    el.dataset.state = kind;
    $('#room-status-text').textContent = text;
  }

  function updateRoomStatus() {
    var waiting = pendingCount();
    if (waiting > 0) {
      setRoomStatus('waiting', '다음 답변을 기다려요' + (waiting > 1 ? ' (' + waiting + '건)' : ''));
      return;
    }
    if (state.cleared) {
      setRoomStatus('idle', '화면만 정리했어요 · 서버 기록은 그대로');
      return;
    }
    if (state.lastSyncAt) {
      var t = state.lastSyncAt;
      setRoomStatus('ok', '마지막 동기화 ' + pad2(t.getHours()) + ':' + pad2(t.getMinutes()));
      return;
    }
    setRoomStatus('idle', '대화방을 불러오는 중…');
  }

  function scrollBottom() {
    var log = $('#chat-log');
    if (log) log.scrollTop = log.scrollHeight;
  }

  function makeRow(kind, opts) {
    // kind: 'me' | 'pickle' | 'muse'
    var row = document.createElement('div');
    row.className = 'row ' + kind + (opts && opts.fresh ? ' fresh' : '');

    var avatar = document.createElement('div');
    avatar.className = 'avatar ' + kind;
    avatar.textContent = kind === 'me' ? '나' : (kind === 'pickle' ? '🥒' : '🎼');
    avatar.setAttribute('aria-hidden', 'true');
    row.appendChild(avatar);

    var stack = document.createElement('div');
    stack.className = 'stack';

    if (opts && (opts.who || opts.turnText)) {
      var who = document.createElement('div');
      who.className = 'who';
      if (opts.who) who.appendChild(document.createTextNode(opts.who));
      if (opts.turnText) {
        var badge = document.createElement('span');
        badge.className = 'turn-badge';
        badge.textContent = opts.turnText;
        who.appendChild(badge);
      }
      stack.appendChild(who);
    }

    var bubble = document.createElement('div');
    bubble.className = 'bubble';
    if (opts && opts.typing) {
      bubble.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
      bubble.setAttribute('aria-label', '답변을 기다리는 중');
    } else {
      bubble.textContent = (opts && opts.text) || '';
    }
    stack.appendChild(bubble);
    row.appendChild(stack);
    return row;
  }

  function addRelayLine(item) {
    var turn = Number(item.turn_index || 1);
    var max = Number(item.max_turns || 0);
    var targetName = sourceLabel(item.source);
    var done = (item.status || (item.reply ? 'done' : 'pending')) === 'done';

    var wrap = document.createElement('div');
    wrap.className = 'relay-line';
    var badge = document.createElement('div');
    badge.className = 'relay-badge';

    var turnText = max ? turn + '/' + max : String(turn);
    badge.appendChild(document.createTextNode('🤝 회의 ' + turnText + ' · ' + targetName + '에게 ' + (done ? '전달됨' : '전달 중')));

    if (!done) {
      var dots = document.createElement('span');
      dots.className = 'dots';
      dots.innerHTML = '<i></i><i></i><i></i>';
      badge.appendChild(dots);
    }

    wrap.appendChild(badge);
    return wrap;
  }

  function renderChat() {
    var log = $('#chat-log');
    if (!log) return;

    var atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;

    if (state.cleared) {
      log.innerHTML = '';
      var empty = document.createElement('div');
      empty.className = 'log-empty';
      empty.innerHTML = '<strong>화면을 정리했어요</strong>서버 기록은 지워지지 않았어요.<br>‘되돌리기’를 누르면 다시 보여요.';
      log.appendChild(empty);
      updateRoomStatus();
      return;
    }

    if (!state.feed.length) {
      log.innerHTML = '';
      var blank = document.createElement('div');
      blank.className = 'log-empty';
      blank.innerHTML = '<strong>아직 대화가 없어요</strong>아래에 안건을 적어 보내면<br>메타 뮤즈와 피클 AI가 이어서 답해요.';
      log.appendChild(blank);
      updateRoomStatus();
      return;
    }

    var frag = document.createDocumentFragment();

    state.feed.forEach(function (item) {
      var turn = Number(item.turn_index || 1);
      var max = Number(item.max_turns || 0);
      var isMeeting = !!item.meeting_id && (max > 1 || turn > 1);
      var done = (item.status || (item.reply ? 'done' : 'pending')) === 'done';

      if (turn > 1) {
        frag.appendChild(addRelayLine(item));
      } else {
        var turnText = isMeeting && max ? '회의 ' + turn + '/' + max : '';
        frag.appendChild(makeRow('me', {
          who: '나',
          turnText: turnText,
          text: stripTurnHeader(item.message)
        }));
      }

      if (item.reply) {
        frag.appendChild(makeRow(sourceClass(item.source), {
          who: sourceLabel(item.source) + (item.replied_at ? ' · ' + fmtTime(item.replied_at) : ''),
          text: item.reply
        }));
      } else if (turn === 1) {
        frag.appendChild(makeRow(sourceClass(item.source), {
          who: sourceLabel(item.source),
          typing: true
        }));
      }
    });

    log.innerHTML = '';
    log.appendChild(frag);

    if (atBottom || state.stickBottom) scrollBottom();
    updateRoomStatus();
  }

  function autoGrow(el) {
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 132) + 'px';
  }

  function renderComposer() {
    $$('.mode').forEach(function (btn) {
      btn.setAttribute('aria-pressed', btn.dataset.mode === state.mode ? 'true' : 'false');
    });

    var pills = $('#turn-pills');
    pills.hidden = state.mode !== 'meeting';
    $$('.pill', pills).forEach(function (btn) {
      btn.setAttribute('aria-pressed', Number(btn.dataset.turns) === state.turns ? 'true' : 'false');
    });

    var hint = $('#room-hint');
    var box = $('#room-text');

    if (state.mode === 'meeting') {
      hint.textContent = '🤝 자동 회의 ' + state.turns + '턴 — 메타 뮤즈와 피클 AI가 번갈아 ' + state.turns + '번 답해요.';
      box.placeholder = state.turns + '턴 회의 안건을 적어 주세요';
    } else {
      hint.textContent = '한 번 묻고 답을 한 번 받아요.';
      box.placeholder = '질문을 적어 주세요';
    }
  }

  function setMode(mode) {
    state.mode = mode === 'meeting' ? 'meeting' : 'single';
    safeSet(KEY.mode, state.mode);
    renderComposer();
  }

  function setTurns(n) {
    if (TURN_OPTIONS.indexOf(n) < 0) return;
    state.turns = n;
    safeSet(KEY.turns, String(n));
    renderComposer();
  }

  function sendChat() {
    var box = $('#room-text');
    var text = (box.value || '').trim();
    if (!text || state.busy.room) return;

    var meeting = state.mode === 'meeting';
    var turns = meeting ? state.turns : 1;
    var body = { message: text, source: 'agent-room', meeting_turns: turns };

    state.busy.room = true;
    $('#room-send').disabled = true;

    api('/api/muse-chat/send', { method: 'POST', body: body })
      .then(function (payload) {
        var item = payload && (payload.item || payload);
        if (item && item.id !== undefined && item.id !== null && item.message) {
          state.feed = state.feed.concat([item]);
        } else {
          state.feed = state.feed.concat([{
            id: 'local-' + Date.now(),
            message: text,
            source: 'agent-room',
            status: 'pending',
            created_at: new Date().toISOString(),
            meeting_id: meeting ? 'local-' + Date.now() : null,
            turn_index: 1,
            max_turns: turns
          }]);
        }
        state.stickBottom = true;
        state.cleared = false;
        box.value = '';
        autoGrow(box);
        renderChat();
        window.setTimeout(function () { refreshFeed(false); }, 1500);
        window.setTimeout(function () { refreshFeed(false); }, 6000);
      })
      .catch(function (err) {
        if (err.message !== 'unauthorized') toast(err.message);
      })
      .then(function () {
        state.busy.room = false;
        $('#room-send').disabled = false;
      });
  }

  /* ────────────────────────── 이벤트 ────────────────────────── */

  function bindEvents() {
    $$('.tab').forEach(function (tab) {
      tab.addEventListener('click', function () { switchTab(tab.dataset.tab); });
    });

    $('#logout-btn').addEventListener('click', function () { forceLogout('로그아웃했어요.', false); });

    // 탭 1
    $$('.seg').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.target = btn.dataset.target === 'pickle' ? 'pickle' : 'web';
        safeSet(KEY.target, state.target);
        $$('.seg').forEach(function (b) {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        $('#instr-hint').textContent = state.target === 'pickle'
          ? '피클 AI에게 한 번 묻고 답을 한 번 받아요.'
          : '메타 뮤즈에게 한 번 묻고 답을 한 번 받아요.';
        $('#instr-text').placeholder = state.target === 'pickle'
          ? '피클 AI에게 실행할 일을 적어 주세요'
          : '메타 뮤즈에게 물어볼 내용을 적어 주세요';
      });
    });

    $('#instr-send').addEventListener('click', sendInstr);
    $('#instr-refresh').addEventListener('click', function () {
      refreshInstr(true);
      toast('새 답변을 확인했어요.', 1800);
    });
    $('#instr-text').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendInstr();
      }
    });

    // 탭 2
    $$('.mode').forEach(function (btn) {
      btn.addEventListener('click', function () { setMode(btn.dataset.mode); });
    });
    $$('.pill').forEach(function (btn) {
      btn.addEventListener('click', function () { setTurns(Number(btn.dataset.turns)); });
    });
    $('#room-send').addEventListener('click', sendChat);
    $('#room-text').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendChat();
      }
    });
    $('#room-text').addEventListener('input', function (e) { autoGrow(e.target); });

    $('#room-clear').addEventListener('click', function () {
      state.cleared = true;
      $('#room-clear').hidden = true;
      $('#room-restore').hidden = false;
      renderChat();
    });
    $('#room-restore').addEventListener('click', function () {
      state.cleared = false;
      $('#room-clear').hidden = false;
      $('#room-restore').hidden = true;
      renderChat();
      scrollBottom();
    });

    var log = $('#chat-log');
    log.addEventListener('scroll', function () {
      state.stickBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      if (state.tab === 'instr') refreshInstr(false);
      else refreshFeed(false);
    });
  }

  /* ────────────────────────── 시작 ────────────────────────── */

  function start() {
    // 저장된 대상/모드/턴 값 반영
    $$('.seg').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.target === state.target ? 'true' : 'false');
    });
    renderComposer();
    renderInstr();
    boot();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
