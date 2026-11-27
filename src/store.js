import { dateKey } from './study.js';

export const STORAGE_KEY = 'lonter.v1';

function emptyProfile() {
  return { language: null, decks: {}, days: {}, attempts: 0, correct: 0 };
}

export function readProfile(storage = globalThis.localStorage) {
  try {
    const profile = JSON.parse(storage.getItem(STORAGE_KEY));
    if (profile && typeof profile === 'object') return { ...emptyProfile(), ...profile };
  } catch {
    // Practice stays available when storage is blocked or unreadable.
  }
  return emptyProfile();
}

export function saveProfile(profile, storage = globalThis.localStorage) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(profile));
    return true;
  } catch {
    return false;
  }
}

export function recordAnswer(profile, language, id, record, correct, date = new Date()) {
  const day = dateKey(date);
  const count = profile.days[day]?.[0] ?? 0;
  const hits = profile.days[day]?.[1] ?? 0;
  profile.decks[language] ??= {};
  profile.decks[language][id] = record;
  profile.days[day] = [count + 1, hits + Number(correct)];
  profile.attempts += 1;
  profile.correct += Number(correct);
}
