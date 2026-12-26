// Écrans de l'appli (voir les maquettes) : accueil, ajout rapide, opérations, import, historique, réglages.
import * as store from './store.js';
import * as sync from './sync.js';
import * as storage from './storage.js';
import { BANK_PKG, BUCKETS, BUCKET_KEYS, SUBS, bucketLabel, bucketColor, summarize, monthsOf, todayISO, shiftMonth, periodFn, currentPeriod, isWithdrawal, RETRAIT, suggestPay, payKeysOf, cycles, accountBalance, reconcile, balanceRows, isStalePending, STALE_DAYS } from './model.js';
import { decodeBuffer, parseBoursorama, prepareImport, ruleKeyOf, selectAccount, importedTwin } from './csv.js';
import { ic, logo, opIconName, subIcon, BUCKET_ICON } from './icons.js';
import { backFrom } from './nav.js';
import { isZip, unzipFirst } from './zip.js';
import { checkUpdate } from './update.js';
import { VERSION } from './version.js';

const E = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n, d = 0) => n.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' €';
const eur2 = (n) => eur(n, 2);
const pc = (n) => (n < 0 ? '−' + -n : String(n)); // pourcentage avec un vrai signe moins
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const monthLabel = (k) => {
  const [y, m] = k.split('-');
  const name = MONTHS[+m - 1];
  return `${name[0].toUpperCase()}${name.slice(1)} ${y}`;
};
const monthName = (k) => monthLabel(k).split(' ')[0].toLowerCase();
const longDay = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
function dayLabel(iso) {
  const today = todayISO();
  if (iso === today) return 'Aujourd’hui';
  const y = new Date();
  y.setDate(y.getDate() - 1);
  const yi = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  if (iso === yi) return 'Hier';
  return new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
}

const newAdd = () => ({ amt: '', type: 'out', bucket: 'wants', sub: 'Restau', note: '', pending: true });
const U = {
  tab: 'home',
  month: todayISO().slice(0, 7), // remplacé au démarrage par le mois budgétaire en cours
  filter: 'all',
  add: newAdd(),
  edit: null,
  imp: null,
  upd: null,
  flash: '',
};
let root;
let flashTimer;
let lastTab = '';
const flash = (m) => {
  U.flash = m;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    U.flash = '';
    render();
  }, 2600);
};

/* ---------- composants ---------- */
const monthBar = (sub = '') => `<div class="monthbar"><button class="ib" data-act="month" data-v="-1" aria-label="Mois précédent">${ic('left')}</button><div style="text-align:center"><div class="mtitle">${E(monthLabel(U.month))}</div>${sub ? `<div class="sm">${E(sub)}</div>` : ''}</div><button class="ib" data-act="month" data-v="1" aria-label="Mois suivant">${ic('right')}</button></div>`;
const shortDay = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
// Dates du mois budgétaire affiché (mode paye) : « 25 oct. → 24 nov. »
const cycleRange = (d) => {
  const c = cycles(d).find((x) => x.label === U.month);
  return c ? `${shortDay(c.date)} → ${c.end ? shortDay(c.end) : 'aujourd’hui'}` : '';
};
const backBar = (act, v, title) => `<div class="hd"><button class="ib" data-act="${act}"${v ? ` data-v="${v}"` : ''} aria-label="Retour">${ic('back')}</button><b style="font-size:17px">${title}</b><span style="width:40px"></span></div>`;
const bucketChip = (b, on, act, v, extra = '') => `<button class="chip ${extra} b-${b} ${on ? 'on' : ''}" data-act="${act}" data-v="${v}">${BUCKET_ICON[b] ? ic(BUCKET_ICON[b]) : ''}${bucketLabel(b)}</button>`;

function opRow(t, per, accDate) {
  const c = bucketColor(t.bucket);
  const p = per(t);
  const shifted = p !== t.date.slice(0, 7) ? `compté en ${monthName(p)}` : '';
  const funds = isWithdrawal(t) ? `finance les ${t.covers === 'wants' ? 'envies' : 'besoins'}` : '';
  const sub = [bucketLabel(t.bucket), t.sub, funds, shifted, t.pending ? (isStalePending(t, accDate) ? 'en attente depuis longtemps : à vérifier' : 'en attente de la banque') : ''].filter(Boolean).join(' · ');
  return `<div class="row tap" data-act="edit" data-v="${E(t.id)}"><div class="opic" style="--c:${c}">${ic(opIconName(t))}</div><div class="grow"><div>${E(t.label)}</div><div class="sm">${E(sub)}</div></div><div class="amt ${t.amount > 0 ? 'pos' : ''}">${t.amount > 0 ? '+' : ''}${eur2(t.amount).replace('-', '−')}</div></div>`;
}

// Tuile d'une catégorie : anneau (pourcentage des revenus, point = cible), montant, écart à la cible.
function bucketTile(k, s, d) {
  const color = BUCKETS[k].color;
  const t = d.settings.targets[k];
  const p = s.pct[k];
  const R = 26;
  const C = 2 * Math.PI * R;
  const dash = (C * Math.max(0, Math.min(100, p))) / 100;
  const ang = ((t / 100) * 360 - 90) * (Math.PI / 180);
  const ok = !s.off[k];
  // Montant jusqu'au seuil fixé : ce qu'on peut encore dépenser, ou ce qu'il reste à épargner
  const L = s.left[k];
  const status =
    k === 'savings' ? (L > 0.004 ? `${eur(L)} à épargner` : 'objectif atteint') : L >= -0.004 ? `reste ${eur(L)}` : `${eur(-L)} de trop`;
  const amount = k === 'savings' ? s.net.savings : s.spent[k];
  const cov = s.covered[k] || 0;
  const sub = k === 'savings' ? (s.withdrawn > 0 ? `${eur(s.spent.savings)} − ${eur(s.withdrawn)}` : '') : cov > 0 ? `${eur(cov)} via épargne` : '';
  const ring = `<svg class="ring" viewBox="0 0 64 64" role="img" aria-label="${bucketLabel(k)} ${pc(p)} %, cible ${t} %"><circle cx="32" cy="32" r="${R}" fill="none" stroke="var(--tint)" stroke-width="7"/>${dash > 0 ? `<circle cx="32" cy="32" r="${R}" fill="none" stroke="${color}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 32 32)"/>` : ''}<circle cx="${(32 + R * Math.cos(ang)).toFixed(1)}" cy="${(32 + R * Math.sin(ang)).toFixed(1)}" r="3" fill="currentColor"/><text x="32" y="37" text-anchor="middle" font-size="14" font-weight="700" fill="currentColor">${pc(p)} %</text></svg>`;
  return `<button class="tile3" data-act="gobucket" data-v="${k}">${ring}<b class="t3-l">${bucketLabel(k)}</b><b class="t3-a">${amount < 0 ? '−' + eur(-amount) : eur(amount)}</b><span class="t3-s ${ok ? 'ok' : 'warn'}">${status}</span><span class="t3-x">${sub}</span></button>`;
}

function home() {
  const d = store.get();
  const per = periodFn(d);
  const s = summarize(d, U.month);
  const recent = d.transactions.filter((t) => per(t) === U.month).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 3);
  const accDate = accountBalance(d)?.date;
  const S = sync.state;
  const needPay = !payKeysOf(d.settings).length && suggestPay(d);
  const used = s.total;
  // Solde certain : celui du dernier export Boursorama, tel quel (aucun calcul de l'appli)
  const bank = accountBalance(d);
  const over = s.base > 0 && used > s.base;
  const hero =
    s.base > 0
      ? `<div class="hero" data-act="detail"><div class="hero-top"><span class="hero-label">Reste ce mois</span>${ic('right')}</div><div class="hero-amt">${eur(s.rest)}</div><div class="hero-bar"><i style="width:${Math.max(0, Math.min(100, (used / s.base) * 100))}%${over ? ';background:var(--warn)' : ''}"></i></div><div class="hero-sub"><span>${eur(used)} utilisés</span><span>sur ${eur(s.base)}${s.fromSetting ? ' attendus' : ''}</span></div>${bank ? `<div class="hero-acc"><span>Solde Boursorama au ${E(shortDay(bank.date))}</span><b>${eur2(bank.exportBalance)}</b></div>` : ''}</div>`
      : `<div class="banner" data-act="go" data-v="set">${ic('wallet')}<span class="grow">Renseigne tes revenus mensuels dans les réglages, ou importe ton salaire.</span>${ic('right')}</div>`;
  return `${monthBar(cycleRange(d))}
${!S.ref ? `<div class="banner" data-act="go" data-v="set">${ic('cloud')}<span class="grow">Choisis où enregistrer tes données (téléphone ou Google Drive)</span>${ic('right')}</div>` : S.status === 'error' ? `<div class="banner" data-act="go" data-v="set" style="color:var(--danger)">${ic('cloud')}<span class="grow">Synchronisation impossible : voir les réglages</span>${ic('right')}</div>` : ''}
${needPay ? `<div class="banner" data-act="detectpay">${ic('calendar')}<span class="grow">Indique ta paye pour que les mois suivent ton salaire</span>${ic('right')}</div>` : ''}
${hero}
${s.base > 0 ? `<div class="tiles3">${BUCKET_KEYS.map((k) => bucketTile(k, s, d)).join('')}</div>` : ''}
${s.todo ? `<div class="banner todo" data-act="todo"><i class="dot"></i><span class="grow">${s.todo} opération${s.todo > 1 ? 's' : ''} à classer</span>${ic('right')}</div>` : ''}
${recent.length ? `<div class="sec">Dernières opérations<a data-act="go" data-v="ops">Tout voir ›</a></div><div class="grp">${recent.map((t) => opRow(t, per, accDate)).join('')}</div>` : `<div class="card empty">${logo(60)}<b>Rien pour ce mois</b><div class="sm">Importe ton export BoursoBank ou ajoute une dépense avec le bouton +.</div><button class="btn" data-act="go" data-v="import">${ic('upload')}Importer un export</button></div>`}`;
}

function addScreen() {
  const A = U.add;
  const subs = SUBS[A.bucket] || [];
  const color = A.type === 'out' ? BUCKETS[A.bucket].color : '#639922';
  return `<div class="hd"><button class="ib" data-act="go" data-v="home" aria-label="Fermer">${ic('x')}</button><b style="font-size:17px">Nouvelle opération</b><span style="width:40px"></span></div>
<div class="chips"><button class="chip f ${A.type === 'out' ? 'on' : ''}" data-act="atype" data-v="out">Dépense</button><button class="chip f ${A.type === 'in' ? 'on' : ''}" data-act="atype" data-v="in">Revenu</button></div>
<div><div class="big" style="color:${color}">${A.amt ? E(A.amt.replace('.', ',')) : '0'} €</div><div class="sm" style="text-align:center">Aujourd’hui · ${E(store.get().settings.me)}</div></div>
${A.type === 'out' ? `<div class="chips">${BUCKET_KEYS.map((b) => bucketChip(b, A.bucket === b, 'abucket', b, 'f')).join('')}</div>
<div class="chips">${subs.map((x) => `<button class="chip b-${A.bucket} ${A.sub === x ? 'on' : ''}" data-act="asub" data-v="${E(x)}">${ic(subIcon(x))}${E(x)}</button>`).join('')}</div>` : ''}
<input type="text" id="note" data-in="note" placeholder="Note (facultatif)" value="${E(A.note)}">
${A.type === 'out' ? `<label class="chk"><input type="checkbox" data-in="pending" ${A.pending ? 'checked' : ''}> Payé par carte ou virement : sera remplacé par l’opération de la banque à l’import (décoche pour des espèces)</label>` : ''}
<div class="keys">${['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', '⌫'].map((k) => `<button class="key" data-act="key" data-v="${k}">${k}</button>`).join('')}</div>
<button class="btn" data-act="asave">${ic('check')}Enregistrer</button>`;
}

function opsScreen() {
  const d = store.get();
  const per = periodFn(d);
  const F = [['all', 'Tout'], ['needs', 'Besoins'], ['wants', 'Envies'], ['savings', 'Épargne'], ['todo', 'À classer']];
  const accDate = accountBalance(d)?.date;
  let list = d.transactions.filter((t) => per(t) === U.month);
  if (U.filter === 'todo') list = list.filter((t) => !t.bucket);
  else if (U.filter === 'stale') list = d.transactions.filter((t) => isStalePending(t, accDate));
  else if (U.filter !== 'all') list = list.filter((t) => t.bucket === U.filter);
  list.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  let html = '';
  let rows = '';
  let last = '';
  const flushRows = () => {
    if (rows) html += `<div class="grp">${rows}</div>`;
    rows = '';
  };
  for (const t of list) {
    if (t.date !== last) {
      flushRows();
      last = t.date;
      html += `<div class="sm" style="margin-top:2px;font-weight:600;text-transform:capitalize">${E(dayLabel(t.date))}</div>`;
    }
    rows += opRow(t, per, accDate);
  }
  flushRows();
  return `<div class="hd"><h1>Opérations</h1><button class="ib" data-act="go" data-v="import" aria-label="Importer un export">${ic('upload')}</button></div>
${monthBar()}
<div class="chips">${F.map(([k, l]) => `<button class="chip ${BUCKETS[k] ? `b-${k}` : ''} ${U.filter === k ? 'on' : ''}" data-act="filter" data-v="${k}">${l}</button>`).join('')}</div>
${html || `<div class="card empty">${logo(52)}<b>Aucune opération</b><div class="sm">Rien dans ce filtre pour ${E(monthLabel(U.month))}.</div></div>`}`;
}

function editScreen() {
  const d = store.get();
  const t = d.transactions.find((x) => x.id === U.edit?.id);
  if (!t) return (U.tab = 'ops'), opsScreen();
  const key = ruleKeyOf(t.label);
  const all = [...BUCKET_KEYS, 'income', 'ignore'];
  const c = bucketColor(t.bucket);
  return `<div class="hd"><button class="ib" data-act="eclose" aria-label="Retour">${ic('back')}</button><b style="font-size:17px">Opération</b><span style="width:40px"></span></div>
<div class="card"><div class="row" style="padding:0"><div class="opic" style="--c:${c}">${ic(opIconName(t))}</div><div class="grow"><div style="font-size:17px;font-weight:700;white-space:normal">${E(t.label)}</div><div class="sm">${E(dayLabel(t.date))}</div></div><div class="amt" style="font-size:17px">${eur2(t.amount).replace('-', '−')}</div></div></div>
<b style="font-size:14px">Catégorie</b>
<div class="chips">${all.map((b) => bucketChip(b, t.bucket === b, 'ebucket', b)).join('')}</div>
${SUBS[t.bucket] ? `<div class="chips">${SUBS[t.bucket].map((x) => `<button class="chip b-${t.bucket} ${t.sub === x ? 'on' : ''}" data-act="esub" data-v="${E(x)}">${ic(subIcon(x))}${E(x)}</button>`).join('')}</div>` : ''}
${isWithdrawal(t) ? `<b style="font-size:14px">Cet argent a financé</b><div class="chips">${[['needs', 'Besoins'], ['wants', 'Envies']].map(([v, l]) => `<button class="chip b-${v} ${(t.covers === 'wants' ? 'wants' : 'needs') === v ? 'on' : ''}" data-act="ecovers" data-v="${v}">${l}</button>`).join('')}</div><div class="sm">Un retrait d’épargne qui finance une dépense (frais de véhicule, par exemple) n’est pas compté contre ton budget du mois.</div>` : ''}
${t.bucket === 'income' && key ? `<label class="chk"><input type="checkbox" data-in="paycheck" ${payKeysOf(d.settings).includes(key) ? 'checked' : ''}> C’est ma paye : elle ouvre le mois budgétaire</label>` : ''}
${(() => {
    const base = t.date.slice(0, 7);
    const cur = t.period || 'auto';
    const opts = [['auto', 'Automatique'], [shiftMonth(base, -1), monthLabel(shiftMonth(base, -1))], [base, monthLabel(base)], [shiftMonth(base, 1), monthLabel(shiftMonth(base, 1))]];
    return `<b style="font-size:14px">Compté dans le budget de</b><div class="chips">${opts.map(([v, l]) => `<button class="chip ${cur === v ? 'on' : ''}" data-act="eperiod" data-v="${v}">${E(l)}</button>`).join('')}</div><div class="sm">Laisse « Automatique » sauf si l’opération appartient à un autre mois.</div>`;
  })()}
${key ? `<label class="chk"><input type="checkbox" data-in="always" ${U.edit.always ? 'checked' : ''}> Toujours classer « ${E(key)} » ainsi</label>` : ''}
<button class="btn dng" data-act="edel">Supprimer l’opération</button>`;
}

function importScreen() {
  const d = store.get();
  const I = U.imp;
  const web = d.settings.bankMode === 'web';
  const bank = `<button class="btn sec" data-act="bank">${ic('bank')}1 · Ouvrir ${web ? 'le site' : 'l’appli'} BoursoBank</button>`;
  if (!I) {
    return `${backBar('go', 'ops', 'Importer un export')}
<div class="card"><div class="row" style="padding:0">${`<div class="opic" style="--c:#1D9E75">${ic('bank')}</div>`}<div class="sm grow" style="white-space:normal">${web ? 'Sur le site BoursoBank : ouvre ton compte, affiche les mouvements de la période voulue, puis exporte-les au format CSV.' : 'Dans l’appli BoursoBank : utilise la loupe pour choisir la période voulue, puis exporte les opérations au format CSV.'} Reviens ici ensuite.</div></div></div>
${bank}<button class="btn" data-act="pickcsv">${ic('upload')}2 · Choisir le fichier</button>`;
  }
  if (I.error) {
    return `${backBar('iclose', '', 'Importer un export')}<div class="banner" style="color:var(--danger)">${E(I.error)}</div><button class="btn" data-act="pickcsv">Choisir un autre fichier</button>`;
  }
  const open = I.groups.filter((g) => !g.bucket).length;
  return `${backBar('iclose', '', 'Importer un export')}
<div class="card"><div style="font-weight:600">${E(I.name)}</div><div class="sm">${I.fresh.length + I.dup} opérations lues${I.skipped ? ` · ${I.skipped} lignes ignorées` : ''}</div>${I.parsed?.accounts?.length > 1 ? `<div class="sm" style="margin-top:8px">Ce fichier contient plusieurs comptes : lequel suivre ?</div><div class="chips" style="margin-top:6px">${I.parsed.accounts.map((a) => `<button class="chip ${I.account === a ? 'on' : ''}" data-act="iaccount" data-v="${E(a)}">${E(a)}</button>`).join('')}</div>` : ''}</div>
<div class="tiles"><div class="tile"><b>${I.fresh.length}</b><span class="sm">nouvelles</span></div><div class="tile"><b>${I.dup}</b><span class="sm">déjà là</span></div><div class="tile"><b>${I.groups.reduce((n, g) => n + g.count, 0)}</b><span class="sm">à classer</span></div></div>
${I.groups.length ? `<b style="font-size:14px">À classer avant d’importer</b>${I.groups.map((g, i) => `<div class="card"><div class="line"><span>${E(g.label)}${g.count > 1 ? ` <span class="sm">×${g.count}</span>` : ''}</span><b>${eur2(g.total).replace('-', '−')}</b></div><div class="chips" style="margin-top:10px">${BUCKET_KEYS.concat(['income', 'ignore']).map((b) => bucketChip(b, g.bucket === b, 'ibucket', `${i}:${b}`)).join('')}</div></div>`).join('')}` : ''}
${I.confirmed ? `<div class="banner" style="cursor:default">${ic('check')}<span class="grow">${I.confirmed} opération${I.confirmed > 1 ? 's' : ''} saisie${I.confirmed > 1 ? 's' : ''} « en attente » confirmée${I.confirmed > 1 ? 's' : ''} par la banque</span></div>` : ''}
${I.anchor ? `<div class="sm" style="text-align:center">Solde du compte lu dans le fichier : <b>${eur2(I.anchor.balance)}</b> au ${E(longDay(I.anchor.date))}</div>` : ''}
<button class="btn" data-act="idoimport" style="margin-top:auto">${ic('check')}${I.fresh.length ? `Importer ${I.fresh.length} opération${I.fresh.length > 1 ? 's' : ''}${open ? ` (${open} resteront à classer)` : ''}` : I.anchor ? 'Mettre à jour le solde' : 'Rien de nouveau'}</button>`;
}

function detailScreen() {
  const d = store.get();
  const s = summarize(d, U.month);
  const sg = (n) => (n > 0.004 ? '+' : n < -0.004 ? '−' : '') + eur2(Math.abs(n));
  const line = (l, v, o = {}) => `<div class="line" style="padding:5px 0;${o.b ? 'font-weight:700;' : ''}"><span>${l}</span><span${o.c ? ` style="color:var(--${o.c})"` : ''}>${v}</span></div>`;
  const small = (t) => `<div class="sm" style="margin:2px 0 6px">${t}</div>`;
  const cyc = cycles(d);
  const c = cyc.find((x) => x.label === U.month);
  const range = c ? ` · du ${longDay(c.date)} ${c.end ? `au ${longDay(c.end)}` : 'à aujourd’hui'}` : '';
  const rec = reconcile(d, U.month);
  const bank = accountBalance(d);
  const nBal = balanceRows(d).length;
  const control = !rec
    ? ''
    : rec.gaps.length
      ? rec.gaps.map((g) => line(`Écart entre tes exports du ${E(longDay(g.from))} et du ${E(longDay(g.to))}`, sg(g.diff), { c: 'danger' })).join('') + small('Les opérations importées n’expliquent pas l’évolution du solde : il manque un export pour cette période, ou une opération importée a été supprimée. Le solde de départ est donc approximatif.')
      : nBal > 1
        ? small('✓ Contrôle : les soldes de tes exports concordent avec les opérations importées.')
        : small('Le contrôle des soldes sera possible à partir du 2e import.');
  // Du solde de début de mois (connu grâce aux soldes de l'export) au solde du compte : le reste du mois ne
  // mesure que ce mois-ci, le report explique la différence avec ce qu'affiche la banque.
  const compare = rec
    ? `<div class="card"><b>Du budget au solde de ton compte</b>
${line(`Report : solde au ${E(longDay(rec.openingDay))}`, eur2(rec.opening))}
${small('Ce qu’il y avait déjà sur le compte avant ce mois (lu dans tes exports).')}
${line('Opérations de ce mois', sg(rec.sumOps))}
${Math.abs(rec.elsewhere) > 0.004 ? line('Opérations de la période comptées dans un autre mois', sg(rec.elsewhere)) + small('Par exemple ton virement d’épargne de clôture.') : ''}
${Math.abs(rec.brought) > 0.004 ? line('Opérations d’autres dates comptées ici', sg(-rec.brought)) : ''}
${Math.abs(rec.cash) > 0.004 ? line('Opérations hors banque (espèces…)', sg(-rec.cash)) : ''}
<div class="sep" style="margin:4px 0"></div>
${rec.pendingIn ? line(`Solde du compte au ${E(longDay(rec.end))}`, eur2(rec.closing)) + line('Saisies en attente de la banque', sg(rec.pendingIn)) + line('Solde estimé', eur2(rec.estimated), { b: 1 }) : line(`Solde du compte au ${E(longDay(rec.end))}`, eur2(rec.estimated), { b: 1 })}
${small('À comparer avec le solde affiché par ta banque.')}
${control}
</div>`
    : `<div class="card"><b>Pour comparer avec ta banque</b>
${line('Somme de toutes les opérations', sg(s.allSum))}
${small(`${s.count} opération${s.count > 1 ? 's' : ''}${s.lastDate ? ` · la plus récente : ${E(longDay(s.lastDate))}` : ''}`)}
<div class="sm">Importe un export BoursoBank pour voir le solde de ton compte et le rapprocher de ce calcul.</div>
</div>`;
  const misc = [];
  if (s.pending.count) misc.push(line(`${s.pending.count} opération${s.pending.count > 1 ? 's' : ''} à classer`, sg(s.pending.sum), { c: 'warn' }) + small(`Non déduites du reste. Reste si on les déduit : <b>${eur2(s.restIfPending)}</b>.`) + `<button class="chip" data-act="todo">Voir les opérations à classer</button>`);
  if (s.ignored.count) misc.push(line(`${s.ignored.count} opération${s.ignored.count > 1 ? 's' : ''} ignorée${s.ignored.count > 1 ? 's' : ''}`, sg(s.ignored.sum)) + small('Classées « Ignoré » : exclues du calcul, mais elles ont bien bougé sur ton compte.'));
  if (bank?.stale.count) misc.push(line(`${bank.stale.count} saisie${bank.stale.count > 1 ? 's' : ''} en attente depuis plus de ${STALE_DAYS} jours`, sg(bank.stale.sum), { c: 'warn' }) + small('Jamais retrouvée(s) dans les exports : sans doute déjà passée(s) avec un autre montant. Elles ne sont plus ajoutées au solde du compte ; vérifie-les et supprime-les si besoin.') + `<button class="chip" data-act="stale">Voir ces opérations</button>`);
  return `${backBar('go', 'home', 'Détail du calcul')}
<div class="sm" style="text-align:center">${E(monthLabel(U.month))}${E(range)}</div>
<div class="card">
${s.fromSetting ? line('Revenus attendus <span class="sm">(réglage)</span>', sg(s.base)) + small(`Ta paye de ce mois n’est pas encore arrivée : reçu pour l’instant ${eur2(s.received)}.`) : line('Revenus', sg(s.base))}
${s.shiftedIn > 0.004 ? small(`dont ${eur2(s.shiftedIn)} reçus un autre mois et comptés ici`) : ''}
${s.refunds > 0.004 ? small(`dont ${eur2(s.refunds)} de remboursements supérieurs aux dépenses de leur catégorie`) : ''}
${line('Besoins', sg(-s.spent.needs))}${s.covered.needs > 0.004 ? small(`dont ${eur2(s.covered.needs)} financés par l’épargne · ${s.pctGross.needs} % au total, ${s.pct.needs} % hors épargne`) : ''}
${line('Envies', sg(-s.spent.wants))}${s.covered.wants > 0.004 ? small(`dont ${eur2(s.covered.wants)} financés par l’épargne · ${s.pctGross.wants} % au total, ${s.pct.wants} % hors épargne`) : ''}
${line('Épargne nette', sg(-s.net.savings))}${s.withdrawn > 0.004 ? small(`Versée ${eur2(s.spent.savings)} − retirée ${eur2(s.withdrawn)} (${pc(s.pct.savings)} % des revenus)`) : ''}
<div class="sep" style="margin:4px 0"></div>
${line('Reste ce mois', sg(s.rest), { b: 1 })}
</div>
<div class="card"><b>Pas pris en compte</b>
${misc.length ? misc.join('<div class="sep" style="margin:6px 0"></div>') : small('Rien : toutes les opérations du mois sont comptées.')}
</div>
${compare}`;
}

function histScreen() {
  const d = store.get();
  const months = [...new Set([todayISO().slice(0, 7), ...monthsOf(d)])].sort().reverse().slice(0, 6);
  const legend = BUCKET_KEYS.map((k) => `<span class="sm"><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${BUCKETS[k].color};margin-right:5px"></i>${BUCKETS[k].label}</span>`).join(' ');
  const T = d.settings.targets;
  return `<h1>Historique</h1><div class="chips" style="gap:16px">${legend}</div>
${months.map((m) => {
    const s = summarize(d, m);
    const ok = s.base > 0 && !s.off.needs && !s.off.wants && !s.off.savings;
    return `<div class="card tap" data-act="gomonth" data-v="${m}" style="cursor:pointer"><div class="line" style="margin-bottom:8px;align-items:center"><b>${E(monthLabel(m))}</b>${ok ? '<span class="pill ok">Cible atteinte</span>' : `<span class="sm">${s.pct.needs} / ${s.pct.wants} / ${pc(s.pct.savings)}</span>`}</div><div class="stack">${BUCKET_KEYS.map((k) => `<i style="width:${Math.max(0, Math.min(100, s.pct[k]))}%;background:${BUCKETS[k].color}"></i>`).join('')}</div>${ok ? `<div class="sm" style="margin-top:6px">${s.pct.needs} / ${s.pct.wants} / ${pc(s.pct.savings)}</div>` : ''}</div>`;
  }).join('')}
<div class="sm" style="text-align:center">Cible ${T.needs} / ${T.wants} / ${T.savings} (besoins / envies / épargne)</div>`;
}

function ago(ts) {
  if (!ts) return '';
  const m = Math.round((Date.now() - ts) / 60000);
  return m < 1 ? 'à l’instant' : m < 60 ? `il y a ${m} min` : `il y a ${Math.round(m / 60)} h`;
}

const sTitle = (icon, text, color) => `<div class="stitle"><div class="opic" style="--c:${color}">${ic(icon)}</div>${text}</div>`;

function setScreen() {
  const d = store.get();
  const S = sync.state;
  const T = d.settings.targets;
  const keys = payKeysOf(d.settings);
  const st = { off: 'Pas encore de fichier', idle: 'Prêt', syncing: 'Synchronisation…', ok: `Synchronisé · ${ago(S.last)}`, error: 'Erreur de synchronisation' }[S.status];
  const upd = U.upd;
  return `<h1>Réglages</h1>
<div class="card">${sTitle('cloud', 'Données', '#1D9E75')}
<div class="sm">${S.ref ? `Fichier : ${E(S.ref.name)}` : 'Choisis un fichier sur le téléphone ou dans Google Drive. Il est synchronisé automatiquement après chaque action.'}</div>
<div style="color:var(--${S.status === 'error' ? 'danger' : 'muted'});margin:6px 0 10px;font-size:14px">${E(st)}${S.error ? ` — ${E(S.error)}` : ''}</div>
<div class="chips"><button class="chip" data-act="pickfile" data-v="new">Créer un fichier</button><button class="chip" data-act="pickfile" data-v="open">Ouvrir un fichier existant</button>${S.ref ? '<button class="chip" data-act="syncnow">Synchroniser</button>' : ''}</div></div>
<div class="card">${sTitle('calendar', 'Ta paye', '#EF9F27')}
<div class="sm" style="margin-bottom:8px">Chaque virement de paye ouvre un mois budgétaire, quelle que soit sa date.</div>
${keys.length ? `<div class="chips">${keys.map((k) => `<span class="chip on" style="cursor:default">${E(k)} <span data-act="rmpay" data-v="${E(k)}" style="cursor:pointer;margin-left:8px" aria-label="Retirer">×</span></span>`).join('')}</div>` : '<div class="sm">Aucune paye définie : les mois suivent le calendrier.</div>'}
<div class="chips" style="margin-top:10px"><button class="chip" data-act="detectpay">Détecter ma paye</button></div>
${keys.length ? `<label class="chk" style="margin-top:10px"><input type="checkbox" data-in="closesav" ${d.settings.closeSavingsOnPayday !== false ? 'checked' : ''}> Un virement d’épargne fait le jour de la paye clôture le mois précédent (sinon il compte dans le nouveau mois)</label>` : `<div class="sm" style="margin:12px 0 4px">Sinon : revenus reçus à partir du jour … comptés le mois suivant (0 = désactivé)</div><input type="number" inputmode="numeric" min="0" max="31" data-in="shiftday" value="${d.settings.incomeShiftDay || 0}">`}</div>
<div class="card">${sTitle('wallet', 'Budget', '#7F77DD')}
<div class="sm" style="margin:0 0 4px">Revenu mensuel attendu (utilisé tant que la paye du mois n’est pas arrivée)</div><input type="number" inputmode="decimal" data-in="income" value="${d.settings.income || ''}" placeholder="2400">
<div class="sm" style="margin:12px 0 4px">Cibles en % : besoins / envies / épargne</div>
<div class="chips" style="flex-wrap:nowrap">${BUCKET_KEYS.map((k) => `<input type="number" inputmode="numeric" data-in="t-${k}" value="${T[k]}" aria-label="${BUCKETS[k].label}">`).join('')}</div>${T.needs + T.wants + T.savings !== 100 ? `<div class="sm" style="color:var(--danger);margin-top:6px">Les trois cibles font ${T.needs + T.wants + T.savings} % au lieu de 100 %.</div>` : ''}</div>
<div class="card">${sTitle('bank', 'BoursoBank', '#378ADD')}<div class="sm" style="margin:0 0 8px">Le bouton d’export ouvre :</div>
<div class="chips"><button class="chip f ${d.settings.bankMode !== 'web' ? 'on' : ''}" data-act="bankmode" data-v="app">L’appli</button><button class="chip f ${d.settings.bankMode === 'web' ? 'on' : ''}" data-act="bankmode" data-v="web">Le site web</button></div>
<div class="sm" style="margin:12px 0 4px">Adresse du site (mode « site web » ou si l’appli est absente)</div><input type="text" data-in="bankurl" value="${E(d.settings.bankUrl)}"></div>
<div class="card">${sTitle('info', `Version ${E(VERSION)}`, '#888780')}
<div class="sm" style="margin:0 0 10px">${!upd ? 'Vérifie s’il existe une nouvelle version sur GitHub.' : upd.state === 'checking' ? 'Vérification…' : upd.state === 'error' ? E(upd.msg) : upd.newer ? `Version ${E(upd.version)} disponible.` : 'Tu as la dernière version.'}</div>
<div class="chips"><button class="chip" data-act="checkupd">Vérifier</button>${upd?.newer ? '<button class="chip on" data-act="getupd">Télécharger</button>' : ''}</div></div>`;
}

/* ---------- rendu ---------- */
const NAV = [['home', 'home', 'Accueil'], ['ops', 'list', 'Opérations'], ['add'], ['hist', 'chart', 'Historique'], ['set', 'settings', 'Réglages']];

// Fenêtre « mise à jour disponible » : affichée au démarrage quand GitHub a une version plus récente.
function updPopup() {
  const u = U.upd;
  if (!U.updPopup || !u?.newer) return '';
  return `<div class="modal-bg" data-act="updlater"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="updt" data-act="noop">
<div class="opic" style="--c:#1D9E75">${ic('upload')}</div>
<b id="updt" style="font-size:18px">Mise à jour disponible</b>
<div class="sm">Budgeny ${E(u.version)} est sortie (tu as la ${E(VERSION)}). Le fichier s’ouvre dans ton navigateur : installe-le pour mettre l’appli à jour.</div>
<button class="btn" data-act="getupd">Télécharger la mise à jour</button>
<button class="chip" data-act="updlater">Plus tard</button>
</div></div>`;
}

const UPD_SKIP = 'budgeny.upd.skip';
// Vérification automatique au lancement de l'appli installée (pas de fenêtre deux fois pour la même version
// si on a répondu « Plus tard » ; la vérification manuelle reste dans les réglages).
async function autoCheckUpdate() {
  if (!storage.isNative()) return;
  try {
    const u = await checkUpdate();
    U.upd = { state: 'done', ...u };
    let skip = null;
    try {
      skip = localStorage.getItem(UPD_SKIP);
    } catch {
      /* stockage indisponible */
    }
    if (u.newer && skip !== u.version) U.updPopup = true;
    render();
  } catch {
    /* hors ligne ou GitHub injoignable : on réessaiera au prochain lancement */
  }
}

function render() {
  const screens = { home, detail: detailScreen, add: addScreen, ops: opsScreen, edit: editScreen, import: importScreen, hist: histScreen, set: setScreen };
  const hideNav = U.tab === 'add' || U.tab === 'edit';
  const body = screens[U.tab]();
  const changed = U.tab !== lastTab;
  lastTab = U.tab;
  const nav = hideNav
    ? ''
    : `<div class="nav">${NAV.map((n) => (n.length === 1 ? `<button class="fab" data-act="go" data-v="add" aria-label="Ajouter">${ic('plus')}</button>` : `<button class="nb ${U.tab === n[0] || (U.tab === 'import' && n[0] === 'ops') || (U.tab === 'detail' && n[0] === 'home') ? 'on' : ''}" data-act="go" data-v="${n[0]}"><span class="nbi">${ic(n[1])}</span>${n[2]}</button>`)).join('')}</div>`;
  const keep = changed ? 0 : root.querySelector('.screen')?.scrollTop || 0;
  root.innerHTML = `<div class="screen${changed ? ' anim' : ''}">${body}</div>${nav}${U.flash ? `<div class="toast">${E(U.flash)}</div>` : ''}${updPopup()}`;
  const sc = root.querySelector('.screen');
  if (sc) sc.scrollTop = keep;
}

/* ---------- actions ---------- */
const ACT = {
  go: (v) => {
    U.tab = v;
    if (v === 'add') U.add = newAdd();
  },
  detail: () => (U.tab = 'detail'),
  month: (v) => (U.month = shiftMonth(U.month, +v)),
  gomonth: (v) => {
    U.month = v;
    U.tab = 'home';
  },
  todo: () => {
    U.filter = 'todo';
    U.tab = 'ops';
  },
  stale: () => {
    U.filter = 'stale';
    U.tab = 'ops';
  },
  filter: (v) => (U.filter = v),
  gobucket: (v) => {
    U.filter = v;
    U.tab = 'ops';
  },
  atype: (v) => (U.add.type = v),
  abucket: (v) => {
    U.add.bucket = v;
    U.add.sub = SUBS[v][0];
  },
  asub: (v) => (U.add.sub = v),
  key: (k) => {
    const A = U.add;
    if (k === '⌫') A.amt = A.amt.slice(0, -1);
    else if (k === ',') {
      if (!A.amt.includes('.')) A.amt = (A.amt || '0') + '.';
    } else if (A.amt.length < 9 && !(A.amt.includes('.') && A.amt.split('.')[1].length >= 2)) A.amt += k;
  },
  asave: () => {
    const A = U.add;
    const v = parseFloat(A.amt);
    if (!(v > 0)) return flash('Saisis un montant');
    const out = A.type === 'out';
    const tx = {
      date: todayISO(),
      label: A.note.trim() || (out ? A.sub || bucketLabel(A.bucket) : 'Revenu'),
      amount: out ? -v : v,
      bucket: out ? A.bucket : 'income',
      sub: out ? A.sub : '',
      note: A.note.trim(),
      ...(out && A.pending ? { pending: true } : {}),
    };
    const twin = tx.pending && importedTwin(store.get(), tx);
    if (twin && !window.confirm(`La banque a déjà passé « ${twin.label} » (${eur2(twin.amount)}) le ${longDay(twin.date)}. L’ajouter quand même ?`)) return;
    store.addTx(tx);
    U.month = currentPeriod(store.get());
    U.tab = 'home';
    flash('Enregistré');
  },
  edit: (v) => {
    U.edit = { id: v, always: true };
    U.tab = 'edit';
  },
  eclose: () => (U.tab = 'ops'),
  ebucket: (v) => {
    const t = store.get().transactions.find((x) => x.id === U.edit.id);
    // Argent qui rentre classé en Épargne = retrait d'épargne
    store.updateTx(t.id, { bucket: v, sub: v === 'savings' && t.amount > 0 ? RETRAIT : '', covers: '' });
    const k = ruleKeyOf(t.label);
    if (U.edit.always && k) {
      const n = store.addRule({ k, bucket: v, sub: '' });
      if (n) flash(n === 1 ? '1 autre opération classée' : `${n} autres opérations classées`);
    }
  },
  esub: (v) => {
    const t = store.get().transactions.find((x) => x.id === U.edit.id);
    store.updateTx(U.edit.id, { sub: v });
    const k = t && ruleKeyOf(t.label);
    if (U.edit.always && k && t.bucket) store.addRule({ k, bucket: t.bucket, sub: v }); // la règle retient aussi la sous-catégorie
  },
  ecovers: (v) => store.updateTx(U.edit.id, { covers: v }),
  eperiod: (v) => store.updateTx(U.edit.id, { period: v === 'auto' ? '' : v }),
  edel: () => {
    if (!window.confirm('Supprimer cette opération ?')) return;
    store.deleteTx(U.edit.id);
    U.tab = 'ops';
    flash('Supprimée');
  },
  detectpay: () => {
    const d = store.get();
    const c = suggestPay(d);
    if (!c) return flash('Aucun revenu trouvé : importe d’abord un export');
    if (payKeysOf(d.settings).includes(c.key)) return flash('Ta paye est déjà enregistrée');
    if (!window.confirm(`Ta paye est-elle « ${c.label} » (${eur2(c.amount)}) ?`)) return;
    store.setSettings({ payKeys: [...new Set([...payKeysOf(d.settings), c.key])] });
    flash('Paye enregistrée : les mois suivent ton salaire');
  },
  rmpay: (v) => store.setSettings({ payKeys: payKeysOf(store.get().settings).filter((k) => k !== v) }),
  pickcsv: () => document.getElementById('csv').click(),
  bank: async () => {
    const s = store.get().settings;
    if (s.bankMode !== 'web') {
      if (await storage.openApp(BANK_PKG)) return;
      flash('Appli BoursoBank introuvable : ouverture du site');
    }
    await storage.openBrowser(s.bankUrl).catch((e) => flash(e?.message || 'Ouverture impossible'));
  },
  bankmode: (v) => store.setSettings({ bankMode: v }),
  iclose: () => (U.imp = null),
  iaccount: (v) => {
    U.imp = buildImport(U.imp.parsed, v, U.imp.name);
  },
  ibucket: (v) => {
    const [i, b] = v.split(':');
    const g = U.imp.groups[+i];
    g.bucket = g.bucket === b ? '' : b;
  },
  idoimport: () => {
    const I = U.imp;
    for (const g of I.groups) {
      if (!g.bucket) continue;
      for (const j of g.idxs) I.fresh[j].bucket = g.bucket;
      if (!g.key.startsWith('#')) store.addRule({ k: g.key, bucket: g.bucket });
    }
    const keep = (t) => Object.fromEntries(['note', 'period', 'covers', 'hint', 'cat', 'parent'].filter((k) => t[k]).map((k) => [k, t[k]]));
    store.addMany(I.fresh.map((t) => ({ date: t.date, vdate: t.vdate || t.date, label: t.label, amount: t.amount, bucket: t.bucket, sub: t.sub || (t.bucket === 'savings' && t.amount > 0 ? RETRAIT : ''), hash: t.hash, source: 'import', ...keep(t) })));
    for (const t of I.fresh) if (t.replaces) store.deleteTx(t.replaces); // saisie « en attente » confirmée par la banque
    store.setAccount(I.anchor);
    if (I.parsed?.accounts?.length > 1 && store.get().settings.account !== I.account) store.setSettings({ account: I.account });
    const n = I.fresh.length;
    U.imp = null;
    U.month = currentPeriod(store.get());
    U.tab = 'home';
    const c = I.confirmed ? ` · ${I.confirmed} en attente confirmée${I.confirmed > 1 ? 's' : ''}` : '';
    flash(n ? `${n} opération${n > 1 ? 's' : ''} importée${n > 1 ? 's' : ''}${c}` : 'Solde du compte mis à jour');
  },
  pickfile: async (v) => {
    try {
      await sync.choose(v === 'new');
      flash('Fichier connecté');
    } catch (e) {
      if (String(e?.message || e).includes('cancel') || e?.name === 'AbortError') return;
      flash(e?.message || 'Impossible de choisir le fichier');
    }
  },
  syncnow: () => sync.now(),
  checkupd: async () => {
    U.upd = { state: 'checking' };
    render();
    try {
      U.upd = { state: 'done', ...(await checkUpdate()) };
    } catch (e) {
      U.upd = { state: 'error', msg: e.message || 'Vérification impossible' };
    }
  },
  getupd: () => {
    U.updPopup = false;
    return storage.openBrowser(U.upd.url, { fallback: true }).catch((e) => flash(`Ouverture impossible : ${e?.message || e}`));
  },
  updlater: () => {
    U.updPopup = false;
    try {
      localStorage.setItem(UPD_SKIP, U.upd?.version || '');
    } catch {
      /* stockage indisponible */
    }
  },
  noop: () => {},
};

function onInput(el) {
  const k = el.dataset.in;
  if (k === 'note') U.add.note = el.value;
}
function onChange(el) {
  const k = el.dataset.in;
  const d = store.get();
  if (k === 'income') store.setSettings({ income: Math.max(0, parseFloat(el.value) || 0) });
  else if (k === 'shiftday') store.setSettings({ incomeShiftDay: Math.min(31, Math.max(0, parseInt(el.value, 10) || 0)) });
  else if (k?.startsWith('t-')) store.setSettings({ targets: { ...d.settings.targets, [k.slice(2)]: Math.max(0, parseInt(el.value, 10) || 0) } });
  else if (k === 'bankurl') store.setSettings({ bankUrl: /^https:\/\//.test(el.value.trim()) ? el.value.trim() : d.settings.bankUrl });
  else if (k === 'always') U.edit.always = el.checked;
  else if (k === 'pending') U.add.pending = el.checked;
  else if (k === 'closesav') store.setSettings({ closeSavingsOnPayday: el.checked });
  else if (k === 'paycheck') {
    const t = d.transactions.find((x) => x.id === U.edit?.id);
    const key = t && ruleKeyOf(t.label);
    if (!key) return;
    const keys = payKeysOf(d.settings);
    store.setSettings({ payKeys: el.checked ? [...new Set([...keys, key])] : keys.filter((x) => x !== key) });
  }
}

// Aperçu d'import pour le compte suivi (un export peut contenir plusieurs comptes).
function buildImport(parsed, account, name) {
  const p = selectAccount(parsed, account);
  return { name, parsed, account: p.account, skipped: parsed.skipped, anchor: p.anchor, ...prepareImport(p.transactions.map((t) => ({ ...t })), store.get()) };
}

async function onCsv(ev) {
  const f = ev.target.files?.[0];
  ev.target.value = '';
  if (!f) return;
  U.tab = 'import';
  try {
    let buf = await f.arrayBuffer();
    if (isZip(buf)) buf = (await unzipFirst(buf)).bytes;
    const parsed = parseBoursorama(decodeBuffer(buf));
    if (!parsed.ok) U.imp = { error: parsed.error };
    else if (!parsed.transactions.length) U.imp = { error: 'Aucune opération trouvée dans ce fichier.' };
    else U.imp = buildImport(parsed, store.get().settings.account, f.name);
  } catch (e) {
    U.imp = { error: e?.message?.includes('ZIP') || e?.message?.includes('archive') ? e.message : 'Lecture du fichier impossible.' };
  }
  render();
}

// Bouton retour d'Android : renvoie true si l'appli a géré le retour, false à l'Accueil (l'appli se ferme alors).
export function goBack() {
  const next = backFrom(U.tab, !!U.imp);
  if (!next) return false;
  if (next.clearImport) U.imp = null;
  U.tab = next.tab;
  render();
  return true;
}

export function init(el) {
  root = el;
  U.month = currentPeriod(store.get()); // mois budgétaire en cours (en mode paye, il peut porter le nom du mois suivant)
  setTimeout(autoCheckUpdate, 1500); // après l'affichage, pour ne pas ralentir le démarrage
  el.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    try {
      await ACT[a.dataset.act]?.(a.dataset.v, a);
    } catch (err) {
      flash(err?.message || 'Une erreur est survenue');
    }
    render();
  });
  el.addEventListener('input', (e) => e.target.closest('[data-in]') && onInput(e.target));
  el.addEventListener('change', (e) => {
    if (e.target.closest('[data-in]')) {
      onChange(e.target);
      render();
    }
  });
  document.getElementById('csv').addEventListener('change', onCsv);
  store.onChange(() => render());
  sync.onState(() => render());
  render();
}
