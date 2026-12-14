import { isNoLabelValue, labelDictionary, labelMatchKey, parseLabelCredits, type LabelCredit } from './labelCredits';

// The label strings below were found in a 33,597-track library (14 Dec 2026).
const labels = (credits: LabelCredit[]) => credits.filter((c) => c.outcome === 'label').map((c) => c.part);
const publishers = (credits: LabelCredit[]) => credits.filter((c) => c.outcome === 'publisher').map((c) => c.part);

describe('parseLabelCredits', () => {
  it('keeps a single label as tagged', () => {
    expect(parseLabelCredits(['Anjunadeep'])).toEqual([{ raw: 'Anjunadeep', part: 'Anjunadeep', outcome: 'label', rule: 'tag' }]);
  });

  it('keeps every value of a multi-value tag', () => {
    expect(labels(parseLabelCredits(['Iboga Records', 'Psy-Nation']))).toEqual(['Iboga Records', 'Psy-Nation']);
  });

  it('splits on semicolons and slashes', () => {
    expect(labels(parseLabelCredits(['Iboga Records;Psy-Nation']))).toEqual(['Iboga Records', 'Psy-Nation']);
    expect(labels(parseLabelCredits(['Disruptor Records/Columbia']))).toEqual(['Disruptor Records', 'Columbia']);
    expect(labels(parseLabelCredits(['CBS/Sony']))).toEqual(['CBS', 'Sony']);
    expect(labels(parseLabelCredits(['Interscope / Streamline']))).toEqual(['Interscope', 'Streamline']);
    expect(labels(parseLabelCredits(['Right Hand Music Group, LLC/RCA Records']))).toEqual(['Right Hand Music Group, LLC', 'RCA Records']);
    const split = parseLabelCredits(['Chess Club/RCA Victor']);
    expect(split.map((c) => c.rule)).toEqual(['split', 'split']);
    expect(split.every((c) => c.raw === 'Chess Club/RCA Victor')).toBe(true);
  });

  it('keeps a slash between single letters inside a name', () => {
    expect(labels(parseLabelCredits(['Universal Music A/S']))).toEqual(['Universal Music A/S']);
  });

  it('splits BOM- and NUL-joined values', () => {
    expect(labels(parseLabelCredits(['Casablanca Records\uFEFFRepublic Records\uFEFFSchool Boy Records\uFEFFSpinnin’ Records'])))
      .toEqual(['Casablanca Records', 'Republic Records', 'School Boy Records', 'Spinnin’ Records']);
    expect(labels(parseLabelCredits(['Ninja Tune\u0000Big Dada']))).toEqual(['Ninja Tune', 'Big Dada']);
    expect(parseLabelCredits(['Ninja Tune\u0000Big Dada'])[0].raw).toBe('Ninja Tune;Big Dada');
  });

  it('splits names run together after a label ending', () => {
    expect(labels(parseLabelCredits(['Interscope RecordsCherrytree RecordsKonichiwa Records'])))
      .toEqual(['Interscope Records', 'Cherrytree Records', 'Konichiwa Records']);
    expect(labels(parseLabelCredits(['BMG Direct Marketing, Inc.Interscope Recordswill.i.am'])))
      .toEqual(['BMG Direct Marketing, Inc.', 'Interscope Records', 'will.i.am']);
    expect(labels(parseLabelCredits(['Bad Boy EntertainmentEST19XXInterscope Records'])))
      .toEqual(['Bad Boy Entertainment', 'EST19XXInterscope Records']);
    expect(labels(parseLabelCredits(['Zomba Label GroupVolcano RecordsTool Dissectional'])))
      .toEqual(['Zomba Label Group', 'Volcano Records', 'Tool Dissectional']);
  });

  it('marks names that still look run together for review, and keeps them', () => {
    const credits = parseLabelCredits(['Universal RecordsStreet Records CorporationUniversal MotownIsland Records GroupKonvict MuZikUpfront Megatainment']);
    expect(labels(credits)).toEqual(['Universal Records', 'Street Records Corporation', 'Universal MotownIsland Records Group', 'Konvict MuZikUpfront Megatainment']);
    expect(credits.find((c) => c.part === 'Universal MotownIsland Records Group')?.rule).toBe('unsure-split');
    // Short runs are names.
    expect(parseLabelCredits(['LaFace Records'])[0].rule).toBe('tag');
  });

  describe('with the library\'s labels', () => {
    const library = [
      'Arista', 'Jive', 'Epic', 'Sony Music', 'Polydor', 'Fiction', 'Island', 'Def Jam Recordings', 'Universal',
      'Liquicity', 'Chillhop Music', 'Columbia', 'DreamWorks Records', 'LaFace Records', 'BlasterfexxOficial',
      'Def Jam RecordingsSRP RecordsBMG Direct', 'Handprint Entertainment', 'Universal Motown', 'disco:wax', 'Warner Music Denmark',
      // Run together themselves: they don't teach a name.
      'AristaJive', 'EpicSony Music',
    ];
    const knownKeys = labelDictionary(library);

    it('learns names, not run-together values', () => {
      expect(knownKeys.has(labelMatchKey('DreamWorks Records'))).toBe(true);
      expect(knownKeys.has(labelMatchKey('BlasterfexxOficial'))).toBe(true);
      expect(knownKeys.has(labelMatchKey('BMG Direct'))).toBe(true);
      expect(knownKeys.has(labelMatchKey('AristaJive'))).toBe(false);
      expect(knownKeys.has(labelMatchKey('EpicSony Music'))).toBe(false);
    });

    it('splits names run together with no label word between them', () => {
      expect(labels(parseLabelCredits(['AristaJive'], { knownKeys }))).toEqual(['Arista', 'Jive']);
      expect(labels(parseLabelCredits(['EpicSony Music'], { knownKeys }))).toEqual(['Epic', 'Sony Music']);
      expect(labels(parseLabelCredits(['PolydorFiction'], { knownKeys }))).toEqual(['Polydor', 'Fiction']);
      expect(labels(parseLabelCredits(['IslandDef Jam RecordingsUniversal'], { knownKeys }))).toEqual(['Island', 'Def Jam Recordings', 'Universal']);
      expect(labels(parseLabelCredits(['LiquicityChillhop Music'], { knownKeys }))).toEqual(['Liquicity', 'Chillhop Music']);
      expect(labels(parseLabelCredits(['UniversalFlamingo Records'], { knownKeys }))).toEqual(['Universal', 'Flamingo Records']);
      expect(labels(parseLabelCredits(['EpicBMG DirectHandprint Entertainment'], { knownKeys }))).toEqual(['Epic', 'BMG Direct', 'Handprint Entertainment']);
      expect(labels(parseLabelCredits(['disco:waxWarner Music Denmark'], { knownKeys }))).toEqual(['disco:wax', 'Warner Music Denmark']);
      expect(labels(parseLabelCredits(['Universal RecordsStreet Records CorporationUniversal MotownIsland Records Group'], { knownKeys })))
        .toEqual(['Universal Records', 'Street Records Corporation', 'Universal Motown', 'Island Records Group']);
    });

    it('keeps names it knows whole', () => {
      expect(parseLabelCredits(['DreamWorks Records'], { knownKeys })).toEqual([{ raw: 'DreamWorks Records', part: 'DreamWorks Records', outcome: 'label', rule: 'tag' }]);
      expect(parseLabelCredits(['BlasterfexxOficial'], { knownKeys })[0].rule).toBe('tag');
      expect(labels(parseLabelCredits(['DreamWorks RecordsNewnoize'], { knownKeys }))).toEqual(['DreamWorks Records', 'Newnoize']);
    });

    it('never splits off a bare label word', () => {
      expect(labels(parseLabelCredits(['ColumbiaMusic'], { knownKeys }))).toEqual(['ColumbiaMusic']);
    });
  });

  it('splits " - " lists only when every side looks like a label', () => {
    expect(labels(parseLabelCredits(['Roc Nation Records - Overbook Entertainment - Madison Gate Records - RCA Records'])))
      .toEqual(['Roc Nation Records', 'Overbook Entertainment', 'Madison Gate Records', 'RCA Records']);
    expect(labels(parseLabelCredits(['Armada Music - Armind']))).toEqual(['Armada Music - Armind']);
    expect(labels(parseLabelCredits(['Armada Music - Armind'], { knownKeys: new Set(['armind']) }))).toEqual(['Armada Music', 'Armind']);
  });

  it('takes the label out of a ℗ line', () => {
    expect(labels(parseLabelCredits(['℗ 2010 disco:wax/MP1']))).toEqual(['disco:wax', 'MP1']);
    expect(labels(parseLabelCredits(['(P) 1999 Warp Records']))).toEqual(['Warp Records']);
  });

  it('marks a publisher credit naming a rights society, obo or administered by as a whole', () => {
    const raw = 'Songs In The Key Of Knife/ Sony ATV/EMI / EMI Blackwood Music Inc. obo itself and Negin Songs (BMI)';
    expect(parseLabelCredits([raw])).toEqual([{ raw, part: raw, outcome: 'publisher', rule: 'rights-society' }]);
    expect(parseLabelCredits(['Some Songs administered by Big Co'])[0].outcome).toBe('publisher');
  });

  it('marks publisher names among the pieces and keeps the labels', () => {
    const credits = parseLabelCredits(['Songs In The Key Of Knife/Sentric Music/Copyright Control']);
    expect(labels(credits)).toEqual(['Songs In The Key Of Knife']);
    expect(publishers(credits)).toEqual(['Sentric Music', 'Copyright Control']);
    expect(publishers(parseLabelCredits(['Kobalt Music Services Ltd.']))).toEqual(['Kobalt Music Services Ltd.']);
    expect(publishers(parseLabelCredits(['Songs In The Key Of Knife/ Kobalt Music']))).toEqual([]);
    expect(publishers(parseLabelCredits(['Sony/ATV Music Publishing']))).toEqual(['Sony/ATV Music Publishing']);
    expect(publishers(parseLabelCredits(['Warner Chappell Music']))).toEqual(['Warner Chappell Music']);
  });

  it('keeps distributors and record clubs as labels', () => {
    for (const value of ['Universal Music A/S', 'BMG Direct Marketing, Inc.', 'Sony Music', 'Kobalt Music Recordings', '565228 Records DK']) {
      expect(parseLabelCredits([value]).map((c) => c.outcome)).toEqual(['label']);
    }
  });

  it('marks placeholders for no label', () => {
    for (const value of ['[no label]', 'Self-released', 'Not On Label (Rubens Self-released)', 'none']) {
      expect(parseLabelCredits([value]).map((c) => c.outcome)).toEqual(['no-label']);
    }
  });

  it('gives one credit per label in a track', () => {
    expect(labels(parseLabelCredits(['Columbia', 'Columbia Records', 'COLUMBIA']))).toEqual(['Columbia']);
  });

  it('ignores blanks', () => {
    expect(parseLabelCredits(['', '  ', '\u0000', ';'])).toEqual([]);
  });
});

describe('labelMatchKey', () => {
  it('joins spellings of one label', () => {
    expect(labelMatchKey('Columbia Records')).toBe(labelMatchKey('Columbia'));
    expect(labelMatchKey('Mau5trap Recordings Ltd')).toBe(labelMatchKey('mau5trap'));
    expect(labelMatchKey('Ultra Records, LLC')).toBe(labelMatchKey('Ultra Records'));
    expect(labelMatchKey('Spinnin’ Records')).toBe(labelMatchKey("Spinnin' Records"));
    expect(labelMatchKey('P.M.E.D.I.A')).toBe(labelMatchKey('PMEDIA'));
    expect(labelMatchKey('Dim Mak Inc')).toBe(labelMatchKey('Dim Mak Records'));
    expect(labelMatchKey('Café Records')).toBe('cafe');
  });

  it('keeps territory and company words', () => {
    expect(labelMatchKey('Atlantic Records UK')).not.toBe(labelMatchKey('Atlantic'));
    expect(labelMatchKey('Warner Music')).not.toBe(labelMatchKey('Warner'));
    expect(labelMatchKey('Warner Records')).not.toBe(labelMatchKey('Warner Bros. Records'));
    expect(labelMatchKey('A&M Records')).toBe('a&m');
  });

  it('keeps a name that is only a suffix word', () => {
    expect(labelMatchKey('Records')).toBe('records');
  });

  it('keeps non-Latin names', () => {
    expect(labelMatchKey('ソニー・ミュージック')).toBe('ソニー ミュージック');
  });
});

describe('isNoLabelValue', () => {
  it('knows the placeholders', () => {
    expect(isNoLabelValue('[no label]')).toBe(true);
    expect(isNoLabelValue('Self Released')).toBe(true);
    expect(isNoLabelValue('Not On Label')).toBe(true);
    expect(isNoLabelValue('Independent Records')).toBe(false);
  });
});
