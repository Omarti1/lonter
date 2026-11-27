# Deck sources and credits

Lonter's decks (`es`, `fr`, `de`, `it`, `pl`, `pt`) contain 5,012 cards each:
12 hand-written warmup cards followed by 5,000 sentence pairs from Tatoeba.

## Tatoeba sentence pairs (cards with IDs `<code>-t<number>`)

- **Source** is [Tatoeba](https://tatoeba.org), a collaborative database of
  sentences and translations. We used the per-language exports at
  <https://downloads.tatoeba.org/exports/per_language/>, snapshot of
  2026-11-21. `manifest.json` lists every input file with its URL, byte size,
  SHA-256 and Last-Modified date.
- **License** is [Creative Commons Attribution 2.0 France (CC BY 2.0 FR)](https://creativecommons.org/licenses/by/2.0/fr/deed.en).
  Tatoeba also releases some sentences under CC0 1.0. This snapshot has no
  card whose source sentence and English translations are all CC0, so every
  Tatoeba card is treated as CC BY 2.0 FR.
- Sentences and translations © their Tatoeba contributors,
  used under CC BY 2.0 FR. `attribution/<code>.tsv` credits every card: the
  Tatoeba sentence IDs, the contributor usernames, the English translation IDs
  and their contributors, and the license. To see any sentence and its author
  on Tatoeba, open `https://tatoeba.org/sentences/show/<id>`. "(no owner)"
  marks sentences that currently have no owner on Tatoeba.
- Lonter adapted the source material in these ways.
  - We selected and filtered the pairs.
  - We normalised whitespace, apostrophes and Unicode (NFC).
  - We removed the final period from English answers.
  - When several Tatoeba sentences have the same text, we merged them into one
    card, which combines all their translations as accepted answers.
  - We assigned each card a kind. The labels are `word` (1 word), `phrase` (2–3 words) and
    `sentence` (4 or more words).
- Each card's `prompt` is the original sentence. Its `answers` are the English
  sentences directly linked to it on Tatoeba (at most 8).

## Curated warmup cards (IDs `<code>-w01` … `<code>-w12`)

The original Lonter warmups appear first in each deck.

| Pack | Attribution |
| --- | --- |
| Spanish | [Spanish contributors](attribution/es.tsv) |
| French | [French contributors](attribution/fr.tsv) |
| German | [German contributors](attribution/de.tsv) |
| Italian | [Italian contributors](attribution/it.tsv) |
| Polish | [Polish contributors](attribution/pl.tsv) |
| Portuguese | [Portuguese contributors](attribution/pt.tsv) |

## Reproducing the decks

```
python -I scripts/build-decks.py [--cache DIR] [--offline]
```

The script uses only the Python standard library. It downloads the Tatoeba
files (with retries and checks for size and bzip2 integrity), filters them
and checks every deck. With the same inputs it gives the same output
byte for byte (`manifest.json` changes only its `builtAt` timestamp). The
warmup cards are in `scripts/build-decks.warmup.json`.

The script keeps a pair only if it meets all of these rules:

- The prompt is 70 characters or shorter and has 1–12 words.
- The prompt and answers contain no digits, brackets, quotation marks or
  symbols.
- The sentence has no Tatoeba tag that marks it for review or as unsuitable:
  any tag starting with `@` (such as `@change`, `@check` or
  `@needs native check`), or tags such as `old orthography`, `vulgar`, Bible
  sources, `proverb` and `slang`.
- An answer is a question only when the prompt is a question.
- An answer has at most 2 × (words in the prompt) + 2 words.

From the remaining pairs it picks the best 300 words, 1,700 phrases and 3,000
or more sentences. A pair ranks higher when a native speaker wrote it, when it
has an `OK` tag and when it has more English answers. Ties are broken by a
stable hash of the Tatoeba ID. Each deck is sorted from short to long.

Tatoeba data is edited by its community, so a later rebuild will use newer
data and may change some cards. A card's ID stays the same as long as its
source sentence still exists.
