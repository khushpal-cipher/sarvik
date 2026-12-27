// The "Your setup" part of the chat page: what a person keeps for their chats, and what of it this chat uses. Everything
// is kept on the gateway for that person alone (src/kept.js). Text from it goes in through textContent, never as markup.
import { listKept, getKept, putKept, dropKept, told, learn } from './chat-send.js';

const $ = id => document.getElementById(id);
const el = (tag, o = {}, ...kids) => { const e = Object.assign(document.createElement(tag), o); e.append(...kids); return e; };
const button = (text, run) => { const b = el('button', { type: 'button', className: 'quiet', textContent: text }); b.addEventListener('click', run); return b; };
const setting = { get: k => localStorage.getItem('kif_' + k) === '1', set: (k, on) => localStorage.setItem('kif_' + k, on ? '1' : '0') };

// key(): the gateway key in use. say(text, error): the page's status line.
export function setup({ key, say }) {
  const call = async (f, o) => { const r = await f({ key: key(), ...o }).catch(() => ({ error: 'Could not reach the gateway.' })); if (r.error) say(r.error, true); return r; };
  const have = { instructions: '', memories: [] }, chosen = new Map(); // chosen: the skills ticked for this chat, by name

  // One shelf: a list of kept things with their buttons, and a form that adds one or saves the one being edited
  function shelf(kind, { row, onSaved = () => {} }) {
    const root = $('kept-' + kind), form = root.querySelector('form'), list = root.querySelector('ul'), field = n => form.elements[n];
    const fill = i => { for (const n of ['name', 'description', 'text']) if (field(n)) field(n).value = i?.[n] ?? ''; if (field('name')) field('name').readOnly = !!i; form.dataset.editing = i ? '1' : ''; };
    const show = async () => {
      const r = await call(listKept, { kind }); if (r.error) return [];
      list.replaceChildren(...r.data.map(i => el('li', {}, ...row(i), ...(field('name') ? [button('Edit', async () => { const g = await call(getKept, { kind, name: i.name }); if (!g.error) { fill(g); field('text').focus(); } })] : []),
        button('Delete', async () => { if (!confirm(`Delete "${field('name') ? i.name : i.text}"? It cannot be undone.`)) return; const d = await call(dropKept, { kind, name: i.name }); if (!d.error) { chosen.delete(i.name); say('Deleted.'); await show(); } }))));
      if (!r.data.length) list.append(el('li', { className: 'empty', textContent: 'None yet.' }));
      onSaved(r.data); return r.data;
    };
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const r = await call(putKept, { kind, name: field('name')?.value.trim() || undefined, text: field('text').value, description: field('description')?.value.trim() || undefined, replace: !!form.dataset.editing });
      if (!r.error) { fill(null); say('Saved.'); if (chosen.has(r.name)) await choose(r.name, true); await show(); }
    });
    form.addEventListener('reset', () => setTimeout(() => fill(null)));
    return show;
  }
  async function choose(name, on) { if (!on) return chosen.delete(name); const g = await call(getKept, { kind: 'skill', name }); if (!g.error) chosen.set(name, g); }

  const memories = shelf('memory', { row: i => [el('span', { textContent: i.text })], onSaved: d => { have.memories = d; } });
  const skills = shelf('skill', { row: i => {
    const box = el('input', { type: 'checkbox', checked: chosen.has(i.name) });
    box.addEventListener('change', () => choose(i.name, box.checked));
    return [el('label', { className: 'check' }, box, ` ${i.name}${i.description ? ': ' + i.description : ''}`)];
  } });

  $('standing').addEventListener('submit', async e => {
    e.preventDefault();
    const text = $('standing-text').value.trim();
    const r = text ? await call(putKept, { kind: 'instructions', name: 'standing', text, replace: true }) : have.instructions ? await call(dropKept, { kind: 'instructions', name: 'standing' }) : {};
    if (!r.error) { have.instructions = text; say(text ? 'Saved. They go with every message from now on.' : 'Standing instructions removed.'); }
  });
  for (const k of ['use-memory', 'learn']) { $(k).checked = setting.get(k); $(k).addEventListener('change', () => setting.set(k, $(k).checked)); }

  return {
    async load() {
      chosen.clear(); // another key can be another person
      const r = await call(listKept, { kind: 'instructions' });
      have.instructions = r.data?.[0]?.text ?? ''; $('standing-text').value = have.instructions;
      await Promise.all([memories(), skills()]);
    },
    system: () => told({ instructions: have.instructions, memories: $('use-memory').checked ? have.memories : [], skills: [...chosen.values()] }),
    // After an answer: what the person's own message said about them is remembered, and the page says what.
    async remember(text, chatId, note) {
      if (!$('learn').checked) return;
      const r = await learn({ key: key(), text, chatId, known: have.memories.slice(0, 50).map(m => m.text) }).catch(() => ({ error: 'the gateway is not reachable' }));
      if (r.error) return say('Nothing was remembered from this message: ' + r.error, true);
      for (const f of r.facts) { const m = await call(putKept, { kind: 'memory', text: f }); if (!m.error) note(`Remembered: ${f} You can delete it under Your setup, Memories.`); }
      if (r.facts.length) await memories();
    },
  };
}
