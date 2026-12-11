/* Lingua della landing: italiano o inglese.
   Ordine di scelta, come nell'app (components/LangProvider.tsx): ?lang= nell'indirizzo, poi la scelta salvata
   (localStorage "varco.lang", la stessa chiave dell'app), poi la lingua del browser (italiano solo se è italiano).
   Il testo della pagina resta scritto in italiano nell'HTML: in inglese questo script sostituisce i testi e gli
   attributi con il dizionario qui sotto, prima di main.js (entrambi defer, nell'ordine). Un testo che manca dal
   dizionario resta in italiano, senza errori. Il pulsante IT/EN nella barra salva la scelta e ricarica. */
(function () {
  'use strict';
  const KEY = 'varco.lang';
  const ok = (l) => (l === 'it' || l === 'en' ? l : null);
  let stored = null;
  try { stored = ok(localStorage.getItem(KEY)); } catch (e) {}
  const fromUrl = ok((new URLSearchParams(location.search).get('lang') || '').toLowerCase());
  const browser = (navigator.languages && navigator.languages[0]) || navigator.language || 'it';
  const lang = fromUrl || stored || (/^it\b/i.test(browser) ? 'it' : 'en');
  if (fromUrl) { try { localStorage.setItem(KEY, fromUrl); } catch (e) {} }
  document.documentElement.lang = lang;

  const EN = {
    // head
    'varco · percorsi pedonali accessibili': 'varco · accessible walking routes',
    "varco legge le foto delle strade con l'intelligenza artificiale, trova gradini, scale e rampe mancanti e calcola il percorso adatto a chi si muove in carrozzina o con fatica. Nei sette capoluoghi del Veneto.":
      'varco reads street photos with artificial intelligence, finds steps, stairs and missing ramps, and works out the right route for people who use a wheelchair or walk with difficulty. In the seven provincial capitals of Veneto.',
    'varco · il percorso giusto, non solo il più breve': 'varco · the right route, not just the shortest',
    "Percorsi pedonali accessibili, letti dall'intelligenza artificiale sulle foto delle strade. Nei sette capoluoghi del Veneto.":
      'Accessible walking routes, read by artificial intelligence from street photos. In the seven provincial capitals of Veneto.',
    // barra
    'Salta al contenuto': 'Skip to content',
    "varco, torna all'inizio": 'varco, back to the top',
    'Sezioni': 'Sections',
    'Perché': 'Why',
    "L'app": 'The app',
    'Cosa fa': 'What it does',
    'Dove': 'Where',
    'Come funziona': 'How it works',
    'Avvia VARCO': 'Start VARCO',
    'Demo in arrivo': 'Demo coming soon',
    // hero
    'Logo di varco: una V blu attraversata da un percorso giallo che finisce in un segnaposto.':
      'varco logo: a blue V crossed by a yellow path ending in a map pin.',
    'Il percorso giusto.': 'The right route.',
    'Non solo il più breve.': 'Not just the shortest.',
    "varco legge le foto delle strade con l'intelligenza artificiale e ti porta dove vuoi senza gradini, scale o marciapiedi impossibili. In carrozzina, con fatica o a piedi.":
      'varco reads street photos with artificial intelligence and takes you where you want to go without steps, stairs or impossible sidewalks. In a wheelchair, with limited mobility or on foot.',
    'Guarda come funziona': 'See how it works',
    "Installa l'app": 'Install the app',
    'Per averla come app su iPhone e iPad: tocca Condividi, poi «Aggiungi alla schermata Home».':
      'To get it as an app on iPhone and iPad: tap Share, then “Add to Home Screen”.',
    'Nei sette capoluoghi del Veneto · Hackathon WFEO': 'In the seven provincial capitals of Veneto · WFEO Hackathon',
    'Scale': 'Stairs',
    'Gradino alto': 'High step',
    'Fondo dissestato': 'Uneven surface',
    'Manca la rampa': 'Missing ramp',
    'Passaggio stretto': 'Narrow passage',
    'Pendenza ripida': 'Steep slope',
    'Attraversamento difficile': 'Difficult crossing',
    // schermate dell'app
    'Consigliato per te': 'Recommended for you',
    'Tutto in piano': 'All step-free',
    '720 m · ≈ 12 min · solo 80 m in più': '720 m · ≈ 12 min · only 80 m longer',
    'Più breve': 'Shortest',
    '2 ostacoli seri': '2 serious obstacles',
    'Avvia': 'Start',
    'Guida passo passo, con la tua posizione': 'Step-by-step guidance, with your location',
    'Accessibilità strade': 'Street accessibility',
    'Dove vuoi andare?': 'Where do you want to go?',
    'Partenza': 'Start',
    'Arrivo': 'Destination',
    'La mia posizione': 'My location',
    'Prova: Prigioni → San Leonardo': 'Try: Prigioni → San Leonardo',
    'Il tuo modo di muoverti': 'How you get around',
    'Carrozzina': 'Wheelchair',
    'Con fatica': 'Limited mobility',
    'A piedi': 'On foot',
    'Calcolo il percorso…': 'Finding the route…',
    'Il tragitto': 'The route',
    '290 m · verificato dalle foto': '290 m · checked on the photos',
    '330 m · verificato dalle foto': '330 m · checked on the photos',
    'Porfido sconnesso · gravità 2': 'Uneven porphyry paving · severity 2',
    'Torna al percorso': 'Back to the route',
    'Tre gradini per salire sul ponte': 'Three steps up onto the bridge',
    'Quanto è difficile': 'How hard it is',
    '5 su 5': '5 of 5',
    'Non si passa in carrozzina.': 'Not passable in a wheelchair.',
    "Visto dall'AI e confermato da OpenStreetMap": 'Seen by the AI and confirmed by OpenStreetMap',
    'Visto in 4 foto': 'Seen in 4 photos',
    'Foto Mapillary': 'Mapillary photos',
    'Gira leggermente a sinistra in Via Palestro': 'Turn slightly left onto Via Palestro',
    'Tra 20 m: fondo dissestato': 'In 20 m: uneven surface',
    'Porfido sconnesso · gravità 2 su 5': 'Uneven porphyry paving · severity 2 of 5',
    '· 10 min · arrivo alle 10:42': '· 10 min · arriving at 10:42',
    'Voce': 'Voice',
    'Termina': 'End',
    // perché
    'Le mappe ti indicano la strada più breve. Non ti dicono se puoi percorrerla.':
      "Maps show you the shortest way. They don't tell you whether you can take it.",
    'Per chi usa una carrozzina o si stanca presto bastano un gradino di dieci centimetri, un marciapiede che finisce o un porfido sconnesso per dover tornare indietro. varco legge le strade prima di te e trova il passaggio che fa per te.':
      'For someone who uses a wheelchair or tires quickly, a ten-centimetre step, a sidewalk that ends or uneven paving is enough to have to turn back. varco reads the streets before you do and finds the way that works for you.',
    "Mappa dell'esempio: il percorso più breve, tratteggiato, passa da una scala e da un gradino alto segnati in rosso; il percorso di varco, in blu pieno, gira poco più in là e resta in piano.":
      "Example map: the shortest route, dotted, goes over a flight of stairs and a high step marked in red; varco's route, in solid blue, turns a little further on and stays step-free.",
    'Scale sul ponte': 'Stairs on the bridge',
    'Stesso tragitto, due risposte.': 'Same trip, two answers.',
    'A Treviso, dalle Gallerie delle Prigioni alla Chiesa di San Leonardo. Il percorso più breve passa da una scala e da un gradino alto. varco ti fa fare ottanta metri in più, tutti in piano.':
      'In Treviso, from the Gallerie delle Prigioni to the Church of San Leonardo. The shortest route goes over a flight of stairs and a high step. varco takes you eighty metres further, all step-free.',
    "Esempio illustrativo, con le schermate e i colori dell'app.": "Illustrative example, with the app's screens and colours.",
    // l'app
    'Dici dove vuoi andare. Al resto pensa varco.': 'Say where you want to go. varco does the rest.',
    "Ecco l'app vera, schermata per schermata, su un tragitto nel centro di Treviso. Nelle altre sei città funziona allo stesso modo.":
      'Here is the real app, screen by screen, on a trip through the centre of Treviso. It works the same way in the other six cities.',
    'Scrivi dove vuoi andare.': 'Type where you want to go.',
    'Scegli la città, poi partenza e arrivo: un indirizzo, la tua posizione o un tocco sulla mappa. La ricerca resta dentro la città scelta, così trovi subito il posto giusto.':
      'Pick the city, then start and destination: an address, your location or a tap on the map. The search stays inside the chosen city, so you find the right place straight away.',
    'Dì come ti muovi.': 'Say how you get around.',
    'In carrozzina, con fatica o a piedi. È la scelta che cambia tutto: in carrozzina varco esclude i tratti che non si possono fare, con fatica li evita quando può.':
      'In a wheelchair, with limited mobility or on foot. This is the choice that changes everything: for wheelchairs varco rules out the stretches that cannot be done, with limited mobility it avoids them when it can.',
    'Confronta e scegli.': 'Compare and choose.',
    'Il percorso consigliato per te compare accanto al più breve, con un verdetto chiaro, i metri in più e un punteggio da 0 a 100.':
      'The route recommended for you appears next to the shortest one, with a clear verdict, the extra metres and a score from 0 to 100.',
    'Leggi il tragitto prima di partire.': 'Read the route before you set off.',
    'Le vie in ordine di marcia, con ogni ostacolo nel punto esatto in cui lo incontrerai. Il verde dice che quel tratto è stato verificato sulle foto.':
      'The streets in the order you walk them, with every obstacle exactly where you will meet it. Green means that stretch has been checked on the photos.',
    'Ogni ostacolo ha una prova.': 'Every obstacle has proof.',
    "Toccalo e vedi quanto è difficile, da 1 a 5, chi l'ha segnalato, se l'AI o OpenStreetMap, e le foto da cui è stato rilevato.":
      'Tap it to see how hard it is, from 1 to 5, who reported it, the AI or OpenStreetMap, and the photos it was detected in.',
    'Poi lasciati guidare.': 'Then let it guide you.',
    "Indicazioni passo passo, anche a voce, con l'avviso degli ostacoli in arrivo. Se esci dal percorso, varco lo ricalcola da dove sei.":
      'Step-by-step directions, spoken too, with a warning before each obstacle. If you leave the route, varco recalculates it from where you are.',
    "Schermata dell'app: Dove vuoi andare? Partenza Gallerie delle Prigioni, arrivo Chiesa di San Leonardo, sopra la mappa del centro con le strade colorate per accessibilità.":
      'App screen: Where do you want to go? Start Gallerie delle Prigioni, destination Church of San Leonardo, above the map of the centre with streets coloured by accessibility.',
    "Schermata dell'app: Il tuo modo di muoverti, con tre scelte, Carrozzina selezionata, Con fatica e A piedi.":
      'App screen: How you get around, with three choices, Wheelchair selected, Limited mobility and On foot.',
    "Schermata dell'app: due percorsi. Consigliato per te, tutto in piano, 720 metri, 12 minuti, solo 80 metri in più, punteggio 94. Più breve, 2 ostacoli seri, 640 metri, punteggio 61. Pulsante Avvia.":
      'App screen: two routes. Recommended for you, all step-free, 720 metres, 12 minutes, only 80 metres longer, score 94. Shortest, 2 serious obstacles, 640 metres, score 61. Start button.',
    "Schermata dell'app: il tragitto. Partenza Gallerie delle Prigioni, Via Calmaggiore verificata dalle foto, un fondo dissestato lieve, Via Palestro, arrivo Chiesa di San Leonardo.":
      'App screen: the route. Start Gallerie delle Prigioni, Via Calmaggiore checked on the photos, a slightly uneven surface, Via Palestro, destination Church of San Leonardo.',
    "Schermata dell'app: dettaglio di un ostacolo sul percorso più breve. Scale, tre gradini per salire sul ponte, difficoltà 5 su 5, non si passa in carrozzina. Visto dall'AI e confermato da OpenStreetMap, visto in 4 foto Mapillary.":
      'App screen: details of an obstacle on the shortest route. Stairs, three steps up onto the bridge, difficulty 5 of 5, not passable in a wheelchair. Seen by the AI and confirmed by OpenStreetMap, seen in 4 Mapillary photos.',
    "Schermata dell'app durante la guida: tra 40 metri gira leggermente a sinistra in Via Palestro. Avviso: tra 20 metri fondo dissestato, gravità 2 su 5. Mancano 560 metri, 10 minuti.":
      'App screen while guiding: in 40 metres turn slightly left onto Via Palestro. Warning: in 20 metres uneven surface, severity 2 of 5. 560 metres, 10 minutes to go.',
    // cosa fa
    'Una mappa che sa dove si passa.': 'A map that knows where you can get through.',
    "Foto analizzate dall'AI": 'Pics analyzed by AI',
    "Immagini a livello strada, una ogni 12 metri, con posizione e direzione ricalcolate. L'AI ne ha già lette oltre 145.000 e quasi 80.000 sono passate all'analisi delle barriere.":
      'Street-level images, one every 12 metres, with recalculated position and direction. The AI has already read more than 145,000 of them, and almost 80,000 went on to the barrier analysis.',
    '158.000+': '158,000+',
    'Gradino alto · 4/5': 'High step · 4/5',
    'tipi di barriera, ognuno con una gravità da 1 a 5': 'barrier types, each with a severity from 1 to 5',
    'Alcuni tipi di barriera': 'Some barrier types',
    'su': 'of',
    'delle foto deve vederla': 'of the photos must see it',
    'Niente falsi allarmi: una barriera entra nella mappa solo se la vede almeno un terzo delle foto di quel tratto.':
      'No false alarms: a barrier goes on the map only if at least a third of the photos of that stretch see it.',
    'Un punteggio da 0 a 100 per ogni tratto': 'A score from 0 to 100 for every stretch',
    'In piano': 'Step-free',
    'Qualche ostacolo': 'Some obstacles',
    'Difficile': 'Difficult',
    'Non percorribile': 'Not passable',
    'profili, un percorso per come ti muovi': 'profiles, a route for how you get around',
    'Fatta per chi la usa.': 'Made for the people who use it.',
    "Chi si muove in carrozzina, chi si stanca presto, chi ha qualche anno in più e chi li accompagna. Per questo l'app è grande, chiara e calma.":
      "People in wheelchairs, people who tire quickly, older people and those who go with them. That's why the app is large, clear and calm.",
    'il minimo per ogni pulsante': 'the minimum for every button',
    'A voce': 'Spoken',
    'la guida si può anche ascoltare': 'you can also listen to the guidance',
    'Tastiera': 'Keyboard',
    'e lettore di schermo, in ogni schermata': 'and screen reader, on every screen',
    'Non solo colore': 'Not just colour',
    'spessori e tratteggi per chi confonde rosso e verde': 'line widths and dashes for people who confuse red and green',
    // dove
    'Tutti i capoluoghi del Veneto.': 'All the provincial capitals of Veneto.',
    "Belluno, Padova, Rovigo, Treviso, Venezia, Verona e Vicenza: in ognuna l'AI ha letto le foto delle strade, tratto per tratto. Scegli la tua città e parti.":
      'Belluno, Padua, Rovigo, Treviso, Venice, Verona and Vicenza: in each one the AI has read the street photos, stretch by stretch. Pick your city and go.',
    'Mare Adriatico': 'Adriatic Sea',
    'Le città di varco': "varco's cities",
    'Stazione → Duomo': 'Station → Cathedral',
    'Piazza Vittorio Emanuele → Stazione': 'Piazza Vittorio Emanuele → Station',
    'Piazza Ferretto → Stazione di Mestre': 'Piazza Ferretto → Mestre station',
    'Arena → Casa di Giulietta': "Arena → Juliet's House",
    'Stazione → Piazza dei Signori': 'Station → Piazza dei Signori',
    "Accanto a ogni città, il tragitto del pulsante «Prova» dell'app.": "Next to each city, the trip behind the app's “Try” button.",
    // come funziona
    'Dalla foto di una strada al percorso giusto.': 'From a photo of a street to the right route.',
    'Raccolta': 'Collect',
    'Analisi': 'Analysis',
    'Rete': 'Network',
    'Percorso': 'Route',
    'Passo 1: raccogliamo le strade': 'Step 1: we collect the streets',
    'Passo 2: AI 1 fa lo screening': 'Step 2: AI 1 screens the photos',
    'Passo 3: AI 2 riconosce le barriere': 'Step 3: AI 2 recognises the barriers',
    'Passo 4: le mettiamo sulla rete': 'Step 4: we put them on the network',
    'Passo 5: calcoliamo il tuo percorso': 'Step 5: we work out your route',
    'una foto ogni 12 metri': 'one photo every 12 metres',
    'utile': 'useful',
    'dubbia': 'unsure',
    'scartata': 'discarded',
    "c'è un marciapiede? La foto si legge?": 'is there a sidewalk? Is the photo readable?',
    'gradino alto · 4/5': 'high step · 4/5',
    'categoria, gravità, lato della strada': 'category, severity, side of the street',
    'ogni tratto con il suo voto': 'every stretch with its score',
    'il percorso che fa per te': 'the route that suits you',
    'Raccogliamo le strade': 'We collect the streets',
    'Scarichiamo le foto a livello strada di Mapillary, la piattaforma collaborativa di immagini geolocalizzate. Ne teniamo una ogni 12 metri, scartiamo le panoramiche a 360° e usiamo le posizioni ricalcolate da Mapillary.':
      'We download street-level photos from Mapillary, the collaborative platform for geotagged images. We keep one every 12 metres, drop the 360° panoramas and use the positions recalculated by Mapillary.',
    'AI 1 fa lo screening': 'AI 1 screens the photos',
    'Per ogni foto due domande veloci: c\'è un percorso pedonale (libero, parziale, assente)? La foto è nitida e leggibile? Le irrilevanti escono, le pertinenti e le dubbie passano avanti.':
      'Two quick questions for every photo: is there a walkway (clear, partial, none)? Is the photo sharp and readable? The irrelevant ones are dropped, the relevant and unsure ones move on.',
    'AI 2 riconosce le barriere': 'AI 2 recognises the barriers',
    'Gemma guarda a fondo ogni foto selezionata e descrive ogni barriera: categoria, gravità da 1 a 5, posizione a sinistra, al centro o a destra. La risposta segue uno schema fisso, pronta da salvare.':
      'Gemma looks closely at every selected photo and describes each barrier: category, severity from 1 to 5, position on the left, centre or right. The answer follows a fixed schema, ready to store.',
    'Le mettiamo sulla rete': 'We put them on the network',
    'Ogni barriera viene agganciata al tratto di OpenStreetMap che la contiene e confermata solo se più foto la vedono. Ogni tratto prende un punteggio da 0 a 100 e finisce nel database.':
      'Each barrier is attached to the OpenStreetMap stretch it lies on and confirmed only if several photos see it. Every stretch gets a score from 0 to 100 and goes into the database.',
    'Calcoliamo il tuo percorso': 'We work out your route',
    'Il routing pesa lunghezza e punteggio di ogni tratto. Ti mostra il percorso consigliato accanto al più breve, con gli ostacoli in ordine di marcia e la foto da cui sono stati rilevati.':
      'The routing weighs the length and score of every stretch. It shows you the recommended route next to the shortest one, with the obstacles in the order you meet them and the photo they were detected in.',
    // invito finale e piede
    'Prova varco nella tua città.': 'Try varco in your city.',
    'Scegli la città, partenza e arrivo, dì come ti muovi e guarda cosa cambia rispetto al percorso più breve.':
      'Pick the city, start and destination, say how you get around and see what changes compared with the shortest route.',
    'Rivedi come funziona': 'See how it works again',
    "Percorsi pedonali accessibili, letti dall'AI.": 'Accessible walking routes, read by the AI.',
    "Progetto per l'hackathon WFEO, nei sette capoluoghi del Veneto. Le schermate sono quelle dell'app; il tragitto mostrato, a Treviso, è un esempio.":
      "A project for the WFEO hackathon, in the seven provincial capitals of Veneto. The screens are the app's own; the trip shown, in Treviso, is an example.",
    'Foto © Mapillary e i suoi contributori · Rete stradale e confini © OpenStreetMap contributors · Mappa di base OpenFreeMap':
      'Photos © Mapillary and its contributors · Street network and boundaries © OpenStreetMap contributors · Base map OpenFreeMap',
  };
  // nomi delle città che in inglese cambiano (aria-label "Avvia VARCO a X")
  const CITY_EN = { Padova: 'Padua', Venezia: 'Venice' };

  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  function tr(s) {
    const k = norm(s);
    if (!k) return null;
    if (EN[k] !== undefined) return EN[k];
    const m = /^Avvia VARCO a (.+)$/.exec(k);
    if (m) return 'Start VARCO in ' + (CITY_EN[m[1]] || m[1]);
    return null;
  }

  function translate() {
    document.title = EN[norm(document.title)] || document.title;
    document.querySelectorAll('meta[name="description"], meta[property="og:title"], meta[property="og:description"]').forEach((m) => {
      const t = tr(m.content); if (t) m.content = t;
    });
    const og = document.querySelector('meta[property="og:locale"]'); if (og) og.content = 'en_GB';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentNode && /^(SCRIPT|STYLE)$/.test(n.parentNode.nodeName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach((n) => {
      const t = tr(n.nodeValue);
      if (t === null) return;
      const lead = /^\s/.test(n.nodeValue) ? ' ' : '';
      const trail = /\s$/.test(n.nodeValue) ? ' ' : '';
      n.nodeValue = lead + t + trail;
    });
    document.querySelectorAll('[aria-label], [data-label]').forEach((el) => {
      ['aria-label', 'data-label'].forEach((a) => {
        const v = el.getAttribute(a); if (v === null) return;
        const t = tr(v); if (t !== null) el.setAttribute(a, t);
      });
    });
    // le città sulla mappa del Veneto
    document.querySelectorAll('.m-label, .city-n').forEach((el) => { if (CITY_EN[el.textContent]) el.textContent = CITY_EN[el.textContent]; });
  }

  // pulsante IT / EN nella barra, prima del pulsante "Avvia VARCO"
  function addSwitch() {
    const cta = document.querySelector('.bar-cta');
    if (!cta) return;
    const other = lang === 'it' ? 'en' : 'it';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'bar-lang';
    b.lang = other;
    b.textContent = other.toUpperCase();
    b.setAttribute('aria-label', other === 'en' ? 'English' : 'Italiano');
    b.addEventListener('click', () => {
      try { localStorage.setItem(KEY, other); } catch (e) {}
      const u = new URL(location.href);
      u.searchParams.set('lang', other);
      location.replace(u.href);
    });
    cta.parentNode.insertBefore(b, cta);
  }

  if (lang === 'en') translate();
  addSwitch();
})();
