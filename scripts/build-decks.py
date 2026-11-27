#!/usr/bin/env python3
"""Build Lonter translation decks from Tatoeba (https://tatoeba.org).

Reproducible pipeline, Python 3.9+ standard library only:

    python -I scripts/build-decks.py                 # download (cached) + build
    python -I scripts/build-decks.py --cache DIR     # choose download cache
    python -I scripts/build-decks.py --offline       # reuse cached files only

Outputs (all under public/decks/):
    <code>.json               deck: [{id, prompt, answers, kind}]
    catalog.json              [{code, name, nativeName, count}]
    attribution/<code>.tsv    per-card Tatoeba sentence IDs, authors, licence
    manifest.json             input files (URL, bytes, sha256, Last-Modified)

Cards = curated warmups (scripts/build-decks.warmup.json) followed by
Tatoeba sentence pairs (target language -> directly linked English
translations). Card IDs are "<code>-w<NN>" for warmups and
"<code>-t<tatoebaSentenceId>" for Tatoeba cards, so they stay stable across
rebuilds as long as the source sentence exists.
"""
from __future__ import annotations

import argparse
import bz2
import csv
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import unicodedata
import urllib.request
from email.utils import parsedate_to_datetime
from pathlib import Path

BASE = "https://downloads.tatoeba.org/exports/per_language"
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "decks"
WARMUP = Path(__file__).resolve().parent / "build-decks.warmup.json"

LANGS = [
    # code, tatoeba iso-639-3, English name, native name
    ("es", "spa", "Spanish", "Español"),
    ("fr", "fra", "French", "Français"),
    ("de", "deu", "German", "Deutsch"),
    ("it", "ita", "Italian", "Italiano"),
    ("pl", "pol", "Polish", "Polski"),
    ("pt", "por", "Portuguese", "Português"),
]

TARGET_PER_LANG = 5000      # Tatoeba cards per language (warmups added on top)
QUOTA = {"word": 300, "phrase": 1700}   # max per kind; sentences fill the rest
MAX_PROMPT_CHARS = 70
MAX_PROMPT_WORDS = 12
MAX_ANSWERS = 8

# Sentences carrying any of these tags (case-insensitive) are dropped.
BAD_TAG_PREFIXES = ("@",)            # @change, @check, @needs native check, @delete ...
BAD_TAG_ALLOW = {"@ok"}
BAD_TAGS = {
    "old orthography", "archaic", "obsolete", "vulgar", "offensive", "nsfw",
    "sexual", "sex", "profanity", "swearing", "insult", "slur", "drugs",
    "violence", "suicide", "racism", "religion", "bible", "poetry", "proverb",
    "chengyu", "dialect", "regional", "slang", "misspelling", "wrong",
    "unnatural", "ungrammatical", "not a sentence",
}
BAD_TAG_SUBSTR = ("bib", "biblia", "bible", "quran", "koran", "vulgar", "obscen",
                  "insult", "nsfw", "sex")

UA = "lonter-deck-builder/1.0 (+https://tatoeba.org/downloads)"

# --------------------------------------------------------------------------- io


def fetch(rel: str, cache: Path, offline: bool, manifest: dict) -> Path:
    url = f"{BASE}/{rel}"
    dest = cache / rel.replace("/", "__")
    if not dest.exists():
        if offline:
            sys.exit(f"missing cached file {dest} (offline mode)")
        tmp = dest.with_suffix(dest.suffix + ".part")
        for attempt in range(4):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": UA})
                with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
                    expected = int(r.headers.get("Content-Length") or -1)
                    lm = r.headers.get("Last-Modified")
                    while chunk := r.read(1 << 20):
                        f.write(chunk)
                if expected >= 0 and tmp.stat().st_size != expected:
                    raise IOError(f"short read {tmp.stat().st_size}/{expected}")
                bz2.BZ2File(tmp).read(1)      # sanity check: valid bzip2
                tmp.replace(dest)
                if lm:
                    ts = parsedate_to_datetime(lm).timestamp()
                    os.utime(dest, (ts, ts))
                break
            except Exception as e:  # noqa: BLE001
                print(f"  retry {attempt + 1} {url}: {e}", file=sys.stderr)
                time.sleep(2 * (attempt + 1))
        else:
            sys.exit(f"download failed: {url}")
    data = dest.read_bytes()
    manifest[rel] = {
        "url": url,
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "lastModified": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(dest.stat().st_mtime)),
    }
    print(f"  {rel}: {len(data):,} bytes")
    return dest


def rows(path: Path):
    # Tatoeba TSVs are unquoted; \N marks NULL.
    with bz2.open(path, "rt", encoding="utf-8", newline="") as f:
        for line in f:
            yield line.rstrip("\n").split("\t")


# ------------------------------------------------------------------ text utils

WORD_RE = re.compile(r"[^\W\d_]+(?:['’\-][^\W\d_]+)*", re.UNICODE)


def nfc(s: str) -> str:
    s = unicodedata.normalize("NFC", s)
    s = s.replace(" ", " ").replace(" ", " ").replace("’", "'")
    return re.sub(r"\s+", " ", s).strip()


def word_count(s: str) -> int:
    return len(WORD_RE.findall(s))


def kind_of(s: str) -> str:
    n = word_count(s)
    return "word" if n <= 1 else "phrase" if n <= 3 else "sentence"


def clean_answer(s: str) -> str:
    s = nfc(s)
    return re.sub(r"\s*\.+$", "", s) if not s.endswith("...") else s


def key(s: str) -> str:
    return re.sub(r"[^\w']+", " ", s.casefold()).strip()


BAD_CHARS = re.compile(r"[0-9()\[\]{}<>/\\@#%&*_=+|~^$€£\"«»„“”]")


def prompt_ok(s: str) -> bool:
    if not (2 <= len(s) <= MAX_PROMPT_CHARS):
        return False
    if BAD_CHARS.search(s):
        return False
    w = word_count(s)
    return 1 <= w <= MAX_PROMPT_WORDS


def answer_ok(s: str) -> bool:
    return 1 <= len(s) <= 120 and not BAD_CHARS.search(s) and word_count(s) >= 1


def tag_bad(tag: str) -> bool:
    t = tag.strip().casefold()
    if t in BAD_TAG_ALLOW:
        return False
    if t.startswith(BAD_TAG_PREFIXES) or t in BAD_TAGS:
        return True
    return any(x in t for x in BAD_TAG_SUBSTR)


def stable_hash(n: int) -> int:
    return int.from_bytes(hashlib.sha256(str(n).encode()).digest()[:8], "big")


# ---------------------------------------------------------------------- build


def load_lang_meta(iso: str, cache: Path, offline: bool, manifest: dict):
    """sentences {id: (text, user)}, bad-tagged ids, CC0 ids, native users."""
    sent = {}
    for r in rows(fetch(f"{iso}/{iso}_sentences_detailed.tsv.bz2", cache, offline, manifest)):
        if len(r) >= 4 and r[1] == iso:
            sent[int(r[0])] = (nfc(r[2]), r[3] if r[3] not in ("\\N", "") else "(no owner)")
    bad = set()
    good = set()
    for r in rows(fetch(f"{iso}/{iso}_tags.tsv.bz2", cache, offline, manifest)):
        if len(r) >= 2:
            sid = int(r[0])
            if tag_bad(r[1]):
                bad.add(sid)
            elif r[1].strip().casefold() == "ok":
                good.add(sid)
    cc0 = set()
    for r in rows(fetch(f"{iso}/{iso}_sentences_CC0.tsv.bz2", cache, offline, manifest)):
        if r and r[0].isdigit():
            cc0.add(int(r[0]))
    native = set()
    for r in rows(fetch(f"{iso}/{iso}_user_languages.tsv.bz2", cache, offline, manifest)):
        if len(r) >= 3 and r[0] == iso and r[1] == "5" and r[2] != "\\N":
            native.add(r[2])
    return sent, bad, good, cc0, native


def build(cache: Path, offline: bool) -> None:
    manifest: dict = {}
    warm = json.loads(WARMUP.read_text(encoding="utf-8"))

    print("English side")
    eng, eng_bad, _eng_good, eng_cc0, eng_native = load_lang_meta("eng", cache, offline, manifest)

    (OUT / "attribution").mkdir(parents=True, exist_ok=True)
    catalog = []
    for code, iso, name, native_name in LANGS:
        print(f"{code} ({iso})")
        sent, bad, good, cc0, native = load_lang_meta(iso, cache, offline, manifest)

        links: dict[int, list[int]] = {}
        for r in rows(fetch(f"{iso}/{iso}-eng_links.tsv.bz2", cache, offline, manifest)):
            if len(r) >= 2:
                s, e = int(r[0]), int(r[1])
                if s in sent and e in eng:
                    links.setdefault(s, []).append(e)

        # group candidates by normalized prompt (Tatoeba has near-duplicates)
        groups: dict[str, dict] = {}
        for sid in sorted(links):
            text, user = sent[sid]
            if sid in bad or not prompt_ok(text):
                continue
            ans = []
            max_words = 2 * word_count(text) + 2
            # native-English contributions first, then oldest id first
            for eid in sorted(set(links[sid]), key=lambda e: (eng[e][1] not in eng_native, e)):
                if eid in eng_bad:
                    continue
                a = clean_answer(eng[eid][0])
                # question prompts need question answers and vice versa
                if (answer_ok(a) and word_count(a) <= max_words
                        and a.endswith("?") == text.endswith("?")):
                    ans.append((eid, a))
            if not ans:
                continue
            g = groups.setdefault(key(text), {"sid": sid, "text": text, "user": user,
                                              "ans": [], "srcs": [], "score": 0})
            g["srcs"].append(sid)
            g["ans"].extend(ans)
            g["score"] = max(g["score"], (2 if user in native else 0) + (2 if sid in good else 0))

        cands = []
        warm_keys = {key(w[0]) for w in warm[code]}
        for k, g in groups.items():
            if k in warm_keys:
                continue
            seen, answers, eids = set(), [], []
            for eid, a in g["ans"]:
                if key(a) not in seen:
                    seen.add(key(a))
                    answers.append(a)
                    eids.append(eid)
            g["answers"], g["eids"] = answers[:MAX_ANSWERS], eids[:MAX_ANSWERS]
            g["score"] += min(len(answers), 3)          # more accepted answers = friendlier grading
            g["kind"] = kind_of(g["text"])
            cands.append(g)

        # Selection per kind by score (native author, "OK" tag, answer count);
        # ties broken by a stable hash of the source id. Words and phrases are
        # capped by QUOTA, sentences fill the remainder.
        ranked = sorted(cands, key=lambda c: (-c["score"], stable_hash(c["sid"])))
        chosen = []
        for k in ("word", "phrase"):
            chosen += [c for c in ranked if c["kind"] == k][:QUOTA[k]]
        chosen += [c for c in ranked if c["kind"] == "sentence"][: TARGET_PER_LANG - len(chosen)]
        chosen.sort(key=lambda c: (word_count(c["text"]), len(c["text"]), c["sid"]))

        deck, attrib = [], []
        for i, (prompt, answers, kind) in enumerate(warm[code], 1):
            cid = f"{code}-w{i:02d}"
            deck.append({"id": cid, "prompt": nfc(prompt), "answers": [nfc(a) for a in answers], "kind": kind})
            attrib.append([cid, "", "", "", "", "curated (Lonter project)"])
        for c in chosen:
            cid = f"{code}-t{c['sid']}"
            deck.append({"id": cid, "prompt": c["text"], "answers": c["answers"], "kind": c["kind"]})
            # all merged source sentences are credited (their translations feed `answers`)
            srcs = c["srcs"]
            all_cc0 = all(s in cc0 for s in srcs) and all(e in eng_cc0 for e in c["eids"])
            lic = "CC0 1.0" if all_cc0 else "CC BY 2.0 FR"
            attrib.append([cid, ",".join(map(str, srcs)), ",".join(sent[s][1] for s in srcs),
                           ",".join(map(str, c["eids"])),
                           ",".join(eng[e][1] for e in c["eids"]), lic])

        validate(code, deck)
        write_json(OUT / f"{code}.json", deck)
        with open(OUT / "attribution" / f"{code}.tsv", "w", encoding="utf-8", newline="") as f:
            w = csv.writer(f, delimiter="\t", lineterminator="\n", quoting=csv.QUOTE_MINIMAL)
            w.writerow(["card_id", "tatoeba_sentence_ids", "authors", "tatoeba_english_ids",
                        "english_authors", "license"])
            w.writerows(attrib)
        catalog.append({"code": code, "name": name, "nativeName": native_name, "count": len(deck)})
        kinds = {k: sum(1 for d in deck if d["kind"] == k) for k in ("word", "phrase", "sentence")}
        print(f"  -> {len(deck)} cards {kinds} (pool {len(cands)})")

    write_json(OUT / "catalog.json", catalog)
    write_json(OUT / "manifest.json", {
        "source": "Tatoeba per-language exports",
        "builtAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "files": dict(sorted(manifest.items())),
    })


def validate(code: str, deck: list) -> None:
    ids = set()
    prompts = set()
    assert deck, code
    for d in deck:
        assert set(d) == {"id", "prompt", "answers", "kind"}, d
        assert isinstance(d["id"], str) and re.fullmatch(rf"{code}-(w\d\d|t\d+)", d["id"]), d
        assert d["id"] not in ids, f"duplicate id {d['id']}"
        ids.add(d["id"])
        assert isinstance(d["prompt"], str) and d["prompt"] == d["prompt"].strip() and d["prompt"], d
        assert key(d["prompt"]) not in prompts, f"duplicate prompt {d['prompt']}"
        prompts.add(key(d["prompt"]))
        assert isinstance(d["answers"], list) and 1 <= len(d["answers"]) <= MAX_ANSWERS, d
        assert all(isinstance(a, str) and a.strip() == a and a for a in d["answers"]), d
        assert len({key(a) for a in d["answers"]}) == len(d["answers"]), f"dup answers {d}"
        assert d["kind"] in ("word", "phrase", "sentence"), d


def write_json(path: Path, obj) -> None:
    if isinstance(obj, list):   # one record per line: compact yet diff-friendly
        body = ",\n".join(json.dumps(x, ensure_ascii=False, separators=(",", ":")) for x in obj)
        text = "[\n" + body + "\n]\n"
    else:
        text = json.dumps(obj, ensure_ascii=False, indent=1) + "\n"
    path.write_bytes(text.encode("utf-8"))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cache", type=Path, default=Path(tempfile.gettempdir()) / "lonter-tatoeba-cache")
    ap.add_argument("--offline", action="store_true")
    a = ap.parse_args()
    a.cache.mkdir(parents=True, exist_ok=True)
    print(f"cache: {a.cache}")
    build(a.cache, a.offline)


if __name__ == "__main__":
    main()
