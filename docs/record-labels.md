# Record labels

Plan, 14 Dec 2026. Steps 1 (catalogue) and 2 (label page and API) built; steps 3–6 not started.

A label page that reads like the artist page. It is built from every label in the files, given an identity and artwork by MusicBrainz, fanart.tv and Wikimedia, and linked from albums, Rays, search, Genre Browse and artist bios. Library navigation stays Artists and Albums.

## What the data says

### The dev library (33,597 tracks)

| | |
|---|---|
| Tracks with a label tag | 93 % (91 % of albums) |
| Distinct label strings | 914; 588 of them on one album |
| After the matching key below | 862 labels, 311 on two or more albums |
| Tracks with a MusicBrainz release / recording id | 94 % / 97 % |
| Albums whose tracks disagree on the label | 63 |
| Values with a separator (`Iboga Records;Psy-Nation`, `Disruptor Records/Columbia`, `CBS/Sony`) | 24 strings, 351 tracks |
| Values run together with no separator (`Interscope RecordsCherrytree RecordsKonichiwa Records`, `BMG Direct Marketing, Inc.Interscope Recordswill.i.am`) | ~15 strings, ~120 tracks |
| Values joined by BOM characters (`Casablanca Records﻿Republic Records﻿…`) or ` - ` (`Roc Nation Records - Overbook Entertainment - …`) | a few |
| Publisher credits in the label tag | 7 strings, 18 tracks: `Songs In The Key Of Knife`, `Kobalt Music Services Ltd.`, `…/Sentric Music/Copyright Control`, `… Sony ATV/EMI / EMI Blackwood Music Inc. obo itself and Negin Songs (BMI)` |
| A ℗ line in the label tag | `℗ 2010 disco:wax/MP1` |
| Largest labels | Columbia, Warner Bros. Records, Atlantic, Sony Music: majors and distributors |
| Bios | plain text, no links; 108 name one of the artist's own labels |

What follows from it:

- `tracks.label` keeps only the first value (`releaseTags.ts` `firstReal`), so multi-frame co-releases are lost today. Values that were joined into one string survive, sometimes with no separator at all, and need splitting.
- Publisher credits are rare but real, and partly mixed into label strings. They are filtered by the rules in section 1, not by dropping whole tags.
- Spelling variants are mostly suffixes and case (`Columbia` / `Columbia Records`, `mau5trap` / `Mau5trap Recordings`). Some look alike but are different labels: territorial branches (`Atlantic Records UK`), groups versus labels (`Warner` / `Warner Music`), renames (`Warner Bros. Records` → `Warner Records`). A name key can only propose those merges; the MusicBrainz label id decides them.
- Recording ids are nearly universal, so ListenBrainz can rank a label's tracks exactly as it ranks an artist's.
- Majors are large and stylistically mixed. Label Radio needs a coherence gate.

### Provider checks (live, 14 Dec 2026)

Labels checked: Anjunadeep, Anjunabeats, Liquicity, mau5trap, Warner Records, Warner Bros. Records, Columbia, plus the unresolved and same-name cases.

| | Anjunadeep | Anjunabeats | Liquicity | mau5trap | Warner Records | Warner Bros. | Columbia |
|---|---|---|---|---|---|---|---|
| MBID via one owned release (`inc=labels`) | yes | yes | yes | no label on the release; one exact search hit | yes | yes | yes |
| MusicBrainz facts (type, area, founded, links) | yes | yes | yes | yes (label code) | yes | yes | yes (label code) |
| MusicBrainz founders | Above & Beyond | Above & Beyond | Maduk, Maris Goudzwaard | deadmau5 (+ recording contracts) | — | — | many positions, few relevant |
| Owner / imprint relations | owned by Anjunabeats | owns Anjunadeep, Anjunachill, … | owns Galacy, Ridmic | owned by Create Music Group | imprint of Warner Records Inc. | imprint | 7 holdings and imprints |
| fanart.tv logo | 404 | white | 404 | white | white | colour + white | white |
| Commons logo (MusicBrainz `logo` link or Wikidata P154) | — | — | — | yes | yes | yes | yes |
| English Wikipedia summary | — | 296 chars | 171 chars | 298 chars | (on the Warner Bros. item) | 221 chars | 615 chars |
| Last.fm "artist" bio by the same name | the label (742 chars) | the duo, wrong | the label (279 chars) | empty | — | — | three bands, wrong |

- **MBID through a release** worked for 6 of 7. It failed where the release's MusicBrainz entry has no label (mau5trap; Lofi Records, Good Looking Records, Sony Music). It also fails where the tag and MusicBrainz name the label differently: the files say `Atlantic Records UK`, MusicBrainz says `Atlantic`.
- **Search** helps only with one exact hit. `Lofi Records` and `Good Looking Records` each have two same-name labels; `Avenue` has none.
- **Logos**: 5 of 7. fanart.tv's are mostly white-only. The independent electronic labels (Anjunadeep, Liquicity) have none anywhere, so a hero without a logo is the normal case, not the edge case. MusicBrainz `logo` links also point at imgur and fandom; only Wikimedia Commons is used.
- **Descriptions**: Wikipedia for 5 of 7, short (170–615 characters). MusicBrainz facts and links for all 7.
- **Artist → label (Wikidata P264)**: 9 of 12 sampled library artists have it, and all 20 values checked resolve to a MusicBrainz label id.
- **Same name**: `Kygo` is both a library artist and a MusicBrainz label. Two entities, two pages.
- **Rate limits**: MusicBrainz answered 503 at a 1.1-second spacing. All label work goes through `mbFetch`'s throttle and retry.
- **Last.fm** has no label entity, but labels that release under their own name have an "artist" entry (`last.fm/music/Liquicity`).
  - **Bios**: for Liquicity and Anjunadeep the bio describes the label, and Anjunadeep's is the only description any provider has. The same lookup returns the wrong entity for Anjunabeats (the duo), Columbia (three bands), Kygo (the producer) and Monstercat (the YouTube channel), and an empty bio for mau5trap and Good Looking Records.
  - **Images**: all placeholders.
  - **Top tracks**: mostly DJ mixes and channel uploads; 0–6 of the top 20 are in the library.

  Usable for descriptions only, behind the checks in section 2.
- **Not a provider**: TheAudioDB has no label data.

## Decisions

- **Labels work with no providers connected.** Everything except the enrichment comes from the files: label pages, Popular in your library's fallback (hidden, as on artist pages), Releases, Artists on these releases, Genres and styles, links from albums, Rays, search and Genre Browse, Play and Label Radio. Without providers a label has no logo, description, founders or MusicBrainz-confirmed merges, and the page shows nothing in their place: no empty sections, no "connect a provider" prompts.
- **Every label in the files is kept.** Every value from every file, split where several were joined, becomes a label with its own page, whatever its size. The only exceptions:
  - publisher credits (section 1);
  - "no label" values: the existing `[no label]` list plus `self-released` and `not on label`.
- **Nothing is lost.** The raw tag value is stored next to what Norsona made of it, so a filter or a split can be reviewed and undone.
- **Files decide which releases belong to a label.** Providers give identity, artwork, facts and relations; they never add a release to a label or take one away.
- **"Popular in your library" works exactly as on the artist page**: the admin's "Popular tracks" provider order, the same component, the same heading, the same rules, hidden when no provider has data.
- **Bio links come from relations, not text.** A label is linked because MusicBrainz, Wikidata or the owned catalogue connects that artist to it (section 4).
- **Hero art**: there are no provider banners. The hero uses owned release artwork. The logo is the only provider image.
- **No artist-versus-label review.** A same-name artist and label are two pages. The review queue handles label splits, merges and publisher calls instead.

## 1. Identity and catalogue

**Schema**: migration `0002 record labels` in `server/database/schemaMigrations.ts` (additive; needs sign-off before it reaches prod). Built in step 1:

- `tracks.labels`: every label value as tagged (`NULL` until the file is read again at `ORIGIN_READ_VERSION` 6, `'{}'` for none). `tracks.label` stays: the first label, for the album card, Rays and older clients.
- `tracks.label_credits_from` / `label_credits_version`: the values and the rules (`LABEL_PARSER_VERSION`) a track's credits were built from. The sync rebuilds a track when either differs, so no write path has to remember to.
- `labels`: id (uuid), name (the spelling on most releases), match_key (unique), created_at.
- `track_label_credits`: track_id, position, raw (as tagged), part, outcome (`label` | `publisher` | `no-label`), rule (`tag` | `split` | `unsure-split` | `rights-society` | `publisher-name` | `no-label` | `review`), label_id (exactly when outcome is `label`), catalog_number (only when the file has one label). Keyed by track id, so moves and renames (#78) keep it; a deleted track takes its credits.
- `label_name_decisions`: match_key → outcome, optionally label_id (a merge), source (`review` | `musicbrainz`). Calls that override the rules, kept across rescans. Step 3 (MusicBrainz merges) and step 6 (review) write them; the sync already applies them.

Added in later steps: `mbid`, `mbid_source`, type, area, dates, label code, links, logo and description on `labels` (step 3); `label_relations` (step 3); `artist_labels` (step 4); `label_name_decisions.parts` (a name split into labels), `labels.mb_suggestion` and `label_review_decisions` (step 6).

**Reading the tags** (`utils/releaseTags.ts`; the pure parser and its tests in `shared/labelCredits.ts`):

1. Read every value of the label tag, not the first. A NUL between values is a separator: dropping it, as the old reader did, is what ran names together ("Interscope RecordsCherrytree Records"). `ORIGIN_READ_VERSION` 6 re-reads every file once in the background. Until then a track's credits come from `tracks.label`, so labels work before the re-read finishes.
2. Clean each value: strip BOM and NUL characters (used as separators), a leading `℗`/`©`/`(P)`/`(C)` with its year, and surrounding whitespace.
3. Mark whole publisher credits: a value carrying a performing-rights society in brackets (`(BMI)`, `(ASCAP)`, `(SESAC)`, `(PRS)`, `(SOCAN)`, `(GEMA)`, `(SACEM)`, `(KODA)`, `(STIM)`, `(APRA)`, `(TONO)`, `(JASRAC)`), the word `obo`, `administered by` or `admin by` is a publisher credit. It is stored with outcome `publisher` and not split.
4. Split the rest into parts:
   - on `;`, NUL, BOM and `/`;
   - on ` - ` when both sides look like label names (a label suffix or a known label key);
   - where a label suffix (`Records`, `Recordings`, `Entertainment`, `Group`, `Inc.`, `LLC`, `Ltd.`, `Corporation`) runs straight into the next name (`RecordsCherrytree`, `Inc.Interscope`, `Recordswill.i.am`).

   - where names run together with no label word between them (`AristaJive`, `EpicSony Music`, `IslandDef Jam Recordings`), at case changes, when every piece is a label the library already knows or a plain name ending in a label word, and at least one is known. The library's own labels are the dictionary (`labelDictionary`): names with no case change inside, plus whole single-label values that don't split into those, so `DreamWorks Records` and `LaFace Records` stay names. From the files alone.

   Parts shorter than two characters are discarded. A piece that still looks like two names (`Konvict MuZikUpfront Megatainment`) is kept whole with rule `unsure-split` for review. Once step 3 knows a release's MusicBrainz label-info, it can confirm or correct a split.
5. Mark publisher parts:
   - a part matching `publishing`, `music publishing`, `copyright control`, `Chappell`, `Sony/ATV` / `Sony ATV`, `EMI Blackwood`, `Kobalt Music`, `Sentric Music`, or `songs of …`;
   - a part that resolves to a MusicBrainz label of type `Publisher`, `Rights Society` or `Manufacturer` (pressing plants such as Sony DADC).

   Such a part gets outcome `publisher`. Distributors, holdings and record clubs (`Universal Music A/S`, `BMG Direct Marketing, Inc.`) are labels in the files and are kept.
6. Mark "no label" values (the existing `NO_LABEL` list, plus `self-released`, `not on label` and `not on label (… self-released)`) with outcome `no-label`.
7. Keep the catalogue number paired with the label when the file has one label.

Publisher names that no rule catches (`Songs In The Key Of Knife`) surface in review: a label whose only releases also carry a publisher credit, or whose MusicBrainz type is `Publisher`, is proposed as a publisher. The answer is kept in `label_name_decisions` and survives rescans.

**Matching key**: lowercase, NFKD, strip punctuation and the suffixes Records, Recordings, Inc, LLC, Ltd, Limited. Territory and corporate words (UK, US, Music, Entertainment, Group) stay. The same key means the same label automatically. Anything looser goes to review.

**MusicBrainz identity**, one call per label, not per release, through `mbFetch`:

1. Take one owned release with a MusicBrainz id (`inc=labels`); the label-info entry whose name matches the key gives the MBID.
2. Otherwise, a label search with exactly one exact-key hit gives it, marked `search`.
3. Otherwise the label stays unresolved: it works from the files alone, and review can set the MBID by hand.

Keys that share an MBID merge through `label_name_decisions` (source `musicbrainz`). A tag that MusicBrainz names differently (`Atlantic Records UK` vs `Atlantic`) is never reassigned. It is proposed in review.

Labels on two or more releases resolve in the slow background (311 in the dev library, about 6 minutes of calls, then cached for good). The rest resolve the first time their page opens. The album page's existing recording-places call (`musicbrainz.ts:96`) adds `+labels` and fills ids at no extra cost.

**The sync** (`services/labelCatalogue.service.ts`): `syncLabelCredits` rebuilds the credits of stale tracks in batches of 1,000, each batch in one transaction with its tracks locked, so a scan writing the same track waits. It then names each label by its most common spelling and deletes labels no track credits any more. `scheduleLabelSync` (debounced, at most a minute behind) runs it at start, after a scan's metadata phase, after each batch of the background re-read, and after `purgeOrphanedEntities`.

**One membership query** (`LABEL_MEMBERSHIP_SQL` in `server/database/labels.ts`) feeds every section, count, playback and radio seed: a track belongs to a label when one of its credits is that label. Step 1 ships `getLabelSummary`, `getLabelTrackIds` (catalogue order: newest release first, then release, disc, track) and `getTrackLabels`. Step 5 adds the genre and style narrowing (`labelMembership(labelId, params, filter)`, the same rule Genre Browse counts by). Catalogue cache invalidation covers credits and decisions.

**Step 1 on the dev library** (35,397 tracks, 14 Dec 2026):
- First sync: 4.6 s, 872 labels, 354 of them on two or more releases, 33,048 tracks with a label. A sync with nothing to do: 17 ms.
- Run-together strings split, and spellings merged (`Columbia` / `Columbia Records`, `Dim Mak Inc` / `Dim Mak Records`, `EMI-Medley` written with two different hyphens).
- 5 publisher credits filtered, 1 unsure split left for review.
- The largest label's 2,592 track ids read in 76 ms.

## 2. Enrichment

New items in Settings → Metadata → Overview (`shared/metadataProviders.ts`, `ProviderOrderEditor`), asked in the admin's order:

| Item | Providers (default order) | What it gives |
|---|---|---|
| Label logo | fanart.tv (`/v3/music/labels/{mbid}`, `musiclabel`), Wikimedia Commons (the MusicBrainz `logo` link, else Wikidata P154; rendered through `Special:FilePath?width=…`) | The logo |
| Label info | MusicBrainz (label `inc=url-rels+label-rels+artist-rels+aliases`), Wikipedia (summary through the Wikidata sitelink), Last.fm (description only, checked) | Type, area, founded/dissolved, label code, official links, ownership and imprints, founders, description |

- MusicBrainz, fanart.tv, Wikimedia and Wikipedia are keyed by MBID or by the Wikidata id MusicBrainz links, so a same-name artist can't leak in through them.
- **Last.fm** is looked up by name (`artist.getInfo`, `autocorrect=0`, through `lastFmProKey()`). It is asked only when no provider above it gave a description. Its bio is used only when all three hold:
  1. Last.fm's name equals the label's name or one of its spellings in the files (exact, case aside).
  2. The bio's first sentence defines its subject as a label: "{name} is a/an … (record) label" (Liquicity, Anjunadeep pass; Anjunabeats "is Jono Grant and…", Columbia "There are at least three bands…", Monstercat "is a YouTube channel" fail).
  3. No library artist has that name, unless MusicBrainz links that artist to the label as its founder or as the artist's personal label.

  It is shown as "Text from Last.fm" with the link. Its images, tags and top tracks are not used for labels. A rejected bio is stamped and not asked again for 90 days.
- **Logo colour**: fanart.tv logos are mostly white-only, and Commons logos are often black or coloured. At fetch time the server records whether a logo is monochrome (one colour over transparency).
  - A monochrome logo is drawn as a CSS mask in the text colour, so it reads in both themes.
  - A colour logo is shown as is; fanart.tv's `colour` variant is preferred when there is one.
- **Caching**: like `artists.hero_images`, 90 days, with the provider and source id stored with each asset. A provider without the asset is stamped and asked again after 90 days.
- The page renders the catalogue at once and enrichment fills in. The hero keeps its geometry while it loads.
- Wikimedia requests go out under Norsona's existing client name, the same as MusicBrainz requests.

## 3. The label page

`/library/label/:id`, optional `?genre=` / `?style=`. Shares the artist page's hero, typography, controls, track rows, release cards and responsive behaviour. Extract what's needed from `ArtistDetail.tsx` (hero shell, popular-tracks section, release grid) into shared components. Artist-only data (credits, similar artists, bios, artist popularity calls) stays in the artist loader. LabelDetail asks only for what it shows.

| Order | Section | Behaviour |
|---|---|---|
| Hero | Name, Record label, logo, actions | Designed first without a logo, the common case for independent labels: the name as the title over `FadedHeroImage` of owned release artwork. With a logo, the logo is fitted whole in the identity area (aspect and transparency kept), and the name remains as text. Label Radio, Play and Links, as on the artist page (Radio greyed out when the gate refuses; no Shuffle since the follow-up below). An active genre or style shows here with All releases to clear it. |
| 1 | Popular in your library | Same as the artist page (below). Hidden when no provider has data. |
| 2 | Releases | Owned releases newest first: cover, title, album artist. A compilation counts once. Opens the album page. |
| 3 | Artists on these releases | Track performers in the shown catalogue, ranked by distinct releases. |
| 4 | About {label} | `AboutCard`: description, type/area/founded, label code, official links. "Part of …" (owner) and "Formerly …" (rename). Owned labels and imprints that are in the library. "Founded by …" linking to artists in the library. Positions such as A&R or producer are left out. Omitted when empty. |
| 5 | Genres and styles | `StyleProfileSection` over the label's tracks, linking into Genre Browse. |

**Popular in your library for a label**: generalise `popularTracks.service.ts` so `getPopularTracks` takes a list of library tracks instead of an artist name, plus `labelLibraryTracks(labelId, filter)`.
- ListenBrainz ranks the label's recording ids. Up to 3 batches of 1,000 per label. Counts are shared with artist pages through `recording_popularity` and kept 30 days.
- Last.fm has no label method, and its same-name "artist" top tracks are mostly mixes and channel uploads (0–6 of 20 in the library), so it's skipped for labels.
- If the admin's list has only Last.fm, the section is hidden, as it is on an artist page without data.
- Rows show the credited performer.

**Label Radio**: `scoredMix` with the label tracks' sound centroid (`imputeEffNetCentroid`) and the label's style profile as target styles. The label's own tracks seed it and related owned music from any label follows. Shown only when the label's styles are coherent enough. Calibrate the cut-off on the test library: Liquicity, Good Looking Records, Deadbeats, DAYS like NIGHTS and Lofi Records should pass, while Columbia and Sony Music should fail. With a genre or style filter, seeds come from the filtered set.

**Play** uses the whole eligible catalogue (filter included), fetched as ids from the server, not only the loaded page.

## 4. Labels in bios and About cards

Links come from relations stored in `artist_labels`:

1. **Owned catalogue**: the labels of the artist's own releases (`release`).
2. **MusicBrainz**: add `label-rels` to the existing artist lookup (`musicbrainz.ts:48`), which costs no extra call. Keep recording contracts with years, label founder, owner and personal label. Drop staff positions.
3. **Wikidata**: P264 (record label) for library artists with a Wikidata link. A value counts only when it resolves to a label Norsona knows by MBID (Wikidata P966). It is fetched with the artist's other metadata and cached 90 days.

On the artist page:

- The "About {artist}" card gets a **Labels** block: label names as links with relation and years ("Anjunadeep", "Liquicity (founder)"), owned-catalogue labels first. It appears whether or not the bio mentions them.
- Inside the bio text, a label is linked only when it is in that artist's relation set. The text is used to place a link the relations already justify, never to find one. A name with no relation stays plain text, as does any name that matches more than one related label.
- The label page's About card links back the other way: founders and contracted artists go to their artist pages when the artist is in the library.

## 5. Discovery and playback links

- **Album page**: each label in At a glance links to its page. A co-release links every label.
- **Rays**: each label in the Release card links. A **The label** card goes in In context when the label has another owned release: the count of other releases, and the label's logo or, without one, its initials. Never a release cover: on that card it reads as the album.
- **Genre Browse**: a Labels section after Albums and Artists on genre and style pages. Ranked by distinct matching releases, with the top 12 shown and Show all for the rest. No minimum size.
- **Filters**: the URL carries the genre or style, so the overview, Play, Shuffle and Radio follow it. Back, refresh and All releases behave predictably.
- **Search**: label names and their spellings in the files in the preview and full results, typed Record label. Opt-in for API clients through the type list. A same-name artist and label are two results and two pages.
- **Playback**: the queue, Cast, remote and listening history credit the performer, never the label.

## 6. API and clients

All listener routes under `/api/v1`:

- `GET /labels/:id` (identity, counts, logo, info, active filter)
- `GET /labels/:id/releases`, `/artists`, `/tracks` (cursor pages, offset-based like Browse), `/play` (Play and Shuffle: up to 500 full tracks, `?shuffle=true` a random sample; ids alone would cost every client a second round trip), `/popular`, `/styles`
- `POST /labels/:id/radio`
- Label references `{id, name}` on album `details.release.labels`, Rays `release.labels`, artist About `labels`, and genre/style detail `labels`. Existing fields stay.
- OpenAPI, generated types, `docs/API.md`, Mintlify docs.
- Subsonic: send OpenSubsonic `recordLabels` on albums.

## 7. Delivery, one PR each

1. **Catalogue** (branch `feat/label-catalogue`):
   - migration 0002;
   - `shared/labelCredits.ts` with tests built from the strings found in the dev library (separators, run-together names, BOM, ℗ lines, publisher credits);
   - the library dictionary and matching key;
   - the sync with `tracks.label` as the fallback, `ORIGIN_READ_VERSION` 6;
   - the membership query and three reads.

   No UI. Schema sign-off before it reaches prod.
2. **Label page and API**:
   - v1 routes;
   - shared components extracted from ArtistDetail;
   - LabelDetail with the no-logo hero, Popular in your library, Releases, Artists, Genres and styles;
   - links from the album page and the Rays Release card;
   - Subsonic `recordLabels`.

   Built 14 Dec 2026 (branch `feat/label-page`, on top of step 1):
   - `/library/label/:id`: the name over the faded cover of its newest release, "Record label · N releases · N artists · N tracks", then Play, Shuffle, Popular in your library, Releases, Artists on these releases, and Genres and styles.
   - `PopularTracksSection` is shared with the artist page.
   - Queues play as the label (queue source `label`), so the now-playing title opens the label page.
   - Every label in At a glance and the Rays Release card links to its page.
   - Not yet: no About card or logo (step 3), and no genre or style filter (step 5, with its first use).

   On the dev library: every read takes under 100 ms. Sony Music (2,592 tracks) reads its summary in 48 ms and its style profile in 83 ms. Liquicity's first Popular request (one ListenBrainz call, 297 recordings) took 0.4 s, then 7 ms from the stored counts.
3. **Identity and enrichment**: MusicBrainz label ids (background plus lazy), the Label logo and Label info provider items, monochrome logo detection, the About card with ownership and renames.

   Built 14 Dec 2026 (branch `feat/label-identity`, on top of step 2; migration 0003 adds the identity columns and `label_relations`):
   - **Ids** (`labelEnrichment.service.ts`): as in section 1. The background job runs after each label sync, one label at a time with a second's pause. A label MusicBrainz doesn't answer for (it sheds load with 503s) is skipped and asked again on the next run; three failures in a row pause the job for 15 minutes. A merge writes a `musicbrainz` name decision into the label with more releases (or the one review gave an id), so it survives rescans, and `GET /labels/:id/about` answers `movedTo` for the label merged away; the page follows it.
   - **About** (`GET /labels/:id/about`): MusicBrainz first, once per label, then Wikidata for the Wikipedia title and Commons logo, Wikipedia's summary, Last.fm with the three checks, fanart.tv. Kept 90 days; a provider that fails is asked again next time without losing what is kept. Shown only for providers on the admin's lists.
   - **Logo colour**: "monochrome" means at least 5 % transparent and at least 97 % of the solid pixels colourless and one tone (90 % dark or 90 % light). fanart.tv's own `white` tag can't be trusted (Anjunabeats' "white" logo is black). Logos are fetched only from assets.fanart.tv and Wikimedia's hosts, over https, up to 5 MB.
   - **The page**: the logo sits top right in the hero, out of the layout, so the hero doesn't move when it arrives. The About card follows Artists on these releases, with the logo (or the newest cover) as its picture, At a glance (kind, area, dates, label code), the description with its source, Part of (owners today), Formerly / Now called, Founded by, Its labels in your library, and Links.
   - Different from the plan:
     - MusicBrainz is asked for the id whenever it is switched on. Label info's MusicBrainz entry decides only whether its facts are shown.
     - Publisher detection by MusicBrainz type (section 1, rule 5) waits for review (step 6): a type alone never changes credits.
     - Founders include artists whose personal label it is.
     - Artists' recording contracts are stored in `label_relations` for step 4, not shown.
   - On a copy of the dev library, with MusicBrainz shedding about a third of requests:
     - The background job checked 92 labels in 8 minutes (about 5 s each with retries; all 349 would take about half an hour) and found 88 ids, 86 from a release and 2 by search.
     - The four it left unresolved (Geffen Records, Elektra, Warner Records, Atlantic Records UK) have several MusicBrainz labels of that name or a different spelling; review handles them.
     - No merges: the library's spellings already merge by key.
     - The first About took 0.8–9.4 s, every later one 0–1 ms.
     - Anjunabeats: Wikipedia text, a monochrome fanart.tv logo, owned by Involved Group, Anjunadeep as its imprint, Above & Beyond linked as founder.
     - Anjunadeep: Last.fm's text passed the checks.
     - Warner Bros. Records: shows its 2019 rename to Warner Records, with the colour logo.
     - Kygo: Last.fm's bio of the DJ was turned down.
4. **Bios**: `artist_labels` from catalogue, MusicBrainz and Wikidata, the Labels block, relation-scoped links in bio text, links back from the label page.

   Built 14 Dec 2026 (branch `feat/label-bios`, on top of step 3; migration 0004 adds `artist_labels` and two read times on `artists`):
   - `GET /api/v1/artists/:id/labels` (`artistLabels.service.ts`) merges the labels of the artist's own releases with the library labels the providers relate it to, matched by MusicBrainz id:
     - MusicBrainz: founder, personal label and recording contract. One lookup (`inc=label-rels+url-rels`) when the page asks and nothing is kept. The artist page's metadata lookup, the tag backfill and the video links lookup now ask `label-rels` too and keep the relations, so the lookup is mostly free.
     - Wikidata: the item MusicBrainz links, P264 with its start and end years, each value resolved to MusicBrainz label ids through P966. Two requests, the second only when there are labels.
     - Each is kept 90 days. A failure keeps what is stored and is asked again next time.
   - Artist page: a Labels block in "About {artist}" with pills ("Founder · Liquicity", "Own label · Kygo", "Signed 1982–1994 · Sire Records"), and label links in the bio. A name is linked only when it belongs to exactly one label in that set, at its first mention, and not inside a longer proper name ("Ultra Music Festival", "Anjunabeats Volume One"). The artist's own name is never a link.
   - The label's About card links back: founders from either side, and "Signed artists in your library" (contracts on the label's or the artist's entry, Wikidata's record label; the first 12 by name, then how many more).
   - Different from the plan:
     - The owned catalogue isn't stored in `artist_labels`. It is read from the credits on each request, so it never goes stale.
     - Only labels in the library are shown. MusicBrainz lists many publishing companies as labels an artist founded (Bob Dylan's Dwarf Music, Big Sky Music), and Wikidata lists companies (Live Nation): kept in `artist_labels`, shown only once a release in the library carries them.
     - Wikidata's record labels are shown under Label info's Wikipedia entry, MusicBrainz's under its MusicBrainz entry.
     - "Records" is added to a plain name for matching bio text ("Columbia" → "Columbia Records"), never to a company name ("Sony Music", "Ultra Records, LLC").
   - On a copy of the dev library, five artists:
     - Maduk's bio links Hospital Records and Liquicity Records; Above & Beyond's links Anjunabeats ("their own record label, Anjunabeats").
     - Madonna: Wikidata's Sire matched the library's "Sire Records" by MusicBrainz id, signed 1982–1994.
     - Bob Dylan: his library releases are on Sony labels; Wikidata's Columbia and MusicBrainz's publishing companies stay out.
     - Anjunabeats' About card now links Above & Beyond as founder and signed artist.
     - A first request took 1.5–5 s while MusicBrainz was shedding load.
5. **Discovery and radio**: Genre Browse Labels with the filtered URL, the Rays label card, Search, Label Radio with its coherence gate.

   Built 14 Dec 2026 (branch `feat/label-discovery`; no migration):
   - **Filter**: `?genre=` or `?style=` (a style wins) on every label route and on the page's address. It narrows the counts, Releases, Artists, Popular, Play, Shuffle and Radio. The hero shows the style and its genre as a pill, with All releases, which replaces the address so Back doesn't return to the filter. An unknown genre or style answers 400 `INVALID_LABEL_FILTER`; the page then opens the whole label. About and Genres and styles stay the label's own.
   - **Genre Browse**: a Labels section after Artists on genre and style pages, each label with the cover of its newest release there and how many releases. `labels` (first 12) and `labelCount` on the genre and style detail; `GET /browse/labels` for Show all. Rock ranks its 309 labels in 105 ms on the dev library, Drum n Bass its 135 in 28 ms.
   - **Rays**: a "The label" card in In context after the artist, for each of the track's labels with another release: "N other releases in your library", the newest one's cover, and the label's genres and styles. Since 14 Dec 2026 the picture is the label's logo (when its page has read one and its provider is on the Label logo list), else its initials (`labelInitials`: "Good Looking Records" → GL); never a release cover.
   - **Search**: `?types=artist,album,track,label` on `/search` and `/search/ranked` (default without labels, so older clients see nothing new), `labelLimit` on `/search`. A label is found by its name or its match key, which covers the spellings in the files ("Columbia Records" finds Columbia) and names review merged in. The preview lists them as Record labels, the results page as "Record label". A same-name artist is a result of its own.
   - **Label Radio** (`POST /labels/:id/radio`, `labelRadio.service.ts`): about 13 % of the label's own tracks (at least 3, one version of each song) spread through, then `scoredMix` around the label's sound and its strongest styles, from any label. Not saved as a playlist; queued as radio, so the queue reads "Liquicity radio". `radioAvailable` on `GET /labels/:id` says whether it is offered.
   - Different from the plan:
     - The gate measures sound, not styles: the mean cosine distance of the label's analysed tracks (EffNet embeddings) to their centroid, at most 0.25 with at least 5 analysed tracks. On the dev library the five independent labels measure 0.12–0.16, focused larger labels (Anjunabeats, Ultra, mau5trap, Kontor, Erased Tapes) 0.20–0.21, and majors 0.27 (Sony BMG) to 0.37 (Sony Music; Columbia 0.35). Style shares were tried first and failed: majors tag Pop and Rock widely enough to look coherent. One query, 58 ms for Sony Music, kept 5 minutes.
     - The sound target is the average of a random 24 of the label's analysed tracks' embeddings and 8D vectors, not `imputeEffNetCentroid`: the label has real sound to average.
     - With a filter, the gate measures the filtered tracks: Columbia's five Drum n Bass tracks have a radio (0.14), Columbia as a whole doesn't.
   - On a copy of the dev library: Liquicity Radio (30 tracks) took 195 ms, with Liquicity, Good Looking, Hospital, Med School and Smooth N Groove tracks. Search for "liquic" ranks Liquicity the label first; "columbia records" finds Columbia and its sub-labels.
   - Found on the way, for review (step 6): some files run two labels together without a separator the parser knows ("Columbia,Legacy", "RCARCA Victor", "AtlanticGrand Hustle", "IslandZTT"). They are labels of their own today.
6. **Review**: a Labels kind in Settings → Library entities (`useReviewQueue`), each entry with a preview, reversible for 30 days and kept across rescans:
   - split proposals;
   - merge proposals MusicBrainz can't confirm;
   - tag-versus-MusicBrainz name differences;
   - publisher calls, both ways ("This is a publisher" / "This is a label").

   Built 14 Dec 2026 (branch `feat/label-review`, migration 0005):
   - **Where**: Settings → Library entities → Labels, on the same queue as Artists and Genres (`LabelEntitiesTab`, `LabelReviewEntry`). Server: `services/labelReview.service.ts`, admin routes `/api/library/label-reviews` (list, `preview?key=`, `decide`, `decisions`, `decisions/:id/undo`), like the artist reviews.
   - **The questions**:
     - *One label, or several?* A name that splits into labels the library already has, at a comma, " - " or a case change: "Columbia,Legacy", "BMGRCA", "AtlanticGrand Hustle", "Bite This!Deadbeats". Never at a plain space ("RCA Victor", "Universal Motown" are labels) or a hyphen ("EMI‐Medley"), and never for a label MusicBrainz knows by that name. A name the parser kept whole as unsure ("GoodGroove") is asked too.
     - *One label under two names?* Spellings whose name words agree once company and territory words are set aside ("Yo-Yo Records" / "YoYo Records", "Elektra Entertainment" / "Elektra", "Atlantic Records UK" / "Atlantic"), unless MusicBrainz knows both. The smaller name is asked about, against the one MusicBrainz knows, else the plainest name.
     - *The label MusicBrainz names?* When a release's label-info names its one label under another name, `noteReleaseLabels` keeps that as `labels.mb_suggestion` (never applied on its own). If a library label has that id, the answer is one label or two; otherwise whether the label is that MusicBrainz label, which then gives it the id (`mbid_source` `review`).
     - *A label or a publisher?* MusicBrainz types it Publisher or Rights Society, or every one of its tracks also carries a publisher credit.
     - *A publisher or a label?* A publisher credit by name ("Kobalt Music Services Ltd.") on a release with no other label.
   - **Answers** are name decisions by match key (source `review`), which the sync applies, so they hold across rescans: a split is `parts` on the name's decision; a merge points every name of the label at the other; a publisher call sets the outcome. A label is named by its own spellings first, so names merged into it never rename it.
   - **Preview**: each answer's label pages before and after (removed, new, changed: release counts and the releases that join or leave), computed with the sync's own plan (`planTrackCredits`) over the tracks the answer touches, so the preview is what happens.
   - **Undo**: every answer, also "keep as it is", is logged in `label_review_decisions` with the name decisions before and after and the tracks it touched. Undo puts them back for 30 days and the question is asked again. A later answer about the same names has to be undone first. An answer once given isn't asked again.
   - On a copy of the dev library (906 labels): 45 questions in 240 ms: 8 joined names, 36 spellings, 1 publisher credit. A preview takes about 250 ms. Splitting "Columbia,Legacy", merging "Asylum Records UK" into "Asylum Records" and calling Kobalt a label each took 0.3 s, each undo under 0.1 s.
   - Different from the plan: no publisher questions on the dev library yet, since MusicBrainz types are read with a label's About card and none is a publisher. No questions for names joined by a plain space ("Rhino Atlantic"): most such names are one label.

8. **Follow-up: the page's actions, and one meaning of "popular".** Built 14 Dec 2026 (branch `feat/label-page-actions`, migration 0006):
   - **Labels on the artist page are names, not tags**: the About card's Labels block is a list like Members, each label a link with its tie as a quiet note ("Anjunabeats (founder) · Ultra · Maverick (signed 1992–2004)"), no longer tag pills (`labelRelationNote` replaces `labelPillText`).
   - **Actions as on the artist page**: Radio (round, greyed out with the reason when the label has no sound of its own), Play {label}, and a **Links** button. Shuffle is gone (`/play?shuffle=true` stays for apps). The About card no longer lists links: the official site first, one per site, sit in the Links menu (`HeroLinksMenu`, shared with the artist page; `labelLinks` in `utils/labelAbout.ts`).
   - **Popular, defined once** (`shared/popularity.ts`, for artist and label pages): a song's score is the share of its artist's listeners who played it, times the artist's size (log of its listeners up to a cap). A smaller artist's hit, played by most of their listeners, ranks among a big artist's songs that few of theirs play; on an artist page it is simply most listeners first.
     - Guards per provider (Last.fm counts are about twenty times ListenBrainz's): a song with fewer than 500 Last.fm / 10 ListenBrainz listeners goes after every song with enough; an artist's audience counts as at least 5,000 / 100, so a handful of listeners can't be "everyone"; size stops growing at 3 million / 150,000 listeners.
     - The artist's audience: Last.fm's listeners as stored on the artist, ListenBrainz's from `POST /1/popularity/artist` (no token, 1,000 a call, kept 30 days in `artist_popularity`, migration 0006), else the most listeners any of its songs here has.
   - **Labels follow the admin's Popular tracks order too**: Last.fm by artist (the label's 30 artists with the most tracks, their top 50 each, matched by title, kept 30 days), ListenBrainz by recording as before. One version of each song, and at most three songs per artist while other artists have songs left (then a fourth each, and so on). The section's counts say Last.fm plays or ListenBrainz listens, as on artist pages.
   - On a copy of the dev library: Liquicity, Columbia and Anjunabeats rank in 13–43 ms from stored counts. The first Last.fm read of a label takes about 7 s (30 artists at Last.fm's pace), then 30 days from the store. Columbia's ListenBrainz list now opens with The Outfield's "Your Love" and Men at Work's "Down Under" ahead of Adele's "Rolling in the Deep"; Anjunabeats shows OceanLab, Above & Beyond and Ben Böhmer instead of ten OceanLab songs.

TASKS.md gets an entry per PR as each starts and ends.

## 8. Verification

- **Parser**: every odd string from the dev library as a test case. All separators and run-together names split. Every publisher credit is marked `publisher` and none of the 914 real labels is. `℗ 2010 disco:wax/MP1` becomes two labels.
- **Data**:
  - co-releases (multi-frame and joined), the 63 mixed-edition albums, missing tags;
  - same-name artist and label (`Kygo`);
  - MBID merges (`Columbia` / `Columbia Records`), branches kept apart (`Atlantic Records UK`), renames shown and not merged;
  - rescans and moves keeping credits and review decisions.
- **Scale**: the label queries on `scripts/library-scale` at 100k tracks; the Columbia-sized label paged; Play over 2,000+ ids.
- **Providers**: each one missing, slow, 503 or 404; the page renders the catalogue first every time.
- **Last.fm check**: Anjunadeep and Liquicity get their Last.fm text. Anjunabeats, Columbia, Kygo and Monstercat get none. With no Last.fm Pro key, nothing is asked.
- **Playback**: a filtered label page, a track row, Shuffle and Label Radio each use the intended track set, locally, on Cast and from a remote device.
- **Visual**: artist and label pages side by side, desktop and phone, both themes. No logo (Anjunadeep, Liquicity), white logo (Anjunabeats), colour logo (Warner Bros.), slow logo. Logos never cropped, white logos visible in light theme, titles readable, no empty placeholders.
- **End to end**: open Liquicity from Maduk's About card, an album credit, Rays, Search and Drum n Bass. All reach the same label page. The Drum n Bass path keeps its filter. A Maduk track played from any of them credits Maduk in the player and history.

## Not doing

- Label banners from providers, artwork uploads.
- Filling missing labels from MusicBrainz: the files decide membership.
- Matching label names across all bio prose.
- TheAudioDB as a label source (no label data). Last.fm images, tags or top tracks for labels.
- Logos from imgur or fandom links in MusicBrainz.
- A Labels tab in library navigation.
