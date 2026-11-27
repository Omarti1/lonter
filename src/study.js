const HOUR = 60 * 60 * 1000;

export const INTERVALS = [
  ['1 hour', HOUR],
  ['4 hours', 4 * HOUR],
  ['1 day', 24 * HOUR],
  ['3 days', 3 * 24 * HOUR],
  ['7 days', 7 * 24 * HOUR],
  ['14 days', 14 * 24 * HOUR],
  ['30 days', 30 * 24 * HOUR],
  ['60 days', 60 * 24 * HOUR],
  ['120 days', 120 * 24 * HOUR],
  ['240 days', 240 * 24 * HOUR],
  ['365 days', 365 * 24 * HOUR],
];

export const DAILY_GOAL = 10;
export const MASTERED_STAGE = 7;

const expanded = {
  "i'm": 'i am', "you're": 'you are', "we're": 'we are', "they're": 'they are',
  "it's": 'it is', "that's": 'that is', "what's": 'what is', "there's": 'there is',
  "he's": 'he is', "she's": 'she is', "who's": 'who is', "here's": 'here is',
  "i've": 'i have', "you've": 'you have', "we've": 'we have', "they've": 'they have',
  "i'll": 'i will', "you'll": 'you will', "he'll": 'he will', "she'll": 'she will',
  "they'll": 'they will', "we'll": 'we will', "can't": 'cannot', "won't": 'will not',
  "don't": 'do not', "doesn't": 'does not', "didn't": 'did not', "isn't": 'is not',
  "aren't": 'are not', "wasn't": 'was not', "weren't": 'were not', "haven't": 'have not',
  "hasn't": 'has not', "hadn't": 'had not', "shouldn't": 'should not',
  "wouldn't": 'would not', "couldn't": 'could not', "mustn't": 'must not',
  "let's": 'let us',
};

export function normalizeAnswer(text) {
  return text.normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’ʼ]/gu, "'")
    .replace(/\b[a-z]+('[a-z]+)+\b/gu, (word) => expanded[word] ?? word)
    .replace(/\bcan\s+not\b/gu, 'cannot')
    .replace(/[^\p{L}\p{N}']/gu, ' ')
    .replace(/(^|\s)'+|'+(?=\s|$)/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function isCorrect(typed, answers) {
  const answer = normalizeAnswer(typed);
  return Boolean(answer && answers.some((candidate) => normalizeAnswer(candidate) === answer));
}

export function schedule(previous, correct, now = Date.now()) {
  const stage = correct ? Math.min((previous?.[1] ?? 0) + 1, INTERVALS.length) : 0;
  const [interval, milliseconds] = INTERVALS[Math.max(0, stage - 1)];
  const record = [now + milliseconds, stage, (previous?.[2] ?? 0) + 1, (previous?.[3] ?? 0) + Number(correct)];
  return { record, interval };
}

export function nextCard(cards, records, now = Date.now()) {
  let firstNew;
  let firstDue;
  let earliest = Infinity;
  let nextReview = Infinity;
  let due = 0;
  let seen = 0;
  let mastered = 0;

  for (const card of cards) {
    const record = Object.hasOwn(records, card.id) ? records[card.id] : undefined;
    if (!record) {
      firstNew ??= card;
      continue;
    }

    const [timestamp, stage] = record;
    seen += 1;
    mastered += Number(stage >= MASTERED_STAGE);
    if (timestamp <= now) {
      due += 1;
      if (timestamp < earliest) {
        firstDue = card;
        earliest = timestamp;
      }
    } else {
      nextReview = Math.min(nextReview, timestamp);
    }
  }

  return {
    card: firstDue ?? firstNew,
    isReview: Boolean(firstDue),
    due,
    seen,
    mastered,
    nextReview: Number.isFinite(nextReview) ? nextReview : null,
  };
}

export function dateKey(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
}

export function until(timestamp, now = Date.now()) {
  if (timestamp <= now) return 'now';
  const minutes = Math.ceil((timestamp - now) / 60_000);
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.ceil(minutes / 60);
  if (hours < 24) return `in ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  const days = Math.ceil(hours / 24);
  return `in ${days} ${days === 1 ? 'day' : 'days'}`;
}
