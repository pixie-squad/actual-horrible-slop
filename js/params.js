/*
  A script's own parameters: what its author lets whoever plays it choose, each a whole
  number or a switch with a name the script reads it by, beside the battle's own
  (api.js). Whichever style draws them: what one may be, how it is made, changed and
  deleted, and every word said about it are here.

    NT.params.own(params)          those of a script's parameters (api.parameters) that
                                   are its own
    NT.params.slides(p)            whether its value is chosen on a slider: a number with
                                   two ends near enough to choose between on one. Any
                                   other number is typed
    NT.params.number(p, text)      what was typed for one → its value, within the ends it
                                   has, or null when that is no whole number
    NT.params.fit(values, params)  drops from { [id]: value } what no longer holds: a
                                   parameter that is gone, a value back at its default,
                                   and brings one its ends no longer allow inside them
    NT.params.says(p)              'Integer · 0 to 10 · default 5', for a list of them
    NT.params.types                [{ value: 'int' | 'bool', label }]
    NT.params.form(p, params)      what its form starts with, as typed: { name, type,
                                   value, on, min, max } (p null: a new one, named after
                                   how many `params` holds). value, min and max are text;
                                   on is the default of a switch
    NT.params.read(form, p, params)
                                   → { fields } as the service takes them, or
                                   { field, error }: which of name, value, min and max
                                   is wrong, and why, in words. One that would leave
                                   the script with more than a room can be asked for
                                   (api.playable) is not made here
    NT.params.save(script, p, fields)
                                   → Promise of the parameter, made (p null) or changed
    NT.params.trouble(err)         what a form says when that did not go through
    NT.params.remove(script, p, done)
                                   gone at once, with a few seconds to take it back
                                   (Undo makes one like it); done() after either
*/
(function () {
  'use strict';
  const NT = window.NT;
  const API = NT.api;

  const UNDO = 6000;
  const SLIDER_SPAN = 1000;
  const I32 = 2147483647;
  const TYPES = [{ value: 'int', label: 'Integer' }, { value: 'bool', label: 'Boolean' }];
  const FIELDS = ['name', 'type', 'default_value', 'min_value', 'max_value'];

  const own = (params) => (params || []).filter((p) => p && p.script_id);
  const none = (v) => v === null || v === undefined;

  // Text as a whole number: { n }, { n: null } for nothing typed, or { why }.
  function whole(text) {
    const t = String(text == null ? '' : text).trim();
    if (!t) return { n: null };
    if (!/^[+-]?\d+$/.test(t)) return { why: 'needs a whole number' };
    const n = Number(t);
    if (n > I32 || n < -I32 - 1) return { why: 'is out of range' };
    return { n };
  }

  const range = (min, max) => (!none(min) && !none(max) ? `${min} to ${max}` : !none(min) ? `${min} or more` : !none(max) ? `${max} or less` : '');

  NT.params = {
    own,
    types: TYPES,

    slides(p) {
      return p.type === 'int' && !none(p.min_value) && !none(p.max_value) && p.max_value > p.min_value && p.max_value - p.min_value <= SLIDER_SPAN;
    },

    number(p, text) {
      const r = whole(text);
      return r.why || r.n === null ? null : API.within(p, r.n);
    },

    fit(values, params) {
      // A list that did not arrive says nothing about what is gone.
      if (!params || !params.length) return values;
      for (const id of Object.keys(values)) {
        const p = params.find((x) => x.id === id);
        const v = p ? API.within(p, values[id]) : null;
        if (!p || v === p.default_value) delete values[id];
        else values[id] = v;
      }
      return values;
    },

    says(p) {
      if (p.type === 'bool') return `Boolean · default ${p.default_value === 1 ? 'on' : 'off'}`;
      const ends = range(p.min_value, p.max_value);
      return ['Integer', ends, `default ${p.default_value}`].filter(Boolean).join(' · ');
    },

    form(p, params) {
      if (!p) return { name: `parameter${own(params).length + 1}`, type: 'int', value: '0', on: false, min: '', max: '' };
      const bool = p.type === 'bool';
      return {
        name: p.name || '',
        type: bool ? 'bool' : 'int',
        value: String(none(p.default_value) ? 0 : p.default_value),
        on: bool && p.default_value === 1,
        // A switch's ends are its own, not something its author chose.
        min: bool || none(p.min_value) ? '' : String(p.min_value),
        max: bool || none(p.max_value) ? '' : String(p.max_value),
      };
    },

    read(form, p, params) {
      const bad = (field, error) => ({ field, error });
      const name = String(form.name || '').trim();
      if (!name) return bad('name', 'Enter a name.');
      // A name that takes the script past what a room can be asked for: nothing would play it.
      const others = own(params).filter((x) => !p || x.id !== p.id);
      if (!(p && p.name === name) && API.playable(others) && !API.playable(others.concat({ script_id: true, name }))) return bad('name', 'That makes the script’s parameters too large.');
      // The game is given them by name: two of one name would be one.
      if (own(params).some((x) => (!p || x.id !== p.id) && x.name === name)) return bad('name', 'Another parameter has that name.');
      if (form.type === 'bool') return { fields: { name, type: 'bool', default_value: form.on ? 1 : 0, min_value: 0, max_value: 1 } };
      const value = whole(form.value), min = whole(form.min), max = whole(form.max);
      if (value.why || value.n === null) return bad('value', `Default ${value.why || 'needs a whole number'}.`);
      if (min.why) return bad('min', `Minimum ${min.why}, or leave it empty.`);
      if (max.why) return bad('max', `Maximum ${max.why}, or leave it empty.`);
      if (min.n !== null && max.n !== null && min.n > max.n) return bad('max', 'Maximum can’t be below minimum.');
      if ((min.n !== null && value.n < min.n) || (max.n !== null && value.n > max.n)) return bad('value', `Default must be ${range(min.n, max.n)}.`);
      return { fields: { name, type: 'int', default_value: value.n, min_value: min.n, max_value: max.n } };
    },

    async save(script, p, fields) {
      const id = script.script_id;
      if (!p) return API.addParameter(id, fields);
      const patch = {};
      for (const k of FIELDS) if (fields[k] !== (none(p[k]) ? null : p[k])) patch[k] = fields[k];
      if (Object.keys(patch).length) await API.setParameter(id, p.id, patch);
      return Object.assign({}, p, fields);
    },

    trouble(e) {
      const words = NT.actions.couldnt('save', e);
      return words === 'Couldn’t save' ? 'Couldn’t save. Try again.' : words + '.';
    },

    // Not asked about first: one like it can be made again, and Undo does.
    async remove(script, p, done) {
      const id = script.script_id;
      try {
        await API.removeParameter(id, p.id);
      } catch (e) {
        return void NT.actions.failed('delete', e, () => this.remove(script, p, done));
      }
      if (done) done();
      const back = async () => {
        try {
          await API.addParameter(id, { name: p.name, type: p.type, default_value: p.default_value, min_value: none(p.min_value) ? null : p.min_value, max_value: none(p.max_value) ? null : p.max_value });
        } catch (e) {
          return void NT.actions.failed('undo', e, back);
        }
        if (done) done();
      };
      NT.ui.toast('Deleted', { icon: 'trash', duration: UNDO, action: { label: 'Undo', onSelect: back } });
    },
  };
})();
