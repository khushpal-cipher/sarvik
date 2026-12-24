// A provider a test can script piece by piece: say(res, body) gives text(), delta(), end(), cut() and whole().
export const say = (res, b) => {
  const id = { id: 'up-1', created: 7, model: b.model }, usage = { prompt_tokens: 12, completion_tokens: 5 };
  const head = () => { if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream' }); };
  const delta = (d, finish_reason = null) => { head(); res.write(`data: ${JSON.stringify({ ...id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: d, finish_reason }] })}\n\n`); };
  return { res, delta, text: t => delta({ content: t }), cut: () => res.destroy(),
    end: (finish = 'stop', u = usage) => { delta({}, finish); if (u) res.write(`data: ${JSON.stringify({ ...id, choices: [], usage: u })}\n\n`); res.end('data: [DONE]\n\n'); },
    whole: (message, finish_reason = 'stop') => { res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...id, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason }], usage })); } };
};
// Longer than the 200 characters the gateway holds back, and good enough for the gate.
export const OPEN = 'A port is a numbered door on a machine, and each program that wants to be reached opens one of them. Mail, web pages and file shares all have a customary number, which is why a browser never has to ask you for it. ';
