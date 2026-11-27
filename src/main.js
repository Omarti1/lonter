import '@fontsource-variable/figtree/wght.css';
import '@fontsource-variable/source-serif-4/wght.css';
import './style.css';
import { icon } from './icons.js';
import { DAILY_GOAL, INTERVALS, MASTERED_STAGE, dateKey, isCorrect, nextCard, schedule, until } from './study.js';
import { STORAGE_KEY, readProfile, recordAnswer, saveProfile } from './store.js';
import { downloadDeck, getInstallState, initInstall, isDeckCached, subscribeInstall, triggerInstallPrompt } from './install.js';

const routes = {
  practice: ['Practice', 'cards'],
  library: ['Library', 'library'],
  progress: ['Progress', 'progress'],
};
const regions = { fr: 'fr-FR', es: 'es-ES', de: 'de-DE', it: 'it-IT', pl: 'pl-PL', pt: 'pt-PT' };
const formattedNumber = new Intl.NumberFormat('en');
const base = new URL(import.meta.env.BASE_URL, document.baseURI);
const root = document.querySelector('#content');
const dialog = document.querySelector('#app-dialog');
const mobile = matchMedia('(pointer: coarse)');
const decks = new Map();
const savedOffline = new Set();
const downloading = new Set();
const state = {
  catalog: [],
  code: null,
  profile: readProfile(),
  page: getPage(),
  card: null,
  result: null,
  session: 0,
  loading: true,
  error: '',
};
let deckRequest = 0;
let noticeTimer;
let dialogOpener;

function getPage() {
  const page = location.hash.slice(1);
  return Object.hasOwn(routes, page) ? page : 'practice';
}

function clean(value) {
  return String(value).replace(/[&<>"']/gu, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function number(value) {
  return formattedNumber.format(value);
}

function activeLanguage() {
  return state.catalog.find(({ code }) => code === state.code);
}

function stats() {
  return nextCard(decks.get(state.code) ?? [], state.profile.decks[state.code] ?? {});
}

function flag(code) {
  return `<span class="flag flag-${clean(code)}" aria-hidden="true"></span>`;
}

function showNotice(message) {
  const node = document.querySelector('#notification');
  clearTimeout(noticeTimer);
  node.textContent = message;
  node.hidden = false;
  noticeTimer = setTimeout(() => { node.hidden = true; }, 4500);
}

function announce(message) {
  document.querySelector('#announcement').textContent = message;
}

function persist() {
  if (!saveProfile(state.profile)) showNotice('Your device could not save progress. Check browser storage.');
}

function renderChrome() {
  document.querySelector('#navigation').innerHTML = Object.entries(routes).map(([key, [label, glyph]]) =>
    `<a class="nav-link ${state.page === key ? 'active' : ''}" href="#${key}" ${state.page === key ? 'aria-current="page"' : ''}>${icon(glyph, 19)}<span>${label}</span></a>`,
  ).join('');
  document.querySelector('#breadcrumbs').innerHTML = `<span>Lonter</span>${icon('right', 13)}<strong>${routes[state.page][0]}</strong>`;
  const language = activeLanguage();
  const control = document.querySelector('.language-control');
  control.innerHTML = language
    ? `${flag(language.code)}<span>${clean(language.name)}</span>${icon('down', 15)}`
    : `${icon('library', 16)}<span>Languages</span>${icon('down', 15)}`;
  control.disabled = !state.catalog.length;
  document.querySelector('.install-link').innerHTML = `${icon('download', 18)}<span>Install app</span>`;
  document.querySelector('.mobile-install').innerHTML = icon('download', 19);
  renderDeviceStatus();
}

function renderDeviceStatus() {
  const offline = !navigator.onLine;
  document.querySelector('#device-status').innerHTML =
    `<span class="status-dot ${offline ? 'offline' : ''}"></span>${offline ? 'You’re offline' : 'Progress saved on device'}`;
}

function render() {
  renderChrome();
  if (state.page === 'library') root.innerHTML = renderLibrary();
  else if (state.page === 'progress') root.innerHTML = renderProgress();
  else root.innerHTML = renderPractice();
}

function heading(title, copy) {
  return `<header class="page-heading"><h1>${title}</h1><p>${copy}</p></header>`;
}

function sessionMeter() {
  const segments = Array.from({ length: DAILY_GOAL }, (_, index) =>
    `<i class="${index < state.session ? 'done' : index === state.session ? 'current' : ''}"></i>`,
  ).join('');
  return `<div class="session-meter">
    <span>Practice set</span><strong>${state.session} <span>/ ${DAILY_GOAL}</span></strong>
    <div class="meter-segments" aria-label="${state.session} of ${DAILY_GOAL} cards completed" role="img">${segments}</div>
  </div>`;
}

function renderPractice() {
  const details = stats();
  return `
    ${heading('Daily practice', 'Read the card, then write the English translation.')}
    <div class="practice-layout">
      <section class="study-area" aria-label="Flashcard practice">
        ${sessionMeter()}
        <div id="study-card">${renderCurrentCard(details)}</div>
      </section>
      <aside class="practice-aside" id="practice-aside" aria-label="Study overview">${renderAside(details)}</aside>
    </div>`;
}

function renderCurrentCard(details = stats()) {
  if (state.loading) return panelMessage('cards', 'Opening your deck', 'Your cards will be ready in a moment.');
  if (state.error) return panelMessage('offline', 'Deck unavailable', clean(state.error), 'retry', 'Try again');
  if (state.session >= DAILY_GOAL && !state.result) {
    return panelMessage('check', 'Practice set complete', 'Your reviews are scheduled. Take a break or keep practicing.', 'continue', 'Keep practicing');
  }
  if (!state.card) {
    const message = details.nextReview
      ? `Your next review is ${until(details.nextReview)}.`
      : 'Choose another language to keep practicing.';
    return panelMessage('check', 'You’re all caught up', message, 'languages', 'Choose a language');
  }

  const card = state.card;
  const language = activeLanguage();
  return `<div class="flashcard">
    <div class="card-echo" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="card-top">
      <div class="source-language">${flag(language.code)}<span>${clean(language.name)}</span></div>
      <button class="listen-button icon-button" type="button" data-action="speak" aria-label="Hear the pronunciation" title="Hear the pronunciation">${icon('sound', 21)}</button>
    </div>
    <div class="card-prompt"><p lang="${clean(language.code)}">${clean(card.prompt)}</p></div>
    <footer class="card-meta"><span>${icon('cards', 15)}${clean(card.kind)}</span><span>${state.isReview ? 'Review card' : 'New card'}</span></footer>
  </div>
  ${state.result ? renderFeedback() : renderAnswerForm()}`;
}

function panelMessage(glyph, title, text, action, label) {
  return `<div class="panel-message">
    <span class="panel-symbol">${icon(glyph, 26)}</span><h2>${title}</h2><p>${text}</p>
    ${action ? `<button type="button" class="button primary" data-action="${action}">${label}${icon('arrow', 18)}</button>` : ''}
  </div>`;
}

function renderAnswerForm() {
  return `<form id="answer-form" class="answer-form">
    <label for="answer">Your translation</label>
    <div class="answer-row">
      <input id="answer" name="answer" type="text" required autocomplete="off" autocapitalize="sentences" autocorrect="off" spellcheck="false" enterkeyhint="done" maxlength="500" placeholder="Type in English…">
      <button class="button primary answer-submit" type="submit">Check answer${icon('arrow', 18)}</button>
    </div>
    <div class="answer-actions">
      <button class="text-button" type="button" data-action="reveal">I don’t know</button>
      <span class="keyboard-hint"><kbd>Enter</kbd> to check</span>
    </div>
  </form>`;
}

function renderFeedback() {
  const { correct, interval, typed } = state.result;
  const answers = state.card.answers;
  const alternate = [...new Set(answers.slice(1))].slice(0, 3);
  return `<section class="feedback ${correct ? 'is-correct' : 'is-incorrect'}" aria-label="Answer feedback">
    <div class="feedback-top">
      <span class="feedback-symbol">${icon(correct ? 'check' : 'refresh', 21)}</span>
      <div class="feedback-copy">
        <h2>${correct ? 'Correct!' : 'Keep at it'}</h2>
        <p>${correct ? clean(typed) : clean(answers[0])}</p>
        ${!correct && alternate.length ? `<small>Also accepted: ${alternate.map(clean).join(' · ')}</small>` : ''}
      </div>
      <span class="review-badge">${icon('clock', 15)}In ${interval}</span>
    </div>
    <div class="feedback-actions">
      <span>${correct ? 'Next review scheduled.' : 'You’ll see this card again in 1 hour.'}</span>
      <button type="button" class="button primary next-button" data-action="next">Next card${icon('arrow', 18)}</button>
    </div>
  </section>`;
}

function renderAside(details) {
  const today = state.profile.days[dateKey()]?.[0] ?? 0;
  let review = 'No reviews scheduled';
  if (details.due) review = `${number(details.due)} ${details.due === 1 ? 'card' : 'cards'} due now`;
  else if (details.nextReview) review = `Next review ${until(details.nextReview)}`;
  return `<section class="overview">
      <h2>${icon('target', 19)}<span>Today’s goal</span></h2>
      <div class="goal-value"><strong>${number(today)}</strong><span>/ ${DAILY_GOAL} cards</span></div>
      <progress value="${Math.min(today, DAILY_GOAL)}" max="${DAILY_GOAL}" aria-label="Today’s practice goal"></progress>
      <p>${today >= DAILY_GOAL ? 'Daily goal reached' : `${DAILY_GOAL - today} to go today`}</p>
    </section>
    <section class="rhythm">
      <h2>${icon('clock', 19)}<span>Review rhythm</span></h2>
      <p>Each correct recall moves a card further out.</p>
      <ol class="rhythm-track" aria-label="First four review intervals">
        ${INTERVALS.slice(0, 4).map(([label]) => `<li><i></i><span>${label}</span></li>`).join('')}
      </ol>
      <div class="next-review">${icon('calendar', 16)}${review}</div>
    </section>`;
}

function renderLibrary() {
  const count = state.catalog.reduce((total, deck) => total + deck.count, 0);
  const available = state.catalog.length && state.catalog.every(({ code }) => savedOffline.has(code));
  const busy = state.catalog.some(({ code }) => downloading.has(code));
  return `
    ${heading('Language library', count ? `${number(count)} words, expressions, and sentences to practice.` : 'Choose a language and start practicing.')}
    ${!state.catalog.length ? renderCurrentCard() : `
      <div class="library-toolbar">
        <span>${number(state.catalog.length)} languages</span>
        <button type="button" class="button secondary" data-action="download-all" ${available || busy ? 'disabled' : ''}>${icon(available ? 'check' : 'download', 17)}${available ? 'Available offline' : busy ? 'Saving decks…' : 'Save all offline'}</button>
      </div>
      <div class="library-grid">
        ${state.catalog.map(renderDeck).join('')}
      </div>
      <footer class="library-footer"><a href="./decks/SOURCES.md" target="_blank" rel="noopener">Deck sources and credits${icon('arrow', 15)}</a></footer>`}`;
}

function renderDeck(language) {
  const { code, name, nativeName, count } = language;
  const offline = savedOffline.has(code);
  const waiting = downloading.has(code);
  return `<article class="deck-tile">
    <div class="deck-title">${flag(code)}<div><h2>${clean(name)}</h2><p lang="${clean(code)}">${clean(nativeName)}</p></div></div>
    <div class="deck-details"><span>${number(count)} cards</span>${offline ? `<span class="offline-note">${icon('check', 15)}Saved offline</span>` : ''}</div>
    <div class="deck-actions">
      <button class="button secondary" type="button" data-action="choose" data-code="${clean(code)}">${state.code === code ? 'Continue' : 'Study'}${icon('arrow', 16)}</button>
      ${offline ? '' : `<button class="icon-button save-deck" type="button" data-action="download" data-code="${clean(code)}" aria-label="Save ${clean(name)} offline" title="Save ${clean(name)} offline" ${waiting ? 'disabled' : ''}>${icon(waiting ? 'clock' : 'download', 19)}</button>`}
    </div>
  </article>`;
}

function renderProgress() {
  const { attempts, correct, days } = state.profile;
  const rating = attempts ? `${Math.round(100 * correct / attempts)}%` : '—';
  const week = Array.from({ length: 7 }, (_, index) => {
    const date = new Date();
    date.setDate(date.getDate() - (6 - index));
    const label = date.toLocaleDateString('en', { weekday: 'short' });
    return { label, count: days[dateKey(date)]?.[0] ?? 0 };
  });
  const max = Math.max(DAILY_GOAL, ...week.map(({ count }) => count));
  return `
    ${heading('Your progress', 'See your practice and how many cards you’ve started learning.')}
    <div class="summary-grid">
      <div><span>Cards answered</span><strong>${number(attempts)}</strong></div>
      <div><span>Correct answers</span><strong>${number(correct)}</strong></div>
      <div><span>Accuracy</span><strong>${rating}</strong></div>
    </div>
    <section class="activity-section"><h2>Last 7 days</h2><p>Cards answered each day</p>
      <ol class="week-chart" aria-label="Cards answered in the past seven days">
        ${week.map(({ label, count }, index) => `<li class="${index === 6 ? 'is-today' : ''}" aria-label="${label}, ${count} cards"><span>${number(count)}</span><div class="bar-track"><i style="--bar-height:${Math.round(100 * count / max)}%"></i></div><strong>${label}</strong></li>`).join('')}
      </ol>
    </section>
    <section class="progress-decks"><h2>By language</h2>${state.catalog.map((deck) => {
      const records = Object.values(state.profile.decks[deck.code] ?? {});
      const mastered = records.filter((record) => record[1] >= MASTERED_STAGE).length;
      return `<div>${flag(deck.code)}<strong>${clean(deck.name)}</strong><span>${number(records.length)} seen</span><span>${number(mastered)} mastered</span></div>`;
    }).join('')}<p>A card is marked mastered after seven correct recalls in a row. It still comes back for review.</p></section>`;
}

async function loadJson(path) {
  const response = await fetch(new URL(path, base));
  if (!response.ok) throw new Error(`Could not load ${path}`);
  return response.json();
}

async function getDeck(code) {
  if (decks.has(code)) return decks.get(code);
  const deck = await loadJson(`decks/${code}.json`);
  if (!Array.isArray(deck) || !deck.length) throw new Error('Empty language deck');
  decks.set(code, deck);
  return deck;
}

function loadProfile() {
  const current = readProfile();
  if (current.attempts >= state.profile.attempts) state.profile = current;
}

async function selectLanguage(code, remember = true) {
  if (!state.catalog.some((deck) => deck.code === code)) return;
  if (remember) {
    loadProfile();
    state.profile.language = code;
    persist();
  }
  const request = ++deckRequest;
  state.code = code;
  state.loading = !decks.has(code);
  state.error = '';
  state.card = null;
  state.result = null;
  state.session = 0;
  if (state.loading) render();
  try {
    await getDeck(code);
    if (request !== deckRequest) return;
    state.loading = false;
    pickCard();
  } catch {
    if (request !== deckRequest) return;
    state.loading = false;
    state.error = navigator.onLine ? 'The language pack didn’t load. Try again.' : 'Go online once to open this language pack.';
  }
  render();
  refreshOfflineStatus();
  if (!state.error && navigator.onLine && import.meta.env.PROD && getInstallState().swSupported) {
    downloadDeck(code).then(refreshOfflineStatus).catch(() => {});
  }
}

function pickCard() {
  const { card, isReview } = stats();
  state.card = card;
  state.isReview = isReview;
}

function answerCard(typed) {
  if (!state.card || state.result) return;
  loadProfile();
  const now = Date.now();
  const previous = state.profile.decks[state.code]?.[state.card.id];
  if (previous?.[0] > now) {
    pickCard();
    updatePractice();
    showNotice('This card was already reviewed in another tab.');
    return;
  }
  const correct = isCorrect(typed, state.card.answers);
  const { interval, record } = schedule(previous, correct, now);
  recordAnswer(state.profile, state.code, state.card.id, record, correct, new Date(now));
  persist();
  state.session += 1;
  state.result = { correct, interval, typed };
  updatePractice();
  announce(correct ? `Correct. Review in ${interval}.` : `The answer is ${state.card.answers[0]}. Review in ${interval}.`);
  root.querySelector('.next-button')?.focus({ preventScroll: true });
}

function updatePractice() {
  const content = root.querySelector('#study-card');
  if (!content) return;
  const details = stats();
  content.innerHTML = renderCurrentCard(details);
  root.querySelector('#practice-aside').innerHTML = renderAside(details);
  root.querySelector('.session-meter').outerHTML = sessionMeter();
}

function openDialog(kind, trigger) {
  dialogOpener = trigger;
  if (kind === 'languages') {
    dialog.innerHTML = `<header><h2 id="dialog-title">Study language</h2><button class="icon-button" data-action="close-dialog" type="button" aria-label="Close">${icon('close', 21)}</button></header>
      <div class="language-list">${state.catalog.map((deck) => `
        <button type="button" class="language-option" data-action="choose" data-code="${clean(deck.code)}" ${deck.code === state.code ? 'autofocus' : ''}>
          ${flag(deck.code)}<span><strong>${clean(deck.name)}</strong><small lang="${clean(deck.code)}">${clean(deck.nativeName)}</small></span>
          ${deck.code === state.code ? icon('check', 18) : icon('right', 17)}
        </button>`).join('')}</div>`;
  } else {
    dialog.innerHTML = `<header><h2 id="dialog-title">Install Lonter</h2><button class="icon-button" data-action="close-dialog" type="button" aria-label="Close">${icon('close', 21)}</button></header>
      <div class="install-help">
        <p><strong>iPhone and iPad</strong>Open Lonter in Safari, tap Share, then Add to Home Screen.</p>
        <p><strong>Android</strong>Open the browser menu and choose Install app or Add to Home screen.</p>
        <p><strong>Desktop</strong>Use the install icon in Chrome or Edge. On Mac, Safari also offers File → Add to Dock.</p>
      </div>`;
  }
  dialog.showModal();
}

function choose(code) {
  if (dialog.open) dialog.close();
  if (location.hash !== '#practice') location.hash = 'practice';
  state.page = 'practice';
  if (state.code === code && !state.error) {
    loadProfile();
    state.profile.language = code;
    persist();
    render();
  } else {
    selectLanguage(code);
  }
  root.focus({ preventScroll: true });
}

function speak() {
  if (!('speechSynthesis' in window) || !state.card) {
    showNotice('Pronunciation is unavailable on this device.');
    return;
  }
  const voice = speechSynthesis.getVoices().find(({ lang }) => lang.toLowerCase().startsWith(state.code));
  if (!voice) {
    showNotice('Add a matching speech voice in your device settings to hear this card.');
    return;
  }
  const utterance = new SpeechSynthesisUtterance(state.card.prompt);
  utterance.lang = regions[state.code] ?? state.code;
  utterance.voice = voice;
  utterance.rate = 0.87;
  utterance.onerror = ({ error }) => {
    if (error !== 'canceled' && error !== 'interrupted') showNotice('Pronunciation couldn’t play.');
  };
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}

async function refreshOfflineStatus() {
  await Promise.all(state.catalog.map(async ({ code }) => {
    const available = await isDeckCached(code);
    if (available) savedOffline.add(code);
    else savedOffline.delete(code);
  })).catch(() => {});
  if (state.page === 'library') renderLibraryBody();
}

function renderLibraryBody() {
  if (state.page !== 'library') return;
  const focused = document.activeElement;
  const action = focused?.dataset.action;
  const code = focused?.dataset.code;
  root.innerHTML = renderLibrary();
  if (action === 'download-all' || action === 'download' || action === 'choose') {
    const replacement = [...root.querySelectorAll('[data-action]')].find((element) =>
      element.dataset.action === action && element.dataset.code === code && !element.disabled,
    );
    (replacement ?? root).focus({ preventScroll: true });
  }
}

async function downloadDecks(codes) {
  if (!navigator.onLine) {
    showNotice('Connect to the internet to save a language pack.');
    return;
  }
  const wanted = codes.filter((code) => !savedOffline.has(code) && !downloading.has(code));
  if (!wanted.length) return;
  wanted.forEach((code) => downloading.add(code));
  renderLibraryBody();
  let failed = 0;
  for (const code of wanted) {
    try {
      await downloadDeck(code);
      if (!(await isDeckCached(code))) throw new Error('Cache unavailable');
      savedOffline.add(code);
    } catch {
      failed += 1;
    } finally {
      downloading.delete(code);
    }
  }
  renderLibraryBody();
  if (failed) showNotice('Some language packs couldn’t be saved. Check your connection and try again.');
  else showNotice(wanted.length === 1 ? 'Language pack saved offline.' : 'Language packs saved offline.');
}

async function start() {
  try {
    state.catalog = await loadJson('decks/catalog.json');
    if (!Array.isArray(state.catalog) || !state.catalog.length) throw new Error('Missing language catalog');
    const saved = state.catalog.find(({ code }) => code === state.profile.language);
    const language = saved ?? state.catalog.find(({ code }) => code === 'fr') ?? state.catalog[0];
    await selectLanguage(language.code, false);
  } catch {
    state.loading = false;
    state.error = navigator.onLine ? 'The language library didn’t load. Try again.' : 'Connect once to open the language library.';
    render();
  }
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const { action, code } = button.dataset;
  if (action === 'languages') openDialog('languages', button);
  if (action === 'install') {
    try {
      const { outcome } = await triggerInstallPrompt();
      if (outcome === 'already-installed') {
        showNotice('Lonter is installed on this device.');
        return;
      }
      if (outcome === 'accepted' || outcome === 'dismissed') return;
    } catch {
      // The manual instructions also work when a browser prompt is unavailable.
    }
    openDialog('install', button);
  }
  if (action === 'close-dialog') dialog.close();
  if (action === 'choose') choose(code);
  if (action === 'speak') speak();
  if (action === 'reveal') answerCard('');
  if (action === 'retry') {
    state.loading = true;
    state.error = '';
    render();
    if (state.code) selectLanguage(state.code, false);
    else start();
  }
  if (action === 'download') downloadDecks([code]);
  if (action === 'download-all') downloadDecks(state.catalog.map((deck) => deck.code));
  if (action === 'next' || action === 'continue') {
    state.result = null;
    if (action === 'continue') state.session = 0;
    pickCard();
    updatePractice();
    if (state.session < DAILY_GOAL && !mobile.matches) root.querySelector('#answer')?.focus({ preventScroll: true });
    else root.querySelector('#study-card button')?.focus({ preventScroll: true });
  }
});

document.addEventListener('submit', (event) => {
  if (event.target.id !== 'answer-form') return;
  event.preventDefault();
  const input = event.target.elements.answer;
  if (input.value.trim()) answerCard(input.value.trim());
});

document.querySelector('.skip-link').addEventListener('click', (event) => {
  event.preventDefault();
  root.focus();
});

dialog.addEventListener('click', (event) => {
  if (event.target === dialog) dialog.close();
});
dialog.addEventListener('close', () => {
  if (document.activeElement === document.body && dialogOpener?.isConnected) dialogOpener.focus();
});

window.addEventListener('hashchange', () => {
  const page = getPage();
  if (page === state.page) return;
  state.page = page;
  render();
  if (page === 'library') refreshOfflineStatus();
  root.focus({ preventScroll: true });
  window.scrollTo(0, 0);
});

function refreshProgress() {
  loadProfile();
  if (state.page !== 'practice' || state.loading || state.error) return;
  if (!state.card && !state.result && state.session < DAILY_GOAL) {
    pickCard();
    if (state.card) updatePractice();
  }
  const aside = root.querySelector('#practice-aside');
  if (aside) aside.innerHTML = renderAside(stats());
}

window.addEventListener('online', renderDeviceStatus);
window.addEventListener('offline', renderDeviceStatus);
window.addEventListener('storage', (event) => {
  if (event.key !== STORAGE_KEY) return;
  if (state.page === 'progress') {
    loadProfile();
    render();
  } else refreshProgress();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshProgress();
});
setInterval(() => { if (!document.hidden) refreshProgress(); }, 30_000);

render();
initInstall({ baseUrl: base.href }).then(refreshOfflineStatus).catch(() => {});
subscribeInstall(({ isInstalled }) => {
  for (const button of document.querySelectorAll('[data-action="install"]')) button.hidden = isInstalled;
});
start();
