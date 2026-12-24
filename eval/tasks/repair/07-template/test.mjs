import assert from 'node:assert/strict';
import { render } from './template.mjs';
assert.equal(render('Hi {{name}}!', { name: 'Ana' }), 'Hi Ana!');
assert.equal(render('{{x}}', { x: '<b>&<i>' }), '&lt;b&gt;&amp;&lt;i&gt;');
assert.equal(render('{{{x}}}', { x: '<b>' }), '<b>');
assert.equal(render('{{user.name}} {{nope}}{{user.nope.deep}}', { user: { name: 'Bo' } }), 'Bo ');
assert.equal(render('{{n}}', { n: 0 }), '0');
console.log('PASS');
