// Beregninger: månedstal, automatisk månedsoverskud og likvid beholdning.
const Regnskab = (() => {
  const TYPER = {
    indtaegt: 'Indtægter',
    udgift: 'Udgifter',
    opsparing: 'Opsparing og investering',
  };

  // system: kategorier som reglerne bruger. De kan omdøbes, men ikke slettes.
  const STANDARDKATEGORIER = [
    ['u-faste', 'udgift', 'Faste udgifter'],
    ['u-toej', 'udgift', 'Tøj, sko og accessories'],
    ['u-frokost', 'udgift', 'Frokost'],
    ['u-gaver', 'udgift', 'Gaver'],
    ['u-pleje', 'udgift', 'Personlig pleje'],
    ['u-fester', 'udgift', 'Fester og socialt'],
    ['u-par', 'udgift', 'Parforhold'],
    ['u-udd', 'udgift', 'Uddannelse'],
    ['u-mad', 'udgift', 'Mad og drikke'],
    ['u-andre', 'udgift', 'Andre udgifter'],
    ['u-udlaeg', 'udgift', 'Lagt ud for en anden', 'udlaeg'],
    ['i-su', 'indtaegt', 'SU'],
    ['i-loen', 'indtaegt', 'Lønindkomst'],
    ['i-ferie', 'indtaegt', 'Feriepenge'],
    ['i-salgtoej', 'indtaegt', 'Salg af tøj el.lign.'],
    ['i-andre', 'indtaegt', 'Andre indtægter'],
    ['o-konto', 'opsparing', 'Opsparingskonto', 'opsparingskonto'],
    ['o-overskud', 'opsparing', 'Overskud overført til opsparingskonto', 'overskud'],
    ['o-aktier', 'opsparing', 'Aktier'],
    ['o-krypto', 'opsparing', 'Kryptovaluta'],
    ['o-skins', 'opsparing', 'CS-skins'],
    ['o-fonde', 'opsparing', 'Investeringsfonde'],
  ].map(([id, type, navn, system], i) => ({ id, type, navn, system: system || null, orden: i }));

  const MAANEDER = ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli',
    'august', 'september', 'oktober', 'november', 'december'];

  const to = (n) => String(n).padStart(2, '0');

  function idag() {
    const d = new Date();
    return `${d.getFullYear()}-${to(d.getMonth() + 1)}-${to(d.getDate())}`;
  }

  const maaned = (dato) => dato.slice(0, 7);

  // "2026-11-03" → "03/11/2026"
  function formatDato(dato) {
    const [aar, md, dag] = dato.split('-');
    return `${dag}/${md}/${aar}`;
  }

  // Tidsstempel → "03/11/2026 14:05"
  function formatTidspunkt(ms) {
    const d = new Date(ms);
    return `${to(d.getDate())}/${to(d.getMonth() + 1)}/${d.getFullYear()} ${to(d.getHours())}:${to(d.getMinutes())}`;
  }

  function flytMaaned(m, delta) {
    const [aar, md] = m.split('-').map(Number);
    const d = new Date(aar, md - 1 + delta, 1);
    return `${d.getFullYear()}-${to(d.getMonth() + 1)}`;
  }

  // Alle måneder fra og med `fra` til og med `til`.
  function maanedsListe(fra, til) {
    const liste = [];
    for (let m = fra; m <= til; m = flytMaaned(m, 1)) liste.push(m);
    return liste;
  }

  function maanedNavn(m, kort = false) {
    const [aar, md] = m.split('-').map(Number);
    const navn = MAANEDER[md - 1];
    return kort ? `${navn.slice(0, 3)} ${String(aar).slice(2)}` : `${navn} ${aar}`;
  }

  const afrund = (n) => Math.round(n * 100) / 100;

  // Hæv/sælg (retning 'ud') på en opsparingskategori tæller med minus.
  const fortegnsBeloeb = (p) => (p.retning === 'ud' ? -p.beloeb : p.beloeb);

  // Udlæg: posteringen har en person. egenDel (din del ved deling) tæller altid på egenKategoriId.
  // Resten tæller på "Lagt ud for en anden", indtil det er betalt; så forsvinder det fra måneden.
  const erUdlaeg = (p) => !!p.person;
  const skylder = (p) => afrund(p.beloeb - (p.egenDel || 0));

  // En postering delt op i [kategoriId, beløb] til regnskabet.
  function dele(p) {
    if (!erUdlaeg(p)) return [[p.kategoriId, fortegnsBeloeb(p)]];
    const d = [];
    if (p.egenDel > 0 && p.egenKategoriId) d.push([p.egenKategoriId, p.egenDel]);
    if (!p.betalt) d.push([p.kategoriId, skylder(p)]);
    return d;
  }

  // Ubetalte udlæg på tværs af alle måneder.
  const tilGode = (poster) => poster.filter((p) => erUdlaeg(p) && !p.betalt && skylder(p) > 0);

  // overskud regnes uden den automatiske overførsel, så det viser månedens rigtige overskud,
  // også efter det er overført. Hæv/sælg gør opsparingen mindre og overskuddet større.
  function maanedstal(poster, katMap, m) {
    const r = { indtaegt: 0, udgift: 0, opsparing: 0, overfoert: 0, perKat: {} };
    for (const p of poster) {
      if (maaned(p.dato) !== m) continue;
      for (const [kid, beloeb] of dele(p)) {
        const k = katMap[kid];
        if (!k) continue;
        r[k.type] += beloeb;
        r.perKat[k.id] = (r.perKat[k.id] || 0) + beloeb;
        if (k.system === 'overskud') r.overfoert += beloeb;
      }
    }
    r.overskud = afrund(r.indtaegt - r.udgift - (r.opsparing - r.overfoert));
    return r;
  }

  // Finder de automatiske overskudsposteringer, der skal oprettes, rettes eller slettes:
  // én pr. afsluttet måned, bogført den sidste dag kl. 23:59 på "Overskud overført til opsparingskonto".
  function beregnOverskud(poster, kategorier, startMaaned, nuMaaned) {
    const katMap = Object.fromEntries(kategorier.map((k) => [k.id, k]));
    const kat = kategorier.find((k) => k.system === 'overskud');
    const manuelle = poster.filter((p) => !p.auto);
    const auto = Object.fromEntries(poster.filter((p) => p.auto).map((p) => [p.id, p]));
    const gem = [];
    const gyldige = new Set();

    for (const m of maanedsListe(startMaaned, flytMaaned(nuMaaned, -1))) {
      const overskud = maanedstal(manuelle, katMap, m).overskud;
      if (overskud === 0 || !kat) continue;
      const id = `auto-${m}`;
      gyldige.add(id);
      const sidsteDag = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();
      const ny = {
        id,
        dato: `${m}-${to(sidsteDag)}`,
        tid: '23:59',
        beloeb: overskud,
        kategoriId: kat.id,
        note: `Overskud for ${maanedNavn(m)}`,
        auto: true,
      };
      const eks = auto[id];
      if (!eks || eks.beloeb !== ny.beloeb || eks.kategoriId !== ny.kategoriId || eks.dato !== ny.dato) gem.push(ny);
    }
    const slet = Object.keys(auto).filter((id) => !gyldige.has(id));
    return { gem, slet };
  }

  // Startsaldo + Opsparingskonto (indsat − hævet) + overførte overskud, fra startmåneden.
  function likvidBeholdning(poster, kategorier, startSaldo, startMaaned) {
    const katMap = Object.fromEntries(kategorier.map((k) => [k.id, k]));
    let saldo = startSaldo || 0;
    for (const p of poster) {
      if (maaned(p.dato) < startMaaned) continue;
      const system = katMap[p.kategoriId] && katMap[p.kategoriId].system;
      if (system === 'opsparingskonto' || system === 'overskud') saldo += fortegnsBeloeb(p);
    }
    return afrund(saldo);
  }

  // ---------- Faste posteringer (gentagelser) ----------
  // pr = antal gange pr. måned i snit, til "pr. måned i snit".
  const INTERVALLER = {
    uge: { navn: 'Hver uge', dage: 7, pr: 52 / 12 },
    '14dage': { navn: 'Hver 14. dag', dage: 14, pr: 26 / 12 },
    maaned: { navn: 'Hver måned', mdr: 1, pr: 1 },
    kvartal: { navn: 'Hvert kvartal', mdr: 3, pr: 1 / 3 },
    halvaar: { navn: 'Hvert halve år', mdr: 6, pr: 1 / 6 },
    aar: { navn: 'Hvert år', mdr: 12, pr: 1 / 12 },
  };

  const datoTekst = (d) => `${d.getFullYear()}-${to(d.getMonth() + 1)}-${to(d.getDate())}`;

  // Dato nr. n i gentagelsen (n = 0 er startdatoen). Ved måneder bruges startdagen,
  // og findes dagen ikke (fx den 31.), bruges månedens sidste dag.
  function gentagDato(start, interval, n) {
    const i = INTERVALLER[interval];
    const [aar, md, dag] = start.split('-').map(Number);
    if (i.dage) return datoTekst(new Date(aar, md - 1, dag + i.dage * n));
    const m = md - 1 + i.mdr * n;
    const sidste = new Date(aar, m + 1, 0).getDate();
    return datoTekst(new Date(aar, m, Math.min(dag, sidste)));
  }

  // De datoer efter f.sidst og til og med idag, hvor der skal oprettes en postering.
  function forfaldneDatoer(f, idagDato) {
    const res = [];
    for (let n = 1; n < 5000; n++) {
      const d = gentagDato(f.startDato, f.interval, n);
      if (d > idagDato) break;
      if (d > f.sidst) res.push(d);
    }
    return res;
  }

  // Første dato efter f.sidst.
  function naesteDato(f) {
    for (let n = 1; n < 5000; n++) {
      const d = gentagDato(f.startDato, f.interval, n);
      if (d > f.sidst) return d;
    }
    return null;
  }

  // Kendte butikker og ord → kategori. Bruges, når noten ikke er skrevet før.
  const BUTIKKER = {
    'u-mad': ['netto', 'rema', 'rema 1000', 'føtex', 'foetex', 'bilka', 'lidl', 'aldi', 'meny', 'irma', 'coop', 'kvickly',
      'superbrugsen', 'brugsen', 'dagli brugsen', '365discount', 'spar', 'min købmand', 'løvbjerg', 'salling', 'nemlig',
      '7 eleven', '7eleven', 'circle k', 'bager', 'bageri', 'lagkagehuset', 'emmerys', 'wolt', 'just eat', 'too good to go',
      'mcdonalds', 'burger king', 'sunset', 'max', 'pizza', 'sushi', 'kebab', 'shawarma', 'café', 'cafe', 'restaurant', 'takeaway'],
    'u-frokost': ['frokost', 'kantine', 'canteen'],
    'u-toej': ['h m', 'hm', 'zara', 'zalando', 'weekday', 'monki', 'jack jones', 'vero moda', 'only', 'magasin', 'boozt', 'asos',
      'nike', 'adidas', 'foot locker', 'footlocker', 'deichmann', 'scorett', 'uniqlo', 'cos', 'arket', 'intersport', 'sportmaster',
      'vinted', 'tøj', 'sko', 'bukser', 'jakke', 'trøje', 'skjorte', 'sneakers'],
    'u-pleje': ['matas', 'normal', 'frisør', 'frisor', 'apotek', 'apoteket', 'sephora', 'nicehair', 'barber', 'shampoo', 'parfume'],
    'u-fester': ['bar', 'bodega', 'fest', 'biograf', 'kino', 'nordisk film', 'tivoli', 'koncert', 'ticketmaster', 'billetlugen',
      'billet', 'øl', 'drinks', 'natklub', 'bowling'],
    'u-gaver': ['gave', 'gaver', 'fødselsdag', 'julegave'],
    'u-udd': ['saxo', 'academic books', 'lærebog', 'bog', 'bøger', 'kursus', 'studie'],
    'u-faste': ['husleje', 'internet', 'telefon', 'mobil', 'telmore', 'yousee', 'oister', 'cbb', 'lebara', 'telenor', 'telia',
      'netflix', 'spotify', 'hbo', 'disney', 'viaplay', 'tv2 play', 'youtube premium', 'icloud', 'forsikring', 'tryg', 'topdanmark',
      'alka', 'codan', 'fitness', 'fitness world', 'sats', 'puregym', 'abonnement', 'el regning', 'varme', 'vand'],
    'u-andre': ['dsb', 'rejsekort', 'movia', 'metro', 'tog', 'bus', 'taxi', 'uber', 'bolt', 'benzin', 'q8', 'shell', 'ingo',
      'elgiganten', 'power', 'proshop', 'ikea', 'jysk', 'harald nyborg', 'bauhaus', 'flying tiger', 'søstrene grene'],
    'i-su': ['su'],
    'i-loen': ['løn', 'loen', 'lønudbetaling'],
    'i-ferie': ['feriepenge'],
  };

  // Små bogstaver, kun bogstaver og tal, ét mellemrum mellem ordene, så "H&M" bliver "h m".
  const rensTekst = (s) => ` ${String(s).toLowerCase().replace(/[^a-z0-9æøåäöüé]+/g, ' ').trim()} `;
  const indeholderOrd = (tekst, ord) => ord.trim() !== '' && rensTekst(tekst).includes(rensTekst(ord));

  // Finder en kategori ud fra noten: hele ord, så "Netto City" passer på "netto", men "el" ikke passer på "elgiganten".
  // Det længste match vinder, så "fitness world" slår "fitness".
  function butiksKategori(note) {
    let bedst = null;
    for (const [kid, ord] of Object.entries(BUTIKKER)) {
      for (const o of ord) {
        if (indeholderOrd(note, o) && (!bedst || o.length > bedst.laengde)) bedst = { kategoriId: kid, laengde: o.length };
      }
    }
    return bedst && bedst.kategoriId;
  }

  // Accepterer både "1.234,50", "1234,5" og "12.5".
  function parseBeloeb(tekst) {
    let s = String(tekst).trim().replace(/\s|kr\.?/gi, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const n = Number(s);
    return Number.isFinite(n) ? afrund(n) : NaN;
  }

  const kr = new Intl.NumberFormat('da-DK', { style: 'currency', currency: 'DKK' });
  const krHele = new Intl.NumberFormat('da-DK', { maximumFractionDigits: 0 });
  // hele = true giver fx "13.000" uden decimaler og "kr." til smalle tabeller.
  const formatKr = (n, hele = false) => (hele ? krHele.format(n || 0) : kr.format(n || 0));

  return {
    TYPER, STANDARDKATEGORIER, idag, maaned, formatDato, formatTidspunkt, flytMaaned, maanedsListe, maanedNavn,
    fortegnsBeloeb, maanedstal, beregnOverskud, likvidBeholdning, parseBeloeb, formatKr, afrund,
    erUdlaeg, skylder, dele, tilGode, butiksKategori, indeholderOrd, rensTekst,
    INTERVALLER, gentagDato, forfaldneDatoer, naesteDato,
  };
})();
