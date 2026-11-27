# Language pack sources

Each pack contains 5,012 cards. The first 12 are curated Lonter warm-ups. The remaining 5,000 are derived from source-language entries and their directly linked English translations in the [Tatoeba downloads](https://tatoeba.org/en/downloads).

Lonter selects and groups short, deduplicated prompts, filters them using corpus metadata, and stores a set of accepted English translations for each. Each corpus card retains its source sentence IDs and contributor names in the accompanying attribution file. To open an original sentence, append its ID to `https://tatoeba.org/en/sentences/show/`.

| Pack | Cards | Attribution |
| --- | ---: | --- |
| Spanish | 5,012 | [Spanish contributors](attribution/es.tsv) |
| French | 5,012 | [French contributors](attribution/fr.tsv) |
| German | 5,012 | [German contributors](attribution/de.tsv) |
| Italian | 5,012 | [Italian contributors](attribution/it.tsv) |
| Polish | 5,012 | [Polish contributors](attribution/pl.tsv) |
| Portuguese | 5,012 | [Portuguese contributors](attribution/pt.tsv) |

Tatoeba material is available under [CC BY 2.0 France](https://creativecommons.org/licenses/by/2.0/fr/), with public-domain entries marked [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The license field in the TSV identifies the source terms. Tatoeba and the named contributors are credited for the original text. Lonter's grouping, selection, and conversion into flashcards are adaptations.

## Rebuild

Run `python -I scripts/build-decks.py` from the repository root with Python 3.9 or newer. The script downloads the current Tatoeba export data, or uses cached inputs. Add `--cache DIR --offline` to rebuild from an existing local mirror. [The input manifest](manifest.json) records the URLs, checksums, and modification dates used for this release.
