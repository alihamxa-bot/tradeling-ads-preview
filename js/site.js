// Tradeling Ads: starts the page and connects the contact form to the leads API.
// The page markup is pre-rendered; runtime.js hydrates it with the design's Component (public/js/pages/*.js).
(function () {
  'use strict';
  const page = window.DC_PAGE;
  const root = document.getElementById('app');
  if (!page || !root || !window.DCRuntime) return;

  // reCAPTCHA v3: Tradeling's leads API needs a token from the environment's site key (GET /api/config).
  // The script loads the first time a visitor focuses the form, not on page load.
  let keyPromise, scriptPromise;
  // The GitHub Pages preview (page.preview) has no API: no reCAPTCHA, and the form says it is a preview.
  const siteKey = () => (keyPromise ||= page.preview ? Promise.resolve(null) : fetch('/api/config').then(r => (r.ok ? r.json() : {})).then(c => c.recaptchaSiteKey || null).catch(() => null));
  function loadRecaptcha() {
    return (scriptPromise ||= siteKey().then(key => new Promise(resolve => {
      if (!key) return resolve(null);
      const s = document.createElement('script');
      s.src = 'https://www.google.com/recaptcha/api.js?render=' + encodeURIComponent(key);
      s.async = true;
      s.onload = () => window.grecaptcha.ready(() => resolve({ key, g: window.grecaptcha }));
      s.onerror = () => resolve(null);
      document.head.appendChild(s);
    })));
  }
  async function recaptchaToken() {
    const rc = await loadRecaptcha();
    if (!rc) return null;
    try { return await rc.g.execute(rc.key, { action: 'contactUs' }); } catch { return null; }
  }
  root.addEventListener('focusin', e => { if (e.target.closest && e.target.closest('#contact form')) loadRecaptcha(); });

  async function sendLead(inst, form) {
    if (inst.state.formStatus === 'sending') return;
    if (page.preview) return inst.setState({ formStatus: 'error' }); // the error slot holds the preview notice
    const f = new FormData(form);
    const cc = String(f.get('cc') || inst.state.cc || 'ae');
    const text = name => String(f.get(name) || '').trim();
    const lead = {
      name: text('name'),
      companyName: text('company'),
      email: text('email'),
      phone: (cc === 'sa' ? '+966 ' : '+971 ') + text('phone'),
      message: text('message') || undefined,
      market: cc === 'sa' ? 'SA' : 'AE',
      lang: page.lang,
      page: page.id,
      pageUrl: location.origin + location.pathname,
    };
    inst.setState({ formStatus: 'sending' });
    try {
      const token = await recaptchaToken();
      const res = await fetch('/api/leads', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { 'g-recaptcha-response': token } : {}),
        body: JSON.stringify(lead),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      inst.setState({ formStatus: 'idle', sent: true });
      (window.dataLayer = window.dataLayer || []).push({ event: 'generate_lead', lead_source: 'ads_contact_form', page_id: page.id, language: page.lang, market: lead.market });
    } catch (err) {
      inst.setState({ formStatus: 'error' });
    }
  }

  // Home "Solutions": the section title stays pinned under the navigation bar and the cards stack below it,
  // instead of the title scrolling away. Only when nav + title + the stacked cards fit the screen; on shorter
  // screens (and phones) the cards keep the design's own sticky offsets so no card is cut off.
  function pinSolutionsTitle() {
    const section = document.getElementById('solutions');
    const cards = section ? [...section.querySelectorAll('[data-stack]')] : [];
    if (!cards.length) return;
    const title = section.firstElementChild.firstElementChild;
    const nav = [...root.querySelectorAll('[style*="position:sticky"]')].find(e => getComputedStyle(e).top === '0px');
    const navH = nav ? nav.offsetHeight : 0;
    const pin = navH + title.offsetHeight + 24;
    const cardH = Math.max(...cards.map(c => c.offsetHeight));
    const stacking = getComputedStyle(cards[0]).position === 'sticky';
    const fits = stacking && pin + (cards.length - 1) * 28 + cardH <= innerHeight - 16;
    section.classList.toggle('sol-pinned', fits);
    section.style.setProperty('--sol-nav', navH + 'px');
    section.style.setProperty('--sol-pin', pin + 'px');
    dispatchEvent(new Event('scroll')); // let the stacking effect re-measure
  }

  // When the stack reaches the end of the section the cards scroll away together; the title goes with them
  // (same distance as the design's stacking effect lifts the last card).
  function liftSolutionsTitle() {
    const section = document.getElementById('solutions');
    if (!section) return;
    const title = section.firstElementChild.firstElementChild;
    const cards = section.querySelectorAll('[data-stack]');
    const last = cards[cards.length - 1];
    let lift = 0;
    if (last && section.classList.contains('sol-pinned')) {
      const bottom = last.parentElement.getBoundingClientRect().bottom;
      lift = Math.max(0, parseFloat(getComputedStyle(last).top) + last.offsetHeight - bottom);
    }
    title.style.transform = lift ? `translateY(${-lift.toFixed(1)}px)` : '';
  }
  let liftQueued = false;
  addEventListener('scroll', () => {
    if (liftQueued) return;
    liftQueued = true;
    requestAnimationFrame(() => { liftQueued = false; liftSolutionsTitle(); });
  }, { passive: true });

  // Phone menu overlay: while it is open the page behind it does not scroll, and the panel starts right below the
  // logo bar (whose position depends on how far the page was scrolled).
  let menuOpen = false;
  function syncMobileMenu(open) {
    if (open === menuOpen) return;
    menuOpen = open;
    const bar = root.querySelector('[style*="position:sticky"]');
    if (open && bar) document.documentElement.style.setProperty('--mob-top', Math.max(0, bar.getBoundingClientRect().bottom) + 'px');
    document.documentElement.style.overflow = open ? 'hidden' : '';
  }

  const inst = window.DCRuntime.mount(root, page, {
    extend(Component) {
      const renderVals = Component.prototype.renderVals;
      Component.prototype.renderVals = function () {
        const v = renderVals.call(this);
        const status = this.state.formStatus || 'idle';
        v.submit = e => { e.preventDefault(); sendLead(this, e.currentTarget); };
        v.formBusy = status === 'sending';
        v.formIdle = status !== 'sending';
        v.formSending = String(status === 'sending');
        v.formError = status === 'error';
        const mob = !!this.state.mob;
        Promise.resolve().then(() => syncMobileMenu(mob));
        // Phone menu sections (the menu itself is rebuilt by the build): Solutions, Market, Language, each with +/−.
        for (const [key, name] of [['mobSol', 'Sol'], ['mobMk', 'Mk'], ['mobLg', 'Lg']]) {
          const open = !!this.state[key];
          v[`mob${name}Open`] = open;
          v[`mob${name}Exp`] = String(open);
          v[`mob${name}Ico`] = open ? 'minus' : 'plus';
          v[`mob${name}Tog`] = () => this.setState(st => ({ [key]: !st[key] }));
        }
        // Home hero video: starts muted (browsers only autoplay muted video); the corner button turns sound on/off.
        const sound = !!this.state.heroSound;
        const soundBtn = root.querySelector('[data-hero-sound]');
        v.heroSoundPressed = String(sound);
        v.heroSoundIco = sound ? 'volume' : 'volume-off';
        v.heroSoundLabel = soundBtn ? soundBtn.getAttribute(sound ? 'data-label-off' : 'data-label-on') : '';
        v.heroSoundTog = () => {
          const video = root.querySelector('#top video');
          if (!video) return;
          video.muted = sound;
          if (!sound) video.play().catch(() => {});
          this.setState({ heroSound: !sound });
        };
        const reset = v.resetForm;
        v.resetForm = () => { this.setState({ formStatus: 'idle' }); if (reset) reset(); };
        return v;
      };
    },
  });

  // Top bar: on narrow screens the business tabs scroll sideways and Ads (the current one) is last, so start
  // scrolled to it. Only the bar scrolls, never the page (works for right-to-left too).
  function showCurrentBusiness() {
    const bar = root.querySelector('header nav');
    const current = bar && bar.querySelector('a[aria-current="page"]');
    if (!current || bar.scrollWidth <= bar.clientWidth) return;
    const b = bar.getBoundingClientRect(), c = current.getBoundingClientRect();
    if (c.right > b.right) bar.scrollLeft += c.right - b.right;
    else if (c.left < b.left) bar.scrollLeft -= b.left - c.left;
  }
  showCurrentBusiness();
  let barWidth = innerWidth; // phones fire resize when the address bar hides; only re-scroll on a real width change
  addEventListener('resize', () => { if (innerWidth !== barWidth) { barWidth = innerWidth; showCurrentBusiness(); } });

  // Escape closes the phone menu; so does growing the window to desktop width (the menu is hidden there).
  addEventListener('keydown', e => { if (e.key === 'Escape' && inst.state.mob) inst.setState({ mob: false }); });
  matchMedia('(min-width: 1025px)').addEventListener('change', e => { if (e.matches && inst.state.mob) inst.setState({ mob: false }); });

  // Re-measure when the window, the title or a card changes size (the web font loading changes the title's height).
  const solutions = document.getElementById('solutions');
  if (solutions && solutions.querySelector('[data-stack]')) {
    pinSolutionsTitle();
    addEventListener('resize', pinSolutionsTitle);
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(() => pinSolutionsTitle());
      ro.observe(solutions.firstElementChild.firstElementChild);
      ro.observe(solutions.querySelector('[data-stack]'));
    }
  }
})();
