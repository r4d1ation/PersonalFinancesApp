// Kursopslag:
// - Krypto fra CoinGecko (ingen nøgle).
// - Søgning efter aktier og fonde hos Twelve Data (gratis, kræver ingen nøgle).
// - Kurser på amerikanske papirer fra Twelve Data (gratis abonnement, nøgle under Indstillinger).
// - Kurser på danske papirer fra Marketstack (gratis abonnement: 100 opslag om måneden, kun lukkekurser).
// - Valuta fra Frankfurter (ECB).
const Kurser = (() => {
  const enc = encodeURIComponent;
  const valutakurser = {};

  async function hentJson(url) {
    const svar = await fetch(url);
    if (!svar.ok) {
      // Tjenesterne sender en forklaring med; den gemmes på fejlen, så den kan oversættes.
      const fejl = new Error(`Kursopslag fejlede (HTTP ${svar.status})`);
      fejl.status = svar.status;
      try {
        const d = await svar.json();
        fejl.besked = d.message || (d.error && d.error.message);
        fejl.kode = d.error && d.error.code;
      } catch { /* intet svar */ }
      if (svar.status === 429 && !fejl.kode) fejl.message = 'For mange opslag lige nu, prøv igen om et minut';
      throw fejl;
    }
    return svar.json();
  }

  async function tilDKK(beloeb, valuta) {
    valuta = valuta || 'DKK';
    // Londons børs angiver nogle kurser i pence.
    if (valuta === 'GBp' || valuta === 'GBX') { beloeb /= 100; valuta = 'GBP'; }
    valuta = valuta.toUpperCase();
    if (valuta === 'DKK') return beloeb;
    if (!valutakurser[valuta]) {
      // Frankfurter er flyttet fra api.frankfurter.app til api.frankfurter.dev/v1.
      const d = await hentJson(`https://api.frankfurter.dev/v1/latest?base=${enc(valuta)}&symbols=DKK`);
      valutakurser[valuta] = d.rates.DKK;
    }
    return beloeb * valutakurser[valuta];
  }

  // ---------- Krypto ----------

  async function soegKrypto(tekst) {
    const d = await hentJson(`https://api.coingecko.com/api/v3/search?query=${enc(tekst)}`);
    return d.coins.slice(0, 8).map((c) => ({
      symbol: c.id,
      boers: '',
      navn: c.name,
      kilde: 'coingecko',
      visning: `${c.name} (${c.symbol})`,
    }));
  }

  // ---------- Twelve Data ----------

  // Oversætter Twelve Datas fejl til dansk.
  function twelveFejl(e) {
    const tekst = `${e.besked || e.message || ''}`.toLowerCase();
    if (/api ?key|apikey/.test(tekst) && /invalid|incorrect|not specified|missing/.test(tekst)) {
      return new Error('Twelve Data-nøglen virker ikke. Tjek, at hele nøglen er kopieret ind under Indstillinger.');
    }
    if (e.status === 404 || e.status === 403 || /plan|upgrade|available starting/.test(tekst)) {
      return new Error('Twelve Datas gratis abonnement dækker ikke dette papir. Vælg "Indtast værdi" i stedet.');
    }
    if (/credits|limit/.test(tekst)) return new Error('Du har brugt dine gratis opslag hos Twelve Data. Prøv igen om lidt.');
    return new Error(e.besked || e.message);
  }

  // Twelve Datas symbol på København (fx "NOVO.B") → Marketstacks symbol (fx "NOVO-B.CO"), hvis det findes.
  function marketstackSymbol(symbol) {
    const forslag = [`${symbol.replace(/\./g, '-')}.CO`, `${symbol}.XCSE`, `${symbol}.CO`];
    // Marketstack forkorter lange symboler til 15 tegn (fx "DKIEUHUAKLDKK.C").
    const alle = forslag.flatMap((s) => [s, s.slice(0, 15)]);
    return alle.find((s) => DANSKE_PAPIRER.has(s)) || null;
  }

  // Søger hos Twelve Data (gratis, ingen nøgle) og finder ud af, hvor kursen kan hentes:
  // danske papirer fra Marketstack, gratis amerikanske papirer fra Twelve Data. Resten kan ikke vælges.
  async function soegAktie(tekst) {
    let d;
    try {
      d = await hentJson(`https://api.twelvedata.com/symbol_search?symbol=${enc(tekst)}&outputsize=30&show_plan=true`);
    } catch (e) { throw twelveFejl(e); }
    if (d.status === 'error') throw twelveFejl({ besked: d.message, status: d.code });

    return (d.data || []).map((s) => {
      const r = {
        symbol: s.symbol,
        boers: s.exchange,
        navn: s.instrument_name,
        visning: `${s.instrument_name} · ${s.symbol} · ${s.exchange} (${s.currency})`,
      };
      if (s.mic_code === 'XCSE' || s.exchange === 'OMXC') {
        const ms = marketstackSymbol(s.symbol);
        if (ms) return { ...r, kilde: 'marketstack', msSymbol: ms };
        if (DANSKE_PAPIRER_KOMPLET) return { ...r, kilde: null, grund: 'Marketstack har ingen kurs på dette papir' };
        // Listen er ikke hentet helt endnu: gæt symbolet ud fra reglen.
        return { ...r, kilde: 'marketstack', msSymbol: `${s.symbol.replace(/\./g, '-')}.CO`, usikker: true };
      }
      if (!s.access || s.access.plan === 'Basic') return { ...r, kilde: 'twelvedata' };
      return { ...r, kilde: null, grund: 'Ikke understøttet endnu. Vælg "Indtast værdi"' };
    }).sort((a, b) => (b.kilde ? 1 : 0) - (a.kilde ? 1 : 0)).slice(0, 15);
  }

  async function twelveKurs(b, noegle) {
    if (!noegle) throw new Error('Mangler Twelve Data-nøgle til amerikanske papirer (se Indstillinger)');
    const boers = b.boers ? `&exchange=${enc(b.boers)}` : '';
    let d;
    try {
      d = await hentJson(`https://api.twelvedata.com/quote?symbol=${enc(b.symbol)}${boers}&apikey=${enc(noegle)}`);
    } catch (e) { throw twelveFejl(e); }
    if (d.status === 'error') throw twelveFejl({ besked: d.message, status: d.code });
    const pris = parseFloat(d.close);
    if (!Number.isFinite(pris)) throw new Error(`Fandt ingen kurs for ${b.symbol}`);
    return { kurs: await tilDKK(pris, d.currency), dato: d.datetime ? d.datetime.slice(0, 10) : null };
  }

  // ---------- Marketstack ----------

  function marketstackFejl(e) {
    const kode = e.kode || '';
    if (/invalid_access_key|missing_access_key/.test(kode) || e.status === 401) {
      return new Error('Marketstack-nøglen virker ikke. Tjek, at hele nøglen er kopieret ind under Indstillinger.');
    }
    if (/usage_limit|rate_limit/.test(kode) || e.status === 429) return new Error('Månedens opslag hos Marketstack er brugt op.');
    return new Error(e.besked || e.message);
  }

  // Seneste lukkekurs for flere danske papirer. Hvert symbol tæller som ét opslag hos Marketstack.
  // Giver { symbol: { kurs, dato } } og en liste over symboler uden kurs.
  async function marketstackKurser(symboler, noegle) {
    if (!noegle) throw new Error('Mangler Marketstack-nøgle til danske papirer (se Indstillinger)');
    let d;
    try {
      d = await hentJson(`https://api.marketstack.com/v2/eod/latest?symbols=${symboler.map(enc).join(',')}&access_key=${enc(noegle)}`);
    } catch (e) { throw marketstackFejl(e); }
    if (d.error) throw marketstackFejl({ kode: d.error.code, besked: d.error.message });
    const resultat = {};
    for (const r of d.data || []) {
      const pris = Number(r.close);
      if (!Number.isFinite(pris)) continue;
      resultat[r.symbol] = { kurs: await tilDKK(pris, r.price_currency || 'DKK'), dato: (r.date || '').slice(0, 10) || null };
    }
    return resultat;
  }

  // ---------- Fælles ----------

  // Kurs for én enhed af beholdningen, omregnet til kroner: { kurs, dato }.
  // Bruges til krypto og Twelve Data. Marketstack hentes samlet med marketstackKurser.
  async function kursDKK(b, noegler) {
    if (b.type === 'krypto') {
      const d = await hentJson(`https://api.coingecko.com/api/v3/simple/price?ids=${enc(b.symbol)}&vs_currencies=dkk`);
      if (!d[b.symbol]) throw new Error(`Fandt ingen kurs for ${b.symbol}`);
      return { kurs: d[b.symbol].dkk, dato: null };
    }
    return twelveKurs(b, noegler.twelvedata);
  }

  return { soegKrypto, soegAktie, kursDKK, marketstackKurser, marketstackSymbol };
})();
