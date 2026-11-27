# Lonter

Lonter is an offline language-learning app for translating words, expressions, and sentences into English. It comes with 30,072 cards across French, Spanish, German, Italian, Polish, and Portuguese.

[Open Lonter](https://omarti1.github.io/lonter/) · [Watch the showcase](https://github.com/Omarti1/lonter/releases/latest) · [Language data and credits](public/decks/SOURCES.md)

## How practice works

1. Choose a study language in the header or open a pack from the Library.
2. Type the English translation and check it. Lonter accepts the alternatives in the card’s answer key and ignores differences in case, punctuation, and common contractions.
3. A correct answer schedules the card after 1 hour, then 4 hours, 1 day, 3 days, and progressively longer intervals on subsequent correct recalls.
4. A miss shows the translation and schedules a retry in 1 hour. You can also choose **I don’t know** to reveal the answer and schedule the same retry.

Due reviews take priority over new cards. The Progress screen shows practice totals and marks a card as mastered after seven consecutive correct recalls. Mastered cards keep returning on a longer schedule.

## Install and study offline

- **Windows, macOS, or Linux:** Open Lonter in Chrome or Edge and use the browser’s install icon or menu. Safari on supported Macs also has **File → Add to Dock**.
- **Android phones and tablets:** Open the browser menu and select **Install app** or **Add to Home screen**.
- **iPhone or iPad:** Open Lonter in Safari and choose **Share → Add to Home Screen**.

Open the app online once to load its interface. In **Library**, choose **Save all offline**, or use the download button on an individual pack. Wait until the pack says **Saved offline**. Practice schedules and progress are stored in the current app or browser profile. Clearing its site data will remove them.

## Run locally

```sh
npm ci
npm run dev
```

To test the production build and offline behavior:

```sh
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

`npm run preview` serves the production build. The browser test serves the same build on an ephemeral port under a nested path, matching the way GitHub Pages hosts project sites.

## Deck data

The warm-up cards are followed by translations derived from the Tatoeba corpus. The deck sources document links to the data licenses, attribution files, and regeneration instructions.
