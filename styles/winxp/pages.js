/*
  Windows XP's screens. Each is a window: a title bar, a menu bar with everything that
  can be done in it, the content, a status bar. A window that shows a place (Home,
  Scripts, Maps) is an Explorer window: Back, Forward, Up and Search on its toolbar, the
  Address bar, and the task pane down its left with what can be done there, the other
  places, and what is chosen.

  A factory returns the window (ui.js, W.window) without opening it; the shell (app.js)
  opens it, and calls its onShow each time it comes to the front.
*/
(function () {
  'use strict';
  const NT = window.NT;
  const { h, rel, store } = NT.util;
  const API = NT.api;
  const UI = NT.ui;
  const W = NT.xp;
  const A = NT.actions;
  const P = (NT.pages = {});
  const state = {}; // what one window leaves for the next (which list Scripts opens on)

  /* ---------- Building blocks ---------- */

  const go = (path) => NT.nav.go(path);
  const signIn = () => UI.authDialog('login');
  const byRecent = (list) => list.slice().sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
  const nameOf = (s) => s.name || s.script_id;
  const text = (a, b) => String(a).localeCompare(String(b));
  const when = (a, b) => new Date(a) - new Date(b);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  const link = (path, label) => h('a.w-link', { href: NT.nav.href(path), onclick: (e) => { e.preventDefault(); go(path); } }, label);
  const label = (t) => h('p.w-label', t);
  const sep = () => h('i.w-sep');
  const gap = () => h('span.w-gap');

  // What a field says instead of content: a line, and the button for what it suggests.
  // detail: a second line, saying why.
  const blank = (title, action, detail) => h('div.w-blank', h('p', title), detail ? h('p.w-blank-why', detail) : null, action ? W.button(action.label, action.onClick) : null);
  // err: what went wrong, for the line that says why (NT.actions.trouble), where there is one.
  const failed = (retry, err) => blank('Couldn’t Load', { label: 'Try Again', onClick: retry }, A.trouble(err));

  // The columns a list of scripts can have.
  const COL = {
    name: { label: 'Name', width: 'minmax(110px, 2fr)', icon: () => 'doc', cell: nameOf, sort: (a, b) => text(nameOf(a), nameOf(b)) },
    author: { label: 'Author', width: 'minmax(70px, 1fr)', cell: (s) => s.author_name, sort: (a, b) => text(a.author_name, b.author_name) },
    modified: { label: 'Modified', width: '84px', cell: (s) => rel(s.updated_at), sort: (a, b) => when(a.updated_at, b.updated_at) },
    status: { label: 'Status', width: '64px', cell: (s) => (!s.published_at ? 'Draft' : NT.seen.updated(s) ? 'Updated' : '') },
  };

  // Everything that can be done with one script, as menu items. ctx: { refresh, removed, here, art }
  //   here: the menu is in the script's own window, so there is no "Open"
  function scriptItems(s, ctx = {}) {
    const id = s.script_id;
    const owner = API.isOwner(s);
    const [thumb, noThumb] = owner && ctx.art ? NT.media.items('thumbs', id) : [];
    return [
      !ctx.here && { label: 'Open', onSelect: () => go(`/scripts/${id}`) },
      API.session && { label: 'View Source', onSelect: () => go(`/scripts/${id}/view`) },
      owner && { label: 'Edit', onSelect: () => go(`/scripts/${id}/edit`) },
      API.session && { label: 'Duplicate', onSelect: () => A.duplicate(s) },
      '-',
      API.session && { label: 'Favorite', checked: !!s.is_favorite, radio: false, onSelect: () => favorite(s, !s.is_favorite, ctx) },
      { label: 'Share', onSelect: () => A.share(s) },
      owner && !s.published_at && { label: 'Publish', onSelect: () => A.publish(s, ctx.refresh) },
      (thumb || noThumb) && '-',
      thumb,
      noThumb,
      owner && '-',
      owner && { label: 'Delete', onSelect: () => A.remove(s, ctx.removed || ctx.refresh) },
    ];
  }

  async function favorite(s, on, ctx) {
    if (!API.session) return void signIn();
    if (ctx.onFavorite) ctx.onFavorite(s, on);
    if (!(await A.favorite(s, on)) && ctx.onFavorite) ctx.onFavorite(s, !on);
    else if (ctx.refresh) ctx.refresh();
  }

  // A list of scripts: Enter or twice on one opens it, the right button has its menu.
  function scriptList(columns, ctx, o = {}) {
    return W.list(columns, Object.assign({
      label: 'Scripts',
      onOpen: (s) => go(`/scripts/${s.script_id}`),
      menu: (s) => scriptItems(s, ctx),
      keys: { Delete: (s) => { if (API.isOwner(s)) A.remove(s, ctx.removed || ctx.refresh); } },
    }, o));
  }
  const sameScript = (a, b) => a.script_id === b.script_id;

  // Libraries are found by reading each published script (libs.js): the count says so
  // while it is going on.
  const libCount = (n, looking) => (looking && !n ? 'Looking for libraries…' : `${n} librar${n === 1 ? 'y' : 'ies'}${looking ? ' so far' : ''}`);

  // Whether a script is a library, and how a script that uses it names it (libs.js).
  async function libOf(s) {
    if (!NT.libs.available() || !s.published_at || !(await NT.libs.is(s))) return null;
    const spec = await NT.libs.spec(s);
    const found = (await NT.libs.resolve([spec])).libs[spec];
    const local = (s.name.replace(/[^A-Za-z0-9_]+(.)?/g, (all, c) => (c ? c.toUpperCase() : '')).replace(/^[^A-Za-z_]+/, '') || 'lib').replace(/^./, (c) => c.toLowerCase());
    return { spec, local, macros: !!(found && found.macros.trim()) };
  }

  // A line to copy: in a read-only field, where it can be selected, with Copy beside it.
  const copyLine = (text) => h('div.w-copy',
    W.input({ value: text, readOnly: true, 'aria-label': text, class: 'w-mono' }),
    W.button('Copy', () => A.copy(text)));

  // A script's parameters as its page shows them: a group box for each group, and in it a
  // check box, or a trackbar with its value and Default, for each one. values: { [id]:
  // value } of those not at their default, changed in place; onChange after each change.
  function paramRow(p, values, onChange) {
    const valueOf = (x) => (x.id in values ? values[x.id] : x.default_value);
    const name = API.paramLabel(p);
    if (p.type === 'bool') {
      return W.check(name, valueOf(p) === 1, (on) => {
        values[p.id] = on ? 1 : 0;
        if (values[p.id] === p.default_value) delete values[p.id];
        onChange();
      }).el;
    }
    // A number with no two ends to slide between is typed, in an edit box. What is typed
    // holds once the box is left, as the number it means within the ends there are.
    if (!NT.params.slides(p)) {
      const signed = p.min_value == null || p.min_value < 0;
      const box = W.input({ value: String(valueOf(p)), inputMode: signed ? 'text' : 'numeric', autocomplete: 'off', 'aria-label': name });
      const set = (v) => {
        if (v === p.default_value) delete values[p.id];
        else values[p.id] = v;
        box.value = String(v);
        back.disabled = v === p.default_value;
        onChange();
      };
      const back = W.button('Default', () => set(p.default_value));
      back.disabled = valueOf(p) === p.default_value;
      const take = () => {
        const v = NT.params.number(p, box.value);
        if (v !== null && v !== valueOf(p)) set(v);
        else box.value = String(valueOf(p));
      };
      box.addEventListener('change', take);
      // (Enter is the dialog's default button's elsewhere: here it takes the number.)
      box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); take(); box.select(); } });
      return h('div.w-param.typed', h('span.w-param-name', name), box, back);
    }
    const valueEl = h('span.w-param-value', String(valueOf(p)));
    const reset = W.button('Default', () => { bar.set(p.default_value); apply(p.default_value); });
    reset.disabled = valueOf(p) === p.default_value;
    const apply = (v) => {
      if (v === p.default_value) delete values[p.id];
      else values[p.id] = v;
      valueEl.textContent = String(v);
      reset.disabled = v === p.default_value;
      onChange();
    };
    const bar = W.trackbar({ min: p.min_value, max: p.max_value, value: valueOf(p), label: name, onInput: apply });
    return h('div.w-param', h('span.w-param-name', name), bar.el, valueEl, reset);
  }
  function paramGroups(params, values, onChange) {
    const groups = new Map();
    for (const p of params) {
      if (!groups.has(p.group_id)) groups.set(p.group_id, []);
      groups.get(p.group_id).push(p);
    }
    return [...groups].map(([gid, list]) => W.group(API.groupLabel(gid), list.map((p) => paramRow(p, values, onChange))));
  }

  // A script's own parameters, for its author, in a list: New and Edit open one's
  // properties, Delete takes it away (NT.params). changed(): what shows the script's
  // parameters reads them again.
  function editParams(script, params, changed) {
    let own = NT.params.own(params);
    const dialog = W.dialog({ title: 'Script Parameters', width: 400, height: 300 });
    const edit = (p) => paramProps(script, p, own, saved);
    // Gone at once, with a moment to take it back (params.js).
    const remove = (p) => NT.params.remove(script, p, reread);
    const list = W.list([
      { label: 'Name', width: 'minmax(90px, 1fr)', cell: (p) => API.paramLabel(p) },
      { label: 'Type', width: 'minmax(130px, 1.5fr)', cell: (p) => NT.params.says(p) },
    ], { label: 'Parameters', onOpen: edit, onPick: () => sync(), keys: { Delete: remove } });
    list.el.classList.add('fill');
    const editBtn = W.button('Edit…', () => { if (list.picked) edit(list.picked); });
    const delBtn = W.button('Delete', () => { if (list.picked) remove(list.picked); });
    const sync = () => { editBtn.disabled = delBtn.disabled = !list.picked; };
    const show = () => {
      if (own.length) list.set(own, (a, b) => a.id === b.id);
      else list.say(blank('No Parameters Yet'));
      sync();
    };
    // One saved is in the list at once; a delete, or one taken back, is read again.
    const saved = (p) => {
      const i = own.findIndex((x) => x.id === p.id);
      own = i < 0 ? own.concat(p) : own.map((x, n) => (n === i ? p : x));
      show();
      list.pick(p);
      changed();
    };
    const reread = async () => {
      changed();
      try {
        own = NT.params.own(await API.parameters(script.script_id));
        show();
      } catch (e) { /* the window says what it could not read */ }
    };
    dialog.body.append(list.el, h('div.w-buttons',
      W.button('New…', () => paramProps(script, null, own, saved)), editBtn, delBtn,
      h('span.w-gap'),
      W.button('Close', () => dialog.close(), { primary: true })));
    dialog.open();
    show();
    list.focus();
  }

  // One of them: its name, what it is, the value it starts at and, for a number, the
  // ends it may have. p: null for a new one. own: the script's own, to tell names apart.
  function paramProps(script, p, own, saved) {
    const f = NT.params.form(p, own);
    const typed = { autocomplete: 'off', inputMode: 'text' };
    const name = W.field('Name:', Object.assign({ value: f.name }, typed));
    const value = W.field('Default:', Object.assign({ value: f.value }, typed));
    const min = W.field('Minimum:', Object.assign({ value: f.min }, typed));
    const max = W.field('Maximum:', Object.assign({ value: f.max }, typed));
    const on = W.check('On by default', f.on);
    let type = f.type;
    const error = h('p.w-error', { role: 'alert' });
    // What a type has no use for is greyed, as a dialog box does it: nothing moves.
    const sync = () => {
      const bool = type === 'bool';
      on.input.disabled = !bool;
      value.input.disabled = min.input.disabled = max.input.disabled = bool;
      error.textContent = '';
    };
    const kind = W.radios(NT.params.types.map((t) => [t.value, t.label]), type, (v) => { type = v; sync(); });
    sync();
    const submit = W.button('OK', null, { primary: true, submit: true });
    const dialog = W.dialog({ title: p ? 'Parameter' : 'New Parameter', width: 320 });
    const form = h('form.w-form', { novalidate: true },
      h('div.w-fields',
        name.row,
        h('div.w-field', h('label', 'Type:'), kind.el),
        value.row,
        on.el,
        min.row,
        max.row,
        error),
      h('div.w-buttons', h('span.w-gap'), submit, W.button('Cancel', () => dialog.close())));
    dialog.body.append(form);
    const fields = { name, value, min, max };

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const r = NT.params.read({ name: name.input.value, type, value: value.input.value, on: on.value, min: min.input.value, max: max.input.value }, p, own);
      if (r.error) {
        error.textContent = r.error;
        fields[r.field].input.focus({ preventScroll: true });
        return void fields[r.field].input.select();
      }
      error.textContent = '';
      submit.disabled = true;
      try {
        const made = await NT.params.save(script, p, r.fields);
        dialog.close();
        saved(made);
      } catch (err) {
        error.textContent = NT.params.trouble(err);
        submit.disabled = false;
      }
    });
    dialog.open();
    name.input.select();
  }

  // A picture of a size, in the sunken frame a bitmap sits in.
  function picture(el, w, ht) {
    el.style.width = w + 'px';
    el.style.height = ht + 'px';
    return h('span.w-picture', el);
  }
  function avatar(name, size, seed) {
    const a = NT.util.hash(String(seed || name)) % 360;
    return NT.media.avatar(h('span.w-avatar', {
      'aria-hidden': 'true',
      'data-initials': NT.util.initials(name),
      style: { fontSize: Math.round(size * 0.4) + 'px', background: `linear-gradient(140deg, oklch(0.74 0.16 ${a}), oklch(0.55 0.2 ${(a + 55) % 360}))` },
    }), seed);
  }
  function cover(s) {
    return NT.media.cover(h('div.w-cover', { style: NT.util.cover(s.script_id) }), s);
  }

  // The window's own File menu ends the same way everywhere.
  const closeItem = (win) => ({ label: 'Close', onSelect: () => win.close() });
  const goMenu = () => ({
    label: 'Go',
    items: () => [
      { label: 'Home', onSelect: () => go('/') },
      { label: 'Scripts', onSelect: () => go('/scripts') },
      { label: 'Maps', onSelect: () => go('/maps') },
      { label: 'Profile', onSelect: () => go('/profile') },
      '-',
      { label: 'Settings', onSelect: () => go('/settings') },
    ],
  });

  // The other places, as a task pane's group lists them; `here` is left out.
  const PLACES = [['Home', 'app', '/'], ['Scripts', 'scripts', '/scripts'], ['Maps', 'map', '/maps'], ['Profile', 'user', '/profile'], ['Settings', 'settings', '/settings']];
  const otherPlaces = (here) => ({
    title: 'Other Places',
    items: () => PLACES.filter((p) => p[2] !== here).map(([label, icon, path]) => ({ label, icon, onSelect: () => go(path) })),
  });

  // What an Explorer window has under its menus: Back and Forward through where the
  // browser has been, Up to Home, Search where there is something to search, and the
  // Address bar, whose list is the places. search(on): the Search button was pressed.
  function placeBars(win, here, search) {
    const [name, icon] = PLACES.find((p) => p[2] === here);
    const back = W.tool('Back', 'tb-back', () => history.back(), { size: 24, cls: '.keep-text' });
    const forward = W.tool('Forward', 'tb-forward', () => history.forward(), { size: 24, text: false });
    const up = W.tool('Up', 'tb-up', () => go('/'), { size: 24, text: false, disabled: here === '/' });
    const find = search ? W.tool('Search', 'tb-search', () => search(!find.classList.contains('is-down')), { size: 24, cls: '.keep-text' }) : null;
    const sync = () => {
      back.disabled = !NT.nav.canBack();
      forward.disabled = !NT.nav.canForward();
    };
    W.navSubs.add(sync);
    win.onDestroy(() => W.navSubs.delete(sync));
    sync();
    win.setToolbar(back, forward, up, find ? sep() : null, find);
    win.setAddress(here === '/' ? 'NT Scripting' : name, icon, () => PLACES.map(([label, pix, path]) => ({ label, pix, disabled: path === here, onSelect: () => go(path) })));
    return { find };
  }
  const details = (title, ...lines) => h('div.w-tp-details', h('b', title), lines.filter(Boolean).map((t) => h('span', t)));

  function filePicker(win) {
    const input = h('input', { type: 'file', accept: '.lua,.luau,.txt,text/plain', hidden: true });
    input.addEventListener('change', () => { A.upload(input.files[0]); input.value = ''; });
    win.body.append(input);
    return () => input.click();
  }

  // Reads for a window: the hourglass while it is out, and no two at once.
  function reader(win, fn) {
    let running = null;
    return () => {
      if (running) return running;
      win.busy(true);
      running = Promise.resolve().then(fn).catch((e) => console.error(e)).finally(() => {
        running = null;
        win.busy(false);
      });
      return running;
    };
  }

  /* ---------- Home ---------- */

  P.home = function () {
    const win = W.window({ title: 'NT Scripting', icon: 'app', width: 760, height: 520, place: true });
    const body = h('div.w-page');
    const pickFile = filePicker(win);
    let loaded = false, stamp = '';
    const pane = W.tasks([
      { title: 'Script Tasks', items: () => [
        { label: 'New Script', icon: 'new', onSelect: A.create },
        { label: 'Upload File', icon: 'up', onSelect: () => (API.session ? pickFile() : signIn()) },
        (!API.session || API.mode === 'demo') && { label: 'Sign In', icon: 'key', onSelect: signIn },
      ] },
      otherPlaces('/'),
    ]);
    win.body.append(h('div.w-explorer', pane.el, body));
    placeBars(win, '/');

    win.setMenus([
      {
        label: 'File',
        items: () => [
          { label: 'New Script', onSelect: A.create },
          { label: 'Upload File…', onSelect: () => (API.session ? pickFile() : signIn()) },
          '-',
          (!API.session || API.mode === 'demo') && { label: 'Sign In…', onSelect: signIn },
          '-',
          closeItem(win),
        ],
      },
      goMenu(),
    ]);

    function lead(s, o) {
      return W.group(o.eyebrow,
        h('div.w-lead',
          W.icon('doc', 32),
          h('div.w-lead-text', h('b', nameOf(s)), h('span', o.meta)),
          h('div.w-buttons', o.actions.map(([text, onClick, primary]) => W.button(text, onClick, { primary })))));
    }

    function render(me, all, mine, favs) {
      const ctx = { refresh: load };
      const kids = [];
      const section = (title, list, columns, more) => {
        const view = scriptList(columns, ctx);
        view.el.classList.add('fit');
        view.set(list);
        kids.push(h('div.w-section', h('div.w-section-head', label(title), more ? h('button.w-link', { type: 'button', onclick: more }, 'See All') : null), view.el));
      };

      const latest = byRecent(mine)[0];
      const featured = byRecent(all.filter((s) => !me || s.author_uuid !== me.user_id))[0];
      if (latest) {
        kids.push(lead(latest, {
          eyebrow: 'Continue Editing',
          meta: `Edited ${rel(latest.updated_at)}${latest.published_at ? '' : ' · Draft'}`,
          actions: [['Edit', () => go(`/scripts/${latest.script_id}/edit`), true], ['Open', () => go(`/scripts/${latest.script_id}`)]],
        }));
      } else if (featured) {
        kids.push(lead(featured, {
          eyebrow: 'Featured',
          meta: `${featured.author_name} · ${rel(featured.updated_at)}`,
          actions: me ? [['Open', () => go(`/scripts/${featured.script_id}`), true]] : [['Open', () => go(`/scripts/${featured.script_id}`), true], ['Sign In', signIn]],
        }));
      }

      const seeAll = (filter) => () => { state.scriptsFilter = filter; go('/scripts'); };
      if (me) {
        if (mine.length) section('My Scripts', byRecent(mine).slice(0, 10), [COL.name, COL.modified, COL.status], seeAll('mine'));
        else kids.push(h('div.w-section', h('div.w-section-head', label('My Scripts')), blank('No Scripts Yet', { label: 'New Script', onClick: A.create })));
        if (favs.length) section('Favorites', favs.slice(0, 10), [COL.name, COL.author, COL.modified], seeAll('favorites'));
      }
      const recent = byRecent(all.filter((s) => !me || s.author_uuid !== me.user_id)).slice(0, 6);
      if (recent.length) section('Recently Updated', recent, [COL.name, COL.author, COL.modified], seeAll('all'));
      else if (!me) kids.push(blank('Sign In to Browse', { label: 'Sign In', onClick: signIn }));
      body.replaceChildren(...kids);
      win.setStatus(me ? plural(mine.length, 'script') : '');
    }

    const load = reader(win, async () => {
      const me = API.session;
      try {
        const [all, mine, favs] = await Promise.all([
          API.scripts().catch(API.signedOut([])),
          me ? API.userScripts(me.user_id) : [],
          me ? API.favorites(me.user_id).catch(API.signedOut([])) : [],
        ]);
        // Coming back to the window reads again; if nothing changed, it is left as it is.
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
    });

    win.onShow = load;
    // A delete taken back: the script is in the lists again.
    win.listen('scripts', () => { if (loaded) load(); });
    return win;
  };

  /* ---------- Scripts ---------- */

  P.scripts = function () {
    const win = W.window({ title: 'Scripts', icon: 'scripts', width: 780, height: 500, place: true });
    const pickFile = filePicker(win);
    // Your own scripts come first. The window reopens on whichever list was used last.
    // Libraries are found by reading each published script (libs.js), so only signed in.
    const withLibs = !!API.session && NT.libs.available();
    const FILTERS = ['mine', 'favorites', 'all'].concat(withLibs ? ['libs'] : []), SORTS = { name: [0, 1], author: [1, 1], recent: [2, -1] };
    const kept = API.session ? store.get('nt.scripts.filter') : null;
    let chosen = FILTERS.includes(kept) ? kept : API.session ? 'mine' : 'all';
    let query = '';
    let filter = chosen;
    let data = null, signedOut = false, stamp = '';
    let libs = null; // { of: the list looked through, list, looking }
    // How many are in the list shown.
    const counted = () => (filter === 'libs' ? libCount(libs ? libs.list.length : 0, !libs || libs.looking)
      : plural((filter === 'mine' ? data.mine : filter === 'favorites' ? data.favs : data.all).length, 'script'));
    const sortKey = SORTS[store.get('nt.scripts.sort')] ? store.get('nt.scripts.sort') : 'recent';

    const ctx = {
      refresh: () => load(),
      onFavorite(s, on) {
        if (!data) return;
        for (const list of [data.all, data.mine]) for (const x of list) if (x.script_id === s.script_id) x.is_favorite = on;
        data.favs = data.favs.filter((x) => x.script_id !== s.script_id);
        if (on) data.favs.unshift(Object.assign({}, s, { is_favorite: true }));
        render();
      },
    };

    const list = scriptList([COL.name, COL.author, COL.modified, COL.status], ctx, {
      sortBy: SORTS[sortKey],
      onSort: ([i]) => store.set('nt.scripts.sort', ['name', 'author', 'recent'][i] || 'recent'),
      onPick: () => sync(),
    });
    // Searching is the Search button's: the task pane gives way to the field, as it does
    // to Explorer's. Turning it off puts the list back as it was.
    const find = W.input({ type: 'search', placeholder: 'Find', 'aria-label': 'Find', class: 'w-find' });
    let searching = false;
    const search = (on) => {
      searching = on;
      bars.find.classList.toggle('is-down', on);
      pane.search(on);
      if (!on && find.value) {
        find.value = '';
        find.dispatchEvent(new Event('input'));
      }
    };
    find.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); search(false); list.focus(); }
    });
    const tabs = W.tabs([
      { id: 'mine', label: 'Mine', body: list.el },
      { id: 'favorites', label: 'Favorites', body: list.el },
      { id: 'all', label: 'All', body: list.el },
      withLibs && { id: 'libs', label: 'Libraries', body: list.el },
    ].filter(Boolean), filter, (v) => { choose(v); render(); });
    tabs.el.classList.add('fill');
    const pane = W.tasks([
      { title: 'Script Tasks', items: () => {
        const s = list.picked, owner = !!s && API.isOwner(s);
        return [
          { label: 'New Script', icon: 'new', onSelect: A.create },
          { label: 'Upload File', icon: 'up', onSelect: () => (API.session ? pickFile() : signIn()) },
          s && { label: 'Open', icon: 'open', onSelect: () => go(`/scripts/${s.script_id}`) },
          s && API.session && { label: 'View Source', icon: 'text', onSelect: () => go(`/scripts/${s.script_id}/view`) },
          owner && { label: 'Edit', icon: 'rename', onSelect: () => go(`/scripts/${s.script_id}/edit`) },
          owner && !s.published_at && { label: 'Publish', icon: 'publish', onSelect: () => A.publish(s, ctx.refresh) },
          s && { label: 'Share', icon: 'share', onSelect: () => A.share(s) },
          owner && { label: 'Delete', icon: 'delete', onSelect: () => A.remove(s, ctx.refresh) },
        ];
      } },
      otherPlaces('/scripts'),
      { title: 'Details', items: () => {
        const s = list.picked;
        return [s ? details(nameOf(s), s.published_at ? 'Script' : 'Draft', s.author_name, `Modified ${rel(s.updated_at)}`) : details(filter === 'libs' ? 'Libraries' : 'Scripts', data ? counted() : null)];
      } },
    ], { search: find });
    win.body.append(h('div.w-explorer', pane.el, h('div.w-page.fill', tabs.el)));
    const bars = placeBars(win, '/scripts', search);
    // What can be done with the script that is chosen is in the task pane and the File menu.
    function sync() { pane.refresh(); }

    function choose(v) {
      filter = chosen = v;
      store.set('nt.scripts.filter', v);
    }

    win.setMenus([
      {
        label: 'File',
        items: () => [
          { label: 'New Script', onSelect: A.create },
          { label: 'Upload File…', onSelect: () => (API.session ? pickFile() : signIn()) },
          '-',
          ...(list.picked ? scriptItems(list.picked, ctx) : [{ label: 'Open', disabled: true }]),
          '-',
          closeItem(win),
        ],
      },
      {
        label: 'View',
        items: () => [
          { label: 'Mine', checked: filter === 'mine', onSelect: () => { choose('mine'); tabs.show('mine'); render(); } },
          { label: 'Favorites', checked: filter === 'favorites', onSelect: () => { choose('favorites'); tabs.show('favorites'); render(); } },
          { label: 'All', checked: filter === 'all', onSelect: () => { choose('all'); tabs.show('all'); render(); } },
          withLibs && { label: 'Libraries', checked: filter === 'libs', onSelect: () => { choose('libs'); tabs.show('libs'); render(); } },
          '-',
          { label: 'Search', checked: searching, radio: false, onSelect: () => search(!searching) },
          { label: 'Refresh', onSelect: () => load() },
        ],
      },
      goMenu(),
    ]);

    // A search looks through everything; `chosen` is the list to return to after it.
    find.addEventListener('input', () => {
      const next = find.value.trim().toLowerCase();
      const to = next && !query ? 'all' : !next && query ? chosen : filter;
      query = next;
      if (to !== filter) {
        filter = to;
        tabs.show(to);
      }
      if (data) render();
    });

    // Each published script is read once, and the list fills as libraries are found.
    function scan() {
      if (!data || (libs && libs.of === data.all)) return;
      const mine = libs = { of: data.all, list: [], looking: true };
      const again = () => { if (libs === mine && filter === 'libs') render(); };
      NT.libs.list(data.all, (s) => { mine.list.push(s); again(); })
        .catch(() => {})
        .then(() => { mine.looking = false; again(); });
    }

    function render() {
      win.el.classList.remove('is-looking');
      if (signedOut) {
        list.say(blank('Sign In to Browse', { label: 'Sign In', onClick: signIn }));
        win.setStatus('');
        return sync();
      }
      if (filter === 'libs') scan();
      // While they are looked for, the pointer says so over the window: the arrow with
      // the hourglass, as XP shows work going on behind.
      const looking = filter === 'libs' && libs.looking;
      win.el.classList.toggle('is-looking', looking);
      let rows = filter === 'mine' ? data.mine : filter === 'favorites' ? data.favs : filter === 'libs' ? libs.list : data.all;
      if (query) rows = rows.filter((s) => (`${s.name} ${s.description || ''} ${s.author_name}`).toLowerCase().includes(query));
      if (rows.length || looking) list.set(rows, sameScript);
      else {
        list.say(query ? blank(`Nothing matches “${query}”.`)
          : filter === 'mine' ? blank('No Scripts Yet', API.session ? { label: 'New Script', onClick: A.create } : { label: 'Sign In', onClick: signIn })
            : filter === 'favorites' ? blank('No Favorites')
              : filter === 'libs' ? blank('No Libraries')
                : blank('No Scripts'));
      }
      win.setStatus(query ? plural(rows.length, 'result') : filter === 'libs' ? libCount(rows.length, looking) : plural(rows.length, 'script'));
      sync();
    }

    const load = reader(win, async () => {
      const me = API.session;
      const first = !data;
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
        render();
      } catch (e) {
        stamp = '';
        if (e && e.status === 401) { signedOut = true; data = { all: [], mine: [], favs: [] }; render(); }
        else list.say(failed(load, e));
      }
    });
    win.listen('scripts', () => { if (data) load(); });

    win.onShow = () => {
      // The Start menu opens Scripts on one of its lists.
      if (W.openOn) {
        state.scriptsFilter = W.openOn;
        W.openOn = null;
      }
      if (state.scriptsFilter) {
        choose(state.scriptsFilter);
        tabs.show(filter);
        delete state.scriptsFilter;
        if (data) render();
      }
      load();
    };
    return win;
  };

  /* ---------- Script ---------- */

  P.script = function (id) {
    const win = W.window({ title: 'Script', icon: 'doc', width: 470, height: 480 });
    const body = h('div.w-page.fill');
    win.body.append(body);

    let script = null, params = [], releases = [], tab = 'general', since = null, lib = null;
    const values = {};
    const valueOf = (p) => (p.id in values ? values[p.id] : p.default_value);
    const ctx = { refresh: () => load(), removed: () => win.destroy(), here: true, art: true };

    const battle = W.button('Start Friendly Battle', startBattle, { primary: true });

    win.setMenus([
      { label: 'File', items: () => [...(script ? scriptItems(script, ctx) : []), '-', closeItem(win)] },
      goMenu(),
    ]);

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

    function general(s) {
      const owner = API.isOwner(s);
      const flags = [];
      if (!s.published_at) flags.push('Draft');
      if (since != null) flags.push('Updated');
      if (API.isOutdated(s)) flags.push('Outdated');
      if (lib) flags.push('Library');
      // The box says what is so: it goes back if the change does not go through.
      const fav = W.check('Favorite', !!s.is_favorite, (on) => favorite(s, on, {}).then(() => fav.set(!!s.is_favorite)));
      const [thumb] = owner ? NT.media.items('thumbs', s.script_id) : [];
      const art = picture(cover(s), 128, 72);
      const pictureBtn = W.button('Picture…', () => W.menu(pictureBtn, NT.media.items('thumbs', s.script_id)));
      return h('div.w-prop',
        h('div.w-prop-head', art,
          h('div.w-prop-text',
            h('b', nameOf(s)),
            h('span', avatarLine(s)),
            h('span', `Modified ${rel(s.updated_at)}`),
            flags.length ? h('span', flags.join(', ')) : null)),
        h('i.w-rule'),
        s.description ? h('p.w-desc', s.description) : null,
        // How a script uses it: the lines to write, to copy.
        lib ? W.group('Library', copyLine(`local ${lib.local} = require("${lib.spec}")`), lib.macros ? copyLine(`#include "${lib.spec}"`) : null) : null,
        API.isOutdated(s) ? h('div.w-callout', W.icon('warning', 16), h('span', 'Released before the latest scripting API change. It may not work as expected.')) : null,
        API.session ? fav.el : null,
        h('div.w-buttons.left',
          // Released again since it was last opened here: what changed in between.
          since != null ? W.button('See Changes', () => go(NT.compare.path(s.script_id, NT.compare.before(releases, null), since))) : null,
          API.session ? W.button('View Source', () => go(`/scripts/${s.script_id}/view`)) : null,
          owner ? W.button('Edit', () => go(`/scripts/${s.script_id}/edit`)) : null,
          owner && !s.published_at ? W.button('Publish', () => A.publish(s, load)) : null,
          W.button('Share', () => A.share(s)),
          thumb ? pictureBtn : null));
    }
    const avatarLine = (s) => ['by ', link(`/users/${s.author_uuid}`, s.author_name)];

    function parameters() {
      const count = () => {
        const n = params.filter((p) => valueOf(p) !== p.default_value).length;
        win.setInfo(n ? `${n} changed` : '');
      };
      count();
      // Its author makes and changes the script's own from here.
      return h('div.w-list-pane', h('div.w-scroll.fill', paramGroups(params, values, count)),
        API.isOwner(script) ? h('div.w-buttons.left', W.button('Edit Parameters…', () => editParams(script, params, () => load()))) : null);
    }

    function history() {
      const sorted = releases.slice().sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      const opens = (r) => API.session && Number.isSafeInteger(r.revision);
      const changesBtn = W.button('View Changes', () => { const r = view.picked; if (r) go(NT.compare.path(script.script_id, r.revision, NT.compare.before(releases, r.revision))); }, { disabled: true });
      const sourceBtn = W.button('View Source', () => { const r = view.picked; if (r) go(NT.compare.path(script.script_id, r.revision, null)); }, { disabled: true });
      const view = W.list([
        { label: 'Released', width: '120px', cell: (r) => new Date(r.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) + (r === sorted[0] ? ' (Latest)' : '') },
        { label: 'Notes', width: 'minmax(80px, 1fr)', cell: (r) => r.description || '' },
        { label: 'When', width: '84px', cell: (r) => rel(r.created_at) },
      ], {
        label: 'Releases',
        // A release opens on what changed in it; the first, on its source.
        onOpen: (r) => { if (opens(r)) go(NT.compare.path(script.script_id, r.revision, NT.compare.before(releases, r.revision))); },
        onPick: (r) => {
          changesBtn.disabled = !r || !opens(r) || NT.compare.before(releases, r.revision) == null;
          sourceBtn.disabled = !r || !opens(r);
        },
      });
      view.set(sorted);
      return h('div.w-list-pane', view.el, API.session ? h('div.w-buttons.left', changesBtn, sourceBtn) : null);
    }

    function render() {
      const s = script;
      win.setTitle(nameOf(s));
      const pages = [{ id: 'general', label: 'General', body: general(s) }];
      if (params && params.length) pages.push({ id: 'parameters', label: 'Parameters', body: parameters() });
      if (releases && releases.length) pages.push({ id: 'releases', label: 'Releases', body: history() });
      const tabs = W.tabs(pages, pages.some((p) => p.id === tab) ? tab : 'general', (v) => { tab = v; });
      tabs.el.classList.add('fill');
      body.replaceChildren(tabs.el, h('div.w-buttons', battle));
    }

    const load = reader(win, async () => {
      let s;
      try {
        s = await API.script(id);
      } catch (e) {
        if (!script) body.replaceChildren(failed(load, e));
        else A.failed('refresh', e);
        return;
      }
      if (!s) {
        script = null;
        // Signed out, the service answers for nothing: that is not the script missing.
        body.replaceChildren(API.session || API.mode !== 'live'
          ? blank('Script Not Found', { label: 'Browse Scripts', onClick: () => go('/scripts') })
          : blank('Sign In to View', { label: 'Sign In', onClick: signIn }));
        return;
      }
      let ps, rs, lb;
      try {
        [ps, rs, lb] = await Promise.all([API.parameters(id), API.releases(id), libOf(s).catch(() => null)]);
      } catch (e) {
        if (!script) body.replaceChildren(failed(load, e));
        else A.failed('refresh', e);
        return;
      }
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
    });

    win.onShow = load;
    return win;
  };

  /* ---------- Source viewer ---------- */

  // The source of a script (a revision of it, or what it is now), or with `against`, what
  // changed since that revision (compare.js). View switches between the two where there
  // is an earlier release to compare with.
  P.viewer = function (id, revision, against) {
    const win = W.window({ title: 'Source', icon: 'doc', width: 640, height: 460 });
    const code = W.code(), host = code.host;
    win.body.append(code.el);
    let view = null, ready = false, content = '', name = '', rev = null, earlier = null, stats = null, turn = 0;
    let mode = against != null && against !== '' ? 'changes' : 'source';
    const copy = W.tool('Copy', 'copy', () => A.copy(content), { disabled: true });
    const flip = (next) => () => { if (next !== mode) show(next); };
    const changes = W.tool('Changes', null, () => show(mode === 'changes' ? 'source' : 'changes'), { cls: '.keep-text' });
    win.setToolbar(copy);
    win.setMenus([
      { label: 'File', items: () => [{ label: 'Copy', disabled: !content, onSelect: () => A.copy(content) }, { label: 'Script Page', onSelect: () => go(`/scripts/${id}`) }, '-', closeItem(win)] },
      { label: 'View', items: () => [
        { label: 'Source', checked: mode === 'source', onSelect: flip('source') },
        { label: 'Changes', checked: mode === 'changes', disabled: earlier == null, onSelect: flip('changes') },
      ] },
    ]);

    const paint = () => {
      win.setTitle(`${name || 'Script'} - ${mode === 'changes' ? 'Changes' : 'Source'}`);
      changes.classList.toggle('is-down', mode === 'changes');
      changes.setAttribute('aria-pressed', String(mode === 'changes'));
      if (mode === 'changes') {
        win.setStatus(NT.compare.words(stats));
        win.setInfo(NT.compare.title(revision, earlier));
      } else {
        win.setStatus(plural(content ? content.split('\n').length : 0, 'line'));
        win.setInfo(rev ? 'Revision ' + rev : '');
      }
    };

    async function show(next) {
      mode = next;
      const t = ++turn;
      if (view) view.dispose();
      view = null;
      stats = null;
      host.replaceChildren();
      paint();
      let made;
      if (mode === 'changes') {
        let pair;
        try { pair = await NT.compare.load(id, revision, earlier); } catch (e) {
          if (t === turn) host.replaceChildren(blank('Couldn’t Compare', { label: 'Try Again', onClick: () => show('changes') }));
          return;
        }
        if (t !== turn) return;
        made = await NT.code.diff(host, { before: pair.before.text, after: pair.after.text, onStats: (s) => { if (t === turn) { stats = s; paint(); } } });
      } else {
        if (!content) return void host.replaceChildren(blank('Empty Script'));
        made = await NT.code.mount(host, { value: content, readOnly: true });
      }
      // Switched again while it was being made.
      if (t !== turn) return void made.dispose();
      view = made;
    }

    win.onShow = async () => {
      if (ready) return;
      ready = true;
      win.busy(true);
      try {
        let res, script = null, releases = [];
        try {
          [script, releases] = await Promise.all([API.script(id), API.releases(id).catch(() => [])]);
          if (script) name = nameOf(script);
          res = await API.scriptContent(id, revision);
        } catch (e) {
          ready = false;
          host.replaceChildren(!API.session ? blank('Sign In to View Source', { label: 'Sign In', onClick: signIn })
            : e.status === 403 || e.status === 404 ? blank('Source Unavailable')
              : failed(() => win.onShow(), e));
          return;
        }
        content = (res && res.content) || '';
        rev = revision || (res && res.revision);
        copy.disabled = !content;
        earlier = mode === 'changes' ? Number(against) : NT.compare.before(releases, revision);
        if (earlier != null) win.setToolbar(copy, changes);
        await show(mode);
      } finally {
        win.busy(false);
      }
    };
    win.onDestroy(() => {
      turn++;
      if (view) view.dispose();
    });
    return win;
  };

  /* ---------- Maps ---------- */

  P.maps = function () {
    const win = W.window({ title: 'Maps', icon: 'map', width: 700, height: 440, place: true });
    placeBars(win, '/maps');
    let maps = null, listed = '', busy = false;

    const input = W.input({ type: 'url', inputMode: 'url', autocomplete: 'off', placeholder: 'Paste a map link', 'aria-label': 'Map link' });
    const say = (t) => win.setStatus(t || (maps ? plural(maps.length, 'map') : ''));

    function rename(m) {
      const row = list.rowOf(m);
      if (!row) return;
      const cell = row.querySelector('.w-cell > span');
      const field = W.input({ value: m.name, minLength: 3, maxLength: 64, 'aria-label': 'Map name', class: 'w-inline' });
      let finished = false;
      const finish = async (commit) => {
        if (finished) return;
        finished = true;
        const next = field.value.trim();
        field.replaceWith(cell);
        list.focus();
        if (!commit || !next || next === m.name) return;
        if (next.length < 3) return void UI.toast('Names need at least 3 characters', { warn: true });
        const old = m.name;
        m.name = next;
        cell.textContent = next;
        try { await API.renameMap(m.user_map_id, next); }
        catch (e) { m.name = old; cell.textContent = old; A.failed('rename', e); }
      };
      field.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') finish(false);
      });
      field.addEventListener('blur', () => finish(true));
      cell.replaceWith(field);
      field.focus();
      field.select();
    }
    // Gone at once, with a moment to take it back (actions.js).
    function remove(m) {
      const at = maps.indexOf(m);
      A.removeMap(m, () => {
        maps = maps.filter((x) => x !== m);
        show();
      }, () => {
        if (!maps.includes(m)) maps.splice(Math.min(at, maps.length), 0, m);
        show();
      });
    }
    const items = (m) => [
      { label: 'Rename', onSelect: () => rename(m) },
      { label: 'Copy ID', onSelect: () => A.copy(m.internal_id) },
      '-',
      { label: 'Delete', onSelect: () => remove(m) },
    ];

    const list = W.list([
      { label: 'Name', width: 'minmax(100px, 1fr)', icon: () => 'map', cell: (m) => m.name, sort: (a, b) => text(a.name, b.name) },
      { label: 'ID', width: 'minmax(100px, 1fr)', cell: (m) => m.internal_id },
    ], { label: 'Maps', menu: items, onOpen: rename, onPick: () => sync(), keys: { Delete: remove, F2: rename } });
    list.el.classList.add('fill');

    let refreshPane = () => {};
    const sync = () => refreshPane();

    async function submit(value) {
      if (busy || !String(value).trim() || !maps) return;
      const parsed = A.mapLink(value);
      if (parsed.error) return say(parsed.error);
      if (maps.some((m) => m.internal_id === parsed.id)) { input.value = ''; return say('Already added.'); }
      busy = true;
      try {
        const existing = maps.find((m) => m.internal_id.startsWith(parsed.id.split(':')[0]));
        if (existing) {
          await API.updateMap(existing.user_map_id, parsed.id);
          existing.internal_id = parsed.id;
          show();
          say('Updated.');
        } else {
          maps.unshift(await API.addMap(parsed.id, `New map ${maps.length + 1}`));
          show();
          say('Saved.');
        }
        input.value = '';
      } catch (e) {
        const words = A.couldnt('save', e);
        say(words === 'Couldn’t save' ? 'Couldn’t save. Try again.' : words + '.');
      } finally {
        busy = false;
      }
    }
    const paste = async () => {
      if (!navigator.clipboard || !navigator.clipboard.readText) return say('Paste the link into the field.');
      try {
        const value = await navigator.clipboard.readText();
        if (!value.trim()) return say('Clipboard is empty.');
        input.value = value;
        submit(value);
      } catch (e) {
        say('Paste the link into the field.');
      }
    };
    input.addEventListener('paste', () => setTimeout(() => submit(input.value), 0));
    input.addEventListener('input', () => say(''));
    const form = h('form.w-bar', { onsubmit: (e) => { e.preventDefault(); submit(input.value); } },
      h('label', 'Map link:'), input, W.button('Paste', paste), W.button('Add', null, { submit: true }));

    function show() {
      if (maps.length) list.set(maps);
      else list.say(blank('No Maps Yet'));
      say('');
      sync();
    }

    win.setMenus([
      { label: 'File', items: () => [...(list.picked ? items(list.picked) : [{ label: 'Rename', disabled: true }]), '-', closeItem(win)] },
      goMenu(),
    ]);

    // The form is built once: coming back to the window must not wipe a half-typed link.
    let built = false;
    win.onShow = reader(win, async () => {
      if (!API.session) {
        win.body.replaceChildren(blank('Sign In to Add Maps', { label: 'Sign In', onClick: signIn }));
        return;
      }
      if (!built) {
        const pane = W.tasks([
          { title: 'Map Tasks', items: () => {
            const m = list.picked;
            return [
              { label: 'Rename', icon: 'rename', disabled: !m, onSelect: () => rename(list.picked) },
              { label: 'Copy ID', icon: 'copy', disabled: !m, onSelect: () => A.copy(list.picked.internal_id) },
              { label: 'Delete', icon: 'delete', disabled: !m, onSelect: () => remove(list.picked) },
            ];
          } },
          otherPlaces('/maps'),
        ]);
        refreshPane = pane.refresh;
        win.body.replaceChildren(h('div.w-explorer', pane.el, h('div.w-page.fill', form, list.el)));
        built = true;
      }
      try {
        const next = await API.maps(API.session.user_id);
        const fresh = JSON.stringify(next);
        if (maps && fresh === listed) return;
        listed = fresh;
        maps = next;
        show();
      } catch (e) {
        listed = '';
        list.say(failed(() => win.onShow(), e));
      }
    });
    return win;
  };

  /* ---------- Profile ---------- */

  function userWindow(userId) {
    const win = W.window({ title: 'Profile', icon: 'user', width: 520, height: 460 });
    const body = h('div.w-page.fill');
    win.body.append(body);
    let loaded = false, stamp = '', tab = 'scripts';
    win.setMenus([{ label: 'File', items: () => [{ label: 'Settings', onSelect: () => go('/settings') }, '-', closeItem(win)] }, goMenu()]);

    const load = reader(win, async () => {
      const me = API.session;
      const target = userId || (me && me.user_id);
      if (!target) return void body.replaceChildren(blank('Not Signed In', { label: 'Sign In', onClick: signIn }));
      let user, scripts, favs;
      try {
        [user, scripts, favs] = await Promise.all([
          userId ? API.user(userId) : Promise.resolve(me),
          API.userScripts(target),
          API.favorites(target).catch(API.signedOut([])),
        ]);
      } catch (e) {
        body.replaceChildren(e && e.status === 404 ? blank('User Not Found')
          : e && e.status === 401 && !me ? blank('Sign In to View', { label: 'Sign In', onClick: signIn })
            : failed(load, e));
        loaded = false;
        return;
      }
      const fresh = JSON.stringify([user, scripts, favs]);
      if (loaded && fresh === stamp) return;
      stamp = fresh;
      const own = !!me && user.user_id === me.user_id;
      const name = user.name || user.username;
      win.setTitle(name);
      const ctx = { refresh: load };
      const drafts = scripts.filter((s) => !s.published_at).length;

      const face = picture(avatar(name, 48, user.user_id), 48, 48);
      const photo = W.button('Picture…', () => W.menu(photo, NT.media.items('avatars', user.user_id)));
      const mine = scriptList([COL.name, COL.modified, COL.status], ctx);
      if (scripts.length) mine.set(byRecent(scripts));
      else mine.say(blank('No Scripts Yet', own ? { label: 'New Script', onClick: A.create } : null));
      const liked = scriptList([COL.name, COL.author, COL.modified], ctx);
      if (favs.length) liked.set(favs);
      else liked.say(blank('No Favorites'));
      const tabs = W.tabs([
        { id: 'scripts', label: 'Scripts', body: mine.el },
        { id: 'favorites', label: 'Favorites', body: liked.el },
      ], tab, (v) => { tab = v; });
      tabs.el.classList.add('fill');

      body.replaceChildren(
        h('div.w-prop-head', face,
          h('div.w-prop-text', h('b', name), h('span', '@' + user.username),
            h('span', [plural(scripts.length, 'script'), plural(favs.length, 'favorite'), own ? plural(drafts, 'draft') : null].filter(Boolean).join(', '))),
          own ? h('div.w-buttons.stack',
            NT.media.items('avatars', user.user_id).length ? photo : null,
            W.button('Audit Log', () => go(`/users/${user.user_id}/audit`)),
            W.button('Settings', () => go('/settings'))) : null),
        tabs.el);
      loaded = true;
    });

    win.onShow = load;
    win.listen('scripts', () => { if (loaded) load(); });
    return win;
  }

  P.profile = () => userWindow(null);
  P.user = (id) => userWindow(id);

  /* ---------- Settings ---------- */

  P.settings = function () {
    const win = W.window({ title: 'Settings', icon: 'settings', width: 400, height: 420 });
    const body = h('div.w-page.fill');
    win.body.append(body);
    let tab = 'general';

    function render() {
      const me = API.session;
      const prefs = NT.prefs.data;
      const demo = API.mode === 'demo';

      const account = me
        ? [h('div.w-lead', W.icon('user', 32),
          h('div.w-lead-text', h('b', me.name || me.username), h('span', demo ? 'Demo account' : '@' + me.username)),
          h('div.w-buttons', W.button('Profile', () => go('/profile')))),
        !demo ? h('div.w-line', h('span', `Password: ${me.has_password ? 'On' : 'Not set'}`), gap(), W.button('Change…', () => UI.passwordDialog())) : null,
        h('div.w-line', gap(),
          demo ? W.button('Sign In With Your Account', signIn) : null,
          // Nothing is lost by logging out (drafts stay on this device), so it does not ask.
          W.button('Log Out', async (e) => {
            e.currentTarget.disabled = true;
            await API.logout();
            NT.nav.reset(['/']);
          }))]
        : [h('div.w-line', h('span', 'Not signed in.'), gap(), W.button('Sign In', signIn))];

      const general = h('div.w-scroll',
        W.group('Account', account),
        W.group('Editor', h('div.w-line', h('span', 'How the code editor behaves.'), gap(), W.button('Editor Settings', () => go('/settings/editor')))),
        demo ? W.group('Demo Data', h('div.w-line', h('span', 'Put the sample data back as it was.'), gap(), W.button('Reset', async () => {
          const ok = await UI.confirm({ title: 'Reset Demo Data?', confirmLabel: 'Reset', destructive: true });
          if (!ok) return;
          API.resetDemo();
          UI.toast('Demo data reset');
        }))) : null);

      // Another whole look of the app (js/styles.js). Choosing one loads it.
      const styles = NT.styles.list;
      const style = W.combo(styles.map((s) => [s.id, s.name]), NT.styles.current, (id) => NT.styles.use(id), 'Style');
      const theme = W.radios([['system', 'Auto'], ['light', 'Light'], ['dark', 'Dark']], prefs.theme, (v) => NT.prefs.set({ theme: v }));
      const accents = ['blue', 'indigo', 'purple', 'pink', 'orange', 'green', 'teal'];
      const swatches = h('div.w-swatches', { role: 'radiogroup', 'aria-label': 'Accent color' }, accents.map((a) => {
        const b = h('button.w-swatch', { type: 'button', role: 'radio', 'aria-label': a, title: a[0].toUpperCase() + a.slice(1), 'aria-checked': String(prefs.accent === a), dataset: { accent: a } });
        b.addEventListener('click', () => {
          NT.prefs.set({ accent: a });
          swatches.querySelectorAll('.w-swatch').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
        });
        return b;
      }));
      // The desktop's picture: the ones XP came with (style.css). Bliss is the one it has
      // until another is chosen.
      const wall = W.combo([['none', '(None)'], ['ascent', 'Ascent'], ['autumn', 'Autumn'], ['azul', 'Azul'], ['', 'Bliss'], ['crystal', 'Crystal'], ['follow', 'Follow'], ['friend', 'Friend'], ['home', 'Home'], ['moon-flower', 'Moon flower'], ['peace', 'Peace'], ['power', 'Power'], ['purple-flower', 'Purple flower'], ['radiance', 'Radiance'], ['red-moon-desert', 'Red moon desert'], ['ripple', 'Ripple'], ['stonehenge', 'Stonehenge'], ['tulips', 'Tulips'], ['vortec-space', 'Vortec space'], ['wind', 'Wind'], ['windows-xp', 'Windows XP']], NT.prefs.wall, (v) => NT.prefs.setWall(v), 'Background');
      const appearance = h('div.w-scroll',
        h('div.w-line', h('label', 'Style:'), style.el),
        W.group('Theme', theme.el),
        W.group('Color', swatches),
        h('div.w-line', h('label', 'Background:'), wall.el));

      const tabs = W.tabs([
        { id: 'general', label: 'General', body: general },
        { id: 'appearance', label: 'Appearance', body: appearance },
      ], tab, (v) => { tab = v; });
      tabs.el.classList.add('fill');
      body.replaceChildren(tabs.el, h('div.w-buttons', W.button('Close', () => win.close(), { primary: true })));
    }

    win.listen('session', render);
    win.onShow = render;
    return win;
  };

  /* ---------- Editor settings ----------
     How the editor behaves (js/editor-prefs.js). Reached from Settings and from the
     editor's own menu; an editor that is open takes each change as it is made. */

  const EP = NT.editorPrefs;
  const flag = (title, key) => W.check(title, EP.data[key], (on) => EP.set({ [key]: on })).el;
  // options: [[value, label]]
  const choice = (title, key, options) => h('div.w-line', h('label', title + ':'), gap(), W.combo(options, EP.data[key], (v) => EP.set({ [key]: v }), title).el);

  P.editorSettings = function () {
    const win = W.window({ title: 'Editor', icon: 'settings', width: 400, height: 420 });
    const body = h('div.w-page.fill');
    win.body.append(body);
    let tab = 'editing', reset = null;

    function render() {
      const indent = W.radios([[false, 'Tabs'], [true, 'Spaces']], EP.data.spaces, (v) => EP.set({ spaces: v }));
      const pages = [
        { id: 'editing', label: 'Editing', body: h('div.w-scroll',
          flag('Auto-Insert end', 'closeBlocks'),
          flag('Auto-Close Brackets', 'closeBrackets'),
          flag('Auto-Close Quotes', 'closeQuotes'),
          flag('Suggest While Typing', 'suggest'),
          flag('Autosave', 'autosave'),
          choice('Accept on Enter', 'acceptEnter', [['smart', 'Smart'], ['on', 'Always'], ['off', 'Never']]),
          W.group('Indent With', indent.el),
          choice('Width', 'tabSize', [2, 3, 4, 8].map((n) => [n, String(n)])),
          flag('Detect From File', 'detectIndent')) },
        // StyLua's, where there is one (format.js).
        NT.format.available() && { id: 'formatting', label: 'Formatting', body: h('div.w-scroll',
          flag('Format on Save', 'formatOnSave'),
          choice('Line Width', 'formatColumn', [80, 100, 120].map((n) => [n, String(n)])),
          choice('Quotes', 'formatQuotes', [['double', 'Double'], ['single', 'Single']])) },
        { id: 'display', label: 'Display', body: h('div.w-scroll',
          choice('Font Size', 'fontSize', EP.CHOICES.fontSize.slice().sort((a, b) => a - b).map((n) => [n, String(n)])),
          choice('Line Numbers', 'lineNumbers', [['on', 'On'], ['relative', 'Relative'], ['off', 'Off']]),
          flag('Word Wrap', 'wrap'),
          flag('Minimap', 'minimap'),
          flag('Sticky Scroll', 'sticky'),
          flag('Show Whitespace', 'whitespace'),
          flag('Indent Guides', 'guides'),
          flag('Bracket Colors', 'bracketColors'),
          flag('Smooth Caret', 'smoothCaret')) },
      ];
      // The rest is the language server's to act on, where there is one.
      if (NT.lsp.available()) {
        const off = Object.keys(EP.data.lint).length;
        pages.push({ id: 'analysis', label: 'Analysis', body: h('div.w-scroll',
          choice('Type Checking', 'mode', [['nonstrict', 'Nonstrict'], ['strict', 'Strict'], ['nocheck', 'Off']]),
          h('div.w-line', h('span', `Lint Rules: ${off ? `${off} Off` : 'All On'}`), gap(), W.button('Lint Rules', () => go('/settings/editor/lint'))),
          W.group('Completion',
            flag('Add Parentheses', 'parens'),
            flag('Fill Arguments', 'fillArgs'),
            flag('Parameter Hints', 'signatures')),
          W.group('Inlay Hints',
            choice('Parameter Names', 'hintNames', [['none', 'Off'], ['literals', 'Literals'], ['all', 'All']]),
            flag('Variable Types', 'hintVars'),
            flag('Parameter Types', 'hintParams'),
            flag('Return Types', 'hintReturns'))) });
      }
      const shown = pages.filter(Boolean);
      const tabs = W.tabs(shown, shown.some((p) => p.id === tab) ? tab : 'editing', (v) => { tab = v; });
      tabs.el.classList.add('fill');
      reset = W.button('Reset', async () => {
        const ok = await UI.confirm({ title: 'Reset Editor Settings?', confirmLabel: 'Reset', destructive: true });
        if (!ok) return;
        EP.reset();
        render();
      }, { disabled: !EP.changed() });
      body.replaceChildren(tabs.el, h('div.w-buttons', reset, gap(), W.button('Close', () => win.close(), { primary: true })));
    }

    // Reset is there to press once there is something to reset.
    win.listen('editor', () => { if (reset) reset.disabled = !EP.changed(); });
    let built = false;
    win.onShow = () => {
      if (!built) render();
      built = true;
    };
    return win;
  };

  P.lintRules = function () {
    const win = W.window({ title: 'Lint Rules', icon: 'settings', width: 300, height: 400 });
    // Named as a problem names them ("LocalUnused: …"), with the words apart.
    win.body.append(h('div.w-page.fill', h('div.w-checklist', EP.LINTS.map((name) =>
      W.check(name.replace(/([a-z])([A-Z])/g, '$1 $2'), EP.data.lint[name] !== false, (on) => {
        const lint = Object.assign({}, EP.data.lint);
        if (on) delete lint[name];
        else lint[name] = false;
        EP.set({ lint });
      }).el)),
    h('div.w-buttons', W.button('Close', () => win.close(), { primary: true }))));
    return win;
  };

  /* ---------- Audit log ---------- */

  P.audit = function (userId) {
    const win = W.window({ title: 'Audit Log', icon: 'log', width: 540, height: 400 });
    let stamp = null;
    const list = W.list([
      { label: 'Event', width: 'minmax(110px, 1fr)', icon: () => 'log', cell: (e) => e.title },
      { label: 'Subject', width: 'minmax(110px, 1.4fr)', cell: (e) => e.notes.join(', ') },
      { label: 'When', width: '84px', cell: (e) => rel(e.at), sort: (a, b) => when(a.at, b.at) },
    ], { label: 'Audit Log', sortBy: [2, -1], onOpen: (e) => { if (e.path) go(e.path); }, menu: (e) => (e.path ? [{ label: 'Open', onSelect: () => go(e.path) }] : []) });
    list.el.classList.add('fill');
    win.body.append(h('div.w-page.fill', list.el));
    win.setMenus([{ label: 'File', items: () => [{ label: 'Open', disabled: !list.picked || !list.picked.path, onSelect: () => go(list.picked.path) }, '-', closeItem(win)] }, goMenu()]);

    const load = reader(win, async () => {
      const me = API.session;
      if (!me) {
        stamp = null;
        list.say(blank('Not Signed In', { label: 'Sign In', onClick: signIn }));
        return;
      }
      let events, mine, all;
      try {
        [events, mine, all] = await Promise.all([
          API.audit(userId),
          API.userScripts(me.user_id).catch(() => []),
          API.scripts().catch(() => []),
        ]);
      } catch (e) {
        stamp = null;
        list.say(blank('Audit Log Unavailable', { label: 'Try Again', onClick: load }, A.trouble(e)));
        return;
      }
      events = (Array.isArray(events) ? events : []).filter((ev) => ev && ev.event_type && ev.occurred_at);
      const scripts = new Map([...(all || []), ...(mine || [])].map((s) => [s.script_id, s]));
      const fresh = JSON.stringify([events, [...scripts].map(([id, s]) => [id, s.name])]);
      if (fresh === stamp) return;
      stamp = fresh;
      if (events.length) list.set(events.map((ev) => Object.assign(A.event(ev, scripts), { at: ev.occurred_at })));
      else list.say(blank('No Activity Yet'));
      win.setStatus(plural(events.length, 'event'));
    });

    win.onShow = load;
    return win;
  };

  /* ---------- Not found ---------- */

  P.notFound = function () {
    const win = W.window({ title: 'Not Found', icon: 'app', width: 320, height: 170, status: false });
    win.body.append(h('div.w-page.fill',
      h('div.w-msg', W.icon('error', 32), h('div.w-msg-text', h('p', 'Page Not Found'))),
      h('div.w-buttons.centre', W.button('Go Home', () => { win.destroy(); go('/'); }, { primary: true }))));
    return win;
  };

  W.kit = { blank, failed, closeItem, goMenu, nameOf, plural, sep, gap, signIn, paramGroups };
})();
