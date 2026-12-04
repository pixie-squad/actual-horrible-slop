/*
  Material 3 Expressive's screens. Each factory returns a page the navigator (app.js)
  mounts: a top app bar, the content under it, and the page's floating action button
  where it has one.
*/
(function () {
  'use strict';
  const NT = window.NT;
  const { h, rel, store } = NT.util;
  const API = NT.api;
  const UI = NT.ui;
  const M = NT.md;
  const A = NT.actions;
  const P = (NT.pages = {});
  const state = {}; // what one page leaves for the next (which list Scripts opens on)

  /* ---------- Building blocks ---------- */

  const go = (path) => (e) => {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    NT.nav.go(path);
  };
  const link = (path, ...kids) => h('a.m-link', { href: NT.nav.href(path), onclick: go(path) }, kids);
  const signIn = () => UI.authDialog('login');
  const byRecent = (list) => list.slice().sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
  const nameOf = (s) => s.name || s.script_id;
  const onActivate = (el, fn) => el.addEventListener('keydown', (e) => {
    if (e.target !== el || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    fn();
  });

  // o: { title, back, large (the title starts large in the page and moves up into the
  //      bar when it is scrolled away), narrow, hideNav, className }
  function makePage(o = {}) {
    const inner = h('div.m-inner' + (o.narrow ? '.narrow' : ''));
    const scroll = h('div.m-scroll', inner);
    const titleText = h('span', o.title || '');
    const subtitle = h('small');
    const lead = h('div.m-bar-side');
    const trail = h('div.m-bar-side');
    const bar = h('header.m-bar', lead, h('div.m-bar-title', titleText, subtitle), trail);
    const fabHost = h('div.m-fab-slot');
    const el = h('section.m-page' + (o.className ? '.' + o.className : ''), { tabIndex: -1, 'aria-label': o.title || null }, bar, scroll, fabHost);
    let large = null;
    if (o.large) {
      large = h('h1.m-large', o.title || '');
      inner.append(large);
      bar.classList.add('has-large');
    }
    const disposers = [];
    const page = {
      el, scroll, inner, bar, lead, trail,
      hideNav: !!o.hideNav,
      onBack: null,
      get title() { return titleText.textContent; },
      setTitle(t) {
        titleText.textContent = t;
        if (large) large.textContent = t;
        el.setAttribute('aria-label', t);
        if (NT.nav) NT.nav.retitle();
      },
      setSubtitle(t) { subtitle.textContent = t || ''; },
      setTrailing(...nodes) { trail.replaceChildren(...nodes.flat().filter(Boolean)); },
      // The page's floating action button: { el } from M.fab, a node, or nothing.
      setFab(fab) {
        fabHost.replaceChildren(...(fab ? [fab.el || fab] : []));
        el.classList.toggle('has-fab', !!fab);
      },
      listen(ev, fn) {
        NT.bus.on(ev, fn);
        disposers.push(() => NT.bus.off(ev, fn));
      },
      onDestroy(fn) { disposers.push(fn); },
      destroy() { disposers.forEach((d) => d()); },
    };
    // A page with something to finish first (the editor saving) sets page.onBack.
    if (o.back) lead.append(M.iconButton('arrow_back', 'Back', () => (page.onBack ? page.onBack() : NT.nav.back())));
    el.addEventListener('focusin', (e) => { if (e.target !== el) page.lastFocus = e.target; });
    // The bar takes a container colour once something has scrolled under it.
    scroll.addEventListener('scroll', () => {
      const y = scroll.scrollTop;
      bar.classList.toggle('is-raised', y > 4);
      if (large) bar.classList.toggle('is-collapsed', y > large.offsetTop + large.offsetHeight - 20);
    }, { passive: true });
    return page;
  }

  function avatar(name, size, seed) {
    const a = NT.util.hash(String(seed || name)) % 360;
    return NT.media.avatar(h('span.m-avatar', {
      'aria-hidden': 'true',
      'data-initials': NT.util.initials(name),
      style: { width: size + 'px', height: size + 'px', fontSize: Math.round(size * 0.4) + 'px', background: `linear-gradient(140deg, oklch(0.74 0.16 ${a}), oklch(0.55 0.2 ${(a + 55) % 360}))` },
    }), seed);
  }
  // s: the script, as a list item or whole.
  const cover = (s, sel) => NT.media.cover(h('div.m-cover' + (sel || ''), { style: NT.util.cover(s.script_id) }), s);

  function empty(icon, title, text, action) {
    return h('div.m-empty', h('span.m-empty-art', M.icon(icon, { size: 32 })), h('h3', title), text ? h('p', text) : null,
      action ? M.button(action.label, action.onClick, { variant: action.variant || 'filled' }) : null);
  }
  // err: what went wrong, for the line that says why (NT.actions.trouble), where there is one.
  const failed = (retry, err) => empty('error', 'Couldn’t Load', A.trouble(err) || null, { label: 'Try Again', onClick: retry, variant: 'tonal' });
  // While a page reads for the first time. What takes the indicator's place arrives:
  // it rises in, piece after piece (M.arrive).
  const wait = (host) => {
    if (host._waiting) host._waiting.disconnect();
    host.replaceChildren(M.loading('.block'));
    const seen = (host._waiting = new MutationObserver(() => {
      if (host.querySelector(':scope > .m-loading')) return;
      seen.disconnect();
      host._waiting = null;
      M.arrive(host);
    }));
    seen.observe(host, { childList: true });
  };
  // What a favorite changes on a page is drawn once the heart has been let alone for a
  // moment: pressed again and again, it answers each press itself and nothing under it
  // is rebuilt meanwhile.
  const settled = (fn, ms = 900) => {
    let timer = 0;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  };

  /* ---------- Script pieces ---------- */

  function scriptMenu(anchor, s, ctx) {
    const id = s.script_id;
    const owner = API.isOwner(s);
    // The script's own page is where its thumbnail is chosen and removed.
    const [thumb, noThumb] = owner && ctx.art ? NT.media.items('thumbs', id) : [];
    UI.menu(anchor, [
      { label: 'Share', icon: 'share', onSelect: () => A.share(s) },
      API.session && { label: 'View Source', icon: 'code', onSelect: () => NT.nav.go(`/scripts/${id}/view`) },
      API.session && { label: 'Duplicate', icon: 'duplicate', onSelect: () => A.duplicate(s) },
      owner && '-',
      owner && { label: 'Edit', icon: 'pencil', onSelect: () => NT.nav.go(`/scripts/${id}/edit`) },
      owner && !s.published_at && { label: 'Publish', icon: 'send', onSelect: () => A.publish(s, ctx.refresh) },
      thumb,
      noThumb,
      owner && '-',
      owner && { label: 'Delete', icon: 'trash', danger: true, onSelect: () => A.remove(s, ctx.removed || ctx.refresh) },
    ]);
  }

  // A toggle: the heart fills, and the button's shape answers the press. All of it is
  // the button's own state (style.css), so a press in the middle of the last one's
  // change turns that change round instead of starting it again. Every heart of the
  // same script that is on a page follows at once.
  const hearts = new Set();
  function favButton(s, ctx, variant) {
    const b = M.iconButton('favorite', 'Favorite', null, { variant: variant || 'standard', cls: '.m-fav' });
    b._fav = (on) => { s.is_favorite = on; sync(); };
    b._favId = s.script_id;
    hearts.add(b);
    const sync = () => {
      const on = !!s.is_favorite;
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-label', on ? 'Remove from favorites' : 'Add to favorites');
      b.title = on ? 'Remove from favorites' : 'Add to favorites';
      b.firstElementChild.classList.toggle('is-filled', on);
    };
    sync();
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!API.session) return void signIn();
      const next = !s.is_favorite;
      const done = A.favorite(s, next);
      const all = (on) => {
        for (const x of hearts) {
          if (!x.isConnected) hearts.delete(x);
          else if (x._favId === s.script_id) x._fav(on);
        }
      };
      all(next);
      if (await done) { if (ctx && ctx.onFavorite) ctx.onFavorite(s, next); }
      else all(!!s.is_favorite);
    });
    return b;
  }

  function scriptCard(s, ctx) {
    const more = M.iconButton('more_vert', 'Script actions', (e) => { e.stopPropagation(); scriptMenu(more, s, ctx); });
    const art = cover(s);
    if (!s.published_at) art.append(h('span.m-badge', 'Draft'));
    else if (NT.seen.updated(s)) art.append(h('span.m-badge', 'Updated'));
    if (API.session) art.append(favButton(s, ctx, 'tonal'));
    const card = h('article.m-card.m-press', { tabIndex: 0 },
      art,
      h('div.m-card-body',
        h('h3', nameOf(s)),
        h('p', s.description || 'No description'),
        h('footer', avatar(s.author_name, 24, s.author_uuid), link(`/users/${s.author_uuid}`, s.author_name), h('time', { dateTime: s.updated_at }, rel(s.updated_at)), h('span.m-gap'), more)));
    const open = () => NT.nav.go(`/scripts/${s.script_id}`);
    card.addEventListener('click', (e) => { if (!e.target.closest('button, a')) open(); });
    onActivate(card, open);
    return card;
  }

  // A grid of cards built a screenful at a time; more are added as the page scrolls
  // toward the end. The full list can run to thousands of scripts.
  //   keep: build at least this many up front, to hold the scroll position on a refresh.
  function lazyGrid(grid, scroller, list, build, keep = 0) {
    const BATCH = 24;
    if (grid._watch) grid._watch.disconnect();
    const end = h('div.m-grid-end', { 'aria-hidden': 'true' });
    let shown = 0;
    const watch = new IntersectionObserver((seen) => { if (seen[seen.length - 1].isIntersecting) add(BATCH); }, { root: scroller, rootMargin: '0px 0px 1200px 0px' });
    function add(n) {
      const next = list.slice(shown, shown + n).map(build);
      shown += next.length;
      grid._shown = shown;
      end.before(...next);
      if (shown >= list.length) { watch.disconnect(); end.remove(); }
      else { watch.unobserve(end); watch.observe(end); }
    }
    grid._watch = watch;
    grid.replaceChildren(end);
    add(Math.max(BATCH, keep));
    return grid;
  }

  const scriptItem = (s) => M.item({
    href: NT.nav.href(`/scripts/${s.script_id}`),
    onClick: go(`/scripts/${s.script_id}`),
    leading: cover(s, '.thumb'),
    headline: nameOf(s),
    supporting: `${s.author_name} · ${rel(s.updated_at)}`,
    chevron: true,
  });

  function filePicker(page) {
    const input = h('input', { type: 'file', accept: '.lua,.luau,.txt,text/plain', hidden: true });
    input.addEventListener('change', () => { A.upload(input.files[0]); input.value = ''; });
    page.inner.append(input);
    return () => input.click();
  }
  const newFab = (pick) => M.fab('add', 'New', [
    { label: 'Upload File', icon: 'upload', onSelect: pick },
    { label: 'New Script', icon: 'edit', onSelect: A.create },
  ]);

  /* ---------- Home ---------- */

  // The lead card is real content: the script last worked on, or the newest published.
  // It is the page's hero moment: the name set large beside its picture.
  function lead(s, o) {
    const card = h('article.m-hero.m-press', { tabIndex: 0 },
      cover(s),
      h('div.m-hero-body',
        h('span.m-eyebrow', o.eyebrow),
        h('h2', nameOf(s)),
        h('p', o.meta),
        h('div.m-actions', o.actions.map(([label, icon, onClick, primary]) => M.button(label, (e) => { e.stopPropagation(); onClick(); }, { icon, size: 'md', variant: primary ? 'filled' : 'tonal' })))));
    const open = () => NT.nav.go(`/scripts/${s.script_id}`);
    card.addEventListener('click', (e) => { if (!e.target.closest('button')) open(); });
    onActivate(card, open);
    return card;
  }

  P.home = function () {
    const page = makePage({ title: 'Home', large: true });
    const body = h('div.m-stack');
    page.inner.append(body);
    const pick = filePicker(page);
    let loaded = false, stamp = '';
    const later = settled(() => load());

    if (API.session) page.setFab(newFab(pick));
    // While looking around, the way to the real thing stays in reach.
    if (!API.session || API.mode === 'demo') page.setTrailing(M.button('Sign In', signIn, { variant: 'tonal' }));

    function render(me, all, mine, favs) {
      const ctx = { refresh: load, onFavorite: later };
      const kids = [];
      const card = (s) => scriptCard(s, ctx);
      const latest = byRecent(mine)[0];
      const featured = byRecent(all.filter((s) => !me || s.author_uuid !== me.user_id))[0];
      if (latest) {
        kids.push(lead(latest, {
          eyebrow: 'Continue Editing',
          meta: `Edited ${rel(latest.updated_at)}${latest.published_at ? '' : ' · Draft'}`,
          actions: [['Edit', 'edit', () => NT.nav.go(`/scripts/${latest.script_id}/edit`), true], ['Open', null, () => NT.nav.go(`/scripts/${latest.script_id}`)]],
        }));
      } else if (featured) {
        kids.push(lead(featured, {
          eyebrow: 'Featured',
          meta: `${featured.author_name} · ${rel(featured.updated_at)}`,
          actions: me ? [['Open', null, () => NT.nav.go(`/scripts/${featured.script_id}`), true]] : [['Open', null, () => NT.nav.go(`/scripts/${featured.script_id}`), true], ['Sign In', null, signIn]],
        }));
      }
      const seeAll = (filter) => ({ label: 'See All', onClick: () => { state.scriptsFilter = filter; NT.nav.go('/scripts'); } });
      if (me) {
        kids.push(M.header('My Scripts', mine.length ? seeAll('mine') : null));
        kids.push(mine.length
          ? h('div.m-carousel', { dataset: { row: 'mine' } }, byRecent(mine).slice(0, 10).map(card))
          : empty('draft', 'No Scripts Yet', null, { label: 'New Script', onClick: A.create }));
        if (favs.length) {
          kids.push(M.header('Favorites', seeAll('favorites')));
          kids.push(h('div.m-carousel', { dataset: { row: 'favs' } }, favs.slice(0, 10).map(card)));
        }
      }
      const recent = byRecent(all.filter((s) => !me || s.author_uuid !== me.user_id)).slice(0, 6);
      if (recent.length) {
        kids.push(M.header('Recently Updated', seeAll('all')));
        kids.push(M.list(recent.map(scriptItem)));
      } else if (!me) kids.push(empty('code', 'Sign In to Browse', null, { label: 'Sign In', onClick: signIn }));
      // A refresh keeps each row where it was scrolled.
      const at = {};
      for (const row of body.querySelectorAll('.m-carousel[data-row]')) at[row.dataset.row] = row.scrollLeft;
      body.replaceChildren(...kids);
      for (const row of body.querySelectorAll('.m-carousel[data-row]')) if (at[row.dataset.row]) row.scrollLeft = at[row.dataset.row];
    }

    async function load() {
      const me = API.session;
      if (!loaded) wait(body);
      try {
        const [all, mine, favs] = await Promise.all([
          API.scripts().catch(API.signedOut([])),
          me ? API.userScripts(me.user_id) : [],
          me ? API.favorites(me.user_id).catch(API.signedOut([])) : [],
        ]);
        // Coming back to Home reads again; if nothing changed, the page is left as it is.
        const fresh = JSON.stringify([all, mine, favs]);
        if (loaded && fresh === stamp) return;
        stamp = fresh;
        render(me, all, mine, favs);
        loaded = true;
      } catch (e) {
        loaded = false;
        stamp = '';
        body.replaceChildren(failed(load, e));
      }
    }
    page.onShow = load;
    // A delete taken back: the script is in the lists again.
    page.listen('scripts', () => { if (loaded) load(); });
    return page;
  };

  /* ---------- Scripts ---------- */

  P.scripts = function () {
    const page = makePage({ title: 'Scripts', large: true });
    const pick = filePicker(page);
    // Your own scripts come first. The page reopens on whichever list was used last.
    // Libraries are found by reading each published script (libs.js), so only signed in.
    const withLibs = !!API.session && NT.libs.available();
    const FILTERS = ['mine', 'favorites', 'all'].concat(withLibs ? ['libs'] : []), SORTS = ['recent', 'name', 'author'];
    const kept = API.session ? store.get('nt.scripts.filter') : null;
    let chosen = FILTERS.includes(kept) ? kept : API.session ? 'mine' : 'all';
    let sort = SORTS.includes(store.get('nt.scripts.sort')) ? store.get('nt.scripts.sort') : 'recent';
    let query = '', filter = chosen;
    let data = null, signedOut = false, stamp = '';
    let libs = null; // { of: the list looked through, list, looking }
    const choose = (v) => { filter = chosen = v; store.set('nt.scripts.filter', v); };
    const sortBy = (v) => { sort = v; store.set('nt.scripts.sort', v); render(); };

    const find = h('input', { type: 'search', placeholder: 'Search scripts', 'aria-label': 'Search scripts', enterKeyHint: 'search' });
    const search = h('label.m-search', M.icon('search'), find);
    const group = M.group([{ value: 'mine', label: 'Mine' }, { value: 'favorites', label: 'Favorites' }, { value: 'all', label: 'All' }]
      .concat(withLibs ? [{ value: 'libs', label: 'Libraries' }] : []), filter, (v) => { choose(v); render(); M.arrive(grid); });
    const sortBtn = M.iconButton('sort', 'Sort', () => UI.menu(sortBtn, [
      { label: 'Recently Updated', checked: sort === 'recent', onSelect: () => sortBy('recent') },
      { label: 'Name', checked: sort === 'name', onSelect: () => sortBy('name') },
      { label: 'Author', checked: sort === 'author', onSelect: () => sortBy('author') },
    ]));
    const count = h('p.m-count');
    const grid = h('div.m-grid');
    const note = h('div');
    page.inner.append(search, h('div.m-filter', group.el, h('span.m-gap'), sortBtn), count, grid, note);
    if (API.session) page.setFab(newFab(pick));

    // A search looks through everything; `chosen` is the list to return to after it.
    find.addEventListener('input', () => {
      const next = find.value.trim().toLowerCase();
      const to = next && !query ? 'all' : !next && query ? chosen : filter;
      query = next;
      if (to !== filter) { filter = to; group.set(to); }
      if (data) render();
    });

    const ctx = {
      refresh: () => load(),
      onFavorite(s, on) {
        if (!data) return;
        for (const list of [data.all, data.mine]) for (const x of list) if (x.script_id === s.script_id) x.is_favorite = on;
        data.favs = data.favs.filter((x) => x.script_id !== s.script_id);
        if (on) data.favs.unshift(Object.assign({}, s, { is_favorite: true }));
        if (filter === 'favorites') redraw();
      },
    };
    const redraw = settled(() => { if (data && filter === 'favorites') render(true); });
    const clear = () => {
      if (grid._watch) grid._watch.disconnect();
      grid.replaceChildren();
    };

    // Each published script is read once, and the list fills as libraries are found.
    function scan() {
      if (!data || (libs && libs.of === data.all)) return;
      const mine = libs = { of: data.all, list: [], looking: true };
      const again = () => { if (libs === mine && filter === 'libs') render(true); };
      NT.libs.list(data.all, (s) => { mine.list.push(s); again(); })
        .catch(() => {})
        .then(() => { mine.looking = false; again(); });
    }

    // keep: the same list is being drawn again, so build as far as it was built.
    function render(keep) {
      note.replaceChildren();
      if (signedOut) {
        count.textContent = '';
        clear();
        note.append(empty('code', 'Sign In to Browse', null, { label: 'Sign In', onClick: signIn }));
        return;
      }
      if (filter === 'libs') scan();
      const looking = filter === 'libs' && libs.looking;
      let list = filter === 'mine' ? data.mine : filter === 'favorites' ? data.favs : filter === 'libs' ? libs.list : data.all;
      if (query) list = list.filter((s) => (`${s.name} ${s.description || ''} ${s.author_name}`).toLowerCase().includes(query));
      list = list.slice();
      if (sort === 'name') list.sort((a, b) => String(a.name).localeCompare(String(b.name)));
      else if (sort === 'author') list.sort((a, b) => String(a.author_name).localeCompare(String(b.author_name)));
      else list.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
      count.textContent = query ? `${list.length} result${list.length === 1 ? '' : 's'}`
        : filter === 'libs' ? (looking && !list.length ? 'Looking for libraries…' : `${list.length} librar${list.length === 1 ? 'y' : 'ies'}${looking ? ' so far' : ''}`)
          : `${list.length} script${list.length === 1 ? '' : 's'}`;
      lazyGrid(grid, page.scroll, list, (s) => scriptCard(s, ctx), keep ? grid._shown || 0 : 0);
      if (!keep) page.scroll.scrollTop = 0;
      // Still reading, with nothing found yet: the loading indicator, as waiting is here.
      if (looking && !list.length) note.append(M.loading('.block'));
      else if (!list.length) {
        note.append(query ? empty('search', 'No Results', `Nothing matches “${query}”.`)
          : filter === 'mine' ? empty('draft', 'No Scripts Yet', null, API.session ? { label: 'New Script', onClick: A.create } : { label: 'Sign In', onClick: signIn })
            : filter === 'favorites' ? empty('favorite', 'No Favorites', 'Tap the heart on a script to keep it here.')
              : filter === 'libs' ? empty('library_books', 'No Libraries')
                : empty('code', 'No Scripts'));
      }
    }

    async function load() {
      const me = API.session;
      const first = !data;
      if (first) wait(note);
      try {
        const [all, mine, favs] = await Promise.all([
          API.scripts(),
          me ? API.userScripts(me.user_id) : [],
          me ? API.favorites(me.user_id).catch(API.signedOut([])) : [],
        ]);
        const fresh = JSON.stringify([all, mine, favs]);
        if (!first && !signedOut && fresh === stamp) return;
        stamp = fresh;
        signedOut = false;
        data = { all, mine, favs };
        render(!first);
      } catch (e) {
        stamp = '';
        if (e && e.status === 401) { signedOut = true; data = { all: [], mine: [], favs: [] }; render(); }
        else {
          clear();
          note.replaceChildren(failed(load, e));
        }
      }
    }
    page.listen('scripts', () => { if (data) load(); });

    page.onShow = () => {
      if (state.scriptsFilter) {
        choose(state.scriptsFilter);
        group.set(filter);
        delete state.scriptsFilter;
        if (data) render();
      }
      load();
    };
    return page;
  };

  /* ---------- Script ---------- */

  // values: { [id]: value } of the parameters not at their default, changed in place.
  function paramRow(p, values, onChange) {
    const valueOf = (x) => (x.id in values ? values[x.id] : x.default_value);
    const label = API.paramLabel(p);
    if (p.type === 'bool') {
      const t = M.switch(valueOf(p) === 1, (on) => { values[p.id] = on ? 1 : 0; if (values[p.id] === p.default_value) delete values[p.id]; onChange(); }, label);
      return h('div.m-item', h('span.m-item-text', h('span.m-item-headline', label)), t.el);
    }
    // A number with no two ends to slide between is typed. What is typed holds once the
    // field is left, as the number it means within the ends there are.
    if (!NT.params.slides(p)) {
      const signed = p.min_value == null || p.min_value < 0;
      const input = h('input.m-param-number', { type: 'text', inputMode: signed ? 'text' : 'numeric', autocomplete: 'off', enterKeyHint: 'done', value: String(valueOf(p)), 'aria-label': label });
      const set = (v) => {
        if (v === p.default_value) delete values[p.id];
        else values[p.id] = v;
        input.value = String(v);
        back.hidden = v === p.default_value;
        onChange();
      };
      const back = M.button('Reset', () => { set(p.default_value); input.focus({ preventScroll: true }); }, { variant: 'text' });
      back.hidden = valueOf(p) === p.default_value;
      const take = () => {
        const v = NT.params.number(p, input.value);
        if (v !== null && v !== valueOf(p)) set(v);
        else input.value = String(valueOf(p));
      };
      input.addEventListener('change', take);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); take(); input.select(); } });
      return h('div.m-item', h('span.m-item-text', h('span.m-item-headline', label)), back, input);
    }
    const valueEl = h('span.m-param-value', String(valueOf(p)));
    // Reset goes once it has done its work; the keyboard moves on to the slider it reset.
    const reset = M.button('Reset', () => { s.set(p.default_value); apply(p.default_value); s.el.querySelector('input').focus({ preventScroll: true }); }, { variant: 'text' });
    reset.hidden = valueOf(p) === p.default_value;
    const apply = (v) => {
      if (v === p.default_value) delete values[p.id];
      else values[p.id] = v;
      valueEl.textContent = String(v);
      reset.hidden = v === p.default_value;
      onChange();
    };
    const s = M.slider({ min: p.min_value, max: p.max_value, value: valueOf(p), label, onInput: apply });
    return h('div.m-item.col', h('div.m-param-head', h('span.m-item-headline', label), reset, valueEl), s.el);
  }

  // A group of parameters opens and closes; closed is how it starts.
  function paramGroup(groupId, list, values, onChange) {
    const valueOf = (x) => (x.id in values ? values[x.id] : x.default_value);
    const badge = h('span.m-badge.tonal', { hidden: true });
    const sync = () => {
      const n = list.filter((p) => valueOf(p) !== p.default_value).length;
      badge.hidden = n === 0;
      badge.textContent = `${n} changed`;
    };
    const head = h('button.m-item.m-press.m-disclosure', { type: 'button', 'aria-expanded': 'false' },
      h('span.m-item-text', h('span.m-item-headline', API.groupLabel(groupId))), badge, M.icon('expand_more'));
    const inner = h('div.m-fold-in', list.map((p) => paramRow(p, values, () => { sync(); if (onChange) onChange(); })));
    const wrap = h('div.m-fold', inner);
    head.addEventListener('click', () => {
      const next = head.getAttribute('aria-expanded') !== 'true';
      head.setAttribute('aria-expanded', String(next));
      wrap.classList.toggle('is-open', next);
    });
    sync();
    return h('div.m-list', head, wrap);
  }

  // A script's parameters as its page shows them, a list for each group (Test Settings
  // shows them so too).
  function paramGroups(params, values, onChange) {
    const groups = new Map();
    for (const p of params) {
      if (!groups.has(p.group_id)) groups.set(p.group_id, []);
      groups.get(p.group_id).push(p);
    }
    return h('div.m-stack.tight', [...groups].map(([gid, list]) => paramGroup(gid, list, values, onChange)));
  }

  // A script's own parameters, for its author: each opens its form, and New Parameter
  // makes one (NT.params). changed(): what shows the script's parameters reads them again.
  function editParams(script, params, changed) {
    let list = NT.params.own(params);
    const host = h('div.m-settings');
    const draw = () => host.replaceChildren(list.length
      ? M.list(list.map((p) => M.item({ headline: API.paramLabel(p), supporting: NT.params.says(p), chevron: true, onClick: () => paramForm(script, p, list, saved, reread) })))
      : empty('tune', 'No Parameters Yet'));
    // One saved is in the list at once; a delete, or one taken back, is read again.
    const saved = (p) => {
      const i = list.findIndex((x) => x.id === p.id);
      list = i < 0 ? list.concat(p) : list.map((x, n) => (n === i ? p : x));
      draw();
      changed();
    };
    const reread = async () => {
      changed();
      try {
        list = NT.params.own(await API.parameters(script.script_id));
        draw();
      } catch (e) { /* the page says what it could not read */ }
    };
    draw();
    const d = M.dialog({
      title: 'Script Parameters',
      body: host,
      scroll: true,
      wide: true,
      actions: [M.button('New Parameter', () => paramForm(script, null, list, saved, reread), { variant: 'text' }), M.button('Done', () => d.close(), { variant: 'text' })],
    });
  }

  // One of them: its name, what it is, the value it starts at and, for a number, the
  // ends it may have. p: null for a new one. list: the script's own, to tell names apart.
  function paramForm(script, p, list, saved, removed) {
    const f = NT.params.form(p, list);
    const typed = { autocomplete: 'off', inputMode: 'text' };
    const name = M.field('Name', Object.assign({ value: f.name }, typed));
    const value = M.field('Default', Object.assign({ value: f.value }, typed));
    const min = M.field('Minimum', Object.assign({ value: f.min }, typed));
    const max = M.field('Maximum', Object.assign({ value: f.max }, typed));
    min.note.textContent = max.note.textContent = 'Optional';
    const ends = h('div.m-pair', min.row, max.row);
    // It takes effect with Save, so it is a checkbox (a switch is for what holds at once).
    const on = M.check('On by default', f.on);
    let type = f.type;
    const error = h('p.m-error', { role: 'alert' });
    const fields = { name, value, min, max };
    const wrong = (field) => { for (const k of Object.keys(fields)) fields[k].row.classList.toggle('is-error', k === field); };
    // What a type has and the other has not opens and shuts on its spring (M.reveal).
    const show = (el, yes, moving) => { if (moving) M.reveal(el, yes); else el.hidden = !yes; };
    const sync = (moving) => {
      const bool = type === 'bool';
      show(on.el, bool, moving);
      show(value.row, !bool, moving);
      show(ends, !bool, moving);
      error.textContent = '';
      wrong(null);
    };
    const kind = M.group(NT.params.types, type, (v) => { type = v; sync(true); });
    sync(false);
    const submit = M.button('Save', null, { submit: true });
    const form = h('form.m-form', { novalidate: true }, name.row, kind.el, on.el, value.row, ends, error,
      h('div.m-dialog-actions',
        // Gone at once, with a moment to take it back (params.js).
        p ? M.button('Delete', () => { d.close(); NT.params.remove(script, p, removed); }, { variant: 'text', danger: true }) : null,
        h('span.m-gap'),
        M.button('Cancel', () => d.close(), { variant: 'text' }),
        submit));
    const d = M.dialog({ title: p ? 'Parameter' : 'New Parameter', body: form, wide: true });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const r = NT.params.read({ name: name.input.value, type, value: value.input.value, on: on.value, min: min.input.value, max: max.input.value }, p, list);
      wrong(r.error ? r.field : null);
      if (r.error) {
        error.textContent = r.error;
        return void fields[r.field].input.focus({ preventScroll: true });
      }
      error.textContent = '';
      submit.disabled = true;
      try {
        const made = await NT.params.save(script, p, r.fields);
        d.close();
        saved(made);
      } catch (err) {
        error.textContent = NT.params.trouble(err);
        submit.disabled = false;
      }
    });
  }

  // A library's name as a local, as the line that uses it writes it: "Vector Math" → vectorMath.
  const localName = (name) => (String(name || '').replace(/[^A-Za-z0-9_]+(.)?/g, (all, c) => (c ? c.toUpperCase() : '')).replace(/^[^A-Za-z_]+/, '') || 'lib').replace(/^./, (c) => c.toLowerCase());

  P.script = function (id) {
    const page = makePage({ title: 'Script', back: true, narrow: true });
    const body = h('div.m-stack');
    page.inner.append(body);
    wait(body);

    let script = null, params = [], releases = [], since = null, lib = null;
    const values = {};
    const valueOf = (p) => (p.id in values ? values[p.id] : p.default_value);

    const battle = h('button.m-fab.extended.m-press', { type: 'button', onclick: startBattle }, M.icon('play_arrow', { fill: true }), h('span', 'Start Friendly Battle'));
    page.setFab(battle);

    const more = M.iconButton('more_vert', 'More', () => { if (script) scriptMenu(more, script, { refresh: load, removed: () => NT.nav.back(), art: true }); });
    const share = M.iconButton('share', 'Share', () => { if (script) A.share(script); });
    page.setTrailing(share, more);

    async function startBattle() {
      if (!script) return;
      if (!API.session) return void signIn();
      if (!API.playable(params)) return void UI.toast('The script’s parameters are too large', { warn: true });
      battle.disabled = true;
      try {
        const res = await API.share(script.script_id);
        if (res.type === 'authorDoesNotHaveConnect') {
          UI.toast('The author hasn’t linked Null’s Connect', { warn: true });
        } else if (API.mode === 'live') {
          window.location.href = API.battleLink(script, res.token, params, valueOf);
        } else {
          UI.toast('Battle ready (demo)');
        }
      } catch (e) {
        // The service refuses to share a script whose author it does not vouch for.
        if (API.unreachable(e) || e.status === 401) A.failed('start the battle', e, startBattle);
        else UI.toast('The author isn’t verified', { warn: true });
      } finally {
        battle.disabled = false;
      }
    }

    function render() {
      const s = script;
      const owner = API.isOwner(s);
      page.setTitle(nameOf(s));
      page.setTrailing(favButton(s, null), share, more);

      const art = cover(s, '.detail');
      const flags = [];
      if (!s.published_at) flags.push(h('span.m-badge', 'Draft'));
      if (since != null) flags.push(h('span.m-badge', 'Updated'));
      if (API.isOutdated(s)) flags.push(h('span.m-badge', 'Outdated'));
      if (lib) flags.push(h('span.m-badge', 'Library'));
      if (flags.length) art.append(h('div.m-badges', flags));
      const kids = [art,
        h('h1.m-headline', nameOf(s)),
        h('div.m-byline', avatar(s.author_name, 28, s.author_uuid), link(`/users/${s.author_uuid}`, s.author_name), h('span', '· ' + rel(s.updated_at)))];
      if (s.description) kids.push(h('p.m-desc', s.description));

      const actions = [];
      // Released again since it was last opened here: what changed in between.
      if (since != null) actions.push(M.button('See Changes', go(NT.compare.path(s.script_id, NT.compare.before(releases, null), since)), { icon: 'difference' }));
      if (API.session) actions.push(M.button('View Source', go(`/scripts/${s.script_id}/view`), { icon: 'code', variant: 'tonal' }));
      if (owner) actions.push(M.button('Edit', go(`/scripts/${s.script_id}/edit`), { icon: 'edit', variant: 'tonal' }));
      if (owner && !s.published_at) actions.push(M.button('Publish', () => A.publish(s, load), { icon: 'send' }));
      if (actions.length) kids.push(h('div.m-actions', actions));

      // How a script uses it: the line to write, to copy.
      if (lib) {
        const line = (code) => h('div.m-item',
          h('code.m-lib-use', code),
          M.iconButton('content_copy', 'Copy', () => navigator.clipboard.writeText(code).then(() => UI.toast('Copied'), () => UI.toast('Couldn’t copy', { warn: true }))));
        kids.push(M.header('Library'));
        kids.push(M.list(line(`local ${lib.local} = require("${lib.spec}")`), lib.macros ? line(`#include "${lib.spec}"`) : null));
      }

      if (API.isOutdated(s)) kids.push(h('div.m-banner', M.icon('warning'), h('span', 'Released before the latest scripting API change. It may not work as expected.')));

      if (params && params.length) {
        // Its author makes and changes the script's own from here.
        const head = M.header('Parameters', owner ? { label: 'Edit', onClick: () => editParams(s, params, () => load().catch((e) => A.failed('refresh', e))) } : null);
        if (owner) head.lastChild.setAttribute('aria-label', 'Edit Parameters');
        kids.push(head);
        kids.push(paramGroups(params, values));
      }
      if (releases && releases.length) {
        const sorted = releases.slice().sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        kids.push(M.header('Releases'));
        // A release opens on what changed in it; the first, on its source.
        const opens = (r) => API.session && Number.isSafeInteger(r.revision);
        kids.push(M.list(sorted.map((r, i) => M.item({
          icon: 'history',
          headline: new Date(r.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }),
          supporting: r.description || null,
          value: i === 0 ? 'Latest' : rel(r.created_at),
          chevron: opens(r),
          onClick: opens(r) ? () => NT.nav.go(NT.compare.path(s.script_id, r.revision, NT.compare.before(releases, r.revision))) : null,
        }))));
      }
      body.replaceChildren(...kids);
    }

    async function load() {
      const s = await API.script(id);
      if (!s) {
        script = null;
        page.setFab(null);
        page.setTrailing();
        // Signed out, the service answers for nothing: that is not the script missing.
        body.replaceChildren(API.session || API.mode !== 'live'
          ? empty('draft', 'Script Not Found', null, { label: 'Browse Scripts', onClick: () => NT.nav.go('/scripts') })
          : empty('draft', 'Sign In to View', null, { label: 'Sign In', onClick: signIn }));
        return;
      }
      // Whether it is a library, and how it is named then (libs.js).
      const asLib = async () => {
        if (!NT.libs.available() || !s.published_at || !(await NT.libs.is(s))) return null;
        const spec = await NT.libs.spec(s);
        const found = (await NT.libs.resolve([spec])).libs[spec];
        return { spec, local: localName(s.name), macros: !!(found && found.macros.trim()) };
      };
      const [ps, rs, lb] = await Promise.all([API.parameters(id), API.releases(id), asLib().catch(() => null)]);
      const fresh = JSON.stringify([s, ps, rs, lb]);
      // Read again on return (after editing or publishing); parameter choices stay as they were set.
      if (script && fresh === load.stamp) return;
      load.stamp = fresh;
      lib = lb;
      script = s;
      params = ps || [];
      // A choice made for a parameter that has since gone, or changed its ends, goes with it.
      NT.params.fit(values, params);
      releases = rs || [];
      // What came out since this page was last opened here, read before it counts as seen.
      since = NT.seen.since(s, releases);
      NT.seen.mark(s);
      render();
    }

    // What is shown stays when reading it again fails; a first read says it failed.
    page.onShow = () => {
      load().catch((e) => {
        if (script) return void A.failed('refresh', e);
        body.replaceChildren(failed(() => { wait(body); page.onShow(); }, e));
      });
    };
    return page;
  };

  /* ---------- Source viewer ---------- */

  // The source of a script (a revision of it, or what it is now), or with `against`, what
  // changed since that revision (compare.js). The Changes toggle switches between the two
  // where there is an earlier release to compare with.
  P.viewer = function (id, revision, against) {
    const page = makePage({ title: 'Source', back: true, className: 'm-codepage' });
    const host = h('div.m-code');
    page.inner.append(host);
    let view = null, ready = false, content = '', rev = null, earlier = null, stats = null, turn = 0, diffBtn = null;
    let mode = against != null && against !== '' ? 'changes' : 'source';

    const subtitle = () => {
      if (mode === 'changes') {
        const words = NT.compare.words(stats);
        return page.setSubtitle(NT.compare.title(revision, earlier) + (words ? ' · ' + words : ''));
      }
      const lines = content ? content.split('\n').length : 0;
      page.setSubtitle(`${lines} line${lines === 1 ? '' : 's'}${rev ? ' · Revision ' + rev : ''}`);
    };

    async function show(next) {
      mode = next;
      const t = ++turn;
      if (diffBtn) diffBtn.setAttribute('aria-pressed', String(mode === 'changes'));
      if (view) view.dispose();
      view = null;
      stats = null;
      host.replaceChildren();
      subtitle();
      let made;
      if (mode === 'changes') {
        let pair;
        try { pair = await NT.compare.load(id, revision, earlier); } catch (e) {
          if (t === turn) host.replaceChildren(failed(() => show('changes')));
          return;
        }
        if (t !== turn) return;
        made = await NT.code.diff(host, { before: pair.before.text, after: pair.after.text, onStats: (s) => { if (t === turn) { stats = s; subtitle(); } } });
      } else {
        if (!content) return void host.replaceChildren(empty('draft', 'Empty Script'));
        made = await NT.code.mount(host, { value: content, readOnly: true });
      }
      // Switched again while it was being made.
      if (t !== turn) return void made.dispose();
      view = made;
    }

    page.onShow = async () => {
      if (ready) return;
      ready = true;
      let releases = [];
      let res;
      try {
        const [script, rs] = await Promise.all([API.script(id), API.releases(id).catch(() => [])]);
        releases = rs;
        if (script) page.setTitle(nameOf(script));
        res = await API.scriptContent(id, revision);
      } catch (e) {
        ready = false;
        host.replaceChildren(!API.session ? empty('draft', 'Sign In to View Source', null, { label: 'Sign In', onClick: signIn })
          : e.status === 403 || e.status === 404 ? empty('draft', 'Source Unavailable')
            : failed(() => page.onShow(), e));
        return;
      }
      content = (res && res.content) || '';
      rev = revision || (res && res.revision);
      earlier = mode === 'changes' ? Number(against) : NT.compare.before(releases, revision);
      if (earlier != null) diffBtn = M.iconButton('difference', 'Changes', () => show(mode === 'changes' ? 'source' : 'changes'));
      page.setTrailing(diffBtn, M.iconButton('content_copy', 'Copy', () => A.copy(content)));
      show(mode);
    };
    page.onDestroy(() => {
      turn++;
      if (view) view.dispose();
    });
    return page;
  };

  /* ---------- Editor ---------- */

  // The editor page is a module of its own (editor.js), built from these pieces.
  M.kit = { makePage, empty, failed, paramGroups };

  /* ---------- Maps ---------- */

  P.maps = function () {
    const page = makePage({ title: 'Maps', large: true, narrow: true });
    const body = h('div.m-stack');
    page.inner.append(body);
    let maps = null, listHost = null;

    function mapItem(m) {
      const title = h('span.m-item-headline', m.name);
      const more = M.iconButton('more_vert', 'Map actions');
      const el = h('div.m-item', h('span.m-item-icon', M.icon('map')), h('span.m-item-text', title, h('span.m-item-supporting.mono', m.internal_id)), more);

      function rename() {
        const input = h('input.m-inline', { value: m.name, minLength: 3, maxLength: 64, 'aria-label': 'Map name' });
        let finished = false;
        const finish = async (commit) => {
          if (finished) return;
          finished = true;
          const next = input.value.trim();
          input.replaceWith(title);
          if (!commit || !next || next === m.name) return;
          if (next.length < 3) return void UI.toast('Names need at least 3 characters', { warn: true });
          const old = m.name;
          m.name = next;
          title.textContent = next;
          try { await API.renameMap(m.user_map_id, next); }
          catch (e) { m.name = old; title.textContent = old; A.failed('rename', e); }
        };
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); finish(true); }
          if (e.key === 'Escape') finish(false);
        });
        input.addEventListener('blur', () => finish(true));
        title.replaceWith(input);
        input.focus();
        input.select();
      }

      more.addEventListener('click', () => UI.menu(more, [
        { label: 'Rename', icon: 'pencil', onSelect: () => setTimeout(rename, 200) },
        { label: 'Copy ID', icon: 'copy', onSelect: () => A.copy(m.internal_id) },
        '-',
        { label: 'Delete', icon: 'trash', danger: true, onSelect: () => {
          // Gone at once, with a moment to take it back (actions.js).
          const at = maps.indexOf(m);
          A.removeMap(m, () => {
            maps = maps.filter((x) => x !== m);
            renderList();
          }, () => {
            if (!maps.includes(m)) maps.splice(Math.min(at, maps.length), 0, m);
            renderList();
          });
        } },
      ]));
      return el;
    }

    function renderList() {
      listHost.replaceChildren(maps.length ? M.list(maps.map(mapItem)) : empty('map', 'No Maps Yet', 'Paste a room link to add one.'));
    }

    function render() {
      if (!API.session) return void body.replaceChildren(empty('map', 'Sign In to Add Maps', null, { label: 'Sign In', onClick: signIn }));
      const field = M.field('Map link', { type: 'url', inputMode: 'url', autocomplete: 'off' });
      const say = (text, bad) => { field.note.textContent = text; field.row.classList.toggle('is-error', !!bad); };
      let busy = false;

      async function submit(text) {
        if (busy || !String(text).trim()) return;
        const parsed = A.mapLink(text);
        if (parsed.error) return say(parsed.error, true);
        if (maps.some((m) => m.internal_id === parsed.id)) { field.input.value = ''; return say('Already added.'); }
        busy = true;
        try {
          const existing = maps.find((m) => m.internal_id.startsWith(parsed.id.split(':')[0]));
          if (existing) {
            await API.updateMap(existing.user_map_id, parsed.id);
            existing.internal_id = parsed.id;
            say('Updated.');
          } else {
            maps.unshift(await API.addMap(parsed.id, `New map ${maps.length + 1}`));
            say('Saved.');
          }
          field.input.value = '';
          renderList();
        } catch (e) {
          const words = A.couldnt('save', e);
          say(words === 'Couldn’t save' ? 'Couldn’t save. Try again.' : words + '.', true);
        } finally {
          busy = false;
        }
      }
      const paste = async () => {
        if (!navigator.clipboard || !navigator.clipboard.readText) return say('Paste the link into the field.');
        try {
          const text = await navigator.clipboard.readText();
          if (!text.trim()) return say('Clipboard is empty.');
          field.input.value = text;
          submit(text);
        } catch (e) {
          say('Paste the link into the field.');
        }
      };
      field.input.addEventListener('paste', () => setTimeout(() => submit(field.input.value), 0));
      field.input.addEventListener('input', () => say(''));

      listHost = h('div');
      body.replaceChildren(
        h('form.m-mapform', { onsubmit: (e) => { e.preventDefault(); submit(field.input.value); } }, field.row, M.button('Paste', paste, { variant: 'tonal', icon: 'content_paste' })),
        listHost);
      if (maps) renderList();
      else wait(listHost);
    }

    // The form is built once: coming back to the page must not wipe a half-typed link.
    let built = false, listed = '';
    page.onShow = async () => {
      if (!built) {
        render();
        built = true;
      }
      if (!API.session) return;
      try {
        const next = await API.maps(API.session.user_id);
        const fresh = JSON.stringify(next);
        if (maps && fresh === listed) return;
        listed = fresh;
        maps = next;
        renderList();
      } catch (e) {
        listed = '';
        listHost.replaceChildren(failed(() => page.onShow(), e));
      }
    };
    return page;
  };

  /* ---------- Profile ---------- */

  function userPage(userId, isRoot) {
    const page = makePage({ title: 'Profile', back: !isRoot });
    const body = h('div.m-stack');
    page.inner.append(body);
    let loaded = false, stamp = '';
    const later = settled(() => load());
    if (isRoot) page.setTrailing(M.iconButton('settings', 'Settings', () => NT.nav.go('/settings')));

    async function load() {
      const me = API.session;
      const target = userId || (me && me.user_id);
      if (!target) return void body.replaceChildren(empty('person', 'Not Signed In', null, { label: 'Sign In', onClick: signIn }));
      if (!loaded) wait(body);
      let user, scripts, favs;
      try {
        [user, scripts, favs] = await Promise.all([
          userId ? API.user(userId) : Promise.resolve(me),
          API.userScripts(target),
          API.favorites(target).catch(API.signedOut([])),
        ]);
      } catch (e) {
        body.replaceChildren(e && e.status === 404 ? empty('person', 'User Not Found')
          : e && e.status === 401 && !me ? empty('person', 'Sign In to View', null, { label: 'Sign In', onClick: signIn })
            : failed(load, e));
        loaded = false;
        return;
      }
      const fresh = JSON.stringify([user, scripts, favs]);
      if (loaded && fresh === stamp) return;
      stamp = fresh;
      const own = !!me && user.user_id === me.user_id;
      const name = user.name || user.username;
      page.setTitle(name);
      const ctx = { refresh: load, onFavorite: () => { if (own) later(); } };
      const card = (s) => scriptCard(s, ctx);
      const drafts = scripts.filter((s) => !s.published_at).length;

      // Your own photo carries the button that changes it.
      const face = avatar(name, 120, user.user_id);
      const items = own ? NT.media.items('avatars', user.user_id) : [];
      const edit = M.iconButton('edit', 'Profile Photo', () => UI.menu(edit, NT.media.items('avatars', user.user_id), { align: 'center' }), { variant: 'tonal', cls: '.m-face-edit' });
      const kids = [h('div.m-profile',
        h('span.m-face', face, items.length ? edit : null),
        h('h1.m-headline', name),
        h('span.m-handle', '@' + user.username),
        h('div.m-stats',
          h('div', h('b', String(scripts.length)), h('span', 'Scripts')),
          h('div', h('b', String(favs.length)), h('span', 'Favorites')),
          own ? h('div', h('b', String(drafts)), h('span', 'Drafts')) : null))];
      if (own) kids.push(M.list(M.item({ icon: 'list_alt', headline: 'Audit Log', chevron: true, onClick: () => NT.nav.go(`/users/${user.user_id}/audit`) })));
      if (favs.length) {
        kids.push(M.header('Favorites'));
        kids.push(lazyGrid(h('div.m-grid'), page.scroll, favs, card));
      }
      kids.push(M.header('Scripts'));
      kids.push(scripts.length
        ? lazyGrid(h('div.m-grid'), page.scroll, byRecent(scripts), card)
        : empty('draft', 'No Scripts Yet', null, own ? { label: 'New Script', onClick: A.create } : null));
      body.replaceChildren(...kids);
      loaded = true;
    }
    page.onShow = load;
    page.listen('scripts', () => { if (loaded) load(); });
    return page;
  }
  P.profile = () => userPage(null, true);
  P.user = (id) => userPage(id, false);

  /* ---------- Settings ---------- */

  // An item whose value opens a menu of the values it can take. options: [[value, label]]
  function pickItem(headline, value, options, onPick, icon) {
    const val = h('span');
    const pick = h('button.m-pick.m-press', { type: 'button', 'aria-label': headline }, val, M.icon('expand_more', { size: 20 }));
    let cur = value;
    const sync = () => { val.textContent = (options.find((o) => o[0] === cur) || options[0])[1]; };
    pick.addEventListener('click', () => UI.menu(pick, options.map(([v, label]) => ({ label, checked: cur === v, onSelect: () => { cur = v; sync(); onPick(v); } }))));
    sync();
    return M.item({ icon, tint: icon === 'palette' ? 'tertiary' : null, headline, trailing: pick });
  }

  P.settings = function () {
    const page = makePage({ title: 'Settings', back: true, large: true, narrow: true });
    const body = h('div.m-stack');
    page.inner.append(body);

    function render() {
      const me = API.session;
      const prefs = NT.prefs.data;
      const demo = API.mode === 'demo';
      const kids = [];

      const account = [];
      if (me) account.push(M.item({ icon: 'person', tint: 'primary', headline: me.name || me.username, supporting: demo ? 'Demo account' : '@' + me.username, chevron: true, onClick: () => NT.nav.go('/profile') }));
      if (me && !demo) account.push(M.item({ icon: 'key', headline: 'Password', value: me.has_password ? 'On' : 'Not set', chevron: true, onClick: () => UI.passwordDialog() }));
      if (!me || demo) account.push(M.item({ icon: 'login', tint: 'primary', headline: me ? 'Sign In With Your Account' : 'Sign In', onClick: signIn }));
      kids.push(M.list(account));
      kids.push(M.list(M.item({ icon: 'code', tint: 'tertiary', headline: 'Editor', chevron: true, onClick: () => NT.nav.go('/settings/editor') })));

      // Another whole look of the app (js/styles.js). Choosing one loads it.
      const styles = NT.styles.list;
      const theme = M.group([{ value: 'system', label: 'Auto' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }], prefs.theme, (v) => NT.prefs.set({ theme: v }));
      const accents = ['blue', 'indigo', 'purple', 'pink', 'orange', 'green', 'teal'];
      const swatches = h('div.m-swatches', { role: 'radiogroup', 'aria-label': 'Accent color' }, accents.map((a) => {
        const b = h('button.m-swatch', { type: 'button', role: 'radio', 'aria-label': a, title: a[0].toUpperCase() + a.slice(1), 'aria-checked': String(prefs.accent === a), dataset: { accent: a } }, M.icon('check', { size: 20 }));
        b.addEventListener('click', () => {
          NT.prefs.set({ accent: a });
          swatches.querySelectorAll('.m-swatch').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
        });
        return b;
      }));
      kids.push(M.header('Appearance'));
      kids.push(M.list(
        styles.length > 1 ? pickItem('Style', NT.styles.current, styles.map((s) => [s.id, s.name]), (id) => NT.styles.use(id), 'palette') : null,
        h('div.m-item', h('span.m-item-text', h('span.m-item-headline', 'Theme')), theme.el),
        h('div.m-item', swatches)));

      if (demo) {
        kids.push(M.header('Demo Data'));
        kids.push(M.list(M.item({ icon: 'restart_alt', headline: 'Reset', onClick: async () => {
          const ok = await UI.confirm({ title: 'Reset Demo Data?', confirmLabel: 'Reset', destructive: true });
          if (!ok) return;
          API.resetDemo();
          UI.toast('Demo data reset');
        } })));
      }
      if (me) {
        // Nothing is lost by logging out (drafts stay on this device), so it does not ask.
        kids.push(M.list(M.item({ icon: 'logout', headline: 'Log Out', danger: true, onClick: async (e) => {
          e.currentTarget.disabled = true;
          await API.logout();
          NT.nav.reset(['/']);
        } })));
      }
      body.replaceChildren(...kids);
    }
    page.listen('session', render);
    page.onShow = render;
    return page;
  };

  /* ---------- Editor settings ----------
     How the editor behaves (js/editor-prefs.js). Reached from Settings and from the
     editor's own menu; an editor that is open takes each change as it is made. */

  const EP = NT.editorPrefs;
  const switchItem = (title, key) =>
    h('div.m-item', h('span.m-item-text', h('span.m-item-headline', title)), M.switch(EP.data[key], (on) => EP.set({ [key]: on }), title).el);
  const choiceItem = (title, key, options) => pickItem(title, EP.data[key], options, (v) => EP.set({ [key]: v }));

  P.editorSettings = function () {
    const page = makePage({ title: 'Editor', back: true, large: true, narrow: true, hideNav: true });
    const body = h('div.m-stack');
    page.inner.append(body);
    let reset = null;

    function render() {
      const indent = M.group([{ value: false, label: 'Tabs' }, { value: true, label: 'Spaces' }], EP.data.spaces, (v) => EP.set({ spaces: v }));
      const kids = [
        M.list(
          switchItem('Auto-Insert end', 'closeBlocks'),
          switchItem('Auto-Close Brackets', 'closeBrackets'),
          switchItem('Auto-Close Quotes', 'closeQuotes'),
          switchItem('Suggest While Typing', 'suggest'),
          choiceItem('Accept on Enter', 'acceptEnter', [['smart', 'Smart'], ['on', 'Always'], ['off', 'Never']]),
          switchItem('Autosave', 'autosave')),
        M.header('Indentation'),
        M.list(
          h('div.m-item', h('span.m-item-text', h('span.m-item-headline', 'Indent With')), indent.el),
          choiceItem('Width', 'tabSize', [2, 3, 4, 8].map((n) => [n, String(n)])),
          switchItem('Detect From File', 'detectIndent')),
        // StyLua's, where there is one (format.js).
        ...(NT.format.available() ? [M.header('Formatting'), M.list(
          switchItem('Format on Save', 'formatOnSave'),
          choiceItem('Line Width', 'formatColumn', [80, 100, 120].map((n) => [n, String(n)])),
          choiceItem('Quotes', 'formatQuotes', [['double', 'Double'], ['single', 'Single']]))] : []),
        M.header('Display'),
        M.list(
          choiceItem('Font Size', 'fontSize', EP.CHOICES.fontSize.slice().sort((a, b) => a - b).map((n) => [n, String(n)])),
          choiceItem('Line Numbers', 'lineNumbers', [['on', 'On'], ['relative', 'Relative'], ['off', 'Off']]),
          switchItem('Word Wrap', 'wrap'),
          switchItem('Minimap', 'minimap'),
          switchItem('Sticky Scroll', 'sticky'),
          switchItem('Show Whitespace', 'whitespace'),
          switchItem('Indent Guides', 'guides'),
          switchItem('Bracket Colors', 'bracketColors'),
          switchItem('Smooth Caret', 'smoothCaret')),
      ];
      // The rest is the language server's to act on, where there is one.
      if (NT.lsp.available()) {
        const off = Object.keys(EP.data.lint).length;
        kids.push(
          M.header('Analysis'),
          M.list(
            choiceItem('Type Checking', 'mode', [['nonstrict', 'Nonstrict'], ['strict', 'Strict'], ['nocheck', 'Off']]),
            M.item({ headline: 'Lint Rules', value: off ? `${off} Off` : 'All On', chevron: true, onClick: () => NT.nav.go('/settings/editor/lint') })),
          M.header('Completion'),
          M.list(switchItem('Add Parentheses', 'parens'), switchItem('Fill Arguments', 'fillArgs'), switchItem('Parameter Hints', 'signatures')),
          M.header('Inlay Hints'),
          M.list(
            choiceItem('Parameter Names', 'hintNames', [['none', 'Off'], ['literals', 'Literals'], ['all', 'All']]),
            switchItem('Variable Types', 'hintVars'),
            switchItem('Parameter Types', 'hintParams'),
            switchItem('Return Types', 'hintReturns')));
      }
      reset = h('div.m-actions', { hidden: !EP.changed() }, M.button('Reset', async () => {
        const ok = await UI.confirm({ title: 'Reset Editor Settings?', confirmLabel: 'Reset', destructive: true });
        if (!ok) return;
        EP.reset();
        render();
      }, { variant: 'outlined', icon: 'restart_alt' }));
      kids.push(reset);
      body.replaceChildren(...kids);
    }
    // Reset is there once there is something to reset.
    page.listen('editor', () => { if (reset) reset.hidden = !EP.changed(); });
    page.onShow = render;
    return page;
  };

  P.lintRules = function () {
    const page = makePage({ title: 'Lint Rules', back: true, large: true, narrow: true, hideNav: true });
    // Named as a problem names them ("LocalUnused: …"), with the words apart.
    page.inner.append(M.list(EP.LINTS.map((name) => {
      const title = name.replace(/([a-z])([A-Z])/g, '$1 $2');
      return h('div.m-item', h('span.m-item-text', h('span.m-item-headline', title)), M.switch(EP.data.lint[name] !== false, (on) => {
        const lint = Object.assign({}, EP.data.lint);
        if (on) delete lint[name];
        else lint[name] = false;
        EP.set({ lint });
      }, title).el);
    })));
    return page;
  };

  /* ---------- Audit log ---------- */

  const EVENT_ICON = {
    UserRegister: 'person', UserLogin: 'login', UserLogout: 'logout', UserPasswordChange: 'key',
    ScriptCreate: 'add', ScriptUpdate: 'edit', ScriptPublish: 'send', ScriptDelete: 'delete',
    FavoriteAdd: 'favorite', FavoriteRemove: 'favorite', MapCreate: 'map', MapUpdate: 'map', MapDelete: 'delete',
  };

  P.audit = function (userId) {
    const page = makePage({ title: 'Audit Log', back: true, large: true, narrow: true });
    const body = h('div.m-stack');
    page.inner.append(body);
    let stamp = null;

    async function load() {
      const me = API.session;
      if (!me) {
        stamp = null;
        return void body.replaceChildren(empty('list_alt', 'Not Signed In', null, { label: 'Sign In', onClick: signIn }));
      }
      if (stamp === null) wait(body);
      let events, mine, all;
      try {
        [events, mine, all] = await Promise.all([
          API.audit(userId),
          API.userScripts(me.user_id).catch(() => []),
          API.scripts().catch(() => []),
        ]);
      } catch (e) {
        stamp = null;
        return void body.replaceChildren(empty('list_alt', 'Audit Log Unavailable', A.trouble(e) || null, { label: 'Try Again', onClick: load, variant: 'tonal' }));
      }
      events = (Array.isArray(events) ? events : [])
        .filter((ev) => ev && ev.event_type && ev.occurred_at)
        .sort((a, b) => new Date(b.occurred_at) - new Date(a.occurred_at));
      const scripts = new Map([...(all || []), ...(mine || [])].map((s) => [s.script_id, s]));
      const fresh = JSON.stringify([events, [...scripts].map(([id, s]) => [id, s.name])]);
      if (fresh === stamp) return;
      stamp = fresh;
      body.replaceChildren(events.length
        ? M.list(events.map((ev) => {
          const e = A.event(ev, scripts);
          return M.item({
            icon: EVENT_ICON[e.type] || 'info',
            headline: e.title,
            supporting: e.notes.length ? e.notes.join(' · ') : null,
            mono: e.onScript && !e.script,
            value: rel(ev.occurred_at),
            chevron: !!e.path,
            onClick: e.path ? () => NT.nav.go(e.path) : null,
          });
        }))
        : empty('list_alt', 'No Activity Yet'));
    }
    page.onShow = load;
    return page;
  };

  /* ---------- Not found ---------- */

  P.notFound = function () {
    const page = makePage({ title: 'Not Found', back: true });
    page.inner.append(empty('search', 'Page Not Found', null, { label: 'Go Home', onClick: () => NT.nav.go('/') }));
    return page;
  };
})();
