// The Settings part of the chat page: what a person keeps for their chats, and what of it this chat uses. Everything
// is kept on the gateway for that person alone (src/kept.js). Text from it goes in through textContent, never as markup.
import { listKept, getKept, putKept, dropKept, dropFile, told, learn, steps, fill as filled } from './chat-send.js';

const $ = id => document.getElementById(id);
const el = (tag, o = {}, ...kids) => { const e = Object.assign(document.createElement(tag), o); e.append(...kids); return e; };
const button = (text, run) => { const b = el('button', { type: 'button', className: 'quiet', textContent: text }); b.addEventListener('click', run); return b; };
const setting = { get: k => localStorage.getItem('kif_' + k) === '1', set: (k, on) => localStorage.setItem('kif_' + k, on ? '1' : '0') };
// An assistant, a workflow and a project are kept as JSON text; one written by hand through the API may not be
const parts = text => { try { const o = JSON.parse(text); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };

// key(): the gateway key in use. say(text, error): the page's status line. page: what this part may do on the page
// { box, model, tools, pick({ model, tools }), ask(text), busy(), close(), fresh(), chats() }.
export function setup({ key, say, page }) {
  const call = async (f, o) => { const r = await f({ key: key(), ...o }).catch(() => ({ error: 'The server is not answering. It may be stopped.' })); if (r.error) say(r.error, true); return r; };
  const have = { instructions: '', memories: [], projects: [] }, chosen = new Map(); // chosen: the skills ticked for this chat, by name
  let assistant = null, project = null; // in use: { name, ... }

  // One shelf: a list of kept things with their buttons, and a form that adds one or saves the one being edited.
  // read(form, old) gives the text to keep and fill(form, item) puts it back; without them the form's text field is the text.
  function shelf(kind, { row, read, fill = () => {}, onList = () => {}, before = async () => true, after = () => {} }) {
    const root = $('kept-' + kind), form = root.querySelector('form'), list = root.querySelector('ul'), field = n => form?.elements[n];
    let editing = null;
    const load = i => { editing = i; for (const n of ['name', 'description', 'text']) if (field(n)) field(n).value = i?.[n] ?? ''; if (field('name')) field('name').readOnly = !!i; if (i) fill(form, i); };
    const show = async () => {
      const r = await call(listKept, { kind }); if (r.error) return;
      onList(r.data);
      list.replaceChildren(...r.data.map(i => el('li', {}, ...row(i, show), ...(field('name') ? [button('Edit', async () => { const g = await call(getKept, { kind, name: i.name }); if (!g.error) { load(g); field('text').focus(); } })] : []),
        button('Delete', async () => {
          if (!confirm(`Delete "${field('name') ? i.name : i.text ?? i.description ?? i.name}"? It cannot be undone.`) || !await before(i)) return;
          const d = await call(dropKept, { kind, name: i.name }); if (d.error) return;
          if (editing?.name === i.name) load(null);
          after(i.name, null); say('Deleted.'); await show();
        }))));
      if (!r.data.length) list.append(el('li', { className: 'empty', textContent: 'None yet.' }));
    };
    form?.addEventListener('submit', async e => {
      e.preventDefault();
      const text = read ? read(form, editing) : field('text').value; if (text == null) return;
      const r = await call(putKept, { kind, name: field('name')?.value.trim() || undefined, text, description: field('description')?.value.trim() || undefined, replace: !!editing });
      if (!r.error) { load(null); say('Saved.'); await show(); after(r.name, text); }
    });
    form?.addEventListener('reset', () => setTimeout(() => load(null)));
    return show;
  }

  const using = () => {
    const box = $('using'), stop = (text, f) => el('span', {}, text + ' ', button('Stop', f));
    box.replaceChildren(...(project ? [stop(`Project: ${project.name}.`, () => { if (page.busy()) return; project = null; page.fresh(); using(); shelves.project(); })] : []),
      ...(assistant ? [stop(`Assistant: ${assistant.name}.`, () => { assistant = null; using(); })] : []));
    box.hidden = !box.childNodes.length;
  };

  async function choose(name, on) { if (!on) return chosen.delete(name); const g = await call(getKept, { kind: 'skill', name }); if (!g.error) chosen.set(name, g); }
  const label = i => el('span', { textContent: i.name + (i.description ? ': ' + i.description : '') });
  const keepProject = p => call(putKept, { kind: 'project', name: p.name, text: JSON.stringify({ id: p.id, instructions: p.instructions, files: p.files }), replace: true });
  const openProject = i => { const p = parts(i.text); project = { name: i.name, id: String(p.id ?? ''), instructions: String(p.instructions ?? ''), files: Array.isArray(p.files) ? p.files.map(String) : [] }; using(); return project; };

  const shelves = {
    memory: shelf('memory', { row: i => [el('span', { textContent: i.text })], onList: d => { have.memories = d; } }),
    skill: shelf('skill', { row: i => {
      const box = el('input', { type: 'checkbox', checked: chosen.has(i.name) });
      box.addEventListener('change', () => choose(i.name, box.checked));
      return [el('label', { className: 'check' }, box, ` ${i.name}${i.description ? ': ' + i.description : ''}`)];
    }, after: (name, text) => { if (text == null) chosen.delete(name); else if (chosen.has(name)) choose(name, true); } }),
    prompt: shelf('prompt', { row: i => [label(i), button('Insert', () => { page.close(); const b = page.box; b.setRangeText(i.text, b.selectionStart, b.selectionEnd, 'end'); b.focus(); })] }),
    image: shelf('image', { row: i => [el('span', { textContent: i.description ?? i.name }), button('Show', async () => { const g = await call(getKept, { kind: 'image', name: i.name }); if (!g.error) { page.close(); page.show(g); } })] }),
    example: shelf('example', { row: i => [el('span', { textContent: i.description ?? i.name })] }),
    assistant: shelf('assistant', {
      row: i => [label(i), button('Use', () => { const a = parts(i.text); assistant = { name: i.name, instructions: String(a.instructions ?? '') }; page.pick(a); using(); page.close(); say(''); })],
      read: form => JSON.stringify({ instructions: form.elements.text.value, model: page.model, tools: page.tools }),
      fill: (form, i) => { const a = parts(i.text); form.elements.text.value = a.instructions ?? ''; page.pick(a); },
      after: (name, text) => { if (assistant?.name === name) { assistant = text == null ? null : { name, instructions: parts(text).instructions }; using(); } },
    }),
    workflow: shelf('workflow', {
      row: i => [label(i), button('Run', () => run(i))],
      read: form => { const list = steps(form.elements.text.value); if (list.length <= 10) return JSON.stringify({ steps: list }); say(`That is ${list.length} steps; a workflow has 10 at most.`, true); return null; },
      fill: (form, i) => { form.elements.text.value = (parts(i.text).steps ?? []).join('\n\n'); },
    }),
    project: shelf('project', {
      onList: d => { have.projects = d; const p = project && d.find(i => i.name === project.name); if (p) openProject(p); page.chats(); },
      row: (i, show) => {
        const open = project?.name === i.name, p = parts(i.text), files = open ? project.files : [];
        return [label(i), ...(open ? [] : [button(`Open${p.files?.length ? ` (${p.files.length} file${p.files.length === 1 ? '' : 's'})` : ''}`, () => { if (page.busy()) return; openProject(i); page.fresh(); page.close(); show(); })]),
          ...files.map(f => el('span', { className: 'file' }, f.split('/').pop() + ' ', button('Remove file', async () => { const d = await call(dropFile, { source: f }); if (d.error && d.status !== 404) return; project.files = project.files.filter(x => x !== f); await keepProject(project); await show(); })))];
      },
      read: (form, old) => { const p = old ? parts(old.text) : {}; return JSON.stringify({ id: p.id ?? 'project-' + crypto.randomUUID().slice(0, 8), instructions: form.elements.text.value, files: p.files ?? [] }); },
      fill: (form, i) => { form.elements.text.value = parts(i.text).instructions ?? ''; },
      // its files go with it; its chats stay
      before: async i => { if (page.busy()) return false; for (const f of parts(i.text).files ?? []) { const d = await call(dropFile, { source: f }); if (d.error && d.status !== 404) return false; } return true; },
      after: (name, text) => { if (text == null && project?.name === name) { project = null; page.fresh(); using(); } },
    }),
  };

  // Each step is a message in this chat, sent when the one before it has its answer. A step that fails ends the run.
  async function run(i) {
    page.close(); if (page.busy()) return;
    const list = parts(i.text).steps ?? [], input = page.box.value.trim();
    if (!list.length) return say(`"${i.name}" has no steps.`, true);
    if (!input && list.some(s => s.includes('[input]'))) { page.box.focus(); return say('Write in the message box first: this workflow uses it where a step says [input].', true); }
    page.box.value = '';
    for (const [n, s] of list.entries()) if (!await page.ask(filled(s, input), { learn: false })) return say(`"${i.name}" stopped at step ${n + 1} of ${list.length}.`, true);
    say(`"${i.name}" is done: ${list.length} step${list.length === 1 ? '' : 's'}.`);
  }

  $('from-box').addEventListener('click', () => { $('prompt-text').value = page.box.value; $('prompt-name').focus(); });
  $('standing').addEventListener('submit', async e => {
    e.preventDefault();
    const text = $('standing-text').value.trim();
    const r = text ? await call(putKept, { kind: 'instructions', name: 'standing', text, replace: true }) : have.instructions ? await call(dropKept, { kind: 'instructions', name: 'standing' }) : {};
    if (!r.error) { have.instructions = text; say(text ? 'Saved. They go with every message from now on.' : 'Standing instructions removed.'); }
  });
  for (const k of ['use-memory', 'learn']) { $(k).checked = setting.get(k); $(k).addEventListener('change', () => setting.set(k, $(k).checked)); }

  return {
    async load() {
      chosen.clear(); assistant = project = null; using(); // another key can be another person
      const r = await call(listKept, { kind: 'instructions' });
      have.instructions = r.data?.[0]?.text ?? ''; $('standing-text').value = have.instructions;
      await Promise.all(Object.values(shelves).map(show => show()));
    },
    pictures: () => shelves.image(),
    examples: () => shelves.example(),
    get project() { return project; },
    projectName: id => have.projects.find(p => parts(p.text).id === id)?.name,
    // A chat that belongs to a project opens with that project; any other chat without one
    follow(id) { const i = id && have.projects.find(p => parts(p.text).id === id); if (i) openProject(i); else project = null; using(); return shelves.project(); },
    async addFile(source) { if (!project.files.includes(source)) { project.files.push(source); await keepProject(project); } await shelves.project(); },
    system: () => told({ instructions: have.instructions, assistant, project, memories: $('use-memory').checked ? have.memories : [], skills: [...chosen.values()] }),
    // After an answer: what the person's own message said about them is remembered, and the page says what.
    async remember(text, chatId, note) {
      if (!$('learn').checked) return;
      const r = await learn({ key: key(), text, chatId, known: have.memories.slice(0, 50).map(m => m.text) }).catch(() => ({ error: 'the gateway is not reachable' }));
      if (r.error) return say('Nothing was remembered from this message: ' + r.error, true);
      for (const f of r.facts) { const m = await call(putKept, { kind: 'memory', text: f }); if (!m.error) note(`Remembered: ${f} You can delete it under Settings, What it remembers about you.`); }
      if (r.facts.length) await shelves.memory();
    },
  };
}
