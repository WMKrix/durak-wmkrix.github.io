(() => {
  'use strict';

  const WORKER_URL = 'https://durak-games.kirill590kuragin590.workers.dev';
  const SUITS = [
    { id: 'spades', symbol: '♠', color: 'black', name: 'пики' },
    { id: 'clubs', symbol: '♣', color: 'black', name: 'трефы' },
    { id: 'diamonds', symbol: '♦', color: 'red', name: 'бубны' },
    { id: 'hearts', symbol: '♥', color: 'red', name: 'черви' }
  ];
  const RANK_LABELS = { 11: 'В', 12: 'Д', 13: 'К', 14: 'Т', 15: '★', 16: '★' };
  const RANK_NAMES = { 11: 'Валет', 12: 'Дама', 13: 'Король', 14: 'Туз', 15: 'Джокер', 16: 'Джокер' };
  const $ = (id) => document.getElementById(id);

  const ui = {
    entry: $('screen-entry'), lobby: $('screen-lobby'), game: $('screen-game'),
    nickname: $('nickname-input'), roomInput: $('room-code-input'), entryError: $('entry-error'),
    connection: $('connection-indicator'), roomCode: $('lobby-room-code'), inviteText: $('invite-link-text'),
    copyInvite: $('copy-invite-btn'), players: $('lobby-players'), playersCount: $('players-count'),
    rule: $('rule-select'), deck: $('deck-select'), settingsNote: $('settings-note'),
    hostLabel: $('host-label'), lobbyStatus: $('lobby-status'), start: $('start-game-btn'),
    gameRoomCode: $('game-room-code'), gameStatus: $('game-status'), opponents: $('opponents-area'),
    deckArea: $('deck-area'), battle: $('battle-area'), round: $('table-round-label'), hand: $('my-hand'),
    myName: $('my-player-name'), myCount: $('my-player-card-count'), myTurn: $('my-turn-indicator'),
    hint: $('action-hint'), ready: $('ready-btn'), pass: $('pass-btn'), transfer: $('transfer-btn'), take: $('take-btn'), beat: $('beat-btn'),
    toast: $('toast'), modal: $('end-modal'), endTitle: $('end-title'), endMessage: $('end-message'),
    endResults: $('end-results'), replay: $('replay-btn'), replayWaiting: $('replay-waiting')
  };

  let socket = null;
  let playerName = '';
  let roomId = '';
  let isHost = false;
  let hostName = '';
  let isLeaving = false;
  let roomPlayers = [];
  let sharedState = null;
  let toastTimer = null;
  let selectedCardId = null;
  let globalEventSeq = 0;
  let stateVersion = 0;
  let lastEventSeq = 0;
  let hasReceivedGameState = false;
  let localKeyPairPromise = null;
  let localPublicKeyBase64 = '';
  let privateBroadcastQueue = Promise.resolve();
  const peerCryptoKeys = new Map();
  const peerPublicKeys = new Map();
  const peerKeyPromises = new Map();

  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }

  function setConnection(mode, label) {
    ui.connection.className = `connection-indicator ${mode}`;
    ui.connection.querySelector('span').textContent = label;
  }

  function showScreen(name) {
    [ui.entry, ui.lobby, ui.game].forEach((screen) => {
      const active = screen === ui[name];
      screen.hidden = !active;
      screen.classList.toggle('is-active', active);
    });
  }

  function toast(message) {
    if (!message) return;
    ui.toast.textContent = message;
    ui.toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ui.toast.classList.remove('is-visible'), 2800);
  }

  function setEntryError(message) {
    ui.entryError.textContent = message || '';
  }

  function bytesToBase64(bytes) {
    let binary = '';
    for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
    return btoa(binary);
  }

  function base64ToBytes(value) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }

  async function ensureLocalKeyPair() {
    if (!window.crypto || !window.crypto.subtle) throw new Error('WebCrypto недоступен. Открой игру по HTTPS в современном браузере.');
    if (!localKeyPairPromise) {
      localKeyPairPromise = (async () => {
        const pair = await window.crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
        const publicBytes = new Uint8Array(await window.crypto.subtle.exportKey('raw', pair.publicKey));
        localPublicKeyBase64 = bytesToBase64(publicBytes);
        return pair;
      })();
    }
    return localKeyPairPromise;
  }

  async function sendHello(role) {
    await ensureLocalKeyPair();
    sendToRoom({ type: 'hello', role, publicKey: localPublicKeyBase64, roomId });
  }

  async function derivePeerKey(peerName, publicKeyBase64) {
    if (peerCryptoKeys.has(peerName)) return peerCryptoKeys.get(peerName);
    if (!peerKeyPromises.has(peerName)) {
      peerKeyPromises.set(peerName, (async () => {
        const pair = await ensureLocalKeyPair();
        const peerPublicKey = await window.crypto.subtle.importKey(
          'raw', base64ToBytes(publicKeyBase64),
          { name: 'ECDH', namedCurve: 'P-256' }, false, []
        );
        const key = await window.crypto.subtle.deriveKey(
          { name: 'ECDH', public: peerPublicKey }, pair.privateKey,
          { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
        );
        peerCryptoKeys.set(peerName, key);
        return key;
      })());
    }
    return peerKeyPromises.get(peerName);
  }

  function createPublicState(state) {
    const publicState = JSON.parse(JSON.stringify(state));
    if (publicState.hands && Array.isArray(publicState.players)) {
      publicState.handCounts = {};
      publicState.players.forEach((name) => {
        publicState.handCounts[name] = (state.hands[name] || []).length;
        publicState.hands[name] = [];
      });
    }
    if (Array.isArray(state.deck)) {
      publicState.deck = state.deck.map((_, index) => ({ id: `hidden-deck-${index}` }));
    }
    return publicState;
  }

  async function sendPrivateHand(recipient, hand, version) {
    const key = peerCryptoKeys.get(recipient);
    if (!key || !socket || socket.readyState !== WebSocket.OPEN) return;
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const payload = new TextEncoder().encode(JSON.stringify({ version, hand }));
    const encrypted = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, payload);
    sendToRoom({
      type: 'private', recipient, version,
      iv: bytesToBase64(iv), data: bytesToBase64(new Uint8Array(encrypted))
    });
  }

  async function receivePrivateHand(message) {
    if (isHost || message.recipient !== playerName || !hostName || message.sender !== hostName || !sharedState) return;
    const publicKey = peerPublicKeys.get(hostName);
    if (!publicKey) return;
    try {
      const key = await derivePeerKey(hostName, publicKey);
      const decrypted = await window.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64ToBytes(message.iv) },
        key, base64ToBytes(message.data)
      );
      const payload = JSON.parse(new TextDecoder().decode(decrypted));
      if (!payload || payload.version !== sharedState.version || !Array.isArray(payload.hand)) return;
      if (!sharedState.hands) sharedState.hands = {};
      if (!sharedState.handCounts) sharedState.handCounts = {};
      sharedState.hands[playerName] = payload.hand;
      sharedState.handCounts[playerName] = payload.hand.length;
      renderAll();
    } catch (_) {
      toast('Не удалось расшифровать ваши карты. Переподключитесь к комнате.');
    }
  }

  function validName() {
    const value = ui.nickname.value.trim().replace(/\s+/g, ' ');
    if (value.length < 2) {
      setEntryError('Никнейм должен содержать минимум 2 символа.');
      ui.nickname.focus();
      return '';
    }
    if (/[<>\u0000-\u001f]/.test(value)) {
      setEntryError('Используй обычные символы в никнейме.');
      ui.nickname.focus();
      return '';
    }
    setEntryError('');
    playerName = value.slice(0, 18);
    try { localStorage.setItem('wmkrix_durak_nickname', playerName); } catch (_) { /* storage may be unavailable */ }
    return playerName;
  }

  function normalizeRoomCode(value) {
    return String(value || '').trim().toUpperCase();
  }

  function validRoomCode(value) {
    return /^[A-Z0-9]{4}$/.test(value);
  }

  function getInviteUrl() {
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('room', roomId);
    return url.toString();
  }

  async function copyInvite() {
    const text = getInviteUrl();
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const temporary = document.createElement('textarea');
        temporary.value = text;
        temporary.style.position = 'fixed';
        temporary.style.opacity = '0';
        document.body.appendChild(temporary);
        temporary.select();
        const copied = document.execCommand('copy');
        temporary.remove();
        if (!copied) throw new Error('copy failed');
      }
      toast('Ссылка-приглашение скопирована.');
    } catch (_) {
      toast('Не удалось скопировать. Скопируй ссылку из адресной строки.');
    }
  }

  async function createRoom() {
    if (!validName()) return;
    if (socket && socket.readyState === WebSocket.OPEN) return;
    setConnection('is-connecting', 'Создаём комнату…');
    $('create-room-btn').disabled = true;
    try {
      const response = await fetch(`${WORKER_URL}/create`, { method: 'GET', cache: 'no-store' });
      if (!response.ok) throw new Error(`Сервер ответил ${response.status}`);
      const data = await response.json();
      const newRoomId = normalizeRoomCode(data && data.roomId);
      if (!validRoomCode(newRoomId)) throw new Error('Сервер вернул некорректный код комнаты.');
      roomId = newRoomId;
      isHost = true;
      hostName = playerName;
      roomPlayers = [playerName];
      sharedState = { status: 'lobby', players: [...roomPlayers], settings: { rule: 'podkidnoy', deckSize: 36 } };
      connectToRoom();
    } catch (error) {
      setConnection('is-offline', 'Не подключено');
      setEntryError(`Не удалось создать комнату: ${error.message || 'ошибка сети'}. Проверь доступность Worker и CORS.`);
      $('create-room-btn').disabled = false;
    }
  }

  function joinRoom() {
    if (!validName()) return;
    const code = normalizeRoomCode(ui.roomInput.value);
    if (!validRoomCode(code)) {
      setEntryError('Введи четырёхзначный код комнаты.');
      ui.roomInput.focus();
      return;
    }
    if (socket && socket.readyState === WebSocket.OPEN) return;
    roomId = code;
    isHost = false;
    hostName = '';
    roomPlayers = [];
    sharedState = null;
    connectToRoom();
  }

  function connectToRoom() {
    isLeaving = false;
    localKeyPairPromise = null;
    localPublicKeyBase64 = '';
    peerCryptoKeys.clear();
    peerPublicKeys.clear();
    peerKeyPromises.clear();
    privateBroadcastQueue = Promise.resolve();
    lastEventSeq = 0;
    hasReceivedGameState = false;
    globalEventSeq = 0;
    stateVersion = 0;
    setConnection('is-connecting', 'Подключение…');
    showScreen('lobby');
    renderLobby();
    ui.roomCode.textContent = roomId;
    ui.inviteText.textContent = getInviteUrl();
    const wsUrl = `${WORKER_URL.replace(/^https:/, 'wss:')}/ws?room=${encodeURIComponent(roomId)}&name=${encodeURIComponent(playerName)}`;
    try {
      socket = new WebSocket(wsUrl);
    } catch (error) {
      setConnection('is-offline', 'Ошибка подключения');
      toast('Не удалось открыть WebSocket-соединение.');
      $('create-room-btn').disabled = false;
      showScreen('entry');
      return;
    }

    socket.addEventListener('open', async () => {
      setConnection('is-online', 'На связи');
      if (isHost) {
        roomPlayers = [playerName];
        sharedState = sharedState || { status: 'lobby', players: [...roomPlayers], settings: { rule: 'podkidnoy', deckSize: 36 } };
      }
      try {
        await sendHello(isHost ? 'host' : 'guest');
      } catch (error) {
        toast(error.message || 'Не удалось настроить безопасную передачу карт.');
        leaveRoom(true);
        return;
      }
      renderLobby();
      if (isHost) broadcastState();
    });

    socket.addEventListener('message', (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch (_) { return; }
      handleServerMessage(message);
    });

    socket.addEventListener('error', () => {
      setConnection('is-offline', 'Ошибка связи');
      toast('Ошибка WebSocket. Проверь адрес Worker и его настройки.');
    });

    socket.addEventListener('close', () => {
      setConnection('is-offline', 'Не подключено');
      if (!isLeaving) {
        toast('Соединение с комнатой закрыто.');
        showScreen('entry');
        $('create-room-btn').disabled = false;
      }
      socket = null;
    });
  }

  function sendToRoom(payload) {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      toast('Нет соединения с комнатой.');
      return false;
    }
    try {
      socket.send(JSON.stringify(payload));
      return true;
    } catch (_) {
      toast('Не удалось отправить сообщение.');
      return false;
    }
  }

  function broadcastState() {
    if (!isHost || !sharedState) return;
    sharedState.version = ++stateVersion;
    const stateAtBroadcast = sharedState;
    const version = stateAtBroadcast.version;
    sendToRoom({ type: 'state', state: createPublicState(stateAtBroadcast) });
    announceStateEvents(stateAtBroadcast);
    if (stateAtBroadcast.hands && Array.isArray(stateAtBroadcast.players)) {
      const snapshots = stateAtBroadcast.players.map((name) => [name, [...(stateAtBroadcast.hands[name] || [])]]);
      privateBroadcastQueue = privateBroadcastQueue.then(async () => {
        for (const [name, hand] of snapshots) {
          if (name !== playerName) await sendPrivateHand(name, hand, version);
        }
      }).catch(() => toast('Не удалось отправить закрытые карты одному из игроков.'));
    }
    renderAll();
  }

  async function handleServerMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'system') {
      handleSystemMessage(message);
      return;
    }
    if (message.type === 'hello') {
      if (isHost && message.role === 'guest' && message.sender && message.sender !== playerName && message.publicKey) {
        try {
          if (peerPublicKeys.has(message.sender) && peerPublicKeys.get(message.sender) !== message.publicKey) {
            peerCryptoKeys.delete(message.sender);
            peerKeyPromises.delete(message.sender);
          }
          peerPublicKeys.set(message.sender, message.publicKey);
          await derivePeerKey(message.sender, message.publicKey);
          await sendHello('host');
          broadcastState();
        } catch (_) {
          toast(`Не удалось установить защищённое соединение с ${message.sender}.`);
        }
      } else if (!isHost && message.role === 'host' && message.sender && message.publicKey) {
        peerPublicKeys.set(message.sender, message.publicKey);
        if (hostName === message.sender) {
          try { await derivePeerKey(message.sender, message.publicKey); } catch (_) { /* private packet reports the error */ }
        }
      }
      return;
    }
    if (message.type === 'private') {
      await receivePrivateHand(message);
      return;
    }
    if (message.type === 'intent' && isHost) {
      if (typeof message.sender === 'string' && message.action) handleAction(message.sender, message.action);
      return;
    }
    if (message.type === 'state' && !isHost && message.state && typeof message.state === 'object') {
      if (!hostName) hostName = String(message.sender || '');
      if (hostName && message.sender && message.sender !== hostName) return;
      const previous = sharedState;
      const incoming = message.state;
      if (previous && Number(incoming.version) <= Number(previous.version)) return;
      // During one round cards only leave a hand for the public table.
      // Reuse the confirmed remainder while its encrypted update is in transit.
      if (previous && previous.status === 'playing' && incoming.status === 'playing' &&
          previous.round === incoming.round && previous.hands && incoming.hands && incoming.handCounts) {
        const tableIds = new Set((incoming.attacks || []).flatMap((pair) => [pair.card?.id, pair.beat?.id]));
        const known = (previous.hands[playerName] || []).filter((card) => !tableIds.has(card.id));
        if (known.length === incoming.handCounts[playerName]) incoming.hands[playerName] = known;
      }
      sharedState = incoming;
      if (Array.isArray(sharedState.players)) roomPlayers = [...sharedState.players];
      selectedCardId = null;
      announceStateEvents(sharedState);
      const hostPublicKey = peerPublicKeys.get(hostName);
      if (hostPublicKey) {
        try { await derivePeerKey(hostName, hostPublicKey); } catch (_) { /* private packet reports the error */ }
      }
      renderAll();
    }
  }

  function sameNames(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    const aa = [...a].sort((x, y) => x.localeCompare(y));
    const bb = [...b].sort((x, y) => x.localeCompare(y));
    return aa.every((name, index) => name === bb[index]);
  }

  function handleSystemMessage(message) {
    const names = Array.isArray(message.players) ? message.players.map((name) => String(name).trim()).filter(Boolean).slice(0, 4) : roomPlayers;
    roomPlayers = names;
    if (isHost) {
      [...peerPublicKeys.keys()].forEach((name) => {
        if (!names.includes(name)) {
          peerPublicKeys.delete(name);
          peerCryptoKeys.delete(name);
          peerKeyPromises.delete(name);
        }
      });
    }
    const duplicateNames = names.filter((name, index) => names.indexOf(name) !== index);
    if (duplicateNames.includes(playerName)) {
      toast('В комнате уже есть игрок с таким никнеймом. Выйди и выбери другой.');
      leaveRoom(true);
      return;
    }
    if (message.message) toast(message.message);

    if (isHost) {
      if (sharedState && sharedState.status === 'playing' && !sameNames(names, sharedState.players)) {
        sharedState = { status: 'lobby', players: [...names], settings: { ...sharedState.settings } };
        toast('Состав комнаты изменился. Текущая партия остановлена — начните новую.');
      } else if (!sharedState || sharedState.status === 'lobby') {
        sharedState = { status: 'lobby', players: [...names], settings: { ...(sharedState && sharedState.settings ? sharedState.settings : { rule: 'podkidnoy', deckSize: 36 }) } };
      }
      broadcastState();
    } else if (hostName && !names.includes(hostName)) {
      toast('Создатель комнаты отключился. Партия больше не может продолжаться.');
      leaveRoom(true);
      return;
    } else if (sharedState && sharedState.status === 'lobby') {
      sharedState.players = [...names];
    }
    renderAll();
  }

  function leaveRoom(silent = false) {
    isLeaving = true;
    if (socket) {
      try { socket.close(1000, 'leave'); } catch (_) { /* ignore */ }
    }
    socket = null;
    roomId = '';
    isHost = false;
    hostName = '';
    roomPlayers = [];
    sharedState = null;
    selectedCardId = null;
    localKeyPairPromise = null;
    localPublicKeyBase64 = '';
    peerCryptoKeys.clear();
    peerPublicKeys.clear();
    peerKeyPromises.clear();
    privateBroadcastQueue = Promise.resolve();
    lastEventSeq = 0;
    hasReceivedGameState = false;
    globalEventSeq = 0;
    stateVersion = 0;
    ui.modal.hidden = true;
    setConnection('is-offline', 'Не подключено');
    $('create-room-btn').disabled = false;
    showScreen('entry');
    if (!silent) toast('Вы покинули комнату.');
  }

  function renderAll() {
    if (!roomId) {
      showScreen('entry');
      return;
    }
    if (sharedState && (sharedState.status === 'playing' || sharedState.status === 'finished')) {
      showScreen('game');
      renderGame();
      if (sharedState.status === 'finished') renderEndModal();
      else ui.modal.hidden = true;
    } else {
      ui.modal.hidden = true;
      showScreen('lobby');
      renderLobby();
    }
  }

  function renderLobby() {
    if (!roomId) return;
    ui.roomCode.textContent = roomId;
    ui.inviteText.textContent = getInviteUrl();
    ui.playersCount.textContent = `${roomPlayers.length} / 4`;
    ui.players.innerHTML = '';
    if (!roomPlayers.length) {
      ui.players.innerHTML = '<li class="empty-player-slot">Подключаемся к комнате…</li>';
    } else {
      roomPlayers.forEach((name, index) => {
        const li = document.createElement('li');
        li.className = 'lobby-player';
        li.innerHTML = `<span class="player-avatar">${escapeHTML(name.charAt(0).toUpperCase())}</span><span>${escapeHTML(name)}</span>${name === (hostName || (isHost ? playerName : '')) ? '<span class="player-role">СОЗДАТЕЛЬ</span>' : ''}`;
        ui.players.appendChild(li);
      });
    }
    const hostCanStart = isHost && roomPlayers.length >= 2 && roomPlayers.length <= 4 && new Set(roomPlayers).size === roomPlayers.length;
    ui.start.disabled = !hostCanStart || !socket || socket.readyState !== WebSocket.OPEN;
    ui.start.textContent = 'Начать игру';
    ui.hostLabel.textContent = isHost ? 'ВЫ — СОЗДАТЕЛЬ КОМНАТЫ' : 'НАСТРОЙКИ СОЗДАТЕЛЯ';
    ui.rule.disabled = !isHost;
    ui.deck.disabled = !isHost;
    if (sharedState && sharedState.settings) {
      ui.rule.value = sharedState.settings.rule || 'podkidnoy';
      ui.deck.value = String(sharedState.settings.deckSize || 36);
    }
    ui.settingsNote.textContent = isHost ? 'Выбери правила и размер колоды перед началом.' : 'Правила и размер колоды выбирает создатель комнаты.';
    if (roomPlayers.length < 2) ui.lobbyStatus.textContent = 'Ожидаем минимум двух игроков.';
    else if (roomPlayers.length > 4) ui.lobbyStatus.textContent = 'В комнате может быть не больше четырёх игроков.';
    else if (!isHost) ui.lobbyStatus.textContent = 'Ожидай, пока создатель комнаты начнёт игру.';
    else ui.lobbyStatus.textContent = 'Все готовы? Можно начинать партию.';
  }

  function buildDeck(deckSize) {
    const cards = [];
    SUITS.forEach((suit) => {
      const minRank = deckSize === 36 ? 6 : 2;
      for (let rank = minRank; rank <= 14; rank += 1) {
        cards.push({ id: `${suit.id}-${rank}`, suit: suit.id, rank, label: RANK_LABELS[rank] || String(rank) });
      }
    });
    if (deckSize === 54) {
      cards.push({ id: 'joker-15', suit: 'joker', rank: 15, label: '★' });
      cards.push({ id: 'joker-16', suit: 'joker', rank: 16, label: '★' });
    }
    for (let index = cards.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [cards[index], cards[swapIndex]] = [cards[swapIndex], cards[index]];
    }
    return cards;
  }

  function createGameState(players, settings) {
    const deckSize = Number(settings.deckSize) === 54 ? 54 : 36;
    const rule = settings.rule === 'perevodnoy' ? 'perevodnoy' : 'podkidnoy';
    const shuffled = buildDeck(deckSize);
    const trumpCard = shuffled.pop();
    const hands = {};
    players.forEach((name) => { hands[name] = []; });
    for (let cardIndex = 0; cardIndex < 6; cardIndex += 1) {
      players.forEach((name) => {
        const card = shuffled.shift();
        if (card) hands[name].push(card);
      });
    }
    const trumpSuit = trumpCard.suit;
    let firstAttacker = null;
    let lowestTrump = Infinity;
    players.forEach((name) => {
      hands[name].forEach((card) => {
        if (card.suit === trumpSuit && card.rank < lowestTrump) {
          lowestTrump = card.rank;
          firstAttacker = name;
        }
      });
    });
    if (!firstAttacker) firstAttacker = players[Math.floor(Math.random() * players.length)];
    const defender = nextPlayerInList(players, firstAttacker, []);
    return {
      status: 'playing', version: 1, players: [...players], settings: { rule, deckSize },
      hands, deck: shuffled, trumpCard, trumpAvailable: true, trumpSuit,
      attacks: [], defender, attackLimit: (hands[defender] || []).length, firstAttacker, lastAttacker: firstAttacker,
      passed: [], resumeAttacker: null, outPlayers: [], phase: 'attack', currentTurn: firstAttacker,
      round: 1, log: [`${firstAttacker} начинает игру.`, `Козырь — ${suitName(trumpSuit)}.`],
      eventSeq: globalEventSeq, events: [], winners: [], loser: null, finishReason: ''
    };
  }

  function nextPlayerInList(players, current, excluded) {
    if (!players.length) return null;
    const blocked = new Set(excluded || []);
    const start = Math.max(0, players.indexOf(current));
    for (let step = 1; step <= players.length; step += 1) {
      const candidate = players[(start + step) % players.length];
      if (!blocked.has(candidate)) return candidate;
    }
    return null;
  }

  function activePlayers(state) {
    return state.players.filter((name) => !(state.outPlayers || []).includes(name));
  }

  function attackerOrder(state) {
    const active = activePlayers(state);
    if (!active.length || !state.defender) return [];
    const order = [];
    let current = state.firstAttacker;
    for (let count = 0; count < active.length; count += 1) {
      if (current && current !== state.defender && !order.includes(current)) order.push(current);
      current = nextPlayerInList(state.players, current, state.outPlayers || []);
      if (current === state.firstAttacker) break;
    }
    return order;
  }

  function nextAvailableAttacker(state, afterName) {
    const order = attackerOrder(state);
    if (!order.length) return null;
    const start = Math.max(-1, order.indexOf(afterName));
    for (let step = 1; step <= order.length; step += 1) {
      const candidate = order[(start + step) % order.length];
      if (!(state.passed || []).includes(candidate)) return candidate;
    }
    return null;
  }

  function tableRanks(state) {
    const ranks = new Set();
    state.attacks.forEach((pair) => {
      if (pair.card) ranks.add(pair.card.rank);
      if (pair.beat) ranks.add(pair.beat.rank);
    });
    return ranks;
  }

  function cardCanBeat(defenseCard, attackCard, trumpSuit) {
    if (!defenseCard || !attackCard) return false;
    if (defenseCard.suit === 'joker') {
      if (attackCard.suit === 'joker') return defenseCard.rank > attackCard.rank;
      return true;
    }
    if (attackCard.suit === 'joker') return false;
    if (defenseCard.suit === attackCard.suit) return defenseCard.rank > attackCard.rank;
    return defenseCard.suit === trumpSuit && attackCard.suit !== trumpSuit;
  }

  function maxAttacks(state) {
    return Math.max(0, Math.min(6, Number(state.attackLimit ?? 0)));
  }

  function allBeaten(state) {
    return state.attacks.length > 0 && state.attacks.every((pair) => pair.beat);
  }

  function canDefend(state, actor) {
    return state.status === 'playing' && actor === state.defender && state.attacks.length > 0 &&
      (state.phase === 'defense' || (state.phase === 'attack' && activePlayers(state).length > 2));
  }

  function canAttackWith(state, actor, card) {
    if (state.status !== 'playing' || state.phase !== 'attack' || state.currentTurn !== actor ||
        actor === state.defender || (state.passed || []).includes(actor) || !activePlayers(state).includes(actor)) return false;
    if (!(state.hands[actor] || []).some((item) => item.id === card.id)) return false;
    if (state.attacks.length >= maxAttacks(state)) return false;
    if (state.attacks.length === 0) return actor === state.firstAttacker;
    return tableRanks(state).has(card.rank);
  }

  function canTransferWith(state, actor, card) {
    if (!state || state.settings.rule !== 'perevodnoy' || !canDefend(state, actor)) return false;
    if (state.attacks.some((pair) => pair.beat)) return false;
    if (!(state.hands[actor] || []).some((item) => item.id === card.id)) return false;
    if (!state.attacks.every((pair) => pair.card.rank === card.rank)) return false;
    const newDefender = nextPlayerInList(state.players, state.defender, state.outPlayers || []);
    if (!newDefender || newDefender === actor || state.attacks.length >= 6) return false;
    const newDefenderCount = state.handCounts && Number.isFinite(state.handCounts[newDefender])
      ? state.handCounts[newDefender]
      : (state.hands[newDefender] || []).length;
    return newDefenderCount >= state.attacks.length + 1;
  }

  function removeCardFromHand(state, actor, cardId) {
    const hand = state.hands[actor] || [];
    const index = hand.findIndex((card) => card.id === cardId);
    if (index < 0) return null;
    return hand.splice(index, 1)[0];
  }

  function addLog(state, message) {
    state.log = [...(state.log || []), message].slice(-18);
    globalEventSeq = Math.max(globalEventSeq, Number(state.eventSeq || 0)) + 1;
    state.eventSeq = globalEventSeq;
    state.events = [...(state.events || []), { seq: globalEventSeq, message }].slice(-20);
  }

  function announceStateEvents(state) {
    if (!state || (state.status !== 'playing' && state.status !== 'finished')) return;
    const currentSeq = Number(state.eventSeq || 0);
    if (!hasReceivedGameState) {
      lastEventSeq = currentSeq;
      hasReceivedGameState = true;
      return;
    }
    (state.events || []).forEach((event) => {
      if (!event || Number(event.seq) <= lastEventSeq) return;
      const message = String(event.message || '');
      if (message.includes('объявляет «Бито»') || message.includes('забирает карты') || message.includes('переводит на')) toast(message);
    });
    lastEventSeq = Math.max(lastEventSeq, currentSeq);
  }

  // Keep attack ownership independent of the defender's actions. Pass is final
  // for this round; Ready only pauses a duel attack for a defense exchange.
  function settleRound(state) {
    if (state.attacks.length >= maxAttacks(state)) {
      state.passed = attackerOrder(state);
      state.resumeAttacker = null;
      state.phase = 'defense';
      state.currentTurn = state.defender;
    }
    if (!allBeaten(state)) return false;
    if (attackerOrder(state).every((name) => state.passed.includes(name))) {
      addLog(state, `${state.firstAttacker} объявляет «Бито».`);
      finishRound(false);
      return true;
    }
    if (state.phase === 'defense' && state.resumeAttacker && !state.passed.includes(state.resumeAttacker)) {
      state.phase = 'attack';
      state.currentTurn = state.resumeAttacker;
      state.resumeAttacker = null;
    }
    return false;
  }

  function canPassAttack(state, actor) {
    return state.status === 'playing' && state.phase === 'attack' && state.currentTurn === actor &&
      actor !== state.defender && state.attacks.length > 0 && !state.passed.includes(actor);
  }

  function canReady(state, actor) {
    return canPassAttack(state, actor) && activePlayers(state).length === 2 && !allBeaten(state);
  }

  function canDeclareBeat(state, actor) {
    return canPassAttack(state, actor) && activePlayers(state).length === 2 && allBeaten(state);
  }

  function handleAction(actor, action) {
    if (!isHost || !sharedState || sharedState.status !== 'playing' || !action || typeof action.type !== 'string') return;
    const state = sharedState;
    if (!activePlayers(state).includes(actor)) return;

    if (action.type === 'playAttack') {
      const card = (state.hands[actor] || []).find((item) => item.id === action.cardId);
      if (!card || !canAttackWith(state, actor, card)) return;
      const played = removeCardFromHand(state, actor, card.id);
      state.attacks.push({ card: played, beat: null });
      state.lastAttacker = actor;
      addLog(state, `${actor} подкинул ${cardName(played)}.`);
    } else if (action.type === 'playDefense') {
      if (!canDefend(state, actor)) return;
      const card = (state.hands[actor] || []).find((item) => item.id === action.cardId);
      const pair = state.attacks[Number(action.attackIndex)];
      if (!card || !pair || pair.beat || !cardCanBeat(card, pair.card, state.trumpSuit)) return;
      pair.beat = removeCardFromHand(state, actor, card.id);
      addLog(state, `${actor} побил ${cardName(pair.card)} картой ${cardName(pair.beat)}.`);
    } else if (action.type === 'ready') {
      if (!canReady(state, actor)) return;
      state.resumeAttacker = actor;
      state.phase = 'defense';
      state.currentTurn = state.defender;
      addLog(state, `${actor} передаёт ход защите.`);
    } else if (action.type === 'pass') {
      if (!canPassAttack(state, actor)) return;
      state.passed.push(actor);
      state.resumeAttacker = null;
      addLog(state, `${actor} пасует.`);
      const nextAttacker = nextAvailableAttacker(state, actor);
      state.phase = nextAttacker ? 'attack' : 'defense';
      state.currentTurn = nextAttacker || state.defender;
    } else if (action.type === 'take') {
      if (!canDefend(state, actor) || allBeaten(state)) return;
      addLog(state, `${actor} забирает карты.`);
      finishRound(true);
      return;
    } else if (action.type === 'beat') {
      if (!canDeclareBeat(state, actor)) return;
      state.passed.push(actor);
      addLog(state, `${actor} объявляет «Бито».`);
      finishRound(false);
      return;
    } else if (action.type === 'transfer') {
      const card = (state.hands[actor] || []).find((item) => item.id === action.cardId);
      if (!card || !canTransferWith(state, actor, card)) return;
      const newDefender = nextPlayerInList(state.players, actor, state.outPlayers || []);
      state.attacks.push({ card: removeCardFromHand(state, actor, card.id), beat: null });
      state.defender = newDefender;
      state.attackLimit = (state.hands[newDefender] || []).length;
      // The transferring defender becomes the main attacker of the new target.
      state.firstAttacker = actor;
      state.lastAttacker = actor;
      state.passed = [];
      state.resumeAttacker = null;
      state.phase = 'attack';
      state.currentTurn = actor;
      addLog(state, `${actor} переводит на ${newDefender}.`);
    } else {
      return;
    }

    if (settleRound(state)) return;
    selectedCardId = null;
    broadcastState();
  }

  function drawOne(state) {
    if (state.deck.length) return state.deck.shift();
    if (state.trumpAvailable) {
      state.trumpAvailable = false;
      return state.trumpCard;
    }
    return null;
  }

  function cardsRemaining(state) {
    return state.deck.length + (state.trumpAvailable ? 1 : 0);
  }

  function finishRound(taken) {
    const state = sharedState;
    const oldDefender = state.defender;
    const oldFirstAttacker = state.firstAttacker;
    const tableCards = [];
    state.attacks.forEach((pair) => {
      if (pair.card) tableCards.push(pair.card);
      if (pair.beat) tableCards.push(pair.beat);
    });
    if (taken) state.hands[oldDefender].push(...tableCards);

    const drawOrder = [];
    state.players.forEach((name, index) => {
      if (name === oldFirstAttacker || name === oldDefender) return;
      const startIndex = state.players.indexOf(oldFirstAttacker);
      const relative = (index - startIndex + state.players.length) % state.players.length;
      drawOrder.push({ name, relative });
    });
    drawOrder.sort((a, b) => a.relative - b.relative);
    const orderedNames = [oldFirstAttacker, ...drawOrder.map((item) => item.name), oldDefender]
      .filter((name, index, array) => name && array.indexOf(name) === index && !(state.outPlayers || []).includes(name));
    orderedNames.forEach((name) => {
      while ((state.hands[name] || []).length < 6 && cardsRemaining(state) > 0) {
        const card = drawOne(state);
        if (card) state.hands[name].push(card);
      }
    });

    state.attacks = [];
    state.passed = [];
    state.resumeAttacker = null;
    state.round += 1;
    const remainingDeck = cardsRemaining(state);
    if (remainingDeck === 0) {
      state.outPlayers = state.players.filter((name) => (state.hands[name] || []).length === 0);
      const stillPlaying = state.players.filter((name) => !state.outPlayers.includes(name));
      if (stillPlaying.length <= 1) {
        state.status = 'finished';
        state.loser = stillPlaying[0] || null;
        state.winners = state.players.filter((name) => name !== state.loser);
        state.finishReason = state.loser ? 'Последний игрок с картами проиграл.' : 'Все игроки закончили одновременно.';
        state.phase = 'finished';
        state.currentTurn = null;
        addLog(state, state.loser ? `${state.loser} остаётся с картами.` : 'Все игроки вышли одновременно.');
        selectedCardId = null;
        broadcastState();
        return;
      }
    }

    const active = activePlayers(state);
    let nextFirst;
    if (taken) nextFirst = nextPlayerInList(state.players, oldDefender, state.outPlayers || []);
    else nextFirst = (state.outPlayers || []).includes(oldDefender) ? nextPlayerInList(state.players, oldDefender, state.outPlayers || []) : oldDefender;
    if (!active.includes(nextFirst)) nextFirst = active[0];
    let nextDefender = nextPlayerInList(state.players, nextFirst, state.outPlayers || []);
    if (!nextDefender && active.length > 1) nextDefender = active.find((name) => name !== nextFirst);
    state.firstAttacker = nextFirst;
    state.lastAttacker = nextFirst;
    state.defender = nextDefender;
    state.attackLimit = nextDefender ? (state.hands[nextDefender] || []).length : 0;
    state.phase = 'attack';
    state.currentTurn = nextFirst;
    addLog(state, taken ? `Раунд ${state.round}: ${nextFirst} начинает атаку.` : `Раунд ${state.round}: ${nextFirst} начинает атаку после отбоя.`);
    selectedCardId = null;
    broadcastState();
  }

  function startGame() {
    if (!isHost || roomPlayers.length < 2 || roomPlayers.length > 4 || new Set(roomPlayers).size !== roomPlayers.length) return;
    const settings = { rule: ui.rule.value, deckSize: Number(ui.deck.value) };
    sharedState = createGameState([...roomPlayers], settings);
    selectedCardId = null;
    broadcastState();
    toast(`Игра началась. Первый ход: ${sharedState.firstAttacker}.`);
  }

  function sendAction(action) {
    if (!sharedState || sharedState.status !== 'playing') return;
    if (isHost) handleAction(playerName, action);
    else sendToRoom({ type: 'intent', action });
  }

  function cardSuit(card) {
    return SUITS.find((suit) => suit.id === card.suit) || { symbol: '★', color: 'black', name: 'джокер' };
  }

  function suitName(suitId) {
    const suit = SUITS.find((item) => item.id === suitId);
    return suit ? suit.name : 'джокеры';
  }

  function cardName(card) {
    if (!card) return 'карту';
    const suit = cardSuit(card);
    const rank = RANK_NAMES[card.rank] || String(card.rank);
    return `${rank} ${suit.name}`;
  }

  function cardMarkup(card, extraClass = '') {
    if (!card) return '';
    const suit = cardSuit(card);
    const rankLabel = card.label || RANK_LABELS[card.rank] || String(card.rank);
    const isFace = card.rank >= 11;
    let center = '';
    if (card.suit === 'joker') {
      center = `<div class="face-art"><strong>★</strong><small>JOKER</small></div>`;
    } else if (isFace) {
      const face = card.rank === 11 ? 'В' : card.rank === 12 ? 'Д' : card.rank === 13 ? 'К' : 'Т';
      center = `<div class="face-art"><strong>${face}</strong><small>${card.rank === 14 ? 'ACE' : 'WMK'}</small></div>`;
    } else if (card.rank === 14) {
      center = `<span class="big-suit">${suit.symbol}</span>`;
    } else {
      const pipCount = Math.min(10, card.rank);
      center = `<div class="pip-grid count-${pipCount}">${Array.from({ length: pipCount }, () => `<span>${suit.symbol}</span>`).join('')}</div>`;
    }
    return `<div class="playing-card ${suit.color} ${card.suit === 'joker' ? 'joker' : ''} ${extraClass}" data-card-id="${escapeHTML(card.id)}" aria-label="${escapeHTML(cardName(card))}">
      <div class="card-corner top"><span class="card-rank">${escapeHTML(rankLabel)}</span><span class="card-suit-small">${suit.symbol}</span></div>
      <div class="card-center">${center}</div>
      <div class="card-corner bottom"><span class="card-rank">${escapeHTML(rankLabel)}</span><span class="card-suit-small">${suit.symbol}</span></div>
    </div>`;
  }

  function backMarkup(extraClass = '') {
    return `<div class="card-back ${extraClass}" aria-hidden="true"></div>`;
  }

  function localTurn(state) {
    return !!(state && state.status === 'playing' && (state.currentTurn === playerName ||
      (canDefend(state, playerName) && !allBeaten(state))));
  }

  function renderOpponents(state) {
    const opponents = state.players.filter((name) => name !== playerName);
    ui.opponents.innerHTML = opponents.map((name) => {
      const handCount = state.handCounts && Number.isFinite(state.handCounts[name])
        ? state.handCounts[name]
        : (state.hands[name] || []).length;
      const isActive = state.status === 'playing' && (state.currentTurn === name || (canDefend(state, name) && !allBeaten(state)));
      const role = (state.outPlayers || []).includes(name) ? 'ВЫБЫЛ' : state.defender === name ? 'ОТБИВАЕТСЯ' : state.firstAttacker === name ? 'ОСНОВНОЙ' : (state.passed || []).includes(name) ? 'ПАС' : '';
      const backs = Array.from({ length: Math.min(4, handCount) }, () => '<span class="mini-back"></span>').join('');
      return `<div class="opponent ${isActive ? 'is-active' : ''}">
        <span class="opponent-name">${escapeHTML(name)}</span>
        <span class="opponent-role">${role || (isActive ? 'ХОДИТ' : '&nbsp;')}</span>
        <div class="opponent-cards">${backs}</div>
        <span class="opponent-role">${handCount} карт</span>
      </div>`;
    }).join('');
  }

  function renderDeck(state) {
    const remaining = cardsRemaining(state);
    const stackCount = Math.min(3, state.deck.length + (state.trumpAvailable ? 1 : 0));
    const backs = Array.from({ length: stackCount }, () => backMarkup()).join('');
    let trump = '';
    if (state.trumpAvailable) trump = cardMarkup(state.trumpCard, 'trump-card');
    else trump = `<div class="trump-suit-only">${cardSuit(state.trumpCard).symbol}</div>`;
    ui.deckArea.innerHTML = `<div class="deck-stack">${backs}</div><div class="deck-count">${remaining}</div><div class="trump-holder">${trump}</div><div class="deck-caption">КОЛОДА</div>`;
  }

  function renderBattle(state) {
    if (!state.attacks.length) {
      if (!ui.battle.querySelector('.battle-empty')) {
        ui.battle.innerHTML = '<div class="battle-empty"><span class="battle-empty-icon">♠</span><span>Зона боя</span><small>Ожидаем первый ход</small></div>';
      }
      return;
    }
    // Preserve cards already on the table; animate only newly played cards.
    ui.battle.querySelector('.battle-empty')?.remove();
    while (ui.battle.children.length > state.attacks.length) ui.battle.lastElementChild.remove();
    state.attacks.forEach((pair, index) => {
      let element = ui.battle.children[index];
      if (!element || element.querySelector('.attack-card')?.dataset.cardId !== pair.card.id) {
        const fresh = document.createElement('div');
        fresh.className = 'battle-pair';
        fresh.dataset.attackIndex = String(index);
        fresh.innerHTML = cardMarkup(pair.card, 'attack-card');
        if (element) element.replaceWith(fresh);
        else ui.battle.appendChild(fresh);
        element = fresh;
      }
      const defense = element.querySelector('.defense-card');
      if (pair.beat && defense?.dataset.cardId !== pair.beat.id) {
        defense?.remove();
        element.insertAdjacentHTML('beforeend', cardMarkup(pair.beat, 'defense-card'));
      } else if (!pair.beat) {
        defense?.remove();
      }
      element.classList.toggle('is-unbeaten', !pair.beat);
    });
  }

  function canLocalPlayCard(state, card) {
    if (canAttackWith(state, playerName, card)) return { playable: true, transferable: false };
    if (canDefend(state, playerName)) {
      const canBeatAny = state.attacks.some((pair) => !pair.beat && cardCanBeat(card, pair.card, state.trumpSuit));
      return { playable: canBeatAny, transferable: canTransferWith(state, playerName, card) };
    }
    return { playable: false, transferable: false };
  }

  function renderHand(state) {
    const hand = state.hands[playerName] || [];
    const count = state.handCounts?.[playerName] ?? hand.length;
    ui.myName.textContent = playerName;
    ui.myCount.textContent = `${count} карт`;
    ui.myTurn.classList.toggle('is-active', localTurn(state));
    ui.hand.setAttribute('aria-busy', String(count !== hand.length));
    // Six cards per row; larger hands use additional rows rather than shrink cards.
    const rows = [];
    for (let start = 0; start < hand.length; start += 6) {
      const cards = hand.slice(start, start + 6);
      const markup = cards.map((card) => {
        const flags = canLocalPlayCard(state, card);
        const classes = `hand-card ${flags.playable ? 'is-playable' : ''} ${flags.transferable ? 'is-transferable' : ''} ${selectedCardId === card.id ? 'is-selected' : ''}`;
        return `<div class="${classes}" data-card-id="${escapeHTML(card.id)}" role="button" tabindex="0" aria-disabled="${!(flags.playable || flags.transferable)}" aria-label="${escapeHTML(cardName(card))}">${cardMarkup(card)}</div>`;
      }).join('');
      rows.push(`<div class="hand-row" style="--row-count:${cards.length};z-index:${rows.length + 1}">${markup}</div>`);
    }
    ui.hand.innerHTML = rows.join('') || (count ? '<span class="hand-loading">Получаем защищённые карты…</span>' : '');
  }

  function renderGameControls(state) {
    const canPass = canPassAttack(state, playerName);
    const ready = canReady(state, playerName);
    const canTake = canDefend(state, playerName) && !allBeaten(state);
    const canBeat = canDeclareBeat(state, playerName);
    const selectedCard = (state.hands[playerName] || []).find((card) => card.id === selectedCardId);
    const canTransfer = !!(selectedCard && canTransferWith(state, playerName, selectedCard));
    const showTransfer = canDefend(state, playerName) && state.settings.rule === 'perevodnoy' &&
      !state.attacks.some((pair) => pair.beat);
    ui.ready.hidden = ui.ready.disabled = !ready;
    ui.pass.hidden = ui.pass.disabled = !canPass;
    ui.take.hidden = ui.take.disabled = !canTake;
    ui.beat.hidden = ui.beat.disabled = !canBeat;
    ui.transfer.hidden = !showTransfer;
    ui.transfer.disabled = !canTransfer;

    if (state.status === 'finished') ui.hint.textContent = 'Партия завершена.';
    else if (canBeat) ui.hint.textContent = 'Все карты отбиты. Подкиньте ещё или нажмите «Бито».';
    else if (ready) ui.hint.textContent = 'Подкидывайте карты или нажмите «Готово». «Пас» завершает вашу атаку.';
    else if (canPass) ui.hint.textContent = 'Подкидывайте подходящие карты; «Пас / Отбой» передаёт право атаки.';
    else if (state.phase === 'attack' && state.currentTurn === playerName) ui.hint.textContent = 'Ваш первый ход: выберите карту.';
    else if (canTake) ui.hint.textContent = showTransfer ? 'Побейте, переведите или заберите карты.' : 'Побейте или заберите карты.';
    else if (playerName === state.defender) ui.hint.textContent = `Ожидаем атаку: ${state.currentTurn}.`;
    else ui.hint.textContent = `Сейчас ходит ${state.currentTurn}.`;
  }

  function statusText(state) {
    if (state.status === 'finished') return state.loser ? `Партия окончена · Дурак: ${state.loser}` : 'Партия окончена · ничья';
    if (state.phase === 'attack') {
      if (state.currentTurn === playerName) return 'Ваш ход — подкидывайте карты.';
      if (canDefend(state, playerName) && !allBeaten(state)) return `Отбивайтесь · подкидывает ${state.currentTurn}.`;
      return `Подкидывает ${state.currentTurn} · защита: ${state.defender}.`;
    }
    return state.defender === playerName ? 'Ваш ход — отбивайтесь.' : `Отбивается ${state.defender}.`;
  }

  function renderGame() {
    const state = sharedState;
    if (!state || !state.hands) return;
    ui.gameRoomCode.textContent = roomId;
    ui.gameStatus.textContent = statusText(state);
    ui.round.textContent = `РАУНД ${Math.max(1, state.round || 1)} · ${state.settings.rule === 'perevodnoy' ? 'ПЕРЕВОДНОЙ' : 'ПОДКИДНОЙ'}`;
    renderOpponents(state);
    renderDeck(state);
    renderBattle(state);
    renderHand(state);
    renderGameControls(state);
  }

  function renderEndModal() {
    const state = sharedState;
    if (!state || state.status !== 'finished') return;
    ui.modal.hidden = false;
    ui.endTitle.textContent = state.loser ? 'Дурак найден' : 'Ничья';
    ui.endMessage.textContent = state.loser ? `${state.loser} остался с картами и проиграл.` : 'Все игроки закончили партию одновременно.';
    ui.endResults.innerHTML = state.players.map((name) => {
      const loser = name === state.loser;
      const cards = state.handCounts && Number.isFinite(state.handCounts[name])
        ? state.handCounts[name]
        : (state.hands[name] || []).length;
      const label = loser ? 'ДУРАК' : 'ВЫШЕЛ';
      return `<div class="result-row ${loser ? 'is-loser' : ''}"><span>${escapeHTML(name)}</span><strong>${label} · ${cards} карт</strong></div>`;
    }).join('');
    ui.replay.hidden = !isHost;
    ui.replayWaiting.hidden = isHost;
  }

  function onHandCardClick(cardId) {
    if (!sharedState || sharedState.status !== 'playing') return;
    const state = sharedState;
    const card = (state.hands[playerName] || []).find((item) => item.id === cardId);
    if (!card) return;
    if (!localTurn(state)) {
      toast('Сейчас не ваш ход.');
      return;
    }
    if (state.phase === 'attack' && state.currentTurn === playerName && playerName !== state.defender) {
      if (!canAttackWith(state, playerName, card)) {
        const attackLimit = maxAttacks(state);
        toast(state.attacks.length >= attackLimit ? 'Больше карт подкинуть нельзя.' : 'Можно подкидывать только карты уже встречающегося номинала.');
        return;
      }
      sendAction({ type: 'playAttack', cardId });
      return;
    }
    if (canDefend(state, playerName)) {
      if (canTransferWith(state, playerName, card)) {
        selectedCardId = cardId;
        renderGame();
        toast('Карта выбрана. Нажми «Перевести».');
        return;
      }
      const targetIndex = state.attacks.findIndex((pair) => !pair.beat && cardCanBeat(card, pair.card, state.trumpSuit));
      if (targetIndex >= 0) {
        sendAction({ type: 'playDefense', cardId, attackIndex: targetIndex });
        return;
      }
      toast('Этой картой нельзя побить или перевести.');
      return;
    }
    toast('Сейчас нельзя разыграть эту карту.');
  }

  function handleHandActivation(event) {
    const cardElement = event.target.closest('.hand-card');
    if (!cardElement) return;
    onHandCardClick(cardElement.dataset.cardId);
  }

  function handleHandKeydown(event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const cardElement = event.target.closest('.hand-card');
    if (!cardElement) return;
    event.preventDefault();
    onHandCardClick(cardElement.dataset.cardId);
  }

  function updateLobbySettings() {
    if (!isHost || !sharedState || sharedState.status !== 'lobby') return;
    sharedState.settings = { rule: ui.rule.value, deckSize: Number(ui.deck.value) };
    broadcastState();
  }

  function replayGame() {
    if (!isHost || !sharedState || sharedState.status !== 'finished') return;
    const players = [...roomPlayers];
    if (players.length < 2 || players.length > 4) {
      toast('Для новой партии нужно от 2 до 4 игроков.');
      return;
    }
    const settings = { ...sharedState.settings };
    sharedState = createGameState(players, settings);
    ui.modal.hidden = true;
    broadcastState();
    toast(`Новая партия началась. Первый ход: ${sharedState.firstAttacker}.`);
  }

  function init() {
    try {
      const savedName = localStorage.getItem('wmkrix_durak_nickname');
      if (savedName) ui.nickname.value = savedName;
    } catch (_) { /* storage may be unavailable */ }

    const params = new URLSearchParams(window.location.search);
    const inviteRoom = normalizeRoomCode(params.get('room'));
    if (validRoomCode(inviteRoom)) ui.roomInput.value = inviteRoom;

    $('create-room-btn').addEventListener('click', createRoom);
    $('join-room-btn').addEventListener('click', joinRoom);
    ui.roomInput.addEventListener('input', () => { ui.roomInput.value = ui.roomInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4); });
    ui.nickname.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); inviteRoom ? joinRoom() : createRoom(); } });
    ui.roomInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); joinRoom(); } });
    ui.copyInvite.addEventListener('click', copyInvite);
    $('leave-lobby-btn').addEventListener('click', () => leaveRoom());
    $('leave-game-btn').addEventListener('click', () => leaveRoom());
    $('end-leave-btn').addEventListener('click', () => leaveRoom());
    ui.start.addEventListener('click', startGame);
    ui.rule.addEventListener('change', updateLobbySettings);
    ui.deck.addEventListener('change', updateLobbySettings);
    ui.hand.addEventListener('click', handleHandActivation);
    ui.hand.addEventListener('keydown', handleHandKeydown);
    ui.ready.addEventListener('click', () => sendAction({ type: 'ready' }));
    ui.pass.addEventListener('click', () => sendAction({ type: 'pass' }));
    ui.take.addEventListener('click', () => sendAction({ type: 'take' }));
    ui.beat.addEventListener('click', () => sendAction({ type: 'beat' }));
    ui.transfer.addEventListener('click', () => {
      if (!selectedCardId) {
        toast('Сначала выбери карту для перевода.');
        return;
      }
      sendAction({ type: 'transfer', cardId: selectedCardId });
    });
    ui.replay.addEventListener('click', replayGame);

    window.addEventListener('beforeunload', () => {
      if (socket && socket.readyState === WebSocket.OPEN) socket.close(1000, 'page-unload');
    });
  }

  init();
})();
