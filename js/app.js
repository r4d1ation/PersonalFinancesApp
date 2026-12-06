// Appens skærme og handlinger.
const R = Regnskab;
const S = {
  kategorier: [],
  poster: [],
  beholdninger: [],
  snapshots: [],
  indst: {},
  visning: 'maaned',
  maaned: R.maaned(R.idag()),
  udv: { vis: 'alle', periode: '12' },
  henterKurser: false,
};

const $ = (sel, rod = document) => rod.querySelector(sel);
const $$ = (sel, rod = document) => [...rod.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nyId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const katMap = () => Object.fromEntries(S.kategorier.map((k) => [k.id, k]));
const kategorierAf = (type) => S.kategorier.filter((k) => k.type === type).sort((a, b) => a.orden - b.orden);
const tilInput = (n) => (n == null ? '' : String(n).replace('.', ','));
const tom = (tekst) => `<p class="tom">${tekst}</p>`;
const TYPEORDEN = ['indtaegt', 'udgift', 'opsparing'];

function toast(tekst) {
  const el = $('#toast');
  el.textContent = tekst;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, 2200);
}

// Appens egen bekræftelsesboks. Browserens confirm()/prompt() kan være slået fra
// (fx i indlejrede browsere), og så ville "Slet" aldrig gøre noget.
// Uden vaerdi: giver true/false. Med vaerdi: viser et tekstfelt og giver teksten eller null.
// Med tredje: viser en ekstra knap og giver 'ok', 'tredje' eller null.
function spoerg(tekst, { ok = 'OK', fare = false, vaerdi = null, annuller = true, tastatur = 'decimal', tredje = null } = {}) {
  const dlg = $('#dlg-spoerg');
  const input = $('#spoerg-input');
  $('#spoerg-tekst').textContent = tekst;
  input.hidden = vaerdi === null;
  input.inputMode = tastatur;
  input.value = vaerdi ?? '';
  $('#spoerg-ok').textContent = ok;
  $('#spoerg-ok').classList.toggle('fare-fyldt', fare);
  $('#spoerg-annuller').hidden = !annuller;
  $('#spoerg-tredje').hidden = !tredje;
  $('#spoerg-tredje').textContent = tredje || '';
  $('.spoerg-knapper').classList.toggle('tre', !!tredje);
  dlg.returnValue = '';
  return new Promise((resolve) => {
    dlg.onclose = () => {
      const ja = dlg.returnValue === 'ok';
      if (tredje) resolve(ja ? 'ok' : dlg.returnValue === 'tredje' ? 'tredje' : null);
      else resolve(vaerdi === null ? ja : (ja ? input.value : null));
    };
    dlg.showModal();
    if (vaerdi !== null) input.focus();
  });
}
const besked = (tekst) => spoerg(tekst, { annuller: false });

async function gemIndstilling(noegle, vaerdi) {
  S.indst[noegle] = vaerdi;
  await DB.gem('indstillinger', { noegle, vaerdi });
}

async function indlaes() {
  for (const store of ['kategorier', 'poster', 'beholdninger', 'snapshots']) {
    S[store] = await DB.hentAlle(store);
  }
  S.indst = Object.fromEntries((await DB.hentAlle('indstillinger')).map((r) => [r.noegle, r.vaerdi]));
  if (!S.kategorier.length) {
    S.kategorier = R.STANDARDKATEGORIER.map((k) => ({ ...k }));
    await DB.gemMange('kategorier', S.kategorier);
  }
  if (!S.indst.startMaaned) await gemIndstilling('startMaaned', R.maaned(R.idag()));
  await migrer();
}

// Skema 2: udtræk og salg er hæv/sælg på opsparingskategorierne, og overskuddet
// overføres som opsparing i samme måned i stedet for som indtægt i næste måned.
async function migrer() {
  if ((S.indst.skema || 1) < 2) await migrerTil2();
  // Skema 3: kategorien "Lagt ud for en anden" til udlæg.
  if (S.indst.skema < 3) {
    if (!S.kategorier.some((k) => k.system === 'udlaeg')) {
      const ny = { ...R.STANDARDKATEGORIER.find((k) => k.system === 'udlaeg') };
      ny.orden = Math.max(...S.kategorier.filter((k) => k.type === 'udgift').map((k) => k.orden), 0) + 0.5;
      S.kategorier.push(ny);
      await DB.gem('kategorier', ny);
    }
    await gemIndstilling('skema', 3);
  }
}

// Personer, man kan lægge ud for. Mor og Far er med fra start.
const personer = () => S.indst.personer || ['Mor', 'Far'];

async function migrerTil2() {
  const flyt = { 'i-udtraek': 'o-konto', 'i-salgskins': 'o-skins', 'i-salgaktier': 'o-aktier' };
  const gem = [];
  const slet = [];
  for (const p of S.poster) {
    if (p.auto) slet.push(p.id);
    else if (flyt[p.kategoriId]) { p.kategoriId = flyt[p.kategoriId]; p.retning = 'ud'; gem.push(p); }
  }
  const fjernKat = ['i-overskud', 'i-udtraek', 'i-salgaktier', 'i-salgskins'];
  S.poster = S.poster.filter((p) => !p.auto);
  S.kategorier = S.kategorier.filter((k) => !fjernKat.includes(k.id));
  if (!S.kategorier.some((k) => k.id === 'o-overskud')) {
    const konto = S.kategorier.find((k) => k.id === 'o-konto');
    const ny = { ...R.STANDARDKATEGORIER.find((k) => k.id === 'o-overskud') };
    if (konto) ny.orden = konto.orden + 0.5;
    S.kategorier.push(ny);
    await DB.gem('kategorier', ny);
  }
  await DB.sletMange('kategorier', fjernKat);
  if (slet.length) await DB.sletMange('poster', slet);
  if (gem.length) await DB.gemMange('poster', gem);
  await gemIndstilling('skema', 2);
}

// Opretter, retter og sletter de automatiske overskudsposteringer.
async function synkOverskud() {
  const { gem, slet } = R.beregnOverskud(S.poster, S.kategorier, S.indst.startMaaned, R.maaned(R.idag()));
  if (!gem.length && !slet.length) return;
  const fjern = new Set([...slet, ...gem.map((p) => p.id)]);
  S.poster = S.poster.filter((p) => !fjern.has(p.id)).concat(gem);
  if (slet.length) await DB.sletMange('poster', slet);
  if (gem.length) await DB.gemMange('poster', gem);
}

// ---------- Faste posteringer ----------
// Gemmes i indstillingen "faste": { id, kategoriId, beloeb, note, retning, interval, startDato, sidst }.
// sidst = seneste dato, der er oprettet en postering for. En slettet postering kommer derfor ikke igen.

const fasteListe = () => S.indst.faste || [];
const gemFaste = (liste) => gemIndstilling('faste', liste);
const findFast = (id) => fasteListe().find((f) => f.id === id);

// Opretter de faste posteringer, der er forfaldne siden sidst (indhenter også dage, hvor appen ikke var åben).
async function synkFaste() {
  const liste = fasteListe();
  const nye = [];
  for (const f of liste) {
    for (const dato of R.forfaldneDatoer(f, R.idag())) {
      const p = { id: `fast-${f.id}-${dato}`, dato, beloeb: f.beloeb, kategoriId: f.kategoriId, note: f.note, auto: false, oprettet: Date.now(), fastId: f.id };
      if (f.retning === 'ud') p.retning = 'ud';
      nye.push(p);
      f.sidst = dato;
    }
  }
  if (!nye.length) return;
  S.poster = S.poster.filter((p) => !nye.some((n) => n.id === p.id)).concat(nye);
  await DB.gemMange('poster', nye);
  await gemFaste(liste);
}

const likvid = () => R.likvidBeholdning(S.poster, S.kategorier, S.indst.startSaldo, S.indst.startMaaned);

// ---------- Navigation ----------

const TITLER = { maaned: 'Måned', udvikling: 'Udvikling', formue: 'Formue', poster: 'Poster', indstillinger: 'Indstillinger' };

function visVisning(navn) {
  S.visning = navn;
  $$('.visning').forEach((el) => { el.hidden = el.id !== `vis-${navn}`; });
  $$('.faner button').forEach((b) => b.classList.toggle('aktiv', b.dataset.vis === navn));
  $('#titel').textContent = TITLER[navn];
  tegnVisning();
  window.scrollTo(0, 0);
}

function tegnVisning() {
  ({ maaned: tegnMaaned, udvikling: tegnUdvikling, formue: tegnFormue, poster: tegnPoster, indstillinger: tegnIndstillinger })[S.visning]();
}

function maanedsvaelger() {
  const nu = R.maaned(R.idag());
  return `<div class="maanedsvaelger">
    <button class="ikon-knap" data-flyt="-1" aria-label="Forrige måned">‹</button>
    <h2>${R.maanedNavn(S.maaned)}</h2>
    <button class="ikon-knap" data-flyt="1" aria-label="Næste måned" ${S.maaned >= nu ? 'disabled' : ''}>›</button>
  </div>`;
}

function bindMaanedsvaelger(rod) {
  $$('[data-flyt]', rod).forEach((b) => {
    b.onclick = () => { S.maaned = R.flytMaaned(S.maaned, Number(b.dataset.flyt)); tegnVisning(); };
  });
}

// ---------- Måned ----------

function startSaldoKort() {
  return `<div class="kort fremhaevet">
    <h3>Kom i gang</h3>
    <p>Hvor mange penge står der på din opsparingskonto lige nu?</p>
    <div class="soeg">
      <input id="start-saldo" inputmode="decimal" placeholder="0,00" aria-label="Saldo på opsparingskonto">
      <button id="knap-start-saldo" class="knap">Gem</button>
    </div>
  </div>`;
}

function bindStartSaldo(rod) {
  const knap = $('#knap-start-saldo', rod);
  if (!knap) return;
  knap.onclick = async () => {
    const n = R.parseBeloeb($('#start-saldo', rod).value);
    if (!Number.isFinite(n)) { toast('Skriv et beløb'); return; }
    await gemIndstilling('startSaldo', n);
    toast('Startsaldo gemt');
    tegnVisning();
  };
}

// "Til gode": ubetalte udlæg fra alle måneder, samlet pr. person. Vises kun, når nogen skylder noget.
function tilGodeKort() {
  const liste = R.tilGode(S.poster);
  if (!liste.length) return '';
  const pr = {};
  for (const p of liste) (pr[p.person] = pr[p.person] || []).push(p);
  const grupper = Object.entries(pr)
    .map(([navn, poster]) => ({ navn, poster: poster.sort((a, b) => b.dato.localeCompare(a.dato)), sum: R.afrund(poster.reduce((s, p) => s + R.skylder(p), 0)) }))
    .sort((a, b) => b.sum - a.sum);
  const total = R.afrund(grupper.reduce((s, g) => s + g.sum, 0));
  const aaben = !!S.tilGodeAaben;
  const kort = grupper.map((g) => `${esc(g.navn)} ${R.formatKr(g.sum, true)} kr.`).join(' · ');

  return `<div class="kort fremhaevet tilgode ${aaben ? 'aaben' : ''}">
    <button class="tilgode-top" id="knap-tilgode" aria-expanded="${aaben}">
      <span class="kat-linje"><span>Til gode</span><span class="tal">${R.formatKr(total)}</span></span>
      <span class="hjaelp"><span>${aaben ? 'Det skylder de dig' : kort}</span><span class="tilgode-pil" aria-hidden="true">▾</span></span>
    </button>
    ${aaben ? grupper.map((g) => `<div class="tilgode-person">
      <h4><span>${esc(g.navn)}</span><span class="tal">${R.formatKr(g.sum)}</span></h4>
      ${g.poster.map((p) => `<div class="tilgode-post">
        <button class="tilgode-tekst" data-aabn="${esc(p.id)}">
          <strong>${esc(p.note || 'Udlæg')}</strong>
          <small>${R.formatDato(p.dato)}${p.egenDel > 0 ? ` · i alt ${R.formatKr(p.beloeb)}, din del ${R.formatKr(p.egenDel)}` : ''}</small>
        </button>
        <span class="tal">${R.formatKr(R.skylder(p))}</span>
        <button class="knap lille sekundaer" data-betalt="${esc(p.id)}">Betalt</button>
      </div>`).join('')}
    </div>`).join('') : ''}
  </div>`;
}

function bindTilGode(rod) {
  const top = $('#knap-tilgode', rod);
  if (!top) return;
  top.onclick = () => { S.tilGodeAaben = !S.tilGodeAaben; tegnMaaned(); };
  $$('[data-aabn]', rod).forEach((b) => { b.onclick = () => aabnPost(S.poster.find((p) => p.id === b.dataset.aabn)); });
  $$('[data-betalt]', rod).forEach((b) => {
    b.onclick = async () => {
      const p = S.poster.find((x) => x.id === b.dataset.betalt);
      if (!p) return;
      const tekst = `Har ${p.person} betalt ${R.formatKr(R.skylder(p))}${p.note ? ` for "${p.note}"` : ''}? Udlægget forsvinder fra oversigten og tæller ikke længere som udgift i ${R.maanedNavn(R.maaned(p.dato))}.`;
      if (!(await spoerg(tekst, { ok: 'Ja, betalt' }))) return;
      p.betalt = true;
      p.betaltDato = R.idag();
      await DB.gem('poster', p);
      await synkOverskud();
      toast(`${p.person} har betalt`);
      tegnVisning();
    };
  });
}

function noegletal(etiket, beloeb, klasse = '') {
  return `<div class="noegletal-felt ${klasse}"><div class="etiket">${etiket}</div><div class="vaerdi">${R.formatKr(beloeb)}</div></div>`;
}

function tegnMaaned() {
  const rod = $('#vis-maaned');
  const t = R.maanedstal(S.poster, katMap(), S.maaned);
  const igang = S.maaned === R.maaned(R.idag());
  const fordeling = (type) => kategorierAf(type).map((k) => ({ navn: k.navn, vaerdi: t.perKat[k.id] || 0 }));
  const udgifter = fordeling('udgift').filter((u) => u.vaerdi > 0).sort((a, b) => b.vaerdi - a.vaerdi);

  const cirkelKort = (type) => `<div class="kort">
    <h3>${R.TYPER[type]}<span class="tal">${R.formatKr(t[type])}</span></h3>
    ${t[type] > 0 ? `<div class="cirkel"><canvas id="c-${type}" role="img" aria-label="Fordeling af ${R.TYPER[type].toLowerCase()}"></canvas></div><ul class="forklaring" id="l-${type}"></ul>` : tom('Intet registreret i denne måned.')}
  </div>`;

  rod.innerHTML = `
    ${S.indst.startSaldo == null ? startSaldoKort() : ''}
    ${tilGodeKort()}
    ${maanedsvaelger()}
    <div class="noegletal">
      ${noegletal('Indtægter', t.indtaegt)}
      ${noegletal('Udgifter', t.udgift)}
      ${noegletal('Opsparing og investering', t.opsparing)}
      ${noegletal(igang ? 'Overskud indtil nu' : 'Overskud · overført til opsparing', t.overskud, t.overskud < 0 ? 'negativ' : '')}
    </div>
    ${TYPEORDEN.map(cirkelKort).join('')}
    <div class="kort">
      <h3>Udgifter pr. kategori</h3>
      ${udgifter.length ? `<ul class="kat-liste">${udgifter.map((u) => {
        const andel = (u.vaerdi / t.udgift) * 100;
        return `<li>
          <div class="kat-linje"><span>${esc(u.navn)}</span><span class="tal">${R.formatKr(u.vaerdi)}</span></div>
          <div class="bjaelke"><span style="width:${andel.toFixed(1)}%"></span></div>
          <div class="andel">${Math.round(andel)} % af udgifterne</div>
        </li>`;
      }).join('')}</ul>` : tom('Ingen udgifter i denne måned.')}
    </div>`;

  bindMaanedsvaelger(rod);
  bindStartSaldo(rod);
  bindTilGode(rod);
  for (const type of TYPEORDEN) {
    if (t[type] <= 0) continue;
    const dele = Grafer.cirkel(`c-${type}`, fordeling(type));
    // Procent af de positive dele, så et salg (minus) ikke giver over 100 %.
    const helhed = dele.reduce((s, d) => s + d.vaerdi, 0);
    $(`#l-${type}`, rod).innerHTML = dele.map((d) => `<li>
      <span class="prik" style="background:${d.farve}"></span><span class="navn">${esc(d.navn)}</span>
      <span class="tal">${R.formatKr(d.vaerdi)}</span><span class="pct">${Math.round((d.vaerdi / helhed) * 100)} %</span>
    </li>`).join('');
  }
}

// ---------- Udvikling ----------

function tegnUdvikling() {
  const rod = $('#vis-udvikling');
  const km = katMap();
  const nu = R.maaned(R.idag());
  if (S.udv.vis.startsWith('kat:') && !km[S.udv.vis.slice(4)]) S.udv.vis = 'alle';

  const foersteDato = S.poster.reduce((min, p) => (p.dato < min ? p.dato : min), `${nu}-01`);
  const fra = S.udv.periode === 'alle' ? R.maaned(foersteDato) : R.flytMaaned(nu, -(Number(S.udv.periode) - 1));
  const maaneder = R.maanedsListe(fra, nu);
  const tal = maaneder.map((m) => R.maanedstal(S.poster, km, m));

  const v = S.udv.vis;
  let serier;
  if (v === 'alle') {
    serier = TYPEORDEN.map((type, i) => ({ navn: R.TYPER[type], data: tal.map((t) => t[type]), farve: i }));
  } else if (v === 'overskud') {
    serier = [{ navn: 'Overskud', data: tal.map((t) => t.overskud), farve: 3 }];
  } else if (v.startsWith('type:')) {
    const type = v.slice(5);
    serier = [{ navn: R.TYPER[type], data: tal.map((t) => t[type]), farve: TYPEORDEN.indexOf(type) }];
  } else if (v === 'konto-samlet') {
    // Opsparingskonto (indsat − hævet) + overførte overskud.
    const ids = S.kategorier.filter((k) => k.system === 'opsparingskonto' || k.system === 'overskud').map((k) => k.id);
    serier = [{ navn: 'Opsparingskonto samlet', data: tal.map((t) => ids.reduce((s, id) => s + (t.perKat[id] || 0), 0)), farve: 0 }];
  } else {
    const id = v.slice(4);
    serier = [{ navn: km[id].navn, data: tal.map((t) => t.perKat[id] || 0), farve: 0 }];
  }

  const valg = (vaerdi, tekst) => `<option value="${vaerdi}" ${vaerdi === v ? 'selected' : ''}>${esc(tekst)}</option>`;
  const gennemsnit = (data) => data.reduce((s, x) => s + x, 0) / data.length;

  rod.innerHTML = `
    <div class="filtre">
      <label>Vis
        <select id="udv-vis">
          <optgroup label="Overblik">
            ${valg('alle', 'Indtægter, udgifter og opsparing')}
            ${TYPEORDEN.map((type) => valg(`type:${type}`, `${R.TYPER[type]} i alt`)).join('')}
            ${valg('overskud', 'Overskud')}
          </optgroup>
          ${TYPEORDEN.map((type) => `<optgroup label="${R.TYPER[type]}">
            ${type === 'opsparing' ? valg('konto-samlet', 'Opsparingskonto samlet') : ''}
            ${kategorierAf(type).map((k) => valg(`kat:${k.id}`, k.navn)).join('')}
          </optgroup>`).join('')}
        </select>
      </label>
      <label>Periode
        <select id="udv-periode">
          ${[['12', '12 måneder'], ['24', '24 måneder'], ['alle', 'Hele perioden']].map(([p, tekst]) => `<option value="${p}" ${p === S.udv.periode ? 'selected' : ''}>${tekst}</option>`).join('')}
        </select>
      </label>
    </div>
    <div class="kort">
      <div class="graf"><canvas id="c-udvikling" role="img" aria-label="Udvikling pr. måned"></canvas></div>
      <div class="gennemsnit">${serier.map((s) => `<div><span class="prik" style="background:${Grafer.seriefarve(s.farve)}"></span>${esc(s.navn)}: gns. ${R.formatKr(gennemsnit(s.data))} pr. måned</div>`).join('')}</div>
    </div>
    <div class="kort">
      <h3>Tal pr. måned (kr.)</h3>
      <table class="tabel">
        <thead><tr><th>Måned</th>${serier.map((s) => `<th>${esc(s.navn)}</th>`).join('')}</tr></thead>
        <tbody>${maaneder.map((m, i) => ({ m, i })).reverse().map(({ m, i }) => `<tr><td>${R.maanedNavn(m, true)}</td>${serier.map((s) => `<td>${R.formatKr(s.data[i], true)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>`;

  $('#udv-vis', rod).onchange = (e) => { S.udv.vis = e.target.value; tegnUdvikling(); };
  $('#udv-periode', rod).onchange = (e) => { S.udv.periode = e.target.value; tegnUdvikling(); };
  Grafer.udvikling('c-udvikling', maaneder.map((m) => R.maanedNavn(m, true)), serier, false);
}

// ---------- Poster ----------

function tegnPoster() {
  const rod = $('#vis-poster');
  const km = katMap();
  const liste = S.poster
    .filter((p) => R.maaned(p.dato) === S.maaned)
    .sort((a, b) => b.dato.localeCompare(a.dato) || (b.oprettet || 0) - (a.oprettet || 0));

  const grupper = [];
  for (const p of liste) {
    if (!grupper.length || grupper[grupper.length - 1].dato !== p.dato) grupper.push({ dato: p.dato, poster: [] });
    grupper[grupper.length - 1].poster.push(p);
  }
  const datoTekst = (d) => `${new Date(`${d}T12:00`).toLocaleDateString('da-DK', { weekday: 'long' })} ${R.formatDato(d)}`;
  const raekke = (p) => {
    const k = km[p.kategoriId] || { navn: 'Ukendt kategori', type: 'udgift' };
    const beloeb = R.fortegnsBeloeb(p);
    const fortegn = { indtaegt: '+', udgift: '−', opsparing: beloeb < 0 ? '−' : '' }[k.type];
    let opsparingTekst = '';
    if (k.type === 'opsparing') {
      if (p.retning === 'ud') opsparingTekst = k.system === 'opsparingskonto' ? 'Hævet' : 'Solgt';
      else opsparingTekst = 'Opsparing';
    }
    let udlaegTekst = '';
    if (R.erUdlaeg(p)) {
      udlaegTekst = `Lagt ud for ${p.person}`;
      if (p.egenDel > 0) udlaegTekst += ` · din del ${R.formatKr(p.egenDel)}`;
      udlaegTekst += p.betalt ? ' · Betalt' : ' · Ikke betalt';
    }
    const undertekst = [p.note && !udlaegTekst ? k.navn : '', p.auto ? `Automatisk kl. ${p.tid || '23:59'}` : '', opsparingTekst, udlaegTekst].filter(Boolean).join(' · ');
    const fast = p.fastId && findFast(p.fastId);
    const maerke = fast ? ` <span class="fast-maerke">Fast · ${esc(R.INTERVALLER[fast.interval].navn.toLowerCase())}</span>` : '';
    return `<button class="post ${p.auto ? 'auto' : ''}" data-id="${esc(p.id)}">
      <span class="post-tekst"><strong>${esc(p.note || k.navn)}</strong>${undertekst || maerke ? `<small>${esc(undertekst)}${maerke}</small>` : ''}</span>
      <span class="tal">${fortegn}${R.formatKr(Math.abs(beloeb))}</span>
    </button>`;
  };

  rod.innerHTML = `${fasteKort()}${maanedsvaelger()}
    ${grupper.length ? grupper.map((g) => `<h3 class="dato">${datoTekst(g.dato)}</h3><div class="kort liste">${g.poster.map(raekke).join('')}</div>`).join('')
      : tom('Ingen posteringer i denne måned. Tryk på + for at tilføje en.')}`;

  bindMaanedsvaelger(rod);
  bindFaste(rod);
  $$('.post', rod).forEach((b) => { b.onclick = () => aabnPost(S.poster.find((p) => p.id === b.dataset.id)); });
}

// "Faste posteringer" øverst under Poster: sammenfoldet, med næste dato, Ret og Stop.
function fasteKort() {
  const km = katMap();
  const liste = fasteListe().map((f) => ({ f, naeste: R.naesteDato(f) })).sort((a, b) => (a.naeste || '').localeCompare(b.naeste || ''));
  if (!liste.length) return '';
  const fortegn = (f) => {
    const type = km[f.kategoriId] ? km[f.kategoriId].type : 'udgift';
    if (type === 'indtaegt') return '+';
    if (type === 'udgift' || f.retning === 'ud') return '−';
    return '';
  };
  const foerste = liste[0];
  const aaben = !!S.fasteAaben;
  const udgiftPrMd = liste.filter(({ f }) => km[f.kategoriId] && km[f.kategoriId].type === 'udgift')
    .reduce((s, { f }) => s + f.beloeb * R.INTERVALLER[f.interval].pr, 0);
  return `<div class="kort fremhaevet tilgode ${aaben ? 'aaben' : ''}">
    <button class="faste-top" id="knap-faste" aria-expanded="${aaben}">
      <span class="kat-linje"><span>Faste posteringer</span><span class="tilgode-pil" aria-hidden="true">▾</span></span>
      <span class="hjaelp">${liste.length} faste${foerste.naeste ? ` · næste: ${esc(foerste.f.note || (km[foerste.f.kategoriId] || {}).navn || '')} ${R.formatDato(foerste.naeste)}` : ''}</span>
    </button>
    ${aaben ? `<div class="faste-liste">
      ${liste.map(({ f, naeste }) => `<div class="fast-raekke">
        <div class="kat-linje"><span>${esc(f.note || (km[f.kategoriId] || {}).navn || 'Fast postering')}</span><span class="tal">${fortegn(f)}${R.formatKr(f.beloeb)}</span></div>
        <small>${esc(R.INTERVALLER[f.interval].navn)}${naeste ? ` · næste ${R.formatDato(naeste)}` : ''} · ${esc((km[f.kategoriId] || {}).navn || 'Ukendt kategori')}</small>
        <div class="fast-handlinger">
          <button type="button" class="link-knap" data-ret-fast="${esc(f.id)}">Ret</button>
          <button type="button" class="link-knap fare" data-stop-fast="${esc(f.id)}">Stop</button>
        </div>
      </div>`).join('')}
      ${udgiftPrMd ? `<div class="fast-raekke kat-linje"><span class="hjaelp">Faste udgifter pr. måned i snit</span><strong class="tal">−${R.formatKr(udgiftPrMd)}</strong></div>` : ''}
    </div>` : ''}
  </div>`;
}

function bindFaste(rod) {
  const top = $('#knap-faste', rod);
  if (!top) return;
  top.onclick = () => { S.fasteAaben = !S.fasteAaben; tegnPoster(); };
  $$('[data-ret-fast]', rod).forEach((b) => {
    b.onclick = async () => {
      const f = findFast(b.dataset.retFast);
      const svar = await spoerg(`Nyt beløb for ${f.note || 'den faste postering'} fra næste gang (${R.formatDato(R.naesteDato(f))}):`, { vaerdi: tilInput(f.beloeb), ok: 'Gem' });
      if (svar == null) return;
      const n = R.parseBeloeb(svar);
      if (!Number.isFinite(n) || n <= 0) { toast('Skriv et beløb større end 0'); return; }
      f.beloeb = n;
      await gemFaste(fasteListe());
      toast('Beløb rettet fremover');
      tegnPoster();
    };
  });
  $$('[data-stop-fast]', rod).forEach((b) => {
    b.onclick = async () => {
      const f = findFast(b.dataset.stopFast);
      if (!(await spoerg(`Stop ${f.note || 'den faste postering'}? De posteringer, der allerede er oprettet, bliver liggende, men der kommer ikke flere.`, { ok: 'Stop', fare: true }))) return;
      await gemFaste(fasteListe().filter((x) => x.id !== f.id));
      toast('Gentagelsen er stoppet');
      tegnPoster();
    };
  });
}

// ---------- Ny / ret postering ----------

let redigerPostId = null;
let kategoriValgtManuelt = false;
let retning = 'ind';
// Udlæg i formularen: valgt person, din dels kategori, genvejsbrøk (fx 0,5) og om det er betalt.
const U = { person: null, egenKat: null, broek: null, betalt: false, betaltDato: null };

// Seneste kategori, retning og person brugt til hver note, fx "netto" → Mad og drikke.
function kategoriForslag() {
  const forslag = {};
  const sorteret = S.poster.filter((p) => !p.auto && p.note).sort((a, b) => a.dato.localeCompare(b.dato) || (a.oprettet || 0) - (b.oprettet || 0));
  for (const p of sorteret) forslag[p.note.trim().toLowerCase()] = { kategoriId: p.kategoriId, retning: p.retning || 'ind', person: p.person || null };
  return forslag;
}

// Først en note, du har skrevet før; så en tidligere note inde i den nye (fx "netto" i "Netto City"); til sidst butikslisten.
function findForslag(note) {
  const tekst = note.trim();
  if (!tekst) return null;
  const laert = kategoriForslag();
  if (laert[tekst.toLowerCase()]) return { ...laert[tekst.toLowerCase()], kilde: 'tidligere' };
  let bedst = null;
  for (const [n, f] of Object.entries(laert)) {
    if (n.length >= 3 && R.indeholderOrd(tekst, n) && (!bedst || n.length > bedst.n.length)) bedst = { n, f };
  }
  if (bedst) return { ...bedst.f, kilde: 'tidligere' };
  const kid = R.butiksKategori(tekst);
  return kid ? { kategoriId: kid, retning: 'ind', person: null, kilde: 'butik' } : null;
}

const erUdlaegKat = (kid) => !!(katMap()[kid] && katMap()[kid].system === 'udlaeg');

// ---------- Udlæg i formularen ----------

function tegnPersoner() {
  $('#person-chips').innerHTML = personer()
    .map((n) => `<button type="button" class="chip ${n === U.person ? 'aktiv' : ''}" data-person="${esc(n)}" aria-pressed="${n === U.person}">${esc(n)}</button>`).join('')
    + '<button type="button" class="chip ny" data-ny-person>+ Ny person</button>';
}

function tegnEgenKategorier() {
  const kategorier = kategorierAf('udgift').filter((k) => k.system !== 'udlaeg');
  if (!kategorier.some((k) => k.id === U.egenKat)) {
    // Gæt din dels kategori ud fra noten (fx "Netto" → Mad og drikke), ellers den første.
    const kid = R.butiksKategori($('#form-post').note.value);
    U.egenKat = kategorier.some((k) => k.id === kid) ? kid : kategorier[0] && kategorier[0].id;
  }
  $('#egen-kat-chips').innerHTML = kategorier
    .map((k) => `<button type="button" class="chip ${k.id === U.egenKat ? 'aktiv' : ''}" data-egen-kat="${esc(k.id)}">${esc(k.navn)}</button>`).join('');
}

async function nyPerson() {
  const navn = ((await spoerg('Hvad hedder personen?', { vaerdi: '', ok: 'Tilføj', tastatur: 'text' })) || '').trim();
  if (!navn) return;
  const findes = personer().find((n) => n.toLowerCase() === navn.toLowerCase());
  if (!findes) await gemIndstilling('personer', [...personer(), navn]);
  U.person = findes || navn;
  opdaterUdlaeg();
}

// Viser boksen, når kategorien er "Lagt ud for en anden", og regner delingen ud.
function opdaterUdlaeg() {
  const f = $('#form-post');
  const vis = erUdlaegKat(f.kategori.value);
  $('#udlaeg-felt').hidden = !vis;
  if (!vis) return;
  tegnPersoner();
  const deler = $('#del-udgift').checked;
  $('#del-felter').hidden = !deler;
  const beloeb = R.parseBeloeb(f.beloeb.value);
  const harBeloeb = Number.isFinite(beloeb) && beloeb > 0;
  if (deler && U.broek && harBeloeb) $('#egen-del').value = tilInput(R.afrund(beloeb * U.broek));
  $$('[data-broek]').forEach((b) => b.classList.toggle('aktiv', Number(b.dataset.broek) === U.broek));
  const egen = deler ? R.parseBeloeb($('#egen-del').value) : 0;
  const anden = harBeloeb && Number.isFinite(egen) ? R.afrund(beloeb - egen) : null;
  const hvem = U.person || 'Personen';
  $('#anden-del-tekst').textContent = `${hvem} betaler`;
  $('#anden-del').textContent = anden == null ? '–' : R.formatKr(anden);
  let info = '';
  if (!U.person) info = 'Vælg, hvem der skal betale.';
  else if (!deler) info = harBeloeb ? `Hele beløbet, ${R.formatKr(beloeb)}, skal betales af ${U.person}.` : `Hele beløbet skal betales af ${U.person}.`;
  $('#udlaeg-info').textContent = info;
  $('#udlaeg-info').hidden = !info;
  if (deler) tegnEgenKategorier();
  const status = $('#betalt-status');
  status.hidden = !redigerPostId || !S.poster.some((p) => p.id === redigerPostId && R.erUdlaeg(p));
  status.innerHTML = U.betalt
    ? `Markeret som betalt${U.betaltDato ? ` ${R.formatDato(U.betaltDato)}` : ''}. <button type="button" class="link-knap" data-betalt-skift>Ikke betalt alligevel</button>`
    : `Ikke betalt endnu. <button type="button" class="link-knap" data-betalt-skift>Markér som betalt</button>`;
}

function nulstilUdlaeg(post) {
  const udlaeg = post && R.erUdlaeg(post);
  U.person = udlaeg ? post.person : null;
  U.egenKat = udlaeg ? post.egenKategoriId || null : null;
  U.broek = null;
  U.betalt = udlaeg ? !!post.betalt : false;
  U.betaltDato = udlaeg ? post.betaltDato || null : null;
  $('#del-udgift').checked = !!(udlaeg && post.egenDel > 0);
  $('#egen-del').value = udlaeg && post.egenDel > 0 ? tilInput(post.egenDel) : '';
}

// Kun opsparing har en retning: "Sæt ind / køb" eller "Hæv / sælg".
function saetRetning(r) {
  retning = r;
  $$('#retning-vaelger button').forEach((b) => b.classList.toggle('aktiv', b.dataset.retning === r));
}

function vaelgKategori(kategoriId) {
  $('#form-post').kategori.value = kategoriId || '';
  $$('#kategori-chips .chip').forEach((c) => {
    const valgt = c.dataset.kid === kategoriId;
    c.classList.toggle('aktiv', valgt);
    c.setAttribute('aria-pressed', valgt);
  });
  opdaterUdlaeg();
  opdaterGentag();
}

// Viser typens kategorier som knapper. Uden kategoriId vælges den første.
function saetType(type, kategoriId) {
  $$('#type-vaelger button').forEach((b) => b.classList.toggle('aktiv', b.dataset.type === type));
  $('#retning-vaelger').hidden = type !== 'opsparing';
  const kategorier = kategorierAf(type).filter((k) => k.system !== 'overskud');
  $('#kategori-chips').innerHTML = kategorier
    .map((k) => `<button type="button" class="chip" data-kid="${esc(k.id)}">${esc(k.navn)}</button>`).join('');
  vaelgKategori(kategoriId || (kategorier[0] && kategorier[0].id));
}

function visDato() {
  const v = $('#form-post').dato.value;
  $('#dato-visning').textContent = v ? R.formatDato(v) : 'Vælg dato';
  opdaterGentag();
}

// ---------- Gentag i formularen ----------

let gentagInterval = 'maaned';
const kanGentages = (kid) => !!(katMap()[kid] && !['udlaeg', 'overskud'].includes(katMap()[kid].system));

// Viser "Gentag" for alle kategorier undtagen udlæg. En postering, der allerede er fast, viser i stedet sin gentagelse.
function opdaterGentag() {
  const f = $('#form-post');
  const eks = redigerPostId && S.poster.find((p) => p.id === redigerPostId);
  const fast = eks && eks.fastId && findFast(eks.fastId);
  $('#gentag-felt').hidden = !kanGentages(f.kategori.value);
  $('#gentag-skift').hidden = !!fast;
  $('#fast-info').hidden = !fast;
  if (fast) {
    $('#gentag-valg').hidden = true;
    const naeste = R.naesteDato(fast);
    $('#fast-info').textContent = `Fast · ${R.INTERVALLER[fast.interval].navn.toLowerCase()}${naeste ? ` · næste ${R.formatDato(naeste)}` : ''}. Gentagelsen rettes eller stoppes under Poster → Faste posteringer.`;
    return;
  }
  const til = $('#gentag').checked;
  $('#gentag-valg').hidden = !til;
  if (!til) return;
  $('#interval-chips').innerHTML = Object.entries(R.INTERVALLER)
    .map(([id, i]) => `<button type="button" class="chip ${id === gentagInterval ? 'aktiv' : ''}" data-interval="${id}" aria-pressed="${id === gentagInterval}">${i.navn}</button>`).join('');
  const start = f.dato.value || R.idag();
  const datoer = [1, 2].map((n) => R.formatDato(R.gentagDato(start, gentagInterval, n)));
  $('#gentag-info').textContent = `Næste gang: ${datoer[0]}, derefter ${datoer[1]} …`;
}

async function aabnPost(post) {
  if (post && post.auto) {
    await besked('Denne postering laves automatisk den sidste dag i måneden kl. 23:59 ud fra månedens overskud og kan ikke rettes. Ret i stedet månedens andre posteringer, så regnes den om.');
    return;
  }
  const f = $('#form-post');
  redigerPostId = post ? post.id : null;
  kategoriValgtManuelt = !!post;
  const type = post && katMap()[post.kategoriId] ? katMap()[post.kategoriId].type : 'udgift';
  f.beloeb.value = post ? tilInput(post.beloeb) : '';
  f.beloeb.setCustomValidity('');
  f.note.value = post ? post.note : '';
  f.dato.value = post ? post.dato : R.idag();
  $('#gentag').checked = false;
  gentagInterval = 'maaned';
  visDato();
  nulstilUdlaeg(post);
  saetType(type, post && post.kategoriId);
  saetRetning(post && post.retning === 'ud' ? 'ud' : 'ind');
  $('#post-titel').textContent = post ? 'Ret postering' : 'Ny postering';
  $('#knap-slet-post').hidden = !post;
  $('#forslag').textContent = '';

  const noter = [...new Set(S.poster.filter((p) => !p.auto && p.note)
    .sort((a, b) => b.dato.localeCompare(a.dato)).map((p) => p.note))].slice(0, 60);
  $('#note-liste').innerHTML = noter.map((n) => `<option value="${esc(n)}">`).join('');

  $('#dlg-post').showModal();
  if (!post) f.beloeb.focus();
}

function foreslaaKategori() {
  if (kategoriValgtManuelt) return;
  const f = $('#form-post');
  const forslag = findForslag(f.note.value);
  const k = forslag && katMap()[forslag.kategoriId];
  if (!k || k.system === 'overskud') { $('#forslag').textContent = ''; return; }
  if (forslag.person && personer().includes(forslag.person)) U.person = forslag.person;
  saetType(k.type, k.id);
  saetRetning(forslag.retning);
  $('#forslag').textContent = forslag.kilde === 'butik' ? '· foreslået ud fra butikken' : '· foreslået ud fra tidligere';
}

async function gemPost(e) {
  e.preventDefault();
  const f = e.target;
  const beloeb = R.parseBeloeb(f.beloeb.value);
  if (!Number.isFinite(beloeb) || beloeb <= 0) {
    f.beloeb.setCustomValidity('Skriv et beløb større end 0');
    f.beloeb.reportValidity();
    return;
  }
  if (!f.kategori.value) { toast('Vælg en kategori'); return; }
  const eksisterende = S.poster.find((p) => p.id === redigerPostId);
  const post = {
    id: redigerPostId || nyId(),
    dato: f.dato.value || R.idag(),
    beloeb,
    kategoriId: f.kategori.value,
    note: f.note.value.trim(),
    auto: false,
    oprettet: eksisterende ? eksisterende.oprettet : Date.now(),
  };
  if (katMap()[post.kategoriId].type === 'opsparing' && retning === 'ud') post.retning = 'ud';
  if (erUdlaegKat(post.kategoriId)) {
    if (!U.person) { toast('Vælg, hvem du har lagt ud for'); return; }
    post.person = U.person;
    post.egenDel = 0;
    if ($('#del-udgift').checked) {
      const egen = R.parseBeloeb($('#egen-del').value);
      if (!Number.isFinite(egen) || egen <= 0 || egen >= beloeb) { toast('Din del skal være mellem 0 og hele beløbet'); return; }
      if (!U.egenKat) { toast('Vælg en kategori til din del'); return; }
      post.egenDel = egen;
      post.egenKategoriId = U.egenKat;
    }
    post.betalt = U.betalt;
    if (U.betalt) post.betaltDato = U.betaltDato || R.idag();
  }

  // Faste posteringer: en rettelse kan gælde kun denne gang eller også fremover.
  if (eksisterende && eksisterende.fastId) post.fastId = eksisterende.fastId;
  const fast = post.fastId && findFast(post.fastId);
  if (fast && kanGentages(post.kategoriId)) {
    const aendret = eksisterende.beloeb !== post.beloeb || eksisterende.note !== post.note || eksisterende.kategoriId !== post.kategoriId
      || (eksisterende.retning || 'ind') !== (post.retning || 'ind');
    if (aendret) {
      const tekst = eksisterende.beloeb !== post.beloeb
        ? `${post.note || 'Posteringen'} ændres fra ${R.formatKr(eksisterende.beloeb)} til ${R.formatKr(post.beloeb)} Skal det nye beløb kun gælde denne postering, eller også de næste gange?`
        : `${post.note || 'Posteringen'} er en fast postering. Skal ændringen kun gælde denne postering, eller også de næste gange?`;
      const valg = await spoerg(tekst, { ok: 'Også fremover', tredje: 'Kun denne gang' });
      if (!valg) return;
      if (valg === 'ok') {
        Object.assign(fast, { beloeb: post.beloeb, note: post.note, kategoriId: post.kategoriId, retning: post.retning || 'ind' });
        await gemFaste(fasteListe());
      }
    }
  } else if (!post.fastId && $('#gentag').checked && kanGentages(post.kategoriId)) {
    // Ny gentagelse: denne postering er første gang.
    const ny = { id: nyId(), kategoriId: post.kategoriId, beloeb: post.beloeb, note: post.note, retning: post.retning || 'ind', interval: gentagInterval, startDato: post.dato, sidst: post.dato };
    post.fastId = ny.id;
    await gemFaste([...fasteListe(), ny]);
  }

  S.poster = S.poster.filter((p) => p.id !== post.id).concat(post);
  await DB.gem('poster', post);
  await synkFaste();
  await synkOverskud();
  $('#dlg-post').close();
  toast(eksisterende ? 'Postering rettet' : 'Postering gemt');
  tegnVisning();
}

async function sletPost() {
  if (!redigerPostId || !(await spoerg('Slet denne postering?', { ok: 'Slet', fare: true }))) return;
  S.poster = S.poster.filter((p) => p.id !== redigerPostId);
  await DB.slet('poster', redigerPostId);
  await synkOverskud();
  $('#dlg-post').close();
  toast('Postering slettet');
  tegnVisning();
}

// ---------- Formue ----------

const BTYPER = { aktie: 'Aktier og ETF\'er', krypto: 'Kryptovaluta', fond: 'Investeringsfonde', skins: 'CS-skins' };

function vaerdiAf(b) {
  if (b.kursmode === 'manuel') return b.manuelVaerdi || 0;
  return b.sidsteKurs != null ? b.antal * b.sidsteKurs : 0;
}

// ---------- Kurser ----------
// Krypto: højst hvert 30. minut. Twelve Data (amerikanske papirer): én gang om dagen.
// Marketstack (danske papirer): hver anden dag som standard (msInterval), og højst MS_GRAENSE opslag om måneden.
// Alt hentes kun, når Formue åbnes.

const MS_GRAENSE = 90;
const MS_MAANED = 100;
const kildeAf = (b) => (b.type === 'krypto' ? 'coingecko' : b.kilde || 'twelvedata');
const msInterval = () => S.indst.msInterval || 2;

function datoAf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const dagNr = (dato) => Math.round(Date.UTC(+dato.slice(0, 4), +dato.slice(5, 7) - 1, +dato.slice(8, 10)) / 864e5);

// Marketstack-opslag brugt i denne måned (tælles af appen selv, på denne enhed).
function msForbrug() {
  const f = S.indst.msForbrug;
  return f && f.maaned === R.maaned(R.idag()) ? f.antal : 0;
}
const taelMs = (antal) => gemIndstilling('msForbrug', { maaned: R.maaned(R.idag()), antal: msForbrug() + antal });

function skalOpdateres(b) {
  // Seneste forsøg tæller også, så et papir uden kurs ikke koster et opslag, hver gang Formue åbnes.
  const sidst = Math.max(b.opdateret || 0, b.forsoegt || 0);
  if (!sidst) return true;
  const kilde = kildeAf(b);
  if (kilde === 'coingecko') return Date.now() - sidst > 30 * 60 * 1000;
  if (kilde === 'marketstack') return dagNr(R.idag()) - dagNr(datoAf(sidst)) >= msInterval();
  return datoAf(sidst) !== R.idag();
}

function saetKurs(b, r) {
  b.sidsteKurs = r.kurs;
  b.kursDato = r.dato || null;
  b.opdateret = Date.now();
  b.fejl = null;
}

// Henter kurser til listen af beholdninger. Danske papirer hentes samlet fra Marketstack inden for grænsen.
async function hentKurser(liste) {
  const nu = Date.now();
  for (const b of liste.filter((x) => kildeAf(x) !== 'marketstack')) {
    try { saetKurs(b, await Kurser.kursDKK(b, { twelvedata: S.indst.noegle })); } catch (e) { b.fejl = e.message; }
    b.forsoegt = nu;
  }
  const ms = liste.filter((x) => kildeAf(x) === 'marketstack');
  if (!ms.length) return;
  if (!S.indst.msNoegle) { ms.forEach((b) => { b.fejl = 'Mangler Marketstack-nøgle til danske papirer (se Indstillinger)'; }); return; }
  const symboler = [...new Set(ms.map((b) => b.msSymbol))];
  const hent = symboler.slice(0, Math.max(0, MS_GRAENSE - msForbrug()));
  if (hent.length) {
    try {
      const res = await Kurser.marketstackKurser(hent, S.indst.msNoegle);
      await taelMs(hent.length);
      for (const b of ms.filter((x) => hent.includes(x.msSymbol))) {
        if (res[b.msSymbol]) saetKurs(b, res[b.msSymbol]);
        else b.fejl = 'Marketstack har ingen kurs på dette papir. Vælg "Indtast værdi" i stedet.';
        b.forsoegt = nu;
      }
    } catch (e) {
      // En forkert nøgle tæller ikke hos Marketstack; andre fejl kan have kostet opslag.
      if (!/nøglen virker ikke/.test(e.message)) await taelMs(hent.length);
      ms.filter((x) => hent.includes(x.msSymbol)).forEach((b) => { b.fejl = e.message; b.forsoegt = nu; });
    }
  }
  ms.filter((x) => !hent.includes(x.msSymbol)).forEach((b) => {
    b.fejl = `Appen har brugt ${MS_GRAENSE} Marketstack-opslag i denne måned og henter først nye danske kurser i næste måned.`;
  });
}

// alle = true: hent alle kurser nu (knappen "Opdater kurser"). Ellers kun dem, der er for gamle.
async function opdaterKurser(alle = false) {
  const auto = S.beholdninger.filter((b) => b.kursmode === 'auto');
  const liste = alle ? auto : auto.filter(skalOpdateres);
  if (!liste.length || S.henterKurser) return;
  S.henterKurser = true;
  if (S.visning === 'formue') tegnFormue();
  try {
    await hentKurser(liste);
    // Gem kun dem, der stadig findes, så en beholdning slettet under opslaget ikke kommer igen.
    await DB.gemMange('beholdninger', liste.filter((b) => S.beholdninger.includes(b)));
  } finally {
    S.henterKurser = false;
  }
  if (S.visning === 'formue') tegnFormue();
}

async function opdaterKurserNu() {
  const ms = new Set(S.beholdninger.filter((b) => b.kursmode === 'auto' && kildeAf(b) === 'marketstack').map((b) => b.msSymbol)).size;
  if (ms && !(await spoerg(`Det bruger ${ms} af dine Marketstack-opslag. Du har brugt ${msForbrug()} af ${MS_MAANED} i ${R.maanedNavn(R.maaned(R.idag()))}. Danske kurser er lukkekurser og ændrer sig kun én gang om dagen.`, { ok: 'Opdater' }))) return;
  await opdaterKurser(true);
}

// Gemmer dagens formue, så udviklingen kan vises som graf.
async function gemSnapshot(likvidBeloeb, investeringer) {
  const snap = { dato: R.idag(), likvid: R.afrund(likvidBeloeb), investeringer: R.afrund(investeringer), total: R.afrund(likvidBeloeb + investeringer) };
  const eks = S.snapshots.find((s) => s.dato === snap.dato);
  if (eks && eks.total === snap.total && eks.likvid === snap.likvid) return false;
  S.snapshots = S.snapshots.filter((s) => s.dato !== snap.dato).concat(snap);
  await DB.gem('snapshots', snap);
  return true;
}

function tegnFormue() {
  const rod = $('#vis-formue');
  const lik = likvid();
  const investeringer = S.beholdninger.reduce((s, b) => s + vaerdiAf(b), 0);
  const total = lik + investeringer;
  const senest = Math.max(0, ...S.beholdninger.map((b) => b.opdateret || 0));

  const raekke = (b) => {
    const kursDato = b.kursDato ? ` · kurs fra ${R.formatDato(b.kursDato)}` : '';
    const detalje = b.kursmode === 'manuel'
      ? 'Indtastet værdi'
      : b.sidsteKurs != null ? `${tilInput(b.antal)} stk. × ${R.formatKr(b.sidsteKurs)}${kursDato}` : 'Ingen kurs endnu';
    return `<button class="post" data-bid="${esc(b.id)}">
      <span class="post-tekst"><strong>${esc(b.navn)}</strong><small>${esc(detalje)}</small>${b.fejl && b.kursmode === 'auto' ? `<small class="fejl">${esc(b.fejl)}</small>` : ''}</span>
      <span class="tal">${R.formatKr(vaerdiAf(b))}</span>
    </button>`;
  };
  const grupper = Object.keys(BTYPER).map((type) => {
    const liste = S.beholdninger.filter((b) => b.type === type).sort((a, b) => a.navn.localeCompare(b.navn, 'da'));
    if (!liste.length) return '';
    const sum = liste.reduce((s, b) => s + vaerdiAf(b), 0);
    return `<h4>${BTYPER[type]}<span class="tal">${R.formatKr(sum)}</span></h4><div class="liste">${liste.map(raekke).join('')}</div>`;
  }).join('');

  const snaps = [...S.snapshots].sort((a, b) => a.dato.localeCompare(b.dato));

  rod.innerHTML = `
    ${S.indst.startSaldo == null ? startSaldoKort() : ''}
    <div class="kort fremhaevet">
      <div class="etiket">Samlet formue</div>
      <div class="stort-tal">${R.formatKr(total)}</div>
    </div>
    <div class="kort">
      <h3>Likvid beholdning (opsparingskonto)<span class="tal">${R.formatKr(lik)}</span></h3>
      <p class="hjaelp">Startsaldo ${R.formatKr(S.indst.startSaldo)} fra ${R.maanedNavn(S.indst.startMaaned)} + indsat − hævet på opsparingskontoen + overførte overskud.</p>
      <button id="knap-ret-saldo" class="knap sekundaer">Ret saldo</button>
    </div>
    <div class="kort">
      <h3>Investeringer<span class="tal">${R.formatKr(investeringer)}</span></h3>
      ${grupper || tom('Ingen beholdninger endnu. Tilføj dine aktier, krypto, fonde og CS-skins, når du er klar.')}
      <div class="knaprad">
        <button id="knap-ny-beholdning" class="knap">Tilføj beholdning</button>
        ${S.beholdninger.some((b) => b.kursmode === 'auto') ? `<button id="knap-opdater" class="knap sekundaer" ${S.henterKurser ? 'disabled' : ''}>${S.henterKurser ? 'Henter kurser …' : 'Opdater kurser'}</button>` : ''}
      </div>
      ${senest ? `<p class="hjaelp">Kurser opdateret ${R.formatTidspunkt(senest)}.</p>` : ''}
    </div>
    <div class="kort">
      <h3>Udvikling i formue</h3>
      ${snaps.length > 1 ? '<div class="graf"><canvas id="c-formue" role="img" aria-label="Udvikling i formue"></canvas></div>'
        : tom('Grafen tegnes, når der er gemt værdier fra mindst to dage. Appen gemmer formuen, hver dag du åbner Formue.')}
    </div>`;

  bindStartSaldo(rod);
  $('#knap-ret-saldo', rod).onclick = retSaldo;
  $('#knap-ny-beholdning', rod).onclick = () => aabnBeholdning(null);
  const opdater = $('#knap-opdater', rod);
  if (opdater) opdater.onclick = opdaterKurserNu;
  $$('[data-bid]', rod).forEach((b) => { b.onclick = () => aabnBeholdning(S.beholdninger.find((x) => x.id === b.dataset.bid)); });

  if (snaps.length > 1) {
    Grafer.udvikling('c-formue', snaps.map((s) => R.formatDato(s.dato)), [
      { navn: 'Samlet formue', data: snaps.map((s) => s.total), farve: 0 },
      { navn: 'Likvid beholdning', data: snaps.map((s) => s.likvid), farve: 1 },
      { navn: 'Investeringer', data: snaps.map((s) => s.investeringer), farve: 2 },
    ], true);
  }

  if (!S.henterKurser) {
    gemSnapshot(lik, investeringer).then((nyt) => { if (nyt && snaps.length < 2 && S.snapshots.length > 1 && S.visning === 'formue') tegnFormue(); });
  }
}

async function retSaldo() {
  const svar = await spoerg('Hvor mange penge står der på opsparingskontoen lige nu?', { vaerdi: tilInput(likvid()), ok: 'Gem' });
  if (svar == null) return;
  const n = R.parseBeloeb(svar);
  if (!Number.isFinite(n)) { toast('Skriv et beløb'); return; }
  await gemIndstilling('startSaldo', R.afrund((S.indst.startSaldo || 0) + n - likvid()));
  toast('Saldo rettet');
  tegnFormue();
}

// ---------- Ny / ret beholdning ----------

let redigerBeholdningId = null;

function opdaterBeholdningsFelter() {
  const f = $('#form-beholdning');
  if (f.btype.value === 'skins') f.kursmode.value = 'manuel';
  $('#kursmode-felt').hidden = f.btype.value === 'skins';
  const auto = f.kursmode.value === 'auto';
  $('#auto-felter').hidden = !auto;
  $('#manuel-felter').hidden = auto;
}

function visValgtPapir() {
  const f = $('#form-beholdning');
  const kilde = { marketstack: ' · dansk kurs fra Marketstack', twelvedata: ' · kurs fra Twelve Data' }[f.kilde.value] || '';
  $('#valgt-papir').textContent = f.symbol.value ? `Valgt: ${f.symbol.value}${f.boers.value ? ` (${f.boers.value})` : ''}${f.btype.value === 'krypto' ? '' : kilde}` : 'Søg og vælg et papir, så appen kan hente kursen.';
}

function aabnBeholdning(b) {
  const f = $('#form-beholdning');
  redigerBeholdningId = b ? b.id : null;
  f.btype.value = b ? b.type : 'aktie';
  f.kursmode.value = b ? b.kursmode : 'auto';
  f.navn.value = b ? b.navn : '';
  f.symbol.value = b ? b.symbol || '' : '';
  f.boers.value = b ? b.boers || '' : '';
  f.kilde.value = b && b.type !== 'krypto' ? kildeAf(b) : '';
  f.mssymbol.value = b ? b.msSymbol || '' : '';
  f.antal.value = b ? tilInput(b.antal) : '';
  f.vaerdi.value = b ? tilInput(b.manuelVaerdi) : '';
  f.soeg.value = '';
  $('#soege-resultater').innerHTML = '';
  $('#beholdning-fejl').textContent = '';
  $('#beholdning-titel').textContent = b ? 'Ret beholdning' : 'Ny beholdning';
  $('#knap-slet-beholdning').hidden = !b;
  opdaterBeholdningsFelter();
  visValgtPapir();
  $('#dlg-beholdning').showModal();
}

async function soegPapir() {
  const f = $('#form-beholdning');
  const tekst = f.soeg.value.trim();
  const ul = $('#soege-resultater');
  if (!tekst) return;
  ul.innerHTML = '<li class="hjaelp">Søger …</li>';
  try {
    // Søgningen er gratis (Twelve Data og CoinGecko) og bruger ingen Marketstack-opslag.
    const resultater = f.btype.value === 'krypto' ? await Kurser.soegKrypto(tekst) : await Kurser.soegAktie(tekst);
    if (!resultater.length) { ul.innerHTML = '<li class="hjaelp">Ingen resultater. Prøv et andet navn, eller vælg "Indtast værdi".</li>'; return; }
    const lukket = resultater.filter((r) => !r.kilde).length;
    const kildeTekst = { marketstack: 'Dansk kurs fra Marketstack', twelvedata: 'Kurs fra Twelve Data' };
    ul.innerHTML = resultater.map((r, i) => (!r.kilde
      ? `<li><button type="button" disabled>${esc(r.visning)}<small>${esc(r.grund)}</small></button></li>`
      : `<li><button type="button" data-i="${i}">${esc(r.visning)}${kildeTekst[r.kilde] ? `<small>${kildeTekst[r.kilde]}</small>` : ''}</button></li>`)).join('')
      + (lukket === resultater.length ? '<li class="hjaelp">Appen kan ikke hente kurs på nogen af papirerne. Vælg "Indtast værdi" i stedet.</li>' : '');
    $$('button[data-i]', ul).forEach((knap) => {
      knap.onclick = () => {
        const r = resultater[Number(knap.dataset.i)];
        f.symbol.value = r.symbol;
        f.boers.value = r.boers;
        f.kilde.value = r.kilde === 'coingecko' ? '' : r.kilde;
        f.mssymbol.value = r.msSymbol || '';
        if (!f.navn.value) f.navn.value = r.navn;
        ul.innerHTML = '';
        visValgtPapir();
      };
    });
  } catch (e) {
    ul.innerHTML = `<li class="fejl">${esc(e.message)}</li>`;
  }
}

async function gemBeholdning(e) {
  e.preventDefault();
  const f = e.target;
  const fejl = (tekst) => { $('#beholdning-fejl').textContent = tekst; };
  const kursmode = f.btype.value === 'skins' ? 'manuel' : f.kursmode.value;
  const navn = f.navn.value.trim();
  if (!navn) return fejl('Skriv et navn.');
  const eks = S.beholdninger.find((b) => b.id === redigerBeholdningId);
  const b = { ...(eks || {}), id: redigerBeholdningId || nyId(), type: f.btype.value, kursmode, navn };

  if (kursmode === 'auto') {
    const antal = R.parseBeloeb(f.antal.value);
    if (!f.symbol.value) return fejl('Søg og vælg et papir først.');
    if (!Number.isFinite(antal) || antal <= 0) return fejl('Skriv hvor mange du har.');
    const nytPapir = !eks || eks.symbol !== f.symbol.value || eks.boers !== f.boers.value || eks.type !== b.type;
    Object.assign(b, { symbol: f.symbol.value, boers: f.boers.value, antal });
    if (b.type !== 'krypto') {
      // Gamle beholdninger uden kilde beholder Twelve Data.
      b.kilde = f.kilde.value || (eks && eks.kilde) || 'twelvedata';
      if (b.kilde === 'marketstack') b.msSymbol = f.mssymbol.value;
      else delete b.msSymbol;
    }
    if (nytPapir) {
      fejl('Henter kurs …');
      b.sidsteKurs = null;
      b.kursDato = null;
      b.opdateret = 0;
      b.forsoegt = 0;
      await hentKurser([b]);
    }
  } else {
    const vaerdi = R.parseBeloeb(f.vaerdi.value);
    if (!Number.isFinite(vaerdi) || vaerdi < 0) return fejl('Skriv værdien i kroner.');
    b.manuelVaerdi = vaerdi;
  }

  S.beholdninger = S.beholdninger.filter((x) => x.id !== b.id).concat(b);
  await DB.gem('beholdninger', b);
  $('#dlg-beholdning').close();
  toast(b.fejl && kursmode === 'auto' ? 'Gemt, men kursen kunne ikke hentes' : 'Beholdning gemt');
  tegnFormue();
}

async function sletBeholdning() {
  if (!redigerBeholdningId || !(await spoerg('Slet denne beholdning?', { ok: 'Slet', fare: true }))) return;
  S.beholdninger = S.beholdninger.filter((b) => b.id !== redigerBeholdningId);
  await DB.slet('beholdninger', redigerBeholdningId);
  $('#dlg-beholdning').close();
  tegnFormue();
}

// ---------- Indstillinger ----------

function tegnIndstillinger() {
  const rod = $('#vis-indstillinger');
  rod.innerHTML = `
    <div class="kort">
      <h3>Opsparingskonto</h3>
      <label>Startsaldo (kr.)<input id="ind-saldo" inputmode="decimal" value="${esc(tilInput(S.indst.startSaldo))}"></label>
      <label>Startmåned<input id="ind-start" type="month" value="${esc(S.indst.startMaaned)}"></label>
      <p class="hjaelp">Likvid beholdning = startsaldo + det, du sætter ind på "Opsparingskonto" − det, du hæver + "Overskud overført til opsparingskonto". Månedsoverskuddet overføres den sidste dag i hver måned kl. 23:59, fra startmåneden og frem.</p>
      <button id="knap-gem-konto" class="knap">Gem</button>
    </div>
    <div class="kort">
      <h3>Aktiekurser</h3>
      <label>Nøgle fra Twelve Data (amerikanske papirer)<input id="ind-noegle" autocomplete="off" spellcheck="false" value="${esc(S.indst.noegle)}"></label>
      <label>Nøgle fra Marketstack (danske papirer)<input id="ind-msnoegle" autocomplete="off" spellcheck="false" value="${esc(S.indst.msNoegle)}"></label>
      <label>Hent danske kurser automatisk
        <select id="ind-msinterval">
          ${[[1, 'Hver dag'], [2, 'Hver anden dag'], [3, 'Hver tredje dag'], [4, 'Hver fjerde dag'], [7, 'En gang om ugen'], [14, 'Hver anden uge']]
            .map(([n, tekst]) => `<option value="${n}" ${n === msInterval() ? 'selected' : ''}>${tekst}</option>`).join('')}
        </select>
      </label>
      <p class="hjaelp" id="ms-overslag"></p>
      <p class="hjaelp">Marketstack: <strong>${msForbrug()} af ${MS_MAANED}</strong> opslag brugt i ${R.maanedNavn(R.maaned(R.idag()))} på denne enhed. Appen stopper selv ved ${MS_GRAENSE}. <button type="button" class="link-knap" id="knap-ret-forbrug">Ret tallet</button></p>
      <p class="hjaelp">Kurserne hentes kun, når du åbner Formue: amerikanske papirer en gang om dagen og danske efter valget ovenfor. Søgning er gratis. Nøglerne gemmes kun på denne enhed. Krypto kræver ingen nøgle.</p>
      <button id="knap-gem-noegle" class="knap">Gem</button>
    </div>
    <div class="kort">
      <h3>Kategorier</h3>
      ${TYPEORDEN.map((type) => `
        <h4>${R.TYPER[type]}</h4>
        <ul class="kat-redigering">
          ${kategorierAf(type).map((k) => `<li>
            <input data-kid="${esc(k.id)}" value="${esc(k.navn)}" aria-label="Navn på kategori">
            ${k.system ? '<span class="laast" title="Bruges af appens regler">Fast</span>' : `<button class="knap fare lille" data-slet-kat="${esc(k.id)}">Slet</button>`}
          </li>`).join('')}
          <li><input data-ny-kat="${type}" placeholder="Ny kategori"><button class="knap lille" data-tilfoej="${type}">Tilføj</button></li>
        </ul>`).join('')}
    </div>
    <div class="kort">
      <h3>Personer</h3>
      <p class="hjaelp">Dem, du kan vælge, når du har lagt ud for en anden. Nye navne gemmes automatisk, når du skriver dem på en postering.</p>
      <ul class="kat-redigering">
        ${personer().map((n, i) => `<li>
          <input data-person-nr="${i}" value="${esc(n)}" aria-label="Navn på person">
          <button class="knap fare lille" data-slet-person="${i}">Slet</button>
        </li>`).join('')}
        <li><input id="ny-person" placeholder="Nyt navn"><button class="knap lille" id="knap-ny-person">Tilføj</button></li>
      </ul>
    </div>
    <div class="kort">
      <h3>Backup og flytning</h3>
      <p class="hjaelp">Dine data ligger kun på denne enhed. Eksportér en backup jævnligt, og brug filen til at se dine tal på computeren eller flytte til en ny telefon.</p>
      <p class="hjaelp">${S.indst.senestEksport ? `Senest eksporteret ${R.formatTidspunkt(S.indst.senestEksport).slice(0, 10)}.` : 'Du har ikke eksporteret endnu.'}</p>
      <div class="knaprad">
        <button id="knap-eksport" class="knap">Eksportér</button>
        <label class="knap sekundaer">Importér<input id="fil-import" type="file" accept="application/json,.json" hidden></label>
      </div>
    </div>`;

  $('#knap-gem-konto', rod).onclick = async () => {
    const saldo = R.parseBeloeb($('#ind-saldo', rod).value);
    const start = $('#ind-start', rod).value;
    if (!Number.isFinite(saldo)) { toast('Skriv en startsaldo'); return; }
    if (!/^\d{4}-\d{2}$/.test(start)) { toast('Vælg en startmåned'); return; }
    await gemIndstilling('startSaldo', saldo);
    await gemIndstilling('startMaaned', start);
    await synkOverskud();
    toast('Gemt');
  };
  // Overslag: danske papirer × antal hentninger på 30 dage, hvis Formue åbnes hver dag.
  const visOverslag = () => {
    const antal = new Set(S.beholdninger.filter((b) => b.kursmode === 'auto' && kildeAf(b) === 'marketstack').map((b) => b.msSymbol)).size;
    const interval = Number($('#ind-msinterval', rod).value);
    const opslag = antal * Math.ceil(30 / interval);
    $('#ms-overslag', rod).textContent = antal
      ? `Med dine ${antal} danske papirer bruger det højst cirka ${opslag} opslag om måneden.${opslag > MS_GRAENSE ? ` Det er over grænsen på ${MS_GRAENSE}, så vælg sjældnere.` : ''}`
      : 'Du har ingen danske papirer med automatisk kurs endnu.';
  };
  visOverslag();
  $('#ind-msinterval', rod).onchange = visOverslag;
  $('#knap-gem-noegle', rod).onclick = async () => {
    await gemIndstilling('noegle', $('#ind-noegle', rod).value.trim());
    await gemIndstilling('msNoegle', $('#ind-msnoegle', rod).value.trim());
    await gemIndstilling('msInterval', Number($('#ind-msinterval', rod).value));
    toast('Gemt');
  };
  $('#knap-ret-forbrug', rod).onclick = async () => {
    const svar = await spoerg(`Hvor mange Marketstack-opslag er brugt i ${R.maanedNavn(R.maaned(R.idag()))}? Du kan se det præcise tal på din konto hos Marketstack.`, { vaerdi: String(msForbrug()), ok: 'Gem', tastatur: 'numeric' });
    if (svar == null) return;
    const n = Math.round(R.parseBeloeb(svar));
    if (!Number.isFinite(n) || n < 0) { toast('Skriv et tal'); return; }
    await gemIndstilling('msForbrug', { maaned: R.maaned(R.idag()), antal: n });
    tegnIndstillinger();
  };
  $$('[data-kid]', rod).forEach((input) => {
    input.onchange = async () => {
      const k = S.kategorier.find((x) => x.id === input.dataset.kid);
      const navn = input.value.trim();
      if (!navn) { input.value = k.navn; return; }
      k.navn = navn;
      await DB.gem('kategorier', k);
      toast('Kategori omdøbt');
    };
  });
  $$('[data-slet-kat]', rod).forEach((knap) => {
    knap.onclick = async () => {
      const id = knap.dataset.sletKat;
      const antal = S.poster.filter((p) => p.kategoriId === id || p.egenKategoriId === id).length;
      if (antal) { await besked(`Kategorien bruges af ${antal} postering(er). Flyt dem til en anden kategori, før du sletter den.`); return; }
      if (fasteListe().some((f) => f.kategoriId === id)) { await besked('Kategorien bruges af en fast postering. Stop den under Poster → Faste posteringer, før du sletter kategorien.'); return; }
      if (!(await spoerg('Slet kategorien?', { ok: 'Slet', fare: true }))) return;
      S.kategorier = S.kategorier.filter((k) => k.id !== id);
      await DB.slet('kategorier', id);
      tegnIndstillinger();
    };
  });
  $$('[data-tilfoej]', rod).forEach((knap) => {
    knap.onclick = async () => {
      const type = knap.dataset.tilfoej;
      const navn = $(`[data-ny-kat="${type}"]`, rod).value.trim();
      if (!navn) return;
      const k = { id: nyId(), type, navn, system: null, orden: Math.max(...S.kategorier.map((x) => x.orden)) + 1 };
      S.kategorier.push(k);
      await DB.gem('kategorier', k);
      tegnIndstillinger();
    };
  });
  $$('[data-person-nr]', rod).forEach((input) => {
    input.onchange = async () => {
      const liste = [...personer()];
      const gammel = liste[Number(input.dataset.personNr)];
      const navn = input.value.trim();
      if (!navn || liste.some((n) => n !== gammel && n.toLowerCase() === navn.toLowerCase())) { input.value = gammel; return; }
      liste[Number(input.dataset.personNr)] = navn;
      await gemIndstilling('personer', liste);
      // Udlæg til personen følger med det nye navn.
      const ret = S.poster.filter((p) => p.person === gammel);
      ret.forEach((p) => { p.person = navn; });
      if (ret.length) await DB.gemMange('poster', ret);
      toast('Navn rettet');
    };
  });
  $$('[data-slet-person]', rod).forEach((knap) => {
    knap.onclick = async () => {
      const liste = [...personer()];
      const navn = liste[Number(knap.dataset.sletPerson)];
      const aabne = R.tilGode(S.poster).filter((p) => p.person === navn).length;
      if (aabne) { await besked(`${navn} har ${aabne} udlæg, der ikke er betalt endnu. Markér dem som betalt, før du sletter navnet.`); return; }
      if (!(await spoerg(`Slet ${navn} fra listen? Gamle posteringer beholder navnet.`, { ok: 'Slet', fare: true }))) return;
      await gemIndstilling('personer', liste.filter((n) => n !== navn));
      tegnIndstillinger();
    };
  });
  $('#knap-ny-person', rod).onclick = async () => {
    const navn = $('#ny-person', rod).value.trim();
    if (!navn) return;
    if (!personer().some((n) => n.toLowerCase() === navn.toLowerCase())) await gemIndstilling('personer', [...personer(), navn]);
    tegnIndstillinger();
  };
  $('#knap-eksport', rod).onclick = eksporter;
  $('#fil-import', rod).onchange = (e) => { if (e.target.files[0]) importer(e.target.files[0]); };
}

async function eksporter() {
  const data = { app: 'okonomi', version: 1, eksporteret: new Date().toISOString() };
  for (const store of DB.STORES) data[store] = await DB.hentAlle(store);
  const navn = `okonomi-backup-${R.idag()}.json`;
  const fil = new File([JSON.stringify(data, null, 2)], navn, { type: 'application/json' });
  const telefon = matchMedia('(pointer: coarse)').matches;
  try {
    if (telefon && navigator.canShare && navigator.canShare({ files: [fil] })) {
      await navigator.share({ files: [fil], title: 'Økonomi-backup' });
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(fil);
      a.download = navn;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  } catch (e) {
    if (e.name === 'AbortError') return;
    toast('Eksporten fejlede');
    return;
  }
  await gemIndstilling('senestEksport', Date.now());
  if (S.visning === 'indstillinger') tegnIndstillinger();
}

async function importer(fil) {
  let data;
  try {
    data = JSON.parse(await fil.text());
    if (data.app !== 'okonomi' || !Array.isArray(data.poster) || !Array.isArray(data.kategorier)) throw new Error();
  } catch {
    await besked('Filen er ikke en backup fra denne app.');
    return;
  }
  const antal = data.poster.filter((p) => !p.auto).length;
  if (!(await spoerg(`Backuppen indeholder ${antal} posteringer. Alle nuværende data på denne enhed bliver erstattet. Fortsæt?`, { ok: 'Erstat', fare: true }))) return;
  for (const store of DB.STORES) {
    await DB.toem(store);
    if (Array.isArray(data[store]) && data[store].length) await DB.gemMange(store, data[store]);
  }
  await indlaes();
  await synkFaste();
  await synkOverskud();
  toast('Backup indlæst');
  visVisning('maaned');
}

// ---------- Start ----------

async function start() {
  try {
    await DB.aabn();
    await indlaes();
    await synkFaste();
    await synkOverskud();
  } catch (e) {
    $('main').innerHTML = `<p class="fejl">Appen kunne ikke åbne sit lager: ${esc(e.message)}</p>`;
    return;
  }

  $$('.faner button').forEach((b) => { b.onclick = () => visVisning(b.dataset.vis); });
  $('#knap-indstillinger').onclick = () => visVisning('indstillinger');
  $('#knap-ny').onclick = () => aabnPost(null);
  $$('[data-luk]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });

  const fp = $('#form-post');
  fp.onsubmit = gemPost;
  fp.beloeb.oninput = () => { fp.beloeb.setCustomValidity(''); opdaterUdlaeg(); };
  $('#person-chips').onclick = (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    if (chip.hasAttribute('data-ny-person')) { nyPerson(); return; }
    U.person = chip.dataset.person;
    opdaterUdlaeg();
  };
  $('#del-udgift').onchange = () => {
    if ($('#del-udgift').checked && !$('#egen-del').value) U.broek = 0.5;
    opdaterUdlaeg();
  };
  $('#egen-del').oninput = () => { U.broek = null; opdaterUdlaeg(); };
  $('#gentag').onchange = opdaterGentag;
  $('#interval-chips').onclick = (e) => {
    const chip = e.target.closest('[data-interval]');
    if (!chip) return;
    gentagInterval = chip.dataset.interval;
    opdaterGentag();
  };
  $$('[data-broek]').forEach((b) => { b.onclick = () => { U.broek = Number(b.dataset.broek); opdaterUdlaeg(); }; });
  $('#egen-kat-chips').onclick = (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    U.egenKat = chip.dataset.egenKat;
    tegnEgenKategorier();
  };
  $('#betalt-status').onclick = (e) => {
    if (!e.target.closest('[data-betalt-skift]')) return;
    U.betalt = !U.betalt;
    U.betaltDato = U.betalt ? R.idag() : null;
    opdaterUdlaeg();
  };
  fp.note.oninput = foreslaaKategori;
  $('#kategori-chips').onclick = (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    kategoriValgtManuelt = true;
    $('#forslag').textContent = '';
    vaelgKategori(chip.dataset.kid);
  };
  $$('#type-vaelger button').forEach((b) => {
    b.onclick = () => { kategoriValgtManuelt = true; $('#forslag').textContent = ''; saetType(b.dataset.type); };
  });
  $$('#retning-vaelger button').forEach((b) => { b.onclick = () => saetRetning(b.dataset.retning); });
  fp.dato.onchange = visDato;
  // Den rigtige datovælger ligger usynligt oven på datoen; på computer åbnes den med showPicker.
  fp.dato.onclick = () => { try { fp.dato.showPicker(); } catch { /* ikke understøttet */ } };
  $('#knap-slet-post').onclick = sletPost;

  const fb = $('#form-beholdning');
  fb.onsubmit = gemBeholdning;
  fb.btype.onchange = () => {
    fb.kursmode.value = fb.btype.value === 'fond' || fb.btype.value === 'skins' ? 'manuel' : 'auto';
    fb.symbol.value = '';
    fb.boers.value = '';
    fb.kilde.value = '';
    fb.mssymbol.value = '';
    $('#soege-resultater').innerHTML = '';
    opdaterBeholdningsFelter();
    visValgtPapir();
  };
  $$('[name="kursmode"]', fb).forEach((r) => { r.onchange = opdaterBeholdningsFelter; });
  $('#knap-soeg').onclick = soegPapir;
  fb.soeg.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); soegPapir(); } };
  $('#knap-slet-beholdning').onclick = sletBeholdning;

  // Når appen åbnes igen (fx efter et månedsskifte), opdateres overskud og kurser.
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    await synkFaste();
    await synkOverskud();
    tegnVisning();
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', tegnVisning);

  const faner = $('.faner');
  faner.addEventListener('click', (e) => {
    // Kurserne hentes kun, når Formue åbnes, og kun dem, der er for gamle (se skalOpdateres).
    if (e.target.dataset.vis === 'formue') opdaterKurser();
  });

  visVisning('maaned');

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js');
  }
}

document.addEventListener('DOMContentLoaded', start);
