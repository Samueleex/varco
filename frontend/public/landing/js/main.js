/* varco · landing
   Un solo ciclo requestAnimationFrame: legge le posizioni, ammorbidisce i valori (lerp) e scrive solo transform,
   opacity e due proprietà SVG. Gira solo mentre qualcosa si muove. L'orbita dell'hero è un'animazione CSS.
   Con "movimento ridotto" non parte nessuna animazione: la pagina resta in colonna e completa. */
{
  const root = document.documentElement;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const f2 = (v) => v.toFixed(2);

  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const wide = matchMedia('(min-width: 880px)');
  let motion = !reduce.matches;
  root.classList.add('ready');

  /* ---------- Link alla demo (data-demo-url sul body) ---------- */
  const demoUrl = (document.body.dataset.demoUrl || '').trim();
  $$('.demo-link').forEach((a) => {
    if (demoUrl) {
      a.href = demoUrl;
      a.rel = 'noopener';
    } else if (a.id === 'demo-link') {
      a.removeAttribute('href');
      a.setAttribute('aria-disabled', 'true');
      a.classList.add('is-soon');
      $('.btn-label', a).textContent = 'Demo in arrivo';
    } // gli altri pulsanti "Avvia VARCO" tengono l'indirizzo scritto nella pagina (/demo)
  });

  /* ---------- Città: la demo si apre già sulla città scelta (?citta=), la mappa segue la lista ---------- */
  const cityLinks = $$('a[data-city]'); // le righe della lista e le città sulla mappa
  cityLinks.forEach((a) => {
    // setAttribute: sugli <a> dentro l'SVG href è in sola lettura
    if (demoUrl) a.setAttribute('href', `${demoUrl}${demoUrl.includes('?') ? '&' : '?'}citta=${a.dataset.city}`);
    else {
      a.removeAttribute('href');
      if (a.classList.contains('city')) a.setAttribute('aria-disabled', 'true');
    }
  });
  const lightCity = (slug) => cityLinks.forEach((a) => a.classList.toggle('is-on', a.dataset.city === slug));
  cityLinks.forEach((a) => {
    a.addEventListener('pointerenter', () => lightCity(a.dataset.city));
    a.addEventListener('pointerleave', () => lightCity(''));
    a.addEventListener('focus', () => lightCity(a.dataset.city));
    a.addEventListener('blur', () => lightCity(''));
  });

  /* ---------- PWA: service worker e installazione come app ---------- */
  // Il service worker (/sw.js) tiene una copia di landing e app per aprirle senza rete. Alla prima visita
  // la pagina è già caricata quando lui parte: gli passa l'elenco di stili, script e font da salvare.
  if ('serviceWorker' in navigator) {
    addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .then(() => navigator.serviceWorker.ready)
        .then((reg) => {
          const urls = performance.getEntriesByType('resource').map((e) => e.name);
          if (reg.active) reg.active.postMessage({ type: 'CACHE_URLS', urls });
        })
        .catch(() => {}); // senza service worker la pagina funziona come prima
    });
  }
  // "Installa l'app" compare solo dove il browser lo permette (Chrome, Edge, Samsung Internet...);
  // su iPhone e iPad si installa dal menu Condividi, e lo diciamo con una riga.
  const installBtns = $$('.install');
  let installEvt = null;
  const showInstall = (on) => installBtns.forEach((b) => { b.hidden = !on; });
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvt = e;
    showInstall(true);
  });
  addEventListener('appinstalled', () => { installEvt = null; showInstall(false); });
  installBtns.forEach((b) => b.addEventListener('click', async () => {
    if (!installEvt) return;
    const e = installEvt;
    installEvt = null;
    showInstall(false);
    e.prompt();
    try { await e.userChoice; } catch {}
  }));
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios && !standalone) $$('.install-ios').forEach((p) => { p.hidden = false; });

  /* ---------- Frase del perché: una parola alla volta ---------- */
  const statement = $('[data-split]');
  const words = [];
  {
    const text = statement.textContent.trim();
    statement.setAttribute('aria-label', text);
    statement.textContent = '';
    text.split(/\s+/).forEach((w, i) => {
      if (i) statement.append(' ');
      const s = document.createElement('span');
      s.className = 'w';
      s.setAttribute('aria-hidden', 'true');
      s.textContent = w;
      statement.append(s);
      words.push({ el: s, o: -1 });
    });
  }

  /* ---------- Elementi ---------- */
  const bar = $('#bar');
  const hero = $('.hero');
  const tour = $('.tour');
  const tsteps = $$('.tstep');
  const scrs = $$('.scr');
  const how = $('#funzionamento');
  const hsteps = $$('.hstep');
  const rnodes = $$('.rnode');
  const vigs = $$('.vig');
  const ringDot = $('.ring-dot');
  const ringProg = $('.ring-prog');
  const N = hsteps.length;
  const tones = $$('[data-tone]:not(.bar)');
  const navLinks = $$('.bar-nav a');
  const navTargets = navLinks.map((a) => document.getElementById(a.hash.slice(1)));

  /* ---------- Misure che cambiano solo al ridimensionamento ---------- */
  function layout() {
    // il telefono delle schermate deve stare tutto nello schermo, sotto la barra
    const pw = Math.round(clamp((innerHeight - 52 - 72) / 2.245, 250, 330));
    tour.style.setProperty('--tour-pw', pw);
    tour.style.setProperty('--ph', `${Math.round(pw * 2.245)}px`);
    last = {};
  }

  /* ---------- Stato ---------- */
  const target = { purpose: 0, how: 0 };
  const cur = { ...target };
  let last = {};
  let tone = '';
  let tourNow = -1;
  let here = -2;
  let stepNow = 0;

  function measure() {
    const vh = innerHeight;
    let r = statement.getBoundingClientRect();
    target.purpose = clamp((vh * 0.85 - r.top) / (r.height + vh * 0.35));
    r = how.getBoundingClientRect();
    target.how = clamp(-r.top / Math.max(1, r.height - vh));

    // punto a fuoco (e, su computer, la sua schermata): .is-on lo ingrandisce e attenua gli altri (style.css)
    if (motion) {
      let best = 0;
      if (wide.matches) {
        // lista accanto al telefono fermo: il punto più vicino al centro dello schermo
        let bd = Infinity;
        tsteps.forEach((s, i) => {
          const b = s.getBoundingClientRect();
          const d = Math.abs(b.top + b.height / 2 - vh * 0.52);
          if (d < bd) { bd = d; best = i; }
        });
      } else {
        // telefono: ogni punto ha sotto la sua schermata, vale l'ultimo punto arrivato al 60% dello schermo
        tsteps.forEach((s, i) => { if (s.getBoundingClientRect().top < vh * 0.6) best = i; });
      }
      if (best !== tourNow) {
        tourNow = best;
        tsteps.forEach((s, i) => s.classList.toggle('is-on', i === best));
        scrs.forEach((s, i) => s.classList.toggle('is-on', i === best));
      }
    }

    if (!motion) {
      stepNow = 0;
      hsteps.forEach((s, i) => { if (s.getBoundingClientRect().top < vh * 0.6) stepNow = i; });
    }

    // tono della barra: la sezione che le sta sotto
    let t = 'light';
    for (const s of tones) {
      const b = s.getBoundingClientRect();
      if (b.top <= 26 && b.bottom > 26) { t = s.dataset.tone; break; }
    }
    if (t !== tone) { tone = t; bar.dataset.tone = t; }
    bar.classList.toggle('is-scrolled', scrollY > 8);

    // voce di menu della sezione corrente
    let h = -1;
    navTargets.forEach((s, i) => { if (s && s.getBoundingClientRect().top <= vh * 0.4) h = i; });
    if (h !== here) {
      here = h;
      navLinks.forEach((a, i) => { if (i === h) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
    }
  }

  const set = (key, el, prop, val) => {
    if (last[key] === val) return;
    last[key] = val;
    el.style[prop] = val;
  };

  function render() {
    /* Perché: le parole passano dal grigio al nero in ordine di lettura */
    if (motion) {
      const v = cur.purpose * (words.length + 2);
      for (let i = 0; i < words.length; i++) {
        const o = Math.round((0.2 + 0.8 * clamp(v - i)) * 100) / 100;
        if (words[i].o !== o) { words[i].o = o; words[i].el.style.opacity = o; }
      }
    }

    /* Come funziona: il punto giallo gira sull'anello e accende il passo */
    const f = motion ? clamp(cur.how * 1.12 - 0.06) * (N - 1) : stepNow;
    set('dot', ringDot, 'transform', `rotate(${f2(f * 72 - 90)}deg) translateX(calc(var(--size) * .46))`);
    set('prog', ringProg, 'strokeDashoffset', f2(100 - (f / N) * 100));
    const a = Math.round(f);
    if (last.step !== a) {
      last.step = a;
      rnodes.forEach((n, i) => {
        n.classList.toggle('is-on', i === a);
        if (i === a) n.setAttribute('aria-current', 'step'); else n.removeAttribute('aria-current');
      });
      if (motion) hsteps.forEach((s, i) => s.classList.toggle('is-on', i === a));
      vigs.forEach((v, i) => v.classList.toggle('is-on', i === a));
    }
  }

  /* ---------- Ciclo ---------- */
  let raf = 0;
  function request() { if (!raf) raf = requestAnimationFrame(frame); }
  function frame() {
    raf = 0;
    measure();
    let moving = false;
    for (const k in target) {
      const d = target[k] - cur[k];
      if (motion && Math.abs(d) > 0.0005) { cur[k] += d * 0.14; moving = true; } else cur[k] = target[k];
    }
    render();
    if (moving) request();
  }

  addEventListener('scroll', request, { passive: true });
  addEventListener('resize', () => { layout(); request(); });

  function resetMotion() {
    motion = !reduce.matches;
    root.classList.toggle('motion', motion);
    tourNow = -1; // si ricalcola il punto a fuoco: tra computer e telefono cambia la regola
    if (!motion) {
      words.forEach((w) => { w.el.style.opacity = ''; w.o = -1; });
      [...tsteps, ...scrs, ...hsteps].forEach((el) => el.classList.remove('is-on'));
    }
    layout();
    request();
  }
  reduce.addEventListener('change', resetMotion);
  wide.addEventListener('change', resetMotion);

  /* ---------- Nodi dell'anello: portano al passo ---------- */
  rnodes.forEach((n) => n.addEventListener('click', () => {
    const i = +n.dataset.step;
    if (!motion) { hsteps[i].scrollIntoView({ block: 'center' }); return; }
    const top = how.getBoundingClientRect().top + scrollY;
    const span = how.offsetHeight - innerHeight;
    const p = (i / (N - 1) + 0.06) / 1.12;
    scrollTo({ top: top + span * p + 2, behavior: 'smooth' });
  }));

  /* ---------- Ingresso degli elementi, cifre che contano, orbita in pausa fuori schermo ---------- */
  // 2.600 con il punto delle migliaia (Intl in italiano non separa i numeri di quattro cifre)
  const sep = document.documentElement.lang === 'en' ? ',' : '.'; // la lingua la sceglie js/i18n.js
  const fmt = { format: (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, sep) };
  function countUp(el) {
    const to = +el.dataset.count;
    const suffix = el.dataset.suffix || '';
    if (!motion) return;
    const t0 = performance.now();
    const tick = (now) => {
      const k = clamp((now - t0) / 1400);
      const e = 1 - (1 - k) ** 3;
      el.textContent = fmt.format(Math.round(to * e)) + (k === 1 ? suffix : '');
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  const reveal = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      e.target.classList.add('in');
      $$('[data-count]', e.target).forEach(countUp);
      reveal.unobserve(e.target);
    });
  }, { rootMargin: '0px 0px -12% 0px' });
  $$('.rv').forEach((el) => reveal.observe(el));

  new IntersectionObserver((entries) => {
    entries.forEach((e) => e.target.classList.toggle('is-paused', !e.isIntersecting));
  }).observe(hero);

  layout();
  request();
}
