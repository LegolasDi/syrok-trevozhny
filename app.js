(function() {
  'use strict';

  // --- Telegram WebApp Bridge (dynamic lookup so async SDK always works!) ---
  let tgInitialized = false;
  let fogVisible = false;
  let swipesDisabledByFog = false;

  // Telegram can begin a native sheet gesture before the first pointermove.
  function syncFogSwipes() {
    const tg = getTg();
    if (!tg || !tg.disableVerticalSwipes || !tg.enableVerticalSwipes) return;
    try {
      if (tg.isVersionAtLeast && !tg.isVersionAtLeast('7.7')) return;
      if (fogVisible && !swipesDisabledByFog && tg.isVerticalSwipesEnabled !== false) {
        tg.disableVerticalSwipes();
        swipesDisabledByFog = true;
      } else if (!fogVisible && swipesDisabledByFog) {
        tg.enableVerticalSwipes();
        swipesDisabledByFog = false;
      }
    } catch { /* Older clients still use canvas touch handling. */ }
  }
  function getTg() {
    return (window.Telegram && window.Telegram.WebApp) ? window.Telegram.WebApp : null;
  }
  function initTgIfReady() {
    const t = getTg();
    if (!t || tgInitialized) return;
    tgInitialized = true;
    syncFogSwipes();
    try {
      t.ready();
      t.expand();
      const hs = document.getElementById('hapticStatus');
      if (hs && t.HapticFeedback) {
        hs.textContent = 'Telegram Haptic активен';
      }
    } catch (e) {}
  }


  // Local journal with explicit import of legacy Telegram backups.
  const STORAGE_KEY = 'syrok_trevozhnyj_v1';
  const DEFAULT_ANCHORS = [
    'Это волна адреналина. Она пройдёт, как проходила раньше.',
    'Мои стопы стоят на полу. Прямо сейчас я в безопасности.',
    'Сырок немного помялся, но глазурь держится — сделаем один медленный выдох.'
  ];

  const byId = id => document.getElementById(id);
  const freshState = () => ({ anchors: [...DEFAULT_ANCHORS], history: [],
    dark: document.documentElement.classList.contains('dark') });
  const isScore = x => Number.isInteger(x) && x >= 0 && x <= 10;
  function decodeState(raw) {
    const data = JSON.parse(raw);
    if (!Array.isArray(data.anchors) || !data.anchors.every(v => typeof v === 'string') ||
        !Array.isArray(data.history) || !data.history.every(row => row &&
          typeof row.practice === 'string' && typeof row.date === 'string' &&
          (row.before === null || isScore(row.before)) && isScore(row.after))) {
      throw new Error('Invalid journal');
    }
    return { anchors: data.anchors, history: data.history, dark: Boolean(data.dark) };
  }

  let storedRaw;
  let appState = freshState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw !== null) appState = decodeState(raw);
    storedRaw = raw;
  } catch {
    byId('storageStatus').textContent = 'Не удалось прочитать дневник. Перезапусти приложение. Перезапись отключена.';
  }

  let soundEnabled = false;
  let soundMode = 'off'; // 'off' | 'melody' | 'brown'
  let audioCtx = null;
  let homeAnchorIdx = 0;

  function persistState(next) {
    try {
      if (storedRaw === undefined || localStorage.getItem(STORAGE_KEY) !== storedRaw) {
        showToast('Дневник недоступен или изменился. Открой приложение заново.');
        return false;
      }
      const raw = JSON.stringify(next);
      localStorage.setItem(STORAGE_KEY, raw);
      if (localStorage.getItem(STORAGE_KEY) !== raw) throw new Error('Write failed');
      storedRaw = raw;
      appState = next;
      return true;
    } catch {
      showToast('Запись не сохранена. Проверь доступ к памяти устройства.');
      return false;
    }
  }

  function legacyCloud(method) {
    return new Promise((resolve, reject) => {
      const cloud = getTg()?.CloudStorage;
      if (!cloud) return reject(new Error('Offline'));
      const timer = setTimeout(() => reject(new Error('Timeout')), 6000);
      cloud[method](STORAGE_KEY, (error, value) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(value);
      });
    });
  }

  // --- Toast ---
  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // --- Haptics & Soft Web Audio ---
  function triggerHaptic(type) {
    initTgIfReady();
    const t = getTg();
    if (t && t.HapticFeedback) {
      try {
        if (type === 'success') t.HapticFeedback.notificationOccurred('success');
        else if (type === 'heavy') t.HapticFeedback.impactOccurred('heavy');
        else if (type === 'medium') t.HapticFeedback.impactOccurred('medium');
        else if (type === 'soft') t.HapticFeedback.impactOccurred('soft');
        else t.HapticFeedback.impactOccurred('light');
      } catch (e) {}
    }
    if (navigator.vibrate) {
      try {
        const ms = type === 'heavy' ? 50 : (type === 'medium' ? 32 : 16);
        navigator.vibrate(ms);
      } catch (e) {}
    }
  }

  function ensureAudioCtx() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    if (!audioCtx) audioCtx = new AudioContextClass();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  }

  function playSoftTone(freq, dur) {
    if (!soundEnabled) return;
    try {
      const ctx = ensureAudioCtx();
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      gain.gain.setValueAtTime(0.0008, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.045, ctx.currentTime + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0008, ctx.currentTime + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + dur + 0.03);
    } catch (e) {}
  }

  // --- iOS-Proof Native <audio> WAV Generator (works even with iPhone Silent Switch ON!) ---
  const bgAudio = document.getElementById('bgAudio');
  let melodyBlobUrl = null;
  let brownBlobUrl = null;

  function encodeWavUrl(samples, sampleRate) {
    const numSamples = samples.length;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    function writeStr(off, str) {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    }
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);
    let offset = 44;
    for (let i = 0; i < numSamples; i++) {
      const clamped = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7FFF, true);
      offset += 2;
    }
    const blob = new Blob([view], { type: 'audio/wav' });
    return URL.createObjectURL(blob);
  }

  function buildMelodyUrl() {
    if (melodyBlobUrl) return melodyBlobUrl;
    const sr = 22050;
    const dur = 16; // 16-second seamless calm loop
    const n = sr * dur;
    const samples = new Float32Array(n);
    const twoPi = Math.PI * 2;

    // Gentle warm pad chord progression (Cmaj9 -> Fmaj7 -> Am9 -> G6, 4s each)
    const chords = [
      [130.81, 196.00, 246.94, 293.66],
      [174.61, 220.00, 261.63, 329.63],
      [110.00, 164.81, 246.94, 261.63],
      [196.00, 246.94, 293.66, 329.63]
    ];

    // Delicate kalimba/bell melody notes: [startSec, freq]
    const bells = [
      [0.4, 392.00], [2.4, 329.63], [4.4, 440.00], [6.4, 392.00],
      [8.4, 329.63], [10.4, 293.66], [12.4, 392.00], [14.2, 329.63]
    ];

    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const chordIdx = Math.min(3, Math.floor(t / 4));
      const localT = t - chordIdx * 4;
      // Smooth envelope per 4-second chord for zero clicks
      const chordEnv = Math.sin(Math.PI * (localT / 4));
      const breathLfo = 0.78 + 0.22 * Math.sin(twoPi * t / 8);

      let pad = 0;
      const c = chords[chordIdx];
      for (let k = 0; k < c.length; k++) {
        pad += Math.sin(twoPi * c[k] * t);
      }
      let val = (pad / 4) * 0.24 * (0.35 + 0.65 * chordEnv) * breathLfo;

      // Add soft bell chimes
      for (let b = 0; b < bells.length; b++) {
        const dt = t - bells[b][0];
        if (dt >= 0 && dt < 2.6) {
          const attack = Math.min(1, dt / 0.06);
          const decay = Math.exp(-dt * 1.65);
          const f = bells[b][1];
          val += (Math.sin(twoPi * f * dt) + 0.18 * Math.sin(twoPi * f * 2 * dt)) * 0.22 * attack * decay;
        }
      }
      samples[i] = val;
    }

    // 0.25s edge crossfade for completely seamless looping
    const fade = Math.floor(sr * 0.25);
    for (let i = 0; i < fade; i++) {
      const ratio = i / fade;
      samples[i] = samples[i] * ratio + samples[n - fade + i] * (1 - ratio);
    }

    melodyBlobUrl = encodeWavUrl(samples, sr);
    return melodyBlobUrl;
  }

  function buildBrownUrl() {
    if (brownBlobUrl) return brownBlobUrl;
    const sr = 22050;
    const dur = 8; // 8-second seamless warm brown noise loop
    const n = sr * dur;
    const raw = new Float32Array(n);
    let last = 0;
    for (let i = 0; i < n; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.028 * white) / 1.028;
      raw[i] = last * 3.8;
    }
    // Gentle single-pole lowpass (~340 Hz) for cozy ocean/rain warmth
    const samples = new Float32Array(n);
    const alpha = 0.09;
    let lp = 0;
    for (let i = 0; i < n; i++) {
      lp = lp + alpha * (raw[i] - lp);
      samples[i] = lp * 1.15;
    }
    // Seamless 0.3s crossfade at loop boundary
    const fade = Math.floor(sr * 0.3);
    for (let i = 0; i < fade; i++) {
      const ratio = i / fade;
      samples[i] = samples[i] * ratio + samples[n - fade + i] * (1 - ratio);
    }
    brownBlobUrl = encodeWavUrl(samples, sr);
    return brownBlobUrl;
  }

  function startAmbientMusic() {
    try {
      const url = buildMelodyUrl();
      bgAudio.pause();
      bgAudio.src = url;
      bgAudio.volume = 0.72;
      const p = bgAudio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => showToast('Нажми на кнопку звука ещё раз'));
      }
    } catch (e) {}
  }

  function startBrownNoise() {
    try {
      const url = buildBrownUrl();
      bgAudio.pause();
      bgAudio.src = url;
      bgAudio.volume = 0.75;
      const p = bgAudio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => showToast('Нажми на кнопку звука ещё раз'));
      }
    } catch (e) {}
  }

  function stopAmbientMusic() {
    try { bgAudio.pause(); } catch (e) {}
  }

  function stopBrownNoise() {
    try { bgAudio.pause(); } catch (e) {}
  }

  // --- Theme & Sound Toggles ---
  const btnTheme = document.getElementById('btnTheme');
  const btnSound = document.getElementById('btnSound');

  function applyTheme() {
    document.documentElement.classList.toggle('dark', appState.dark);
    btnTheme.textContent = appState.dark ? 'Светлая' : 'Тёмная';
  }
  applyTheme();

  btnTheme.addEventListener('click', () => {
    if (!persistState({ ...appState, dark: !appState.dark })) {
      appState.dark = !appState.dark; // session-only theme
    }
    applyTheme();

    triggerHaptic('light');
  });

  btnSound.addEventListener('click', () => {
    if (soundMode === 'off') {
      soundMode = 'melody';
      soundEnabled = true;
      btnSound.textContent = 'Мелодия';
      stopBrownNoise(true);
      startAmbientMusic();
      showToast('Включена спокойная мелодия');
    } else if (soundMode === 'melody') {
      soundMode = 'brown';
      soundEnabled = true;
      btnSound.textContent = 'Шум';
      stopAmbientMusic(true);
      startBrownNoise();
      showToast('Включён мягкий коричневый шум');
    } else {
      soundMode = 'off';
      soundEnabled = false;
      btnSound.textContent = 'Звук: выкл';
      stopAmbientMusic(false);
      stopBrownNoise(false);
      showToast('Звук выключен');
    }
    triggerHaptic('light');
  });

  // --- Navigation ---
  const views = ['sos', 'breathing', 'grounding', 'games', 'kit'];
  let activeView = 'sos';

  const prepared = new Set();
  function preparePanel(name) {
    if (prepared.has(name)) return;
    switch (name) {
      case '54321': render54321(); break;
      case 'tipp': renderTipp(); break;
      case 'cbt': renderCbtCard(); break;
      case 'color': renderColorAnchor(); break;
      case 'shade': renderShadeGame(); break;
      case 'bubble': renderBubbleGrid(); break;
      case 'builder': renderBuilderOpts(); applySyrokSvg(); break;
      case 'kit': renderKit(); break;
      default: return;
    }
    prepared.add(name);
  }

  let activeGroundTab = '54321';
  function switchView(target) {
    if (!views.includes(target)) return;
    if (activeView === 'breathing' && target !== 'breathing') stopBreathing(true);
    activeView = target;
    syncScene();
    views.forEach(v => {
      document.getElementById('view-' + v).classList.toggle('hidden', v !== target);
    });
    document.querySelectorAll('[data-nav]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.nav === target);
    });
    if (target !== 'grounding' && bfRunning) {
      stopButterfly(false);
    }
    if (target !== 'grounding') pauseGroundTimers();
    if (target === 'grounding') preparePanel(activeGroundTab);
    if (target === 'kit') preparePanel('kit');
    syncGames(false, true);

    if (target === 'games' && activeGameTab === 'fog') {
      initFogCanvas(false);
    }
    window.scrollTo({ top: 0, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    triggerHaptic('light');
  }

  document.querySelectorAll('[data-nav]').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.nav));
  });
  document.querySelectorAll('[data-go]').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.go));
  });

  // --- SOS Anxiety Slider ---
  const anxietySlider = document.getElementById('anxietySlider');

  const anxietyAdvice = document.getElementById('anxietyAdvice');

  function updateAnxietyUI(val) {
    byId('anxietyBadge').textContent = (val === null ? '?' : val) + ' / 10';
    anxietySlider.setAttribute('aria-valuetext', val === null ? 'Оценка не выбрана' : val + ' из 10');
    if (val === 0) {
      anxietyAdvice.textContent = 'Сейчас спокойно. Можно просто побыть здесь или выбрать практику.';
      return;
    }
    if (val === null) {
      anxietyAdvice.textContent = 'Можно выбрать оценку или сразу перейти к практике.';
      return;
    }

    if (val >= 8) {
      anxietyAdvice.textContent = 'Сейчас пик напряжения. Не заставляй себя думать: нажми «Подышать» (физиологический вздох) или «Холод и вес», чтобы помочь телу.';
    } else if (val >= 5) {
      anxietyAdvice.textContent = 'Уровень средний: хорошо сработает заземление «5–4–3–2–1» или 2–3 минуты удлинённого выдоха 4–6.';
    } else {
      anxietyAdvice.textContent = 'Тревога фоновая: можно мягко переключить внимание в спокойных играх или записать пару фраз в «Чемоданчик».';
    }
  }
  const scoreOf = el => el.value === '' ? null : Number(el.value);
  // The home slider only guides navigation. A tap on the initial stop selects zero.
  const showHomeScore = () => updateAnxietyUI(Number(anxietySlider.value));
  anxietySlider.addEventListener('input', showHomeScore);
  anxietySlider.addEventListener('click', showHomeScore);
  anxietySlider.addEventListener('keydown', e => {
    if (e.key === 'Home' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (e.key === 'Home') anxietySlider.value = '0';
      showHomeScore();
    }
  });
  const sessions = new Map();
  function beginPractice(key, practice) {
    if (sessions.has(key)) return;
    const field = byId(key + 'Before');
    sessions.set(key, { practice, before: scoreOf(field), startedAt: Date.now() });
    field.disabled = true;
  }
  function endPractice(key) {
    sessions.delete(key);
    const field = byId(key + 'Before');
    field.value = '';
    field.disabled = false;
  }
  function resetScores() {
    ['ground', 'breath', 'tipp'].forEach(endPractice);
    anxietySlider.value = '0';
    updateAnxietyUI(null);
    byId('checkinAfterSlider').value = '';
    byId('checkinBeforeVal').textContent = '';
    pending = null;
  }

  // Home Anchor Rotate
  const homeAnchorText = document.getElementById('homeAnchorText');
  function renderHomeAnchor() {
    const list = appState.anchors.length ? appState.anchors : DEFAULT_ANCHORS;
    homeAnchorIdx = homeAnchorIdx % list.length;
    homeAnchorText.textContent = list[homeAnchorIdx];
  }
  document.getElementById('btnNextAnchor').addEventListener('click', () => {
    homeAnchorIdx += 1;
    renderHomeAnchor();
    triggerHaptic('light');
  });
  renderHomeAnchor();

  // ==================== BREATHING ENGINE ====================
  const BREATH_PATTERNS = {
    sigh: {
      name: 'Физиологический вздох',
      hint: 'Двойной короткий вдох через нос и длинный мягкий выдох через рот — быстрее всего снижает пульс при панике.',
      phases: [
        { label: 'Вдох носом', sec: 2, scaleFrom: 0.78, scaleTo: 1.30, freq: 330 },
        { label: 'Короткий довдох', sec: 1, scaleFrom: 1.30, scaleTo: 1.55, freq: 392 },
        { label: 'Длинный выдох', sec: 6, scaleFrom: 1.55, scaleTo: 0.78, freq: 262 }
      ]
    },
    ext46: {
      name: 'Удлинённый выдох 4–6',
      hint: 'Без задержек дыхания — безопасно, если при панике ощущается нехватка воздуха.',
      phases: [
        { label: 'Спокойный вдох', sec: 4, scaleFrom: 0.78, scaleTo: 1.50, freq: 330 },
        { label: 'Плавный выдох', sec: 6, scaleFrom: 1.50, scaleTo: 0.78, freq: 262 }
      ]
    },
    box: {
      name: 'Квадратное дыхание',
      hint: 'Ровный ритм 4–4–4–4 помогает вернуть ощущение контроля и собранности.',
      phases: [
        { label: 'Вдох', sec: 4, scaleFrom: 0.78, scaleTo: 1.50, freq: 330 },
        { label: 'Пауза', sec: 4, scaleFrom: 1.50, scaleTo: 1.50, freq: 349 },
        { label: 'Выдох', sec: 4, scaleFrom: 1.50, scaleTo: 0.78, freq: 262 },
        { label: 'Пауза', sec: 4, scaleFrom: 0.78, scaleTo: 0.78, freq: 294 }
      ]
    },
    p478: {
      name: 'Дыхание 4–7–8',
      hint: 'Глубокое замедление для вечерней тревоги и подготовки ко сну.',
      phases: [
        { label: 'Вдох носом', sec: 4, scaleFrom: 0.78, scaleTo: 1.52, freq: 330 },
        { label: 'Мягкая пауза', sec: 7, scaleFrom: 1.52, scaleTo: 1.52, freq: 349 },
        { label: 'Долгий выдох', sec: 8, scaleFrom: 1.52, scaleTo: 0.78, freq: 247 }
      ]
    }
  };

  let currentPatternKey = 'sigh';
  let breathRunning = false;
  let breathRaf = null;
  let breathPhaseIdx = 0;
  let breathPhaseStart = 0;
  let breathCycles = 0;
  let lastBreathPulseSec = -1;

  const breathOrb = document.getElementById('breathOrb');
  const breathPhaseLabel = document.getElementById('breathPhaseLabel');
  const breathSecLabel = document.getElementById('breathSecLabel');
  const breathHint = document.getElementById('breathHint');
  const breathCyclesEl = document.getElementById('breathCycles');
  const btnBreathToggle = document.getElementById('btnBreathToggle');

  function selectBreathPattern(key) {
    currentPatternKey = key;
    document.querySelectorAll('#breathPatterns [data-pattern]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.pattern === key);
    });
    breathHint.textContent = BREATH_PATTERNS[key].hint;
    stopBreathing(true);
    triggerHaptic('light');
  }

  document.querySelectorAll('#breathPatterns [data-pattern]').forEach(btn => {
    btn.addEventListener('click', () => selectBreathPattern(btn.dataset.pattern));
  });

  function stopBreathing(resetCycles) {
    breathRunning = false;
    if (breathRaf) cancelAnimationFrame(breathRaf);
    breathRaf = null;
    btnBreathToggle.textContent = 'Начать дыхание';
    breathOrb.style.transform = 'scale(1)';
    breathPhaseLabel.textContent = 'Готов(а)?';
    breathSecLabel.textContent = '—';
    if (resetCycles) {
      endPractice('breath');
      breathCycles = 0;
      breathCyclesEl.textContent = '0';
    }
  }

  function breathStep(ts) {
    if (!breathRunning) return;
    const pat = BREATH_PATTERNS[currentPatternKey];
    const phase = pat.phases[breathPhaseIdx];
    const elapsed = (ts - breathPhaseStart) / 1000;
    const progress = Math.min(elapsed / phase.sec, 1);

    // Smooth ease in-out
    const eased = progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;
    const scale = phase.scaleFrom + (phase.scaleTo - phase.scaleFrom) * eased;
    breathOrb.style.transform = 'scale(' + scale.toFixed(3) + ')';
    breathPhaseLabel.textContent = phase.label;
    const secTick = Math.floor(elapsed);
    breathSecLabel.textContent = Math.max(1, Math.ceil(phase.sec - elapsed));

    // Gentle rhythmic pulse every second during inhale/exhale so user feels rhythm with eyes closed
    if (secTick !== lastBreathPulseSec && secTick > 0 && secTick < phase.sec) {
      lastBreathPulseSec = secTick;
      if (phase.scaleTo > phase.scaleFrom) triggerHaptic('light');
      else if (phase.scaleTo < phase.scaleFrom) triggerHaptic('soft');
    }

    if (elapsed >= phase.sec) {
      breathPhaseIdx += 1;
      if (breathPhaseIdx >= pat.phases.length) {
        breathPhaseIdx = 0;
        breathCycles += 1;
        breathCyclesEl.textContent = String(breathCycles);
      }
      breathPhaseStart = ts;
      lastBreathPulseSec = 0;
      const nextPhase = pat.phases[breathPhaseIdx];
      triggerHaptic(breathPhaseIdx === 0 ? 'heavy' : 'medium');
      playSoftTone(nextPhase.freq, 0.35);
    }
    breathRaf = requestAnimationFrame(breathStep);
  }

  btnBreathToggle.addEventListener('click', () => {
    if (breathRunning) {
      stopBreathing(false);
    } else {
      beginPractice('breath', BREATH_PATTERNS[currentPatternKey].name);
      breathRunning = true;
      breathPhaseIdx = 0;
      breathPhaseStart = performance.now();
      btnBreathToggle.textContent = 'Пауза';
      const firstPhase = BREATH_PATTERNS[currentPatternKey].phases[0];
      triggerHaptic('medium');
      playSoftTone(firstPhase.freq, 0.35);
      breathRaf = requestAnimationFrame(breathStep);
    }
  });

  document.getElementById('btnBreathReset').addEventListener('click', () => {
    stopBreathing(true);
    triggerHaptic('light');
  });

  document.getElementById('btnTestHaptic').addEventListener('click', () => {
    triggerHaptic('heavy');
    setTimeout(() => triggerHaptic('medium'), 180);
    showToast('Тестовый импульс вибрации отправлен');
  });

  // ==================== GROUNDING ====================
  const groundTabs = ['54321', 'wave', 'cbt', 'tipp', 'butterfly', 'color'];
  function switchGroundTab(t) {
    if (!groundTabs.includes(t)) return;
    if (t !== 'butterfly' && bfRunning) stopButterfly(false);
    pauseGroundTimers(t);
    activeGroundTab = t;
    preparePanel(t);
    groundTabs.forEach(k => document.getElementById('ground-' + k).classList.toggle('hidden', k !== t));
    document.querySelectorAll('[data-ground-tab]').forEach(b => b.classList.toggle('active', b.dataset.groundTab === t));
  }
  document.querySelectorAll('[data-ground-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      switchGroundTab(btn.dataset.groundTab);
      triggerHaptic('light');
    });
  });
  document.querySelectorAll('[data-go-ground]').forEach(btn => {
    btn.addEventListener('click', () => {
      switchGroundTab(btn.dataset.goGround);
      switchView('grounding');
    });
  });

  // 4. Panic Wave Timer (180 seconds)
  const WAVE_TOTAL = 180;
  let waveElapsed = 0;
  let waveTimerId = null;
  let waveRunning = false;

  const WAVE_PROMPTS = [
    { at: 0, stage: 'Подъём волны (0:00–0:45)', text: 'Сейчас адреналин на взлёте. Не борись с ощущениями — просто разреши волне быть, ты в безопасности.' },
    { at: 45, stage: 'Пик волны (0:45–1:15)', text: 'Это самая высокая точка. Сердце может биться быстро — оно сильное и спокойно справляется. Расслабь челюсть и плечи.' },
    { at: 75, stage: 'Переломный момент (1:15–1:45)', text: 'Организм уже начал расщеплять лишний адреналин. Сделай один мягкий выдох чуть длиннее вдоха.' },
    { at: 105, stage: 'Спад волны (1:45–2:30)', text: 'Волна идёт вниз. Почувствуй вес тела на стуле или стопы на полу — ты остаёшься здесь.' },
    { at: 150, stage: 'Затухание (2:30–3:00)', text: 'Почти всё. Остаточная дрожь или усталость после паники — это нормальный выход напряжения.' }
  ];

  function updateWaveVisual() {
    const rem = Math.max(0, WAVE_TOTAL - waveElapsed);
    const mm = String(Math.floor(rem / 60)).padStart(2, '0');
    const ss = String(rem % 60).padStart(2, '0');
    document.getElementById('waveTimeBadge').textContent = mm + ':' + ss;

    const path = document.getElementById('wavePath');
    if (path && typeof path.getTotalLength === 'function') {
      const len = path.getTotalLength();
      const pt = path.getPointAtLength((waveElapsed / WAVE_TOTAL) * len);
      document.getElementById('waveDot').setAttribute('cx', pt.x.toFixed(1));
      document.getElementById('waveDot').setAttribute('cy', pt.y.toFixed(1));
      document.getElementById('waveHalo').setAttribute('cx', pt.x.toFixed(1));
      document.getElementById('waveHalo').setAttribute('cy', pt.y.toFixed(1));
    }

    if (waveElapsed >= WAVE_TOTAL) {
      document.getElementById('waveStage').textContent = 'Волна прошла';
      document.getElementById('wavePrompt').textContent = 'Ты переждал(а) все 3 минуты. Выпей глоток воды и отметь, как ощущается тревога сейчас.';
    } else if (waveRunning || waveElapsed > 0) {
      let cur = WAVE_PROMPTS[0];
      for (let i = 0; i < WAVE_PROMPTS.length; i++) {
        if (waveElapsed >= WAVE_PROMPTS[i].at) cur = WAVE_PROMPTS[i];
      }
      document.getElementById('waveStage').textContent = cur.stage;
      document.getElementById('wavePrompt').textContent = cur.text;
    }
  }

  document.getElementById('btnWaveToggle').addEventListener('click', () => {
    if (waveRunning) {
      clearInterval(waveTimerId);
      waveRunning = false;
      document.getElementById('btnWaveToggle').textContent = 'Продолжить';
    } else {
      if (waveElapsed >= WAVE_TOTAL) waveElapsed = 0;
      waveRunning = true;
      document.getElementById('btnWaveToggle').textContent = 'Пауза';
      updateWaveVisual();
      triggerHaptic('medium');
      clearInterval(waveTimerId);
      waveTimerId = setInterval(() => {
        waveElapsed += 1;
        updateWaveVisual();
        if (waveElapsed % 30 === 0 && waveElapsed < WAVE_TOTAL) {
          triggerHaptic('light');
          playSoftTone(330, 0.25);
        }
        if (waveElapsed >= WAVE_TOTAL) {
          clearInterval(waveTimerId);
          waveRunning = false;
          document.getElementById('btnWaveToggle').textContent = 'Запустить снова';
          triggerHaptic('success');
          playSoftTone(440, 0.4);
        }
      }, 1000);
    }
  });

  document.getElementById('btnWaveReset').addEventListener('click', () => {
    clearInterval(waveTimerId);
    waveRunning = false;
    waveElapsed = 0;
    document.getElementById('btnWaveToggle').textContent = 'Запустить 3 минуты';
    document.getElementById('waveStage').textContent = 'Готов(а) переждать волну?';
    document.getElementById('wavePrompt').textContent = 'Нажми «Запустить» — просто наблюдай за точкой, пока адреналин проходит свой цикл.';
    updateWaveVisual();
    triggerHaptic('light');
  });

  // 5. CBT Thought Flip Cards
  const CBT_CARDS = [
    {
      fear: '«Сердце бьётся так быстро, что сейчас не выдержит»',
      fearSub: 'Ощущение сильного стука в груди пугает сильнее всего.',
      fact: 'Учащённый пульс при панике — это работа здоровой системы защиты.',
      factSub: 'Адреналин временно ускоряет сердце, как при быстрой пробежке по лестнице. Сердце рассчитано на такую нагрузку и само замедлится, когда сигнал тревоги утихнет.',
      tip: 'Опора: положи ладонь на грудь и сделай один длинный выдох.'
    },
    {
      fear: '«Мне не хватает воздуха, я сейчас задохнусь»',
      fearSub: 'Кажется, что грудь сжата и вдох не проходит до конца.',
      fact: 'При панике в крови обычно избыток кислорода, а не его нехватка.',
      factSub: 'Из-за частого поверхностного дыхания вымывается углекислый газ, и мозг создаёт ложное чувство удушья. Дышать ты не перестанешь — дыхание автономно.',
      tip: 'Опора: не тяни глубокий вдох силой — сначала просто медленно выдохни.'
    },
    {
      fear: '«Кружится голова — я сейчас упаду в обморок»',
      fearSub: 'Ноги становятся ватными, перед глазами слегка плывёт.',
      fact: 'Во время паники давление обычно чуть повышается, а в обморок падают от его резкого падения.',
      factSub: 'Головокружение возникает от гипервентиляции и напряжения мышц шеи — оно неприятно, но почти никогда не приводит к потере сознания.',
      tip: 'Опора: упрись пятками в пол и заметь твёрдую опору под ногами.'
    },
    {
      fear: '«Я теряю контроль или схожу с ума»',
      fearSub: 'Мысли несутся слишком быстро, трудно собрать их в кучу.',
      fact: 'Паническая атака не вызывает безумия и не «ломает» психику.',
      factSub: 'Это временный режим тревоги, при котором эмоциональный центр мозга перекрикивает логический. Тот факт, что ты читаешь эти строки, уже доказывает: контроль на месте.',
      tip: 'Опора: назови про себя 3 обычных предмета в комнате.'
    },
    {
      fear: '«Всё вокруг кажется нереальным, как в тумане или во сне»',
      fearSub: 'Пугающее чувство отстранённости от себя или комнаты.',
      fact: 'Дереализация — это встроенный «предохранитель» мозга от перегрузки.',
      factSub: 'Когда стресс слишком сильный, нервная система слегка приглушает яркость восприятия, чтобы защитить тебя. Как только тревога спадёт, чёткость вернётся сама.',
      tip: 'Опора: потрогай прохладную или шершавую поверхность рядом.'
    },
    {
      fear: '«Это состояние никогда не закончится»',
      fearSub: 'Внутри паники каждая минута тянется бесконечно долго.',
      fact: 'Любая паническая атака имеет физиологический потолок и всегда заканчивается.',
      factSub: 'Запасы адреналина в крови ограничены — тело физически не способно удерживать пик паники бесконечно. Каждая минута приближает тебя к спаду.',
      tip: 'Опора: включи «Волну паники» рядом и просто пережди 3 минуты.'
    },
    {
      fear: '«Все вокруг видят, что со мной что-то не так»',
      fearSub: 'Стыдно и страшно, что окружающие заметят панику.',
      fact: 'Внутренняя буря почти незаметна со стороны.',
      factSub: 'Люди в основном заняты своими делами и телефонами. То, что внутри ощущается на 9 из 10, снаружи чаще всего выглядит просто как усталость или задумчивость.',
      tip: 'Опора: тебе не нужно никому ничего объяснять прямо сейчас.'
    },
    {
      fear: '«Трясутся руки и бросает в жар или холод»',
      fearSub: 'Тело кажется чужим и неуправляемым.',
      fact: 'Дрожь и потливость — это способ тела сбросить лишнюю энергию.',
      factSub: 'Кровь перераспределилась к крупным мышцам, а теперь тело сбрасывает напряжение и охлаждается. Это признак того, что организм уже выходит из стресса.',
      tip: 'Опора: сожми кулаки на 5 секунд и мягко сбрось напряжение.'
    }
  ];

  let cbtIdx = 0;
  let cbtFlipped = false;

  function renderCbtCard() {
    const c = CBT_CARDS[cbtIdx];
    const cardEl = document.getElementById('cbtCard');
    cardEl.classList.toggle('flipped', cbtFlipped);
    document.getElementById('cbtCounter').textContent = (cbtIdx + 1) + ' / ' + CBT_CARDS.length;
    document.getElementById('cbtSideLabel').textContent = cbtFlipped ? 'Что происходит на самом деле' : 'Что шепчет паника';
    document.getElementById('cbtSideLabel').style.color = cbtFlipped ? 'var(--accent-dark)' : 'var(--terra)';
    document.getElementById('cbtMainText').textContent = cbtFlipped ? c.fact : c.fear;
    document.getElementById('cbtSubText').textContent = cbtFlipped ? c.factSub : c.fearSub;
    document.getElementById('cbtActionTip').textContent = cbtFlipped ? c.tip : '';
    document.getElementById('btnCbtFlip').textContent = cbtFlipped ? 'Показать страх' : 'Перевернуть';
  }

  function flipCbt() {
    cbtFlipped = !cbtFlipped;
    renderCbtCard();
    triggerHaptic('light');
    playSoftTone(cbtFlipped ? 440 : 330, 0.14);
  }

  document.getElementById('cbtCard').addEventListener('click', flipCbt);
  document.getElementById('btnCbtFlip').addEventListener('click', flipCbt);
  document.getElementById('btnCbtPrev').addEventListener('click', () => {
    cbtIdx = (cbtIdx - 1 + CBT_CARDS.length) % CBT_CARDS.length;
    cbtFlipped = false;
    renderCbtCard();
    triggerHaptic('light');
  });
  document.getElementById('btnCbtNext').addEventListener('click', () => {
    cbtIdx = (cbtIdx + 1) % CBT_CARDS.length;
    cbtFlipped = false;
    renderCbtCard();
    triggerHaptic('light');
  });

  // 6. Butterfly Hug (Bilateral Stimulation)
  let bfRunning = false;
  let bfTimer = null;
  let bfSide = 0; // 0 = left, 1 = right
  let bfTaps = 0;
  let bfIntervalMs = 1100;

  const bfWingLeft = document.getElementById('bfWingLeft');
  const bfWingRight = document.getElementById('bfWingRight');
  const bfCountBadge = document.getElementById('bfCountBadge');
  const btnBfToggle = document.getElementById('btnBfToggle');
  const bfTempoSlider = document.getElementById('bfTempoSlider');
  const bfTempoLabel = document.getElementById('bfTempoLabel');

  function updateBfTempoLabel(valTenths) {
    bfIntervalMs = valTenths * 100;
    const sec = (bfIntervalMs / 1000).toFixed(1);
    let desc = 'спокойный';
    if (valTenths <= 8) desc = 'побыстрее';
    else if (valTenths >= 14) desc = 'глубокий';
    bfTempoLabel.textContent = sec + ' с · ' + desc;
  }

  function pulseButterflyWing() {
    bfWingLeft.classList.toggle('active-wing', bfSide === 0);
    bfWingRight.classList.toggle('active-wing', bfSide === 1);
    bfTaps += 1;
    bfCountBadge.textContent = String(bfTaps);
    triggerHaptic('light');
    playSoftTone(bfSide === 0 ? 293.66 : 329.63, 0.14);
    bfSide = bfSide === 0 ? 1 : 0;
  }

  function stopButterfly(resetCount) {
    bfRunning = false;
    clearInterval(bfTimer);
    bfTimer = null;
    bfWingLeft.classList.remove('active-wing');
    bfWingRight.classList.remove('active-wing');
    btnBfToggle.textContent = 'Начать ритм';
    if (resetCount) {
      bfTaps = 0;
      bfSide = 0;
      bfCountBadge.textContent = '0';
    }
  }

  function startButterfly() {
    clearInterval(bfTimer);
    bfRunning = true;
    btnBfToggle.textContent = 'Пауза';
    pulseButterflyWing();
    bfTimer = setInterval(pulseButterflyWing, bfIntervalMs);
  }

  btnBfToggle.addEventListener('click', () => {
    if (bfRunning) stopButterfly(false);
    else startButterfly();
  });

  document.getElementById('btnBfReset').addEventListener('click', () => {
    stopButterfly(true);
    triggerHaptic('light');
  });

  bfTempoSlider.addEventListener('input', (e) => {
    updateBfTempoLabel(Number(e.target.value));
    if (bfRunning) {
      clearInterval(bfTimer);
      bfTimer = setInterval(pulseButterflyWing, bfIntervalMs);
    }
  });
  updateBfTempoLabel(11);

  // 1. 5-4-3-2-1 Checklist
  const G54321_DATA = [
    { count: 5, title: '5 вещей, которые ты видишь', sub: 'Оглянись и отметь 5 любых предметов вокруг' },
    { count: 4, title: '4 ощущения прикосновения', sub: 'Одежда на плечах, пол под ногами, телефон в руке' },
    { count: 3, title: '3 звука вокруг тебя', sub: 'Даже самых тихих: шум улицы, холодильник, своё дыхание' },
    { count: 2, title: '2 запаха', sub: 'Воздух в комнате, кофе, ткань одежды или мыло' },
    { count: 1, title: '1 вкус или тёплое ощущение', sub: 'Глоток воды или просто ощущение опоры в теле' }
  ];
  let g54321State = G54321_DATA.map(g => Array(g.count).fill(false));

  function render54321() {
    const container = document.getElementById('g54321List');
    container.innerHTML = '';
    let doneCount = 0;

    G54321_DATA.forEach((group, gIdx) => {
      const row = document.createElement('div');
      row.className = 'pt-3 border-t';
      row.style.borderColor = 'var(--border)';
      if (gIdx === 0) row.className = '';

      const title = document.createElement('div');
      title.className = 'font-semibold text-sm';
      title.textContent = group.title;

      const sub = document.createElement('div');
      sub.className = 'text-xs mt-0.5 mb-2.5';
      sub.style.color = 'var(--mute)';
      sub.textContent = group.sub;

      const pebblesWrap = document.createElement('div');
      pebblesWrap.className = 'flex flex-wrap gap-2.5';

      g54321State[gIdx].forEach((isDone, pIdx) => {
        if (isDone) doneCount += 1;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pebble' + (isDone ? ' done' : '');
        btn.textContent = isDone ? '✓' : String(pIdx + 1);
        btn.setAttribute('aria-label', group.title + ' — пункт ' + (pIdx + 1));
        btn.addEventListener('click', () => {
          beginPractice('ground', 'Заземление 5-4-3-2-1');
          g54321State[gIdx][pIdx] = !g54321State[gIdx][pIdx];
          triggerHaptic(g54321State[gIdx][pIdx] ? 'light' : 'light');
          playSoftTone(g54321State[gIdx][pIdx] ? 440 + gIdx * 35 : 300, 0.14);
          render54321();
        });
        pebblesWrap.appendChild(btn);
      });

      row.appendChild(title);
      row.appendChild(sub);
      row.appendChild(pebblesWrap);
      container.appendChild(row);
    });

    document.getElementById('g54321Count').textContent = doneCount + ' / 15';
    document.getElementById('g54321Bar').style.width = Math.round((doneCount / 15) * 100) + '%';
    const doneBox = document.getElementById('g54321Done');
    if (doneCount === 15) {
      doneBox.classList.remove('hidden');
      triggerHaptic('success');
    } else {
      doneBox.classList.add('hidden');
    }
  }

  document.getElementById('btnReset54321').addEventListener('click', () => {
    endPractice('ground');
    g54321State = G54321_DATA.map(g => Array(g.count).fill(false));
    render54321();
    triggerHaptic('light');
  });

  // 2. TIPP Protocol
  const TIPP_STEPS = [
    { tag: 'Опора', title: 'Упрись стопами в пол', desc: 'Поставь обе стопы ровно на пол и слегка надави пятками. Почувствуй, что поверхность твёрдая и держит твой вес.', hasTimer: false },
    { tag: 'Температура', title: 'Прохладная вода к лицу или запястьям', desc: 'Если рядом есть вода или прохладная бутылка — приложи к запястьям, шее или умойтесь прохладной водой. Это включает рефлекс замедления пульса.', hasTimer: false },
    { tag: 'Сброс напряжения', title: 'Сожми кулаки и плечи на 5 секунд', desc: 'Напряги кисти и плечи на 5 секунд, а затем резко отпусти, позволяя плечам упасть вниз.', hasTimer: true },
    { tag: 'Завершение', title: 'Сделай один длинный выдох', desc: 'Отлично. Тело получило сигнал, что острой физической угрозы нет. Можешь перейти к спокойной игре или отметить состояние.', hasTimer: false }
  ];
  let tippIdx = 0;
  let tippInterval = null;

  function renderTipp() {
    clearInterval(tippInterval);
    const s = TIPP_STEPS[tippIdx];
    document.getElementById('tippStepNum').textContent = 'Шаг ' + (tippIdx + 1) + ' из ' + TIPP_STEPS.length;
    document.getElementById('tippTag').textContent = s.tag;
    document.getElementById('tippTitle').textContent = s.title;
    document.getElementById('tippDesc').textContent = s.desc;
    document.getElementById('tippTimerWrap').classList.toggle('hidden', !s.hasTimer);
    document.getElementById('tippTimerBar').style.width = '0%';
    document.getElementById('tippTimerSec').textContent = '5 с';
    document.getElementById('tippTimerLabel').textContent = 'Готов(а) сжать кулаки на 5 секунд?';
    document.getElementById('btnTippPrev').disabled = tippIdx === 0;
    document.getElementById('btnTippNext').textContent = tippIdx === TIPP_STEPS.length - 1 ? 'Завершить и отметить' : 'Сделал(а), дальше';
  }

  document.getElementById('btnTippPrev').addEventListener('click', () => {
    if (tippIdx > 0) { tippIdx -= 1; renderTipp(); triggerHaptic('light'); }
  });
  document.getElementById('btnTippNext').addEventListener('click', () => {
    beginPractice('tipp', 'Холод и вес (TIPP)');
    if (tippIdx < TIPP_STEPS.length - 1) {
      tippIdx += 1;
      renderTipp();
      triggerHaptic('light');
    } else {
      openCheckinModal('tipp');
    }
  });

  document.getElementById('btnTippTimer').addEventListener('click', () => {
    clearInterval(tippInterval);
    let left = 5;
    document.getElementById('tippTimerLabel').textContent = 'Держим напряжение…';
    document.getElementById('tippTimerSec').textContent = '5 с';
    document.getElementById('tippTimerBar').style.width = '10%';
    triggerHaptic('medium');
    tippInterval = setInterval(() => {
      left -= 1;
      const pct = Math.round(((5 - left) / 5) * 100);
      document.getElementById('tippTimerBar').style.width = pct + '%';
      if (left > 0) {
        document.getElementById('tippTimerSec').textContent = left + ' с';
        triggerHaptic('light');
      } else {
        clearInterval(tippInterval);
        document.getElementById('tippTimerSec').textContent = 'Отпусти!';
        document.getElementById('tippTimerLabel').textContent = 'Мягко сбрось напряжение в плечах и кистях.';
        triggerHaptic('success');
        playSoftTone(330, 0.4);
      }
    }, 1000);
  });

  // 3. Color Anchor
  const COLOR_ANCHORS = [
    { name: 'зелёный или шалфейный', hex: '#2A6F62' },
    { name: 'тёплый терракотовый или деревянный', hex: '#C86D4B' },
    { name: 'синий или серо-голубой', hex: '#4B6B8A' },
    { name: 'светлый бежевый или кремовый', hex: '#D8C9B4' },
    { name: 'тёмный графитовый', hex: '#3B4248' }
  ];
  let colorIdx = 0;
  let colorMarked = [false, false, false];

  function renderColorAnchor() {
    const c = COLOR_ANCHORS[colorIdx];
    document.getElementById('colorSwatch').style.background = c.hex;
    document.getElementById('colorName').textContent = c.name;
    document.querySelectorAll('[data-cdot]').forEach((btn, i) => {
      btn.classList.toggle('done', colorMarked[i]);
      btn.textContent = colorMarked[i] ? '✓' : String(i + 1);
    });
    const all = colorMarked.every(Boolean);
    document.getElementById('colorMsg').textContent = all ? 'Отлично! Взгляд вернулся в реальную комнату.' : '';
    if (all) {
      triggerHaptic('success');
    }
  }

  document.querySelectorAll('[data-cdot]').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.cdot);
      colorMarked[i] = !colorMarked[i];
      triggerHaptic('light');
      playSoftTone(420 + i * 40, 0.14);
      renderColorAnchor();
    });
  });

  document.getElementById('btnNewColor').addEventListener('click', () => {
    colorIdx = (colorIdx + 1) % COLOR_ANCHORS.length;
    colorMarked = [false, false, false];
    renderColorAnchor();
    triggerHaptic('light');
  });

  // ==================== GAMES ====================
  const gameTabs = ['shade', 'bubble', 'builder', 'pendulum', 'fog'];
  let activeGameTab = 'shade';

  document.querySelectorAll('[data-game-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      activeGameTab = btn.dataset.gameTab;
      gameTabs.forEach(k => document.getElementById('game-' + k).classList.toggle('hidden', k !== activeGameTab));
      document.querySelectorAll('[data-game-tab]').forEach(b => b.classList.toggle('active', b.dataset.gameTab === activeGameTab));
      syncGames(false, true);
      if (activeGameTab === 'fog') initFogCanvas(false);
      triggerHaptic('light');
    });
  });

  // Game 1: Find the Shade
  const SHADE_HUES = [165, 18, 200, 145, 32, 182];
  let shadeScore = 0;

  function renderShadeGame() {
    const grid = document.getElementById('shadeGrid');
    grid.innerHTML = '';
    const hue = SHADE_HUES[shadeScore % SHADE_HUES.length];
    const baseL = 44;
    const diff = Math.max(6, 16 - Math.min(shadeScore, 10));
    const oddIdx = Math.floor(Math.random() * 16);

    for (let i = 0; i < 16; i++) {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'aspect-square rounded-2xl transition-transform duration-150 active:scale-95';
      const l = i === oddIdx ? baseL + diff : baseL;
      tile.style.background = 'hsl(' + hue + ', 32%, ' + l + '%)';
      tile.setAttribute('aria-label', 'Плитка ' + (i + 1));
      tile.addEventListener('click', () => {
        if (i === oddIdx) {
          shadeScore += 1;
          document.getElementById('shadeScore').textContent = String(shadeScore);
          document.getElementById('shadeStatus').textContent = 'Точно! Переходим к следующему спокойному оттенку.';
          triggerHaptic('light');
          playSoftTone(494, 0.15);
          renderShadeGame();
        } else {
          document.getElementById('shadeStatus').textContent = 'Эта чуть темнее — посмотри мягким взглядом ещё раз.';
          tile.style.opacity = '0.65';
          setTimeout(() => { tile.style.opacity = '1'; }, 240);
        }
      });
      grid.appendChild(tile);
    }
  }

  // Game 2: Slowing Bubble Wrap
  let bubbleCount = 0;
  let bubblePaceMs = 1200;
  let bubbleLitIdx = 5;
  let bubbleTimer = null;

  function renderBubbleGrid() {
    const grid = document.getElementById('bubbleGrid');
    grid.innerHTML = '';
    for (let i = 0; i < 16; i++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'bubble-cell' + (i === bubbleLitIdx ? ' lit' : '');
      b.setAttribute('aria-label', 'Пузырёк ' + (i + 1));
      b.addEventListener('click', () => {
        if (i === bubbleLitIdx) {
          bubbleCount += 1;
          bubblePaceMs = Math.min(2600, 1200 + bubbleCount * 90);
          document.getElementById('bubbleCount').textContent = String(bubbleCount);
          document.getElementById('bubblePace').textContent = (bubblePaceMs / 1000).toFixed(1) + ' с';
          b.classList.remove('lit');
          b.classList.add('popped');
          triggerHaptic('medium');
          playSoftTone(320 + (bubbleCount % 5) * 28, 0.12);
          bubbleLitIdx = -1;
          clearTimeout(bubbleTimer);
          bubbleTimer = setTimeout(() => {
            let next = Math.floor(Math.random() * 16);
            if (next === i) next = (next + 3) % 16;
            bubbleLitIdx = next;
            renderBubbleGrid();
          }, bubblePaceMs);
        } else {
          b.classList.add('popped');
          triggerHaptic('light');
          setTimeout(() => b.classList.remove('popped'), 220);
        }
      });
      grid.appendChild(b);
    }
  }

  document.getElementById('btnBubbleReset').addEventListener('click', () => {
    clearTimeout(bubbleTimer);
    bubbleCount = 0;
    bubblePaceMs = 1200;
    bubbleLitIdx = 5;
    document.getElementById('bubbleCount').textContent = '0';
    document.getElementById('bubblePace').textContent = '1.2 с';
    renderBubbleGrid();
    triggerHaptic('light');
  });

  // Game 3: Build Your Syrok
  const SYROK_OPTS = {
    filling: [
      { id: 'vanilla', label: 'Ваниль', color: '#FAF3E3' },
      { id: 'pistachio', label: 'Фисташка', color: '#D7E6C8' },
      { id: 'caramel', label: 'Сгущёнка', color: '#E8C59B' },
      { id: 'berry', label: 'Ягоды', color: '#F0D4DA' }
    ],
    glaze: [
      { id: 'dark', label: 'Тёмный шоколад', color: '#5A3825' },
      { id: 'milk', label: 'Молочный', color: '#8A5A3B' },
      { id: 'caramel', label: 'Карамель', color: '#C87D4B' },
      { id: 'matcha', label: 'Матча', color: '#588267' }
    ],
    blanket: [
      { id: 'sage', label: 'Шалфейный плед', color: '#8FB5A6' },
      { id: 'terra', label: 'Тёплая охра', color: '#D69478' },
      { id: 'cloud', label: 'Облачный', color: '#C5D4DE' }
    ]
  };

  const SYROK_NOTES = [
    'Даже если день вышел тяжёлым, прямо сейчас тебе не нужно ничего доказывать. Просто выдохни.',
    'Твоя нервная система просто пыталась тебя защитить. Сейчас можно мягко сбавить обороты.',
    'Маленький шаг в сторону заботы о себе уже считается. Выпей глоток воды.',
    'Сырок укутан и в безопасности. И ты сейчас тоже в реальной комнате, где можно опереться на пол.'
  ];

  const syrokChoice = { filling: 'vanilla', glaze: 'dark', blanket: 'sage' };
  let syrokNoteIdx = 0;

  function renderBuilderOpts() {
    ['filling', 'glaze', 'blanket'].forEach(group => {
      const wrap = document.getElementById('opt' + group.charAt(0).toUpperCase() + group.slice(1));
      wrap.innerHTML = '';
      SYROK_OPTS[group].forEach(item => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sub-pill px-3 py-1.5 rounded-full text-xs font-medium' + (syrokChoice[group] === item.id ? ' active' : '');
        btn.textContent = item.label;
        btn.addEventListener('click', () => {
          syrokChoice[group] = item.id;
          applySyrokSvg();
          renderBuilderOpts();
          triggerHaptic('light');
        });
        wrap.appendChild(btn);
      });
    });
  }

  function applySyrokSvg() {
    const f = SYROK_OPTS.filling.find(x => x.id === syrokChoice.filling);
    const g = SYROK_OPTS.glaze.find(x => x.id === syrokChoice.glaze);
    const b = SYROK_OPTS.blanket.find(x => x.id === syrokChoice.blanket);
    document.getElementById('svgFilling').setAttribute('fill', f.color);
    document.getElementById('svgGlaze').setAttribute('fill', g.color);
    document.getElementById('svgBlanket').setAttribute('fill', b.color);
  }

  document.getElementById('btnPackSyrok').addEventListener('click', () => {
    syrokNoteIdx = (syrokNoteIdx + 1) % SYROK_NOTES.length;
    document.getElementById('builderNote').textContent = SYROK_NOTES[syrokNoteIdx];
    triggerHaptic('success');
    playSoftTone(523, 0.28);
    showToast('Сырок укутан в плед');
  });

  // Game 4: Calm Pendulum (Canvas + Telegram Native Accelerometer/Orientation + Browser Fallback)
  const pCanvas = document.getElementById('pendulumCanvas');
  let pCtx = null;
  let pAngle = 0; // -1 to 1
  let pVel = 0;
  let pTarget = 0;
  let pMode = 'touch';
  let pDragging = false;
  let pTime = 0;
  let tiltSession = null;
  let filteredTilt = 0;
  let browserGranted = false;
  let autoConnect = false;
  let needsPermission = false;
  const pStatus = byId('pendulumMode');
  const pButtons = { tilt: byId('btnTiltEnable'), touch: byId('btnPendulumTouch'), auto: byId('btnPendulumAuto') };
  function showMode(mode, hint) {
    pMode = mode;
    for (const key of Object.keys(pButtons)) {
      pButtons[key].setAttribute('aria-pressed', String(key === mode));
    }
    pStatus.textContent = hint;
  }

  function stopTiltSensors() {
    const old = tiltSession;
    tiltSession = null;
    if (old) old.cleanup();
  }

  function selectMode(mode, hint) {
    stopTiltSensors();
    pDragging = false;
    filteredTilt = pTarget = pAngle;
    pVel = 0;
    if (mode === 'auto') pTime = Math.asin(Math.max(-1, Math.min(1, pAngle / .85)));
    showMode(mode, hint || (mode === 'auto'
      ? 'Капля качается сама. Следи за ней в удобном ритме.'
      : 'Проведи пальцем по дуге, чтобы сдвинуть каплю.'));
  }

  // Project device gravity onto the horizontal axis of the current screen.
  function horizontalTilt(x, y) {
    const angle = window.screen?.orientation?.angle ?? window.orientation ?? 0;
    switch ((angle + 360) % 360) {
      case 90: return y;
      case 270: return Number.isFinite(y) ? -y : null;
      case 180: return Number.isFinite(x) ? -x : null;
      default: return x;
    }
  }
  function orientationTilt(gamma, beta, unit) {
    if (!Number.isFinite(gamma) || !Number.isFinite(beta)) return null;
    return horizontalTilt(Math.sin(gamma * unit) * Math.cos(beta * unit), Math.sin(beta * unit));
  }

  function startTiltSensors(userTap = false, webOnly = false) {
    if (!pendulumVisible()) return;
    selectMode('tilt', 'Подключаю датчик наклона…');
    const tg = getTg();
    let nativeAttempted = false;
    const session = { cleanup() {} };
    tiltSession = session;
    const current = () => session === tiltSession && pendulumVisible();
    function fallback(message) {
      if (!current()) return;
      selectMode('touch', message || 'Нет сигнала. Веди каплю пальцем или нажми «Наклон» еще раз.');
    }

    function listen(attach, next) {
      if (!current()) return;
      let active = true, received = false, timer;
      const releases = [];
      const valid = () => active && current();
      session.cleanup = () => {
        active = false;
        clearTimeout(timer);
        for (const release of releases) { try { release(); } catch {} }
      };
      function failed() {
        if (!valid()) return;
        session.cleanup();
        next();
      }
      function sample(value) {
        if (!valid() || !Number.isFinite(value)) return;
        if (!received) {
          received = true;
          pStatus.textContent = 'Слегка наклони телефон влево или вправо. Капля последует за наклоном.';
        }
        // Positive angles on the canvas point left.
        // A continuous dead zone keeps small hand tremors from moving the drop.
        const magnitude = Math.max(0, Math.abs(value) - .024);
        pTarget = -Math.sign(value) * Math.min(.95, magnitude / .58);
        clearTimeout(timer);
        timer = setTimeout(failed, 3500);
      }
      timer = setTimeout(failed, 1800);
      try { attach(sample, failed, fn => releases.push(fn), valid); } catch { failed(); }
    }

    function browser() {
      if (!current()) return;
      const api = window.DeviceOrientationEvent;
      const permission = api?.requestPermission ? api : window.DeviceMotionEvent;
      function attachBrowser() {
        listen((sample, fail, release) => {
          let orientationSeen = false;
          function orientation(e) {
            const value = orientationTilt(e.gamma, e.beta, Math.PI / 180);
            if (Number.isFinite(value)) { orientationSeen = true; sample(value); }
          }
          function motion(e) {
            const a = e.accelerationIncludingGravity;
            if (orientationSeen || !a || !Number.isFinite(a.x) || !Number.isFinite(a.y)) return;
            sample(horizontalTilt(-a.x / 9.81, a.y / 9.81));
          }
          window.addEventListener('deviceorientation', orientation);
          window.addEventListener('devicemotion', motion);
          release(() => window.removeEventListener('deviceorientation', orientation));
          release(() => window.removeEventListener('devicemotion', motion));
        }, () => fallback());
      }
      if (browserGranted || typeof permission?.requestPermission !== 'function') return attachBrowser();
      if (!userTap || nativeAttempted) {
        needsPermission = true;
        fallback('Для доступа к движению нажми «Наклон» и подтверди запрос телефона.');
        return;
      }
      const denied = () => fallback('Доступ к движению закрыт. Можно вести каплю пальцем.');
      try {
        permission.requestPermission().then(result => {
          if (!current()) return;
          if (result === 'granted') { browserGranted = true; needsPermission = false; attachBrowser(); }
          else denied();
        }).catch(denied);
      } catch { denied(); }
    }

    function nativeSensor(name, event, read, next) {
      if (!current()) return;
      const sensor = tg?.[name];
      if (!sensor?.start || !tg.onEvent || !tg.offEvent || (tg.isVersionAtLeast && !tg.isVersionAtLeast('8.0'))) {
        next();
        return;
      }
      listen((sample, fail, release, valid) => {
        nativeAttempted = true;
        const changed = () => sample(read(sensor));
        const stop = () => sensor.stop();
        tg.onEvent(event + 'Changed', changed);
        release(() => tg.offEvent(event + 'Changed', changed));
        tg.onEvent(event + 'Failed', fail);
        release(() => tg.offEvent(event + 'Failed', fail));
        release(stop);
        const params = { refresh_rate: 25 };
        if (name === 'DeviceOrientation') params.need_absolute = false;
        sensor.start(params, ok => {
          if (!ok) fail();
          else if (!valid() && !tiltSession) { try { stop(); } catch {} }
        });
      }, next);
    }

    function orientationFallback() {
      nativeSensor('DeviceOrientation', 'deviceOrientation',
        s => orientationTilt(s.gamma, s.beta, 1), browser);
    }
    if (webOnly) return browser();
    needsPermission = false;
    nativeSensor('Accelerometer', 'accelerometer', a => {
      if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) return null;
      return horizontalTilt(-a.x / 9.81, a.y / 9.81);
    }, orientationFallback);
  }

  function resizePendulumCanvas() {
    const rect = pCanvas.getBoundingClientRect();
    if (!rect.width) return;
    if (!pCtx) pCtx = pCanvas.getContext('2d');
    if (!pCtx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    pCanvas.width = Math.round(rect.width * dpr);
    pCanvas.height = Math.round(rect.height * dpr);
    pCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  let pendulumFrame = null;
  let lastFrame = null;
  // Integrate in seconds so 60 Hz and 120 Hz displays follow the same path.
  function stepPendulum(dt) {
    if (pMode === 'auto') {
      pTime += 1.08 * dt;
      pTarget = Math.sin(pTime) * .85;
    }
    const tilt = pMode === 'tilt';
    const omega = tilt ? 9 : 17;
    const goal = tilt ? filteredTilt : pTarget;
    if (tilt) filteredTilt += (pTarget - filteredTilt) * -Math.expm1(-dt / .095);
    // Critically damped spring. Limit how far a sudden tilt can pull in one step.
    const aim = tilt ? (filteredTilt + goal) * .5 : goal;
    const error = Math.max(-.52, Math.min(.52, pAngle - aim));
    const c = pVel + omega * error;
    const decay = Math.exp(-omega * dt);
    pAngle += (error + c * dt) * decay - error;
    pVel = (pVel - omega * c * dt) * decay;
    if (Math.abs(pAngle) > 1) { pAngle = Math.sign(pAngle); pVel = 0; }
  }
  function pendulumVisible() {
    return !document.hidden && activeView === 'games' && activeGameTab === 'pendulum';
  }
  function drawPendulum(ts) {
    pendulumFrame = null;
    if (!pendulumVisible() || !pCtx) return;
    const dt = lastFrame === null ? 0 : Math.max(0, Math.min(.05, (ts - lastFrame) / 1000));
    lastFrame = ts;
    const w = pCanvas.clientWidth;
    const h = pCanvas.clientHeight;
    if (w > 0 && h > 0) {
      pCtx.clearRect(0, 0, w, h);
      stepPendulum(dt);

      const cx = w / 2;
      const arcY = h * 0.13;
      const radius = Math.min(w * 0.38, h * 0.65);

      // Draw soft arc track
      pCtx.beginPath();
      pCtx.arc(cx, arcY, radius, Math.PI * 0.2, Math.PI * 0.8);
      pCtx.strokeStyle = appState.dark ? '#2C413A' : '#C3D2CC';
      pCtx.lineWidth = 6;
      pCtx.lineCap = 'round';
      pCtx.stroke();

      // Drop position on arc
      const theta = Math.PI * 0.5 + pAngle * (Math.PI * 0.3);
      const bx = cx + Math.cos(theta) * radius;
      const by = arcY + Math.sin(theta) * radius;

      // Soft outer halo
      pCtx.beginPath();
      pCtx.arc(bx, by, 26, 0, Math.PI * 2);
      pCtx.fillStyle = appState.dark ? 'rgba(77,166,150,0.22)' : 'rgba(42,111,98,0.18)';
      pCtx.fill();

      // Main drop
      pCtx.beginPath();
      pCtx.arc(bx, by, 15, 0, Math.PI * 2);
      pCtx.fillStyle = appState.dark ? '#4DA696' : '#2A6F62';
      pCtx.fill();
    }
    pendulumFrame = requestAnimationFrame(drawPendulum);
  }

  function updatePendulumFromClientX(clientX) {
    const rect = pCanvas.getBoundingClientRect();
    const norm = ((clientX - rect.left) / rect.width) * 2 - 1;
    pTarget = Math.max(-0.92, Math.min(0.92, -norm));
  }

  pCanvas.addEventListener('pointerdown', e => {
    if (pMode !== 'touch' || e.isPrimary === false) return;
    autoConnect = false;
    pDragging = true;
    updatePendulumFromClientX(e.clientX);
  });
  window.addEventListener('pointermove', e => {
    if (pDragging && e.isPrimary !== false) updatePendulumFromClientX(e.clientX);
  });
  window.addEventListener('pointerup', () => { pDragging = false; });

  for (const [key, button] of Object.entries(pButtons)) {
    button.addEventListener('click', () => {
      autoConnect = false;
      if (key === 'tilt') startTiltSensors(true, needsPermission);
      else selectMode(key);
      triggerHaptic('light');
    });
  }

  function pauseGroundTimers(keep) {
    if (keep !== 'wave' && waveRunning) {
      clearInterval(waveTimerId);
      waveRunning = false;
      byId('btnWaveToggle').textContent = 'Продолжить';
    }
    if (keep !== 'tipp' && tippInterval !== null) {
      renderTipp();
      tippInterval = null;
    }
  }
  function cancelGestures() {
    pDragging = false;
    finishFogStroke();
  }
  function syncGames(suspended = false, fromTap = false) {
    if (!suspended && activeView === 'games') preparePanel(activeGameTab);
    fogVisible = !suspended && !document.hidden && activeView === 'games' && activeGameTab === 'fog';
    syncFogSwipes();
    cancelGestures();
    if (!suspended && pendulumVisible()) {
      resizePendulumCanvas();
      if (pCtx && !tiltSession && pendulumFrame === null) {
        autoConnect = true;
        startTiltSensors(fromTap);
      }
      if (pCtx && pendulumFrame === null) pendulumFrame = requestAnimationFrame(drawPendulum);
    } else {
      if (pendulumFrame !== null) cancelAnimationFrame(pendulumFrame);
      pendulumFrame = lastFrame = null;
      pVel = 0;
      if (tiltSession) selectMode('touch');
    }
    if (suspended || activeView !== 'games' || activeGameTab !== 'bubble') {
      clearTimeout(bubbleTimer);
      if (bubbleLitIdx < 0) { bubbleLitIdx = 5; renderBubbleGrid(); }
    }
  }
  function suspendApp() {
    syncGames(true);
    pauseGroundTimers();
    if (breathRunning) stopBreathing(false);
    if (bfRunning) stopButterfly(false);
  }
  window.addEventListener('pointercancel', () => { pDragging = false; });
  window.addEventListener('resize', () => {
    if (pendulumVisible()) resizePendulumCanvas();
    if (activeView === 'games' && activeGameTab === 'fog') initFogCanvas(false);
  });
  document.addEventListener('visibilitychange', () => document.hidden ? suspendApp() : syncGames());
  window.addEventListener('pagehide', suspendApp);
  window.addEventListener('pageshow', () => syncGames());

  // Game 5: Fogged Glass Sensory Drawing
  const FOG_SCENES = {
    forest: { label: 'Утренний лес', src: 'assets/forest.jpg' },
    lake: { label: 'Горное озеро', src: 'assets/lake.jpg' },
    sea: { label: 'Тихое море', src: 'assets/sea.jpg' },
    meadow: { label: 'Лавандовый луг', src: 'assets/meadow.jpg' }
  };
  let activeFogScene = 'forest';
  const fogBgImg = document.getElementById('fogBgImg');

  document.querySelectorAll('[data-fog-scene]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.fogScene;
      if (!FOG_SCENES[key]) return;
      activeFogScene = key;
      fogBgImg.src = FOG_SCENES[key].src;
      fogBgImg.alt = FOG_SCENES[key].label;
      document.querySelectorAll('[data-fog-scene]').forEach(b => b.classList.toggle('active', b.dataset.fogScene === key));
      initFogCanvas(true);
      triggerHaptic('light');
    });
  });

  const fogCanvas = document.getElementById('fogCanvas');
  let fogCtx = null;
  let fogInitialized = false;
  let fogPointer = null;
  let fogLastPt = null;
  let fogClearedDone = false;
  let fogSampleTick = 0;

  function fillMistLayer(w, h) {
    fogCtx.globalCompositeOperation = 'source-over';
    fogCtx.clearRect(0, 0, w, h);
    const grad = fogCtx.createLinearGradient(0, 0, w, h);
    if (appState.dark) {
      grad.addColorStop(0, 'rgba(32, 50, 45, 0.94)');
      grad.addColorStop(1, 'rgba(22, 36, 32, 0.96)');
    } else {
      grad.addColorStop(0, 'rgba(226, 236, 232, 0.94)');
      grad.addColorStop(1, 'rgba(205, 222, 216, 0.96)');
    }
    fogCtx.fillStyle = grad;
    fogCtx.fillRect(0, 0, w, h);

    // Subtle soft condensation droplets for tactile glass feel
    for (let i = 0; i < 42; i++) {
      const dx = Math.random() * w;
      const dy = Math.random() * h;
      const dr = 1.5 + Math.random() * 3.5;
      fogCtx.beginPath();
      fogCtx.arc(dx, dy, dr, 0, Math.PI * 2);
      fogCtx.fillStyle = appState.dark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.38)';
      fogCtx.fill();
    }
    fogClearedDone = false;
    document.getElementById('fogPercent').textContent = '0%';
    document.getElementById('fogStatus').textContent = 'Проведи пальцем по стеклу';
  }

  function initFogCanvas(forceReset) {
    const rect = fogCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (!fogCtx) fogCtx = fogCanvas.getContext('2d', { willReadFrequently: true });
    if (!fogCtx) return;
    if (!fogBgImg.hasAttribute('src')) fogBgImg.src = FOG_SCENES[activeFogScene].src;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (fogInitialized && !forceReset && fogCanvas.width === Math.round(rect.width * dpr)
        && fogCanvas.height === Math.round(rect.height * dpr)) return;

    fogCanvas.width = Math.round(rect.width * dpr);
    fogCanvas.height = Math.round(rect.height * dpr);
    fogCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fillMistLayer(rect.width, rect.height);
    fogInitialized = true;
  }

  function getFogPt(e) {
    const rect = fogCanvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function wipeMist(from, to) {
    fogCtx.save();
    fogCtx.globalCompositeOperation = 'destination-out';
    const r = 24;
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.max(1, Math.ceil(dist / 6));
    for (let i = 0; i <= steps; i++) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      const brush = fogCtx.createRadialGradient(x, y, r * 0.25, x, y, r);
      brush.addColorStop(0, 'rgba(0,0,0,1)');
      brush.addColorStop(1, 'rgba(0,0,0,0)');
      fogCtx.fillStyle = brush;
      fogCtx.beginPath();
      fogCtx.arc(x, y, r, 0, Math.PI * 2);
      fogCtx.fill();
    }
    fogCtx.restore();
  }

  function measureFogCleared() {
    try {
      const w = fogCanvas.width;
      const h = fogCanvas.height;
      if (!w || !h) return;
      const data = fogCtx.getImageData(0, 0, w, h).data;
      let clearPx = 0;
      let totalSampled = 0;
      const step = 16; // sample every 16th pixel for fast mobile performance
      for (let i = 3; i < data.length; i += 4 * step) {
        totalSampled += 1;
        if (data[i] < 110) clearPx += 1;
      }
      const pct = Math.min(100, Math.round((clearPx / Math.max(1, totalSampled)) * 100));
      document.getElementById('fogPercent').textContent = pct + '%';
      if (pct >= 62 && !fogClearedDone) {
        fogClearedDone = true;
        document.getElementById('fogStatus').textContent = 'Стекло очищено — сделай один спокойный вдох и посмотри на пейзаж.';
        triggerHaptic('success');
      }
    } catch (e) {}
  }

  function finishFogStroke(e) {
    if (fogPointer === null || (e && e.pointerId !== fogPointer)) return;
    const id = fogPointer;
    fogPointer = null;
    fogLastPt = null;
    if (fogCanvas.hasPointerCapture?.(id)) fogCanvas.releasePointerCapture(id);
    measureFogCleared();
  }

  // Keep scroll prevention scoped to touches that start on the glass.
  fogCanvas.addEventListener('touchmove', e => {
    if (fogVisible && e.cancelable) e.preventDefault();
  }, { passive: false });

  fogCanvas.addEventListener('pointerdown', e => {
    if (!fogVisible || fogPointer !== null || e.button !== 0) return;
    if (e.cancelable) e.preventDefault();
    initFogCanvas(false);
    if (!fogInitialized) return;
    fogPointer = e.pointerId;
    try { fogCanvas.setPointerCapture(e.pointerId); } catch { /* window fallback */ }
    fogLastPt = getFogPt(e);
    wipeMist(fogLastPt, fogLastPt);
    triggerHaptic('light');
  });

  window.addEventListener('pointermove', e => {
    if (e.pointerId !== fogPointer || !fogLastPt) return;
    const pt = getFogPt(e);
    wipeMist(fogLastPt, pt);
    fogLastPt = pt;
    if (++fogSampleTick % 8 === 0) measureFogCleared();
  });
  window.addEventListener('pointerup', finishFogStroke);
  window.addEventListener('pointercancel', finishFogStroke);
  fogCanvas.addEventListener('lostpointercapture', finishFogStroke);

  document.getElementById('btnFogReset').addEventListener('click', () => {
    initFogCanvas(true);
    triggerHaptic('light');
  });

  // ==================== SAFETY KIT & HISTORY ====================
  let historyLimit = 12;
  function renderKit() {
    const list = document.getElementById('anchorList');
    list.innerHTML = '';
    appState.anchors.forEach((text, idx) => {
      const li = document.createElement('li');
      li.className = 'soft-panel p-3.5 flex items-center justify-between gap-3 text-sm';
      const span = document.createElement('span');
      span.textContent = text;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'text-xs px-2 py-1 rounded-lg shrink-0';
      del.style.color = 'var(--mute)';
      del.textContent = 'Убрать';
      del.addEventListener('click', () => {
        if (!persistState({ ...appState, anchors: appState.anchors.filter((_, i) => i !== idx) })) return;

        renderKit();
        renderHomeAnchor();
      });
      li.appendChild(span);
      li.appendChild(del);
      list.appendChild(li);
    });

    const hist = document.getElementById('historyList');
    hist.innerHTML = '';
    if (!appState.history.length) {
      const empty = document.createElement('p');
      empty.className = 'text-xs py-2';
      empty.style.color = 'var(--mute)';
      empty.textContent = 'Пока нет записей. После практики нажми «Отметить После», чтобы видеть, что помогает лучше всего.';
      hist.appendChild(empty);
    } else {
      appState.history.slice(0, historyLimit).forEach(item => {
        const row = document.createElement('div');
        row.className = 'soft-panel p-3 flex items-center justify-between gap-2 text-xs sm:text-sm';
        const left = document.createElement('div');
        left.innerHTML = '<div class="font-semibold"></div><div class="text-xs opacity-75"></div>';
        left.children[0].textContent = item.practice;
        left.children[1].textContent = item.date;
        const badge = document.createElement('span');
        badge.className = 'px-2.5 py-1 rounded-full text-xs font-bold shrink-0';
        badge.style.background = 'var(--accent-soft)';
        badge.style.color = 'var(--accent-dark)';
        badge.textContent = item.before === null ? item.after + ' / 10' : item.before + ' → ' + item.after;
        row.appendChild(left);
        row.appendChild(badge);
        hist.appendChild(row);
      });
      if (historyLimit < appState.history.length) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'btn-ghost px-4 py-2 text-sm';
        more.textContent = 'Показать еще';
        more.addEventListener('click', () => { historyLimit += 12; renderKit(); });
        hist.appendChild(more);
      }
    }
  }

  document.getElementById('anchorForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('anchorInput');
    const val = input.value.trim();
    if (!val) return;
    if (!persistState({ ...appState, anchors: [val, ...appState.anchors] })) return;
    input.value = '';

    renderKit();
    renderHomeAnchor();
    showToast('Фраза добавлена в чемоданчик');
    triggerHaptic('success');
  });

  // Wipe privacy confirmation
  const wipeConfirmBox = document.getElementById('wipeConfirmBox');
  document.getElementById('btnWipeAsk').addEventListener('click', () => wipeConfirmBox.classList.remove('hidden'));
  document.getElementById('btnWipeCancel').addEventListener('click', () => wipeConfirmBox.classList.add('hidden'));
  const storageStatus = byId('storageStatus');
  function setStorageBusy(busy) {
    byId('restoreCloud').disabled = byId('btnWipeConfirm').disabled = busy;
  }
  function emptyJournal() {
    return !appState.history.length &&
      JSON.stringify(appState.anchors) === JSON.stringify(DEFAULT_ANCHORS);
  }
  byId('restoreCloud').addEventListener('click', async () => {
    if (!emptyJournal()) {
      storageStatus.textContent = 'В дневнике уже есть данные. Они останутся без изменений.';
      return;
    }
    setStorageBusy(true);
    storageStatus.textContent = 'Проверяем копию…';
    try {
      const raw = await legacyCloud('getItem');
      if (raw === '') {
        storageStatus.textContent = 'В Telegram нет сохраненной копии.';
        return;
      }
      if (!emptyJournal() || !persistState(decodeState(raw))) {
        storageStatus.textContent = 'Восстановление отменено. Проверь локальные данные.';
        return;
      }
      renderKit();
      renderHomeAnchor();
      applyTheme();
      storageStatus.textContent = 'Копия из Telegram восстановлена на устройстве.';
    } catch {
      storageStatus.textContent = 'Не удалось прочитать копию. Повтори в Telegram.';
    } finally { setStorageBusy(false); }
  });
  byId('btnWipeConfirm').addEventListener('click', async () => {
    setStorageBusy(true);
    wipeConfirmBox.classList.add('hidden');
    try {
      localStorage.removeItem(STORAGE_KEY);
      if (localStorage.getItem(STORAGE_KEY) !== null) throw new Error('Delete failed');
      storedRaw = null;
    } catch {
      storageStatus.textContent = 'Не удалось удалить локальные данные. Повтори попытку.';
      setStorageBusy(false);
      return;
    }
    appState = freshState();
    byId('anchorInput').value = '';
    historyLimit = 12;
    resetScores();
    renderKit();
    renderHomeAnchor();
    storageStatus.textContent = 'Локальные данные удалены. Проверяем Telegram…';
    try {
      if (!await legacyCloud('removeItem') || await legacyCloud('getItem') !== '') throw new Error('Unconfirmed');
      storageStatus.textContent = 'Локальные записи и копия в Telegram удалены.';
    } catch {
      storageStatus.textContent = 'Локальные записи удалены. Удаление копии в Telegram не подтверждено. Повтори удаление в Telegram.';
    } finally { setStorageBusy(false); }
  });


  // ==================== MODALS ====================
  const crisisModal = document.getElementById('crisisModal');
  document.getElementById('btnCrisisTop').addEventListener('click', () => {
    crisisModal.classList.remove('hidden');
    triggerHaptic('medium');
  });
  document.getElementById('btnCrisisClose').addEventListener('click', () => crisisModal.classList.add('hidden'));
  crisisModal.addEventListener('click', (e) => { if (e.target === crisisModal) crisisModal.classList.add('hidden'); });

  function copyTextToClipboard(text, toastText) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast(toastText)).catch(() => fallbackCopy(text, toastText));
    } else {
      fallbackCopy(text, toastText);
    }
  }

  document.getElementById('btnCallClinic').addEventListener('click', () => {
    triggerHaptic('medium');
  });

  document.getElementById('btnCopyClinicPhone').addEventListener('click', () => {
    copyTextToClipboard('+74958591248', 'Номер клиники скопирован');
    triggerHaptic('light');
  });

  document.getElementById('btnWriteManagers').addEventListener('click', () => {
    const tgUrl = 'https://t.me/CMZ_CD';
    const t = getTg();
    if (t && typeof t.openTelegramLink === 'function') {
      try { t.openTelegramLink(tgUrl); triggerHaptic('light'); return; } catch (e) {}
    }
    window.open(tgUrl, '_blank', 'noopener,noreferrer');
    triggerHaptic('light');
  });

  document.getElementById('btnCopyManagerPhone').addEventListener('click', () => {
    copyTextToClipboard('@CMZ_CD', 'Юзернейм @CMZ_CD скопирован');
    triggerHaptic('light');
  });

  document.getElementById('btnCopySosMsg').addEventListener('click', () => {
    const text = 'Привет, мне сейчас очень тревожно, накрывает паника. Можешь просто побыть со мной на связи или написать пару слов?';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast('Сообщение скопировано')).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  });

  function fallbackCopy(text, toastText) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); showToast(toastText || 'Сообщение скопировано'); } catch (e) {}
    document.body.removeChild(ta);
  }

  // Check-in Modal
  const checkinModal = document.getElementById('checkinModal');
  const afterField = byId('checkinAfterSlider');
  const saveScore = byId('btnCheckinSave');
  for (const field of document.querySelectorAll('.score-select')) {
    for (let i = 0; i <= 10; i++) field.add(new Option(String(i), String(i)));
    field.value = '';
  }
  let pending = null;
  let returnFocus;
  function openCheckinModal(key) {
    const session = sessions.get(key);
    pending = { key, ...(session || { practice: 'Отметка состояния', before: null }) };
    byId('checkinBeforeVal').textContent = pending.practice +
      (pending.before === null ? '' : ' · До практики ' + pending.before + ' / 10');
    afterField.value = '';
    saveScore.disabled = true;
    returnFocus = document.activeElement;
    checkinModal.classList.remove('hidden');
    afterField.focus();
  }
  function closeCheckin() {
    pending = null;
    checkinModal.classList.add('hidden');
    returnFocus?.focus();
  }
  byId('btnOpenCheckinBreath').addEventListener('click', () => {
    if (breathRunning) stopBreathing(false);
    openCheckinModal('breath');
  });
  byId('btnCheckin54321').addEventListener('click', () => openCheckinModal('ground'));
  byId('btnAddManualCheckin').addEventListener('click', () => openCheckinModal('manual'));
  byId('btnCheckinClose').addEventListener('click', closeCheckin);
  checkinModal.addEventListener('click', e => { if (e.target === checkinModal) closeCheckin(); });
  checkinModal.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeCheckin();
    if (e.key !== 'Tab') return;
    const first = byId('btnCheckinClose');
    const last = saveScore.disabled ? afterField : saveScore;
    if (e.shiftKey && e.target === first) { e.preventDefault(); last.focus(); }
    if (!e.shiftKey && e.target === last) { e.preventDefault(); first.focus(); }
  });
  afterField.addEventListener('change', () => {
    saveScore.disabled = !isScore(scoreOf(afterField));
  });
  saveScore.addEventListener('click', () => {
    const after = scoreOf(afterField);
    if (!pending || !isScore(after)) return;
    const { key, ...session } = pending;
    const now = new Date();
    const date = now.toLocaleString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const entry = { ...session, after, date, savedAt: now.toISOString() };
    if (!persistState({ ...appState, history: [entry, ...appState.history] })) return;
    closeCheckin();
    if (key === 'breath') {
      if (breathCycles > 0) showGreeting(1, 'Спасибо, что подышали вместе. Можно остановиться здесь и немного отдохнуть.');
      stopBreathing(true);
    }
    if (key === 'ground') {
      endPractice('ground');
      g54321State = G54321_DATA.map(g => Array(g.count).fill(false));
      render54321();
    }
    if (key === 'tipp') { endPractice(key); tippIdx = 0; renderTipp(); }
    if (prepared.has('kit')) renderKit();
    showToast('Сохранено на устройстве');
    triggerHaptic('success');
  });

  // Living Syrok uses no extra frame loop, storage or network requests.
  const scene = byId('syrokScene');
  const words = byId('syrokWords');
  const greetings = [
    ['', words.textContent],
    ['hug', 'Подвинусь немного. Под этим пледом хватит места для двоих.'],
    ['tea', 'Я заварил чай. Пока он остывает, можно никуда не спешить.'],
    ['sleep', 'Я прикрою глаза на минутку. Если понадоблюсь, просто коснись меня.']
  ];
  let greeting = 0;
  function showGreeting(index, message) {
    greeting = index;
    const [mood, text] = greetings[index];
    if (mood) scene.dataset.mood = mood;
    else delete scene.dataset.mood;
    words.textContent = message || text;
  }
  scene.addEventListener('click', () => {
    showGreeting((greeting + 1) % greetings.length);
    triggerHaptic('light');
  });
  function syncScene() {
    scene.classList.toggle('paused', document.hidden || activeView !== 'sos');
  }
  document.addEventListener('visibilitychange', syncScene);
  window.addEventListener('pagehide', () => scene.classList.add('paused'));
  window.addEventListener('pageshow', syncScene);
  syncScene();

  // The buddy rides the existing breathing orb, including pauses and double inhales.
  const buddyToggle = byId('buddyToggle');
  const buddyPhase = byId('buddyPhase');
  function setBuddy(enabled) {
    buddyToggle.setAttribute('aria-pressed', String(enabled));
    breathOrb.classList.toggle('with-buddy', enabled);
    byId('buddyArt').style.display = enabled ? 'block' : 'none';
    buddyPhase.hidden = !enabled;
    if (enabled) buddyPhase.appendChild(breathPhaseLabel);
    else breathOrb.insertBefore(breathPhaseLabel, breathSecLabel);
  }
  buddyToggle.addEventListener('click', () => setBuddy(buddyToggle.getAttribute('aria-pressed') !== 'true'));
  setBuddy(true);

  // The SDK can finish before or after the first interactive view.
  byId('telegramBridge').addEventListener('load', () => {
    initTgIfReady();
    // If the player arrived before the SDK, upgrade the automatic attempt only.
    if (pendulumVisible() && autoConnect && getTg()?.Accelerometer) startTiltSensors();
  }, { once: true });
  initTgIfReady();

})();
