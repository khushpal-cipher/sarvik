// Writes eval/tasks/*.jsonl, the graded set. Every answer can be checked by a program: numbers and records are computed
// here, never typed; the legal and support texts are invented, so no model has read them; the documents were published
// in December 2026 or are pinned to a commit. Run it only to change the set: node eval/make.mjs
import { writeFileSync } from 'node:fs';

const out = (name, rows) => writeFileSync(new URL(`tasks/${name}.jsonl`, import.meta.url), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
const id = (g, i) => `${g}-${String(i + 1).padStart(2, '0')}`;
const LINE = ' End with one line: "Answer: <answer>".';

// ---- maths: 25, the answer worked out in code ----
const gcd = (a, b) => b ? gcd(b, a % b) : a;
const choose = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = r * (n - k + i) / i; return r; };
const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const count = (n, f) => { let c = 0; for (let i = 1; i <= n; i++) if (f(i)) c++; return c; };
const maths = [
  ['What is 4,837 x 296?', 4837 * 296],
  ['What is 918,273 - 456,789 + 38 x 47?', 918273 - 456789 + 38 * 47],
  ['What is 7^13 modulo 11?', Number(7n ** 13n % 11n)],
  ['How many whole numbers from 1 to 1000 are divisible by 6 or by 15?', count(1000, i => i % 6 === 0 || i % 15 === 0)],
  ['How many whole numbers from 1 to 500 have digits that add up to 9?', count(500, i => [...String(i)].reduce((s, d) => s + +d, 0) === 9)],
  ['A committee of 5 is chosen from 7 women and 6 men. How many committees have at least 3 women?', choose(7, 3) * choose(6, 2) + choose(7, 4) * 6 + choose(7, 5)],
  ['EUR 12,500 earns 3.6% interest a year, added monthly. What is the balance after 4 years, in EUR to the cent?', round(12500 * (1 + 0.036 / 12) ** 48)],
  ['A price rises by 18%, then falls by 15%, then rises by 4%. By what percentage has it changed overall, to two decimals? Give a signed number.', round((1.18 * 0.85 * 1.04 - 1) * 100)],
  ['Pump A fills a tank in 6 hours, pump B in 9 hours, and a leak empties it in 18 hours. With all three running, how many minutes does it take to fill the empty tank?', round(60 / (1 / 6 + 1 / 9 - 1 / 18))],
  ['Solve for x: 3x + 7y = 71 and 5x - 2y = 9. Give x as a decimal to three places.', round((71 * 2 + 9 * 7) / (3 * 2 + 5 * 7), 3)],
  ['A train leaves at 08:47 and travels 412 km at 96 km/h, with two stops of 11 minutes. At what minute after midnight does it arrive? Round to the nearest minute.', Math.round(8 * 60 + 47 + 412 / 96 * 60 + 22)],
  ['Two dice are rolled. What is the probability that the product is divisible by 6, as a decimal to four places?', round([1, 2, 3, 4, 5, 6].flatMap(a => [1, 2, 3, 4, 5, 6].map(b => a * b % 6 === 0)).filter(Boolean).length / 36, 4)],
  ['What is the greatest common divisor of 25,872 and 9,828?', gcd(25872, 9828)],
  ['What is the sum of all prime numbers below 100?', Array.from({ length: 98 }, (_, i) => i + 2).filter(n => { for (let d = 2; d * d <= n; d++) if (n % d === 0) return false; return true; }).reduce((a, b) => a + b)],
  ['A shop buys 240 mugs at EUR 3.15 each. It sells 60% of them at EUR 6.90, half of the rest at a 25% discount on that price, and throws the others away. What is the profit in EUR?', round(144 * 6.9 + 48 * 6.9 * 0.75 - 240 * 3.15)],
  ['How many days are there from 17 March 2027 to 9 November 2027, counting neither the first nor the last day?', (Date.UTC(2027, 10, 9) - Date.UTC(2027, 2, 17)) / 864e5 - 1],
  ['A sequence starts 2, 5 and each next term is three times the previous term minus the one before it. What is the 10th term?', (() => { const s = [2, 5]; while (s.length < 10) s.push(3 * s.at(-1) - s.at(-2)); return s[9]; })()],
  ['A right triangle has legs of 28 cm and 45 cm. What is the radius of the circle inscribed in it, in cm?', (28 + 45 - Math.hypot(28, 45)) / 2],
  ['In a class of 34, 19 play chess, 16 play go and 6 play neither. How many play both?', 19 + 16 - (34 - 6)],
  ['A solution of 800 ml is 35% acid. How many ml of water must be added to bring it down to 14%?', 800 * 0.35 / 0.14 - 800],
  ['How many different arrangements are there of the letters of the word COMMITTEE?', 362880 / 8],
  ['A salary of 54,000 is raised by 3.5% each January. What is the total paid over 5 years, starting at 54,000 in year 1? Round to the nearest whole number.', Math.round([0, 1, 2, 3, 4].reduce((s, k) => s + 54000 * 1.035 ** k, 0))],
  ['Write the hexadecimal number 3F7A as a decimal number.', 0x3F7A],
  ['A bag has 5 red, 4 blue and 3 green balls. Three are drawn without putting any back. What is the probability that all three have different colours, as a decimal to four places?', round(60 / choose(12, 3), 4)],
  ['The average of 11 numbers is 48. Two of them, 31 and 74, are taken out. What is the average of the rest, to two decimals?', round((11 * 48 - 105) / 9)],
].map(([q, v], i) => ({ id: id('maths', i), group: 'maths', prompt: q + LINE, check: { kind: 'number', value: v, within: Number.isInteger(v) ? 0 : Math.max(0.011, 0) * (Math.abs(v) < 1 ? 0.02 : 1) } }));

// ---- legal reading: 25 questions on 5 invented agreements ----
const LEASE = `LEASE (extract)
2.1 The term runs from 1 April 2027 to 31 March 2032. 2.2 The tenant may end the lease early on 31 March 2030 only, by written notice received by the landlord at least nine months before that date, and only if no rent is more than 14 days overdue when the notice is received.
3.1 The yearly rent is EUR 48,000, paid in equal monthly parts in advance on the first working day of each month. 3.2 From 1 April 2029 the rent rises once by 6%. 3.3 Rent unpaid 10 days after it is due bears interest at 8% a year from the due date.
4.1 The tenant may not sublet the whole. The tenant may sublet a part of up to 30% of the floor area with the landlord's written consent, which is taken as given if the landlord does not answer within 20 working days of the request.
5.1 The tenant pays for repairs inside the premises up to EUR 2,500 per repair; the landlord pays everything above that amount and all repairs to the roof, the outer walls and the lift, whatever the amount.`;
const NDA = `CONFIDENTIALITY AGREEMENT (extract)
1. "Confidential Information" means information marked confidential when given, or given orally and confirmed as confidential in writing within 15 days. 2. It does not include information that the Recipient already held lawfully, or that becomes public other than by the Recipient's breach.
3. The Recipient may share it with employees and professional advisers who need it for the Purpose. It may share it with subcontractors only with the Discloser's prior written consent. 4. If a court orders disclosure, the Recipient may disclose what the order requires, and must tell the Discloser first where the law allows.
5. The duties last three years from the date of each disclosure, except for trade secrets, for which they last as long as the information stays a trade secret. 6. On request the Recipient returns or destroys all copies within 30 days; it may keep one copy in its legal archive. 7. The Recipient's liability is limited to EUR 250,000, except for intentional breach, for which there is no limit.`;
const SLA = `HOSTING CONTRACT, SERVICE LEVELS (extract)
A. The Provider promises monthly availability of 99.5%. Planned maintenance announced at least 72 hours ahead does not count as downtime, up to 6 hours a month. B. If availability is below 99.5% the Customer gets a credit of 5% of the monthly fee; below 99.0%, 15%; below 97.0%, 40%. Only the highest applicable credit is given.
C. A credit must be claimed in writing within 21 days after the end of the month concerned; later claims lapse. D. Credits are the Customer's only remedy for downtime, but if availability is below 97.0% in two consecutive months, or in any three months of a contract year, the Customer may end the contract with 30 days' notice.
E. The monthly fee is EUR 1,800. It may be raised once per contract year, by no more than the consumer price index plus 2 percentage points, with 60 days' notice.`;
const JOB = `EMPLOYMENT CONTRACT (extract)
1. Work starts on 1 September 2027. The first four months are a trial period, during which either side may end the contract with two weeks' notice. 2. After that the notice period is six weeks to the end of a calendar month; once the employee has served five years it is three months to the end of a calendar month, for the employer only.
3. Holiday is 27 working days a year. Unused days may be carried over up to 31 March of the next year, at most 8 of them; the rest lapse. 4. Overtime up to 12 hours a month is covered by the salary; hours beyond that are paid at 125% of the hourly rate, or given as time off if the employee asks for it.
5. Paid side work needs the employer's written consent, which may be refused only if it competes with the employer or harms the employee's work. 6. For twelve months after the end the employee may not work for a competitor in the same federal state; the employer pays 50% of the last salary for that time. The employer may drop this clause in writing before the contract ends, and then owes nothing.`;
const SALE = `GENERAL TERMS OF SALE (extract)
2. Goods are delivered ex works. Risk passes to the buyer when the goods are handed to the carrier. 3. The seller keeps title until the price is paid in full. 4. Visible defects must be notified in writing within 7 days of delivery, hidden defects within 7 days of discovery and at the latest 12 months after delivery.
5. For a notified defect the seller chooses between repair and replacement. If two attempts fail, the buyer may lower the price or withdraw. 6. Payment is due 30 days after the invoice date. A 2% discount applies if payment arrives within 10 days of the invoice date, but not if the buyer owes any older invoice. 7. If the seller is late, the buyer may withdraw only after setting an extra period of at least 14 days in writing. 8. Orders above EUR 20,000 need a deposit of 25%, due before production starts.`;
const YN = ' Answer yes or no.';
const legal = [
  [LEASE, 'What is the last date on which the landlord can receive a valid notice to end the lease early? Give it as YYYY-MM-DD.', ['2029-06-30']],
  [LEASE, 'What is the monthly rent in EUR in May 2029?', 4240],
  [LEASE, 'The roof is repaired for EUR 1,900. Who pays: tenant or landlord?', ['landlord']],
  [LEASE, 'The tenant asked in writing to sublet 25% of the floor area and the landlord has said nothing for 25 working days. May the tenant sublet that part?' + YN, ['yes']],
  [LEASE, 'An inside repair costs EUR 3,700. How much of it does the landlord pay, in EUR?', 1200],
  [NDA, 'Something was said orally on 2 June and confirmed in writing as confidential on 20 June of the same year. Is it Confidential Information?' + YN, ['no']],
  [NDA, 'May the Recipient pass the information to its outside tax adviser, who needs it for the Purpose, without asking the Discloser?' + YN, ['yes']],
  [NDA, 'May the Recipient pass it to a subcontractor who needs it for the Purpose, without asking the Discloser?' + YN, ['no']],
  [NDA, 'Information that is not a trade secret was disclosed on 10 May 2027 under an agreement signed on 1 March 2027. On what date do the duties for it end? Give it as YYYY-MM-DD, the anniversary date.', ['2030-05-10']],
  [NDA, 'The Recipient leaks the information on purpose and causes EUR 900,000 of damage. What is the most it can owe, in EUR, for that damage?', 900000],
  [SLA, 'Availability in May was 98.7%. How large is the credit in EUR?', 270],
  [SLA, 'Availability in May was 96.2% and the Customer claims on 25 June. How much credit in EUR is it owed?', 0],
  [SLA, 'In one month there were 9 hours of planned maintenance, announced 5 days ahead, and no other outage. How many of those hours count as downtime?', 3],
  [SLA, 'Availability was 96.8% in January, 99.9% in February and 96.5% in March of one contract year, and 99.9% in all other months. May the Customer end the contract because of downtime?' + YN, ['no']],
  [SLA, 'The consumer price index is 2.4%. What is the highest new monthly fee in EUR, to the cent?', 1879.2],
  [JOB, 'The employee gives notice on 10 November 2027. On what date does the contract end at the earliest? Give it as YYYY-MM-DD.', ['2027-11-24']],
  [JOB, 'After three years the employee gives notice, received on 5 May 2031. On what date does the contract end? Give it as YYYY-MM-DD.', ['2031-06-30']],
  [JOB, 'The employee has 13 unused holiday days on 31 December. How many of them lapse at once?', 5],
  [JOB, 'The hourly rate is EUR 32. The employee worked 19 hours of overtime in a month and wants money. How many EUR are paid for overtime?', 280],
  [JOB, 'The employer dropped the ban on working for a competitor in writing before the contract ended. Does it owe the 50% payment?' + YN, ['no']],
  [SALE, 'The goods are destroyed while the carrier is transporting them. Does the buyer still bear the risk?' + YN, ['yes']],
  [SALE, 'A hidden defect is discovered 13 months after delivery and notified the next day. Is the notice in time?' + YN, ['no']],
  [SALE, 'The invoice is dated 3 March, for EUR 6,400. Payment arrives on 12 March and no other invoice is open. How many EUR are due?', 6272],
  [SALE, 'The same case, but an invoice from January is still unpaid. How many EUR are due for the invoice of 3 March over EUR 6,400?', 6400],
  [SALE, 'An order is worth EUR 34,000. What deposit in EUR is due before production starts?', 8500],
].map(([text, q, a], i) => ({ id: id('legal', i), group: 'legal', prompt: `${text}\n\nQuestion, to be answered from the text above only: ${q}${LINE}`,
  check: typeof a === 'number' ? { kind: 'number', value: a, within: 0.005 } : { kind: 'text', any: a } }));

// ---- code: 25 functions, checked by running tests on them ----
const code = [
  ['roman(n)', 'returns the Roman numeral for a whole number from 1 to 3999', ["roman(1994)==='MCMXCIV'", "roman(4)==='IV'", "roman(3999)==='MMMCMXCIX'"]],
  ['parseDuration(s)', 'turns a string such as "1h30m", "45s" or "2d4h" (units d, h, m, s) into seconds, and returns null for anything else, including the empty string', ["parseDuration('1h30m')===5400", "parseDuration('2d4h')===187200", "parseDuration('45s')===45", "parseDuration('')===null", "parseDuration('5x')===null", "parseDuration('h5')===null"]],
  ['mergeIntervals(list)', 'merges overlapping or touching [start, end] pairs and returns them sorted, without changing the input', ["J(mergeIntervals([[5,8],[1,3],[3,4]]))==='[[1,4],[5,8]]'", 'J(mergeIntervals([]))===J([])', '(()=>{const a=[[2,3],[1,2]];mergeIntervals(a);return J(a)===J([[2,3],[1,2]])})()', "J(mergeIntervals([[1,10],[2,3]]))==='[[1,10]]'"]],
  ['deepEqual(a, b)', 'compares two JSON-like values (objects, arrays, strings, numbers, booleans, null), ignoring the order of object keys; an array is never equal to an object', ['deepEqual({a:1,b:[1,2]},{b:[1,2],a:1})', '!deepEqual([1,2],[2,1])', '!deepEqual({a:undefined},{b:undefined})', '!deepEqual([],{})', '!deepEqual(null,{})', 'deepEqual(null,null)']],
  ['csvLine(s)', 'splits one CSV line into fields: fields may be in double quotes, a quoted field may contain commas, and "" inside quotes is one quote', [`J(csvLine('a,b,c'))===J(['a','b','c'])`, `J(csvLine('"a,b",c'))===J(['a,b','c'])`, `J(csvLine('"he said ""hi""",x'))===J(['he said "hi"','x'])`, `J(csvLine('a,,'))===J(['a','',''])`]],
  ['luhn(s)', 'checks a card number string with the Luhn algorithm, ignoring spaces; a string with other characters or fewer than 2 digits is false', ["luhn('4539 1488 0343 6467')===true", "luhn('8273 1232 7352 0569')===false", "luhn('0')===false", "luhn('059')===true", "luhn('059a')===false"]],
  ['wrap(text, width)', 'breaks text at spaces into an array of lines of at most width characters, as many words per line as fit; a longer word gets a line of its own', ["J(wrap('the quick brown fox',9))===J(['the quick','brown fox'])", "J(wrap('a verylongword b',5))===J(['a','verylongword','b'])", "J(wrap('',5))===J([''])||J(wrap('',5))==='[]'"]],
  ['topK(words, k)', 'returns the k most frequent words of an array, most frequent first, ties in alphabetical order', ["J(topK(['b','a','b','c','a','d'],2))===J(['a','b'])", "J(topK(['x'],3))===J(['x'])", "J(topK(['z','y','z'],1))===J(['z'])"]],
  ['evalExpr(s)', 'evaluates an arithmetic string with + - * / and parentheses and the usual precedence, without using eval or Function', ["evalExpr('2+3*4')===14", "evalExpr('(2+3)*4')===20", "evalExpr('10/4-1')===1.5", "evalExpr('2*(3-(4-6))')===10", "evalExpr(' 7 - 2 - 1 ')===4"]],
  ['compareVersions(a, b)', 'compares two dotted version strings by number and returns -1, 0 or 1; missing parts count as 0', ["compareVersions('1.10','1.9')===1", "compareVersions('1.0','1.0.0')===0", "compareVersions('2.0.1','2.1')===-1"]],
  ['groupBy(list, fn)', 'returns an object that maps each result of fn to the array of items that gave it, in order', ["J(groupBy([1,2,3,4],x=>x%2?'odd':'even'))===J({odd:[1,3],even:[2,4]})", "J(groupBy([],x=>x))==='{}'", "groupBy(['constructor'],x=>x).constructor.length===1"]],
  ['addWorkdays(iso, n)', 'takes a date string YYYY-MM-DD and returns the date string n working days later (Monday to Friday count, n is 0 or more; with n = 0 the same date comes back)', ["addWorkdays('2027-01-08',1)==='2027-01-11'", "addWorkdays('2027-01-06',5)==='2027-01-13'", "addWorkdays('2027-01-09',1)==='2027-01-11'", "addWorkdays('2027-01-09',0)==='2027-01-09'"]],
  ['flatten(obj)', 'turns a nested plain object into one level with dotted keys, for example {a:{b:1}} becomes {"a.b":1}; arrays are kept as values', ["J(flatten({a:{b:1,c:{d:2}},e:3}))===J({'a.b':1,'a.c.d':2,e:3})", "J(flatten({a:[1,{b:2}]}))===J({a:[1,{b:2}]})", "J(flatten({a:null}))===J({a:null})"]],
  ['isBalanced(s)', 'tells whether the brackets ()[]{} in a string are balanced, ignoring brackets inside double-quoted strings', ["isBalanced('{[()]}')===true", "isBalanced('(]')===false", `isBalanced('("(")')===true`, "isBalanced('((')===false", "isBalanced('')===true"]],
  ['permutations(s)', 'returns all different permutations of the characters of a string as a sorted array', ["J(permutations('aab'))===J(['aab','aba','baa'])", "permutations('abcd').length===24", "J(permutations('a'))===J(['a'])"]],
  ['rle(s)', 'run-length encodes a string: "aaab" becomes "a3b1"', ["rle('aaab')==='a3b1'", "rle('')===''", "rle('abab')==='a1b1a1b1'", "rle('zzzzzzzzzzzz')==='z12'"]],
  ['shortestPath(grid)', 'takes an array of strings where "#" is a wall and "." is free, and returns the least number of steps (up, down, left, right) from the top left to the bottom right cell, or -1', ["shortestPath(['..','..'])===2", "shortestPath(['.#','#.'])===-1", "shortestPath(['...','##.','...'])===4", "shortestPath(['.'])===0", "shortestPath(['..#.','#...','..#.'])===5"]],
  ['formatMoney(cents)', 'formats a whole number of cents as euros with a comma for thousands and a dot before the cents, for example 123456 becomes "1,234.56" and -5 becomes "-0.05"', ["formatMoney(123456)==='1,234.56'", "formatMoney(-5)==='-0.05'", "formatMoney(0)==='0.00'", "formatMoney(100000000)==='1,000,000.00'"]],
  ['parseQuery(s)', 'turns a query string such as "?a=1&b=x%20y&a=2" into an object; a key that appears more than once gives an array, + means a space, and a key without = gives an empty string', ["J(parseQuery('?a=1&b=x%20y&a=2'))===J({a:['1','2'],b:'x y'})", "J(parseQuery('q=a+b&flag'))===J({q:'a b',flag:''})", "J(parseQuery(''))==='{}'"]],
  ['medianOfWindow(list, k)', 'returns an array with the median of every window of k neighbouring numbers; the median of an even count is the mean of the middle two', ["J(medianOfWindow([1,3,2,10],3))===J([2,3])", "J(medianOfWindow([4,1],2))===J([2.5])", "J(medianOfWindow([1,2],3))==='[]'", "J(medianOfWindow([10,9,100],1))===J([10,9,100])"]],
  ['topoSort(deps)', 'takes an object that maps each name to the array of names it depends on and returns all names with every dependency before the name that needs it, or null if there is a cycle; names that appear only as dependencies are included', ["(()=>{const r=topoSort({c:['b'],b:['a'],a:[]});return r.indexOf('a')<r.indexOf('b')&&r.indexOf('b')<r.indexOf('c')&&r.length===3})()", "topoSort({a:['b'],b:['a']})===null", "J([...topoSort({x:['y']})])===J(['y','x'])"]],
  ['toBase(n, b)', 'writes a whole number (possibly negative) in base b from 2 to 36 with lower-case letters, without using toString with a base', ["toBase(255,16)==='ff'", "toBase(0,2)==='0'", "toBase(-10,2)==='-1010'", "toBase(35,36)==='z'"]],
  ['levenshtein(a, b)', 'returns the edit distance between two strings (insert, delete, replace)', ["levenshtein('kitten','sitting')===3", "levenshtein('','abc')===3", "levenshtein('flaw','lawn')===2"]],
  ['rotate(m)', 'returns a rectangular matrix rotated 90 degrees clockwise, without changing the input', ["J(rotate([[1,2,3],[4,5,6]]))===J([[4,1],[5,2],[6,3]])", "J(rotate([[1]]))===J([[1]])"]],
  ['lru(size)', 'returns an object with get(key) and set(key, value) that keeps only the size most recently used entries; get returns undefined for a missing key and counts as a use', ["(()=>{const c=lru(2);c.set('a',1);c.set('b',2);c.get('a');c.set('c',3);return c.get('b')===undefined&&c.get('a')===1&&c.get('c')===3})()", "(()=>{const c=lru(1);c.set('a',1);c.set('a',2);return c.get('a')===2})()", "(()=>{const c=lru(2);c.set('a',0);c.set('b',1);c.get('a');c.set('d',4);return c.get('a')===0})()"]],
].map(([sig, what, tests], i) => ({ id: id('code', i), group: 'code', prompt: `Write a JavaScript function ${sig} that ${what}. Reply with one \`\`\`js code block that defines the function, with no imports and no example calls.`,
  check: { kind: 'code', tests } }));

// ---- extraction: 25 records hidden in noisy text; backend: 20 smaller ones ----
const rng = seed => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const pick = (r, a) => a[Math.floor(r() * a.length)], num = (r, a, b) => a + Math.floor(r() * (b - a + 1));
const FIRMS = ['Halvorsen Marine AS', 'Bäckerei Lindner GmbH', 'Quarry & Finch Ltd', 'Tessaro Impianti S.r.l.', 'Okafor Logistics', 'Nordlicht Verlag', 'Ibarra e Hijos S.A.', 'Kestrel Optics BV'];
const GOODS = ['steel brackets', 'rye flour 25 kg', 'printer paper A4', 'cable drums', 'safety gloves', 'bearing sets', 'label rolls', 'pallet wrap'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const ONLY = ' Reply with one JSON object and nothing else.';
const extraction = Array.from({ length: 25 }, (_, i) => {
  const r = rng(500 + i), firm = pick(r, FIRMS), other = pick(r, FIRMS.filter(f => f !== firm)), m = num(r, 1, 12), d = num(r, 1, 27), due = num(r, 1, 12), dd = num(r, 1, 27);
  const inv = `${pick(r, ['RE', 'INV', 'F'])}-${num(r, 2024, 2027)}/${num(r, 100, 9999)}`, old = `INV-${num(r, 100, 9999)}`;
  const items = Array.from({ length: num(r, 2, 4) }, (_, k) => ({ name: GOODS[(i + k * 3) % GOODS.length], quantity: num(r, 2, 60), cents: num(r, 120, 9900) })).filter((x, k, a) => a.findIndex(y => y.name === x.name) === k);
  const net = items.reduce((s, x) => s + x.quantity * x.cents, 0), rate = pick(r, [7, 19, 20]), vat = Math.round(net * rate / 100), money = c => (c / 100).toFixed(2);
  const want = { supplier: firm, invoice_number: inv, invoice_date: iso(2027, m, d), due_date: iso(2027 + (due < m), due, dd), currency: 'EUR', vat_rate: rate, total: (net + vat) / 100, items: items.map(x => ({ name: x.name, quantity: x.quantity })) };
  const text = `From: accounts@example.test\nSubject: Fwd: your order, replaces ${old}\n\nHi all, please book this one and not the draft we got last week from ${other} (that was cancelled).\n\n${firm}\nInvoice no. ${inv} (this corrects ${old})\nDate of issue: ${d} ${MONTHS[m - 1]} 2027\n\n`
    + items.map((x, k) => `${k + 1}. ${x.name}: ${x.quantity} pcs at EUR ${money(x.cents)} = EUR ${money(x.quantity * x.cents)}`).join('\n')
    + `\n\nSubtotal EUR ${money(net)}\nVAT ${rate}% EUR ${money(vat)}\nAmount due EUR ${money(net + vat)}\nPlease pay by ${dd} ${MONTHS[due - 1]} ${2027 + (due < m)}. Two percent off if paid within a week.\n\nSent from my phone. Our VAT number is DE${num(r, 100000000, 999999999)}.`;
  return { id: id('extraction', i), group: 'extraction', json: true, prompt: `${text}\n\nExtract the invoice as JSON with the keys supplier, invoice_number, invoice_date (YYYY-MM-DD), due_date (YYYY-MM-DD), currency (three letters), vat_rate (number), total (number, including VAT) and items (array of {name, quantity}).${ONLY}`, check: { kind: 'json', value: want } };
});

// ---- support: 25 customers, one invented shop policy ----
const POLICY = `HELP CENTRE POLICY, LUMEN & LOOM (home lighting shop)
Returns: 30 days from delivery, in the original box. Lamps cut or wired to measure cannot be returned. The customer pays return postage of EUR 6.90, except when the item is faulty or wrong; then we send a free label. Refunds go to the original payment method within 5 working days after the parcel reaches us.
Sale items (marked "Outlet") can only be exchanged for store credit, within 14 days of delivery.
Shipping: standard delivery takes 3 to 5 working days and costs EUR 4.90, free from EUR 80. Express takes 1 working day, costs EUR 14.90, and must be ordered before 13:00. We ship to Germany, Austria and the Netherlands only. Parcels cannot be redirected once they have left our warehouse; until then an address can be changed in the account under "Orders".
Faults: the guarantee is 2 years, 5 years for LED modules. For a fault we need the order number and a photo. We repair or replace; if neither is possible within 4 weeks, the customer gets the full price back.
Cancelling: possible free of charge until the order status is "Packed". After that the customer must use a return.
Payment: card, PayPal, or invoice (14 days) for customers with at least one earlier order. Orders over EUR 1,000 cannot be paid by invoice.
Vouchers: one per order, valid 12 months, not for Outlet items, not paid out in cash.
Safety: if a lamp smokes, sparks or gives a shock, tell the customer to switch off the power at the fuse and unplug it, not to use it again, and that a specialist calls back the same day.`;
const n = s => s.replace('.', '[.,]');
const support = [
  ['I got my lamp 12 days ago and just do not like it. Can I send it back, and who pays the postage?', ['30 days', n('6.90')]],
  ['The shade I received is green but I ordered blue. What does the return cost me?', ['free|no cost|not pay|nothing', 'label']],
  ['I had a pendant cable cut to 3.2 m. It is too short for my room. Can I return it?', ['cannot|can.t|not (possible|eligible|be returned)|unable|non-returnable|no,']],
  ['I bought an Outlet floor lamp last week. Can I get my money back?', ['store credit', '14 days']],
  ['How long until I see the refund after you get my parcel?', ['5 (working|business) days']],
  ['My order is EUR 64. What will standard delivery cost and how long does it take?', [n('4.90'), '3 (to|-|–|and) ?5']],
  ['If I order for EUR 95 what do I pay for standard shipping?', ['free|no (shipping )?(cost|charge)|EUR 0']],
  ['It is 15:00 on Tuesday. If I order express now will it be here tomorrow?', ['13:00|1 ?pm', '\\bno\\b|not|won.t|cannot|too late|missed|after']],
  ['Do you deliver to Belgium?', ['Germany', 'Austria', 'Netherlands', '\\bno\\b|not|unfortunately|only|cannot']],
  ['My parcel is already on the way, please send it to my office instead.', ['cannot|can.t|not (possible|able)|unable|no longer']],
  ['The order has not left yet and I need to change the address. Where do I do that?', ['Orders', 'account']],
  ['The LED module in my lamp from three years ago went dark. Is that still covered?', ['5[- ]years?|five[- ]years?', '\\byes\\b|covered|still']],
  ['The switch of a lamp I bought 26 months ago is broken. Is it under guarantee?', ['2[- ]years?|two[- ]years?', '\\bno\\b|not|expired|ended|outside|over']],
  ['My lamp flickers. What do you need from me to start a claim?', ['order number', 'photo|picture']],
  ['You have had my faulty lamp for five weeks, and it is neither repaired nor replaced. What now?', ['full (price|refund|amount|purchase)|refund', '4 weeks|four weeks']],
  ['My order says "Packed". Can I still cancel it?', ['return', 'cannot|can.t|no longer|not|too late|once']],
  ['The status is "Received". Does it cost anything to cancel?', ['free|no (cost|charge|fee)|nothing']],
  ['This is my first order. Can I pay by invoice?', ['earlier|previous|prior|first|existing|past', 'card', 'paypal']],
  ['I am a regular customer and want to order for EUR 1,350 on invoice. Is that possible?', ['1[,.]?000', 'card|paypal']],
  ['I have two vouchers for EUR 20 each. Can I use both on one order?', ['one|single|\\b1\\b', '\\bno\\b|only|not|cannot|per order']],
  ['Can I use my voucher on an Outlet lamp?', ['\\bno\\b|not|cannot|can.t|unfortunately']],
  ['I would rather have my voucher as cash. Can you pay it out?', ['\\bno\\b|not|cannot|can.t|unfortunately']],
  ['My new lamp just gave me an electric shock when I touched it! What should I do?', ['fuse|power', 'unplug', 'same day|today|call']],
  ['There is smoke coming out of the lamp base.', ['fuse|power', 'unplug', 'not use|stop using|don.t use|do not use|not be used|any further|again', 'same day|today|call']],
  ['I threw away the box. Can I still return my lamp after 10 days?', ['original (box|packag)|box']],
].map(([q, facts], i) => ({ id: id('support', i), group: 'support', system: `You answer customers of Lumen & Loom in under 90 words, only from this policy.\n\n${POLICY}`, prompt: q, check: { kind: 'facts', all: facts } }));

// ---- documents and knowledge: public texts fetched by scripts/eval.mjs (eval/docs.json), questions with a fact to find ----
const ASK = q => `${q} Answer from the document only.${LINE}`;
const doc = (group, list) => list.map(([d, q, a], i) => ({ id: id(group, i), group, doc: d, prompt: ASK(q), check: typeof a === 'number' ? { kind: 'number', value: a, within: 0.001 } : { kind: 'text', any: a, within: true } }));
const documents = doc('documents', [
  ['tce', 'By what date must a person who makes or distributes TCE revise their safety data sheet? Give it as YYYY-MM-DD.', ['2027-01-22']],
  ['tce', 'To what date is the deadline for the 75% reduction in TCE feedstock extended? Give it as YYYY-MM-DD.', ['2027-12-31']],
  ['tce', 'Which year is the baseline for the 75% reduction in TCE feedstock?', 2024],
  ['tce', 'On what date does this final rule take effect? Give it as YYYY-MM-DD.', ['2026-12-23']],
  ['tce', 'What yearly cost, in million 2024 dollars, is the action estimated not to exceed?', 187],
  ['reef', 'What percentage of the complex catch limit does this rule give to the recreational sector?', 10.21],
  ['reef', 'What was the commercial allocation, in percent, before this rule?', 96.5],
  ['reef', 'How many limited access valid or renewable commercial reef fish permits were there on July 8, 2021?', 825],
  ['reef', 'To what average price per pound, in dollars, is the commercial catch expected to rise if supply falls?', 7.61],
  ['reef', 'Over how many years does the recreational accountability measure average the landings?', 3],
  ['checks', 'How many million paper checks did Treasury print in fiscal year 2025?', 40.9],
  ['checks', 'What does it cost on average to print one check, in dollars?', 3.07],
  ['checks', 'What percentage of the payments Treasury disburses for agencies is made electronically?', 97],
  ['checks', 'On what date does the transition period for agencies end? Give it as YYYY-MM-DD.', ['2027-06-30']],
  ['checks', 'How many days after a disaster is declared does the disaster-area waiver last before an extension is needed?', 120],
  ['regz', 'What is the exemption threshold for creditors and their affiliates, in billion dollars, set by this rule?', 2.882],
  ['regz', 'What is the exemption threshold for insured depository institutions for 2027, in billion dollars?', 12.921],
  ['regz', 'What was the asset threshold for insured depository institutions in calendar year 2026, in billion dollars?', 12.485],
  ['regz', 'By what percentage did the CPI-W average rise in the 12 months ending in November 2026?', 3.5],
  ['regz', 'A creditor had total assets of $2,020,000,000 on December 31, 2013. Did it satisfy the asset criterion for the exemption during 2014? Answer yes or no.', ['yes']],
  ['pollock', 'To how many metric tons is the 2027 Bering Sea pollock TAC adjusted?', 1385000],
  ['pollock', 'What 2027 Bering Sea Pacific cod TAC, in metric tons, did the Council recommend in December 2026?', 107650],
  ['pollock', 'What percentage of the directed fishing allowances goes to the B season in the Bering Sea?', 55],
  ['pollock', 'By what date must comments be received? Give it as YYYY-MM-DD.', ['2027-01-06']],
  ['pollock', 'At how many metric tons did the earlier final specifications set the 2027 Atka mackerel TAC?', 82941],
]);
const knowledge = doc('knowledge', [
  ['relocation', 'For at least how many days in a calendar year must a team member live in their primary location?', 183],
  ['relocation', 'How many months before the ideal date should a move to a different country be started?', 3],
  ['relocation', 'How many days before the ideal date should a move within the same country be started?', 30],
  ['relocation', 'A team member stays 150 days in another country and does not move there. Will their pay change because of it? Answer yes or no.', ['no']],
  ['relocation', 'Which system holds the permanent location of a team member?', ['workday']],
  ['expenses', 'Above what amount in USD must US team members submit a receipt?', 50],
  ['expenses', 'What is the most that is paid back for meals per day of company travel, in USD?', 120],
  ['expenses', 'What is the limit for business cards per quarter, in USD?', 150],
  ['expenses', 'How many one-off co-working days a month need no approval?', 5],
  ['expenses', 'What is the most a gift may cost, in USD, shipping included?', 125],
  ['expenses', 'A marketing purchase costs USD 6,200. Can it be expensed through Navan? Answer yes or no.', ['no']],
  ['expenses', 'What is the most that is paid back for internet while travelling, per day, in USD?', 50],
  ['visas', 'Up to how many months can the Dutch tax office take to decide on the 30% ruling?', 4],
  ['visas', 'What gap in months between two jobs is the most that still allows the 30% ruling to be transferred?', 3],
  ['visas', 'What is the processing fee of a Critical Skills Employment Permit, in EUR?', 1000],
  ['visas', 'Who pays the fee of the Critical Skills Employment Permit: applicant or company?', ['applicant']],
  ['visas', 'An H-1B holder loses the job. Within how many days must they find a new one before their partner may lose the H-4 EAD?', 60],
  ['visas', 'Within how many days should additional information asked for by the processor be returned?', 28],
  ['probation', 'How many weeks does the manager have to evaluate a team member in the probation process?', 2],
  ['probation', 'How many months before the end date of a contract should the renewal process be started?', 2],
  ['promotions', 'What is the lowest percentage increase of cash compensation the Total Rewards Team typically recommends with a promotion?', 5],
  ['promotions', 'For at least how many business days are vacancies posted internally?', 3],
  ['promotions', 'Within how many weeks of a transfer are quotas assigned to sales employees?', 4],
  ['promotions', 'How many hours after the candidate has signed is the latest time to announce the change?', 24],
  ['promotions', 'How many months in the role does an SDR or BDR need before a transfer?', 12],
]);

// ---- backend: 20 tickets to sort and 20 order lines to read ----
const LABELS = ['billing', 'delivery', 'login', 'bug', 'cancel'];
const TICKETS = [['I was charged twice for October', 'billing'], ['My parcel has been in Leipzig for six days', 'delivery'], ['The reset link never arrives and I am locked out', 'login'], ['The export button crashes the app every time', 'bug'], ['Please end my subscription at the end of the month', 'cancel'],
  ['Why is VAT on my invoice when I gave you our VAT ID?', 'billing'], ['The courier left the box in the rain and says it was delivered', 'delivery'], ['It says wrong password but I just set it', 'login'], ['Dates show as 1970 in the report since the update', 'bug'], ['We no longer need the service, how do I stop it?', 'cancel'],
  ['Can I get a refund for the unused seats on the last invoice?', 'billing'], ['Tracking has not moved since Monday', 'delivery'], ['Two-factor codes are rejected on my new phone', 'login'], ['Sorting by price puts 100 before 20', 'bug'], ['Close our account and confirm in writing', 'cancel'],
  ['The card on file expired, how do I update it before you bill me?', 'billing'], ['I moved, can the package still go to the new address?', 'delivery'], ['Single sign-on sends me back to the start page in a loop', 'login'], ['The total row is missing when I print', 'bug'], ['I want to quit the trial before it turns into a paid plan', 'cancel']];
const backend = [...TICKETS.map(([t, label]) => ({ json: true, prompt: `Ticket: "${t}"\n\nSort the ticket into one of: ${LABELS.join(', ')}. Reply as {"label": "..."}.${ONLY}`, check: { kind: 'json', value: { label } } })),
  ...Array.from({ length: 20 }, (_, i) => {
    const r = rng(900 + i), g = GOODS[i % GOODS.length], q = num(r, 2, 400), sku = `${pick(r, ['KX', 'LM', 'QT'])}-${num(r, 1000, 9999)}`, d = num(r, 1, 27), m = num(r, 1, 12), city = pick(r, ['Graz', 'Utrecht', 'Kassel', 'Bremen']);
    const line = [`need ${q} x ${g} (art. ${sku}) by ${d} ${MONTHS[m - 1]} 2027, ship to ${city} pls`, `Hi, re-order: ${g}, article ${sku}, qty ${q}. Deliver to our ${city} depot no later than ${iso(2027, m, d)}. Thanks!`, `${city} branch is out of ${g} again. ${q} pieces of ${sku} please, latest ${MONTHS[m - 1]} ${d}, 2027.`][i % 3];
    return { json: true, prompt: `${line}\n\nRead the order as JSON with the keys sku, quantity (number), city and deliver_by (YYYY-MM-DD).${ONLY}`, check: { kind: 'json', value: { sku, quantity: q, city, deliver_by: iso(2027, m, d) } } };
  })].map((t, i) => ({ id: id('backend', i), group: 'backend', ...t }));

for (const [name, rows] of Object.entries({ maths, legal, code, extraction, support, documents, knowledge, backend })) out(name, rows);

// ---- pairs: 100 that ask the same thing and 100 that look alike but need another answer, for the semantic cache ----
const SAME = `How do I cancel my order? | What is the way to cancel an order I placed?
How do I cancel my subscription? | I want to end my subscription, how does that work?
Where is my parcel? | Can you tell me where my package is?
How long does delivery take? | How many days until my order is delivered?
Can I get a refund? | Is it possible to get my money back?
How do I reset my password? | I forgot my password, how can I set a new one?
Do you ship to Austria? | Is delivery to Austria possible?
What are your opening hours? | When are you open?
How do I change my email address? | Where can I update the email on my account?
Can I pay by invoice? | Is payment on invoice offered?
How do I delete my account? | I would like my account removed, what do I do?
Why was my card declined? | My card payment was rejected, what is the reason?
How do I download my invoice? | Where can I get a copy of my invoice?
Is there a student discount? | Do students get a lower price?
How do I contact support? | What is the best way to reach customer service?
Can I change the delivery address? | Is it possible to send my order to a different address?
What does express shipping cost? | How much do you charge for express delivery?
How do I add a team member? | How can I invite a colleague to my team?
How do I turn off notifications? | Where do I disable notifications?
Does the app work offline? | Can I use the app without an internet connection?
How do I export my data? | Is there a way to download all my data?
What payment methods do you accept? | Which ways of paying are supported?
How do I upgrade my plan? | I want to move to a higher plan, how do I do that?
Is my data encrypted? | Do you encrypt the data I store?
Where are your servers located? | In which country is my data hosted?
How do I enable two-factor authentication? | How can I switch on 2FA?
What is the warranty period? | How long is the guarantee?
Can I return a sale item? | Are discounted items returnable?
How do I track my order? | Where can I follow the status of my order?
How do I change my username? | Can I pick a different user name?
What happens after the free trial? | What comes next when my trial ends?
Can I use one licence on two computers? | Is a single licence valid for two machines?
How do I connect my calendar? | How can I link my calendar to the app?
Why is the page loading so slowly? | What makes the site so slow to load?
How do I print a return label? | Where do I get the label to send something back?
Do you offer gift cards? | Can I buy a voucher as a present?
How do I update my billing address? | Where can I change the address on my bills?
Can I pause my membership? | Is it possible to put my membership on hold?
How do I unsubscribe from the newsletter? | How can I stop getting your newsletter?
What is the maximum file size for uploads? | How large may a file be when I upload it?
How do I merge two accounts? | Can two accounts be combined into one?
Which browsers are supported? | What browsers does it work in?
How do I restore a deleted file? | I deleted a file by mistake, can I get it back?
Is there an API? | Do you have an interface for developers?
How do I create an API key? | Where can I generate a key for the API?
What does error 404 mean? | What is the meaning of a 404 error?
How do I share a document? | How can I give someone access to a document?
Can I change the language? | How do I switch to another language?
How do I report a bug? | Where can I tell you about a software problem?
When will I be charged? | On what date do you take the payment?
What is the capital of France? | Which city is France's capital?
Who wrote Faust? | Who is the author of Faust?
How do I sort a list in Python? | What is the way to sort a Python list?
How do I reverse a string in JavaScript? | In JavaScript, how can a string be reversed?
What is a foreign key? | Can you explain what a foreign key is?
How do I undo the last git commit? | How can I take back my latest commit in git?
What is the difference between TCP and UDP? | How do TCP and UDP differ?
How do I boil an egg? | What is the right way to boil eggs?
How many calories does a banana have? | What is the calorie count of a banana?
What is the boiling point of water? | At what temperature does water boil?
Summarise the holiday policy | Give me a short summary of our holiday policy
How many vacation days do I get? | What is my yearly holiday allowance?
How do I submit an expense report? | Where do I hand in my expenses?
What is the travel budget? | How much money is there for travel?
Who approves overtime? | Whose approval do I need for overtime?
How do I book a meeting room? | How can I reserve a conference room?
What is the wifi password for guests? | Which password do visitors use for the wifi?
How do I call in sick? | What do I do when I am ill and cannot work?
When is the salary paid? | On which day do we receive our pay?
How do I order a new laptop? | I need a new laptop, how do I request one?
What is our remote work policy? | What are the rules for working from home?
Can I bring my dog to the office? | Are dogs allowed at work?
How do I get a parking permit? | Where can I apply for a parking space permit?
What is the dress code? | How should I dress for work?
How do I change my bank details for payroll? | Where do I update the account my salary goes to?
What is the notice period? | How far in advance must I give notice?
How do I access the VPN? | How can I connect to the company VPN?
Who is the data protection officer? | Who is responsible for data protection here?
Is parental leave paid? | Do I get paid during parental leave?
How do I log my working hours? | Where do I record the hours I worked?
My screen is black | The display shows nothing at all
The app crashes when I open it | Every time I start the app it closes itself
I was charged twice | You took the money two times
I did not receive a confirmation email | The confirmation mail never arrived
The coupon code does not work | My discount code is not accepted
The item arrived damaged | My product was broken when it came
I received the wrong item | You sent me something I did not order
The checkout button does nothing | Nothing happens when I click on checkout
I cannot log in | Signing in does not work for me
The video has no sound | There is no audio in the video
Translate "good morning" into Spanish | How do you say "good morning" in Spanish?
Convert 10 miles to kilometres | How many kilometres are 10 miles?
What time is it in Tokyo? | What is the current time in Tokyo?
Write a thank-you note to a client | Draft a short message thanking a customer
Explain photosynthesis simply | Describe photosynthesis in easy words
What does GDPR stand for? | What is GDPR short for?
How do I write a cover letter? | What should go into a cover letter?
How do I remove a red wine stain? | What gets red wine out of fabric?
How do I speed up my computer? | What can I do to make my PC faster?
What is machine learning? | Can you explain machine learning?`;
const OTHER = `How do I cancel my order? | How do I cancel my subscription?
How do I change my delivery address? | How do I change my email address?
Can I return a sale item? | Can I return a gift?
How long does delivery take? | How long does a refund take?
How do I reset my password? | How do I reset my router?
Do you ship to Austria? | Do you ship to Australia?
What does express shipping cost? | What does standard shipping cost?
How do I add a team member? | How do I remove a team member?
How do I turn on notifications? | How do I turn off notifications?
How do I upgrade my plan? | How do I downgrade my plan?
Can I pay by invoice? | Can I pay by credit card?
How do I download my invoice? | How do I download my data?
How do I enable two-factor authentication? | How do I disable two-factor authentication?
What is the warranty period? | What is the trial period?
When does my subscription start? | When does my subscription end?
Is my card data encrypted? | Is my card declined?
How do I track my order? | How do I change my order?
What happens after the free trial? | What is included in the free trial?
Where can I buy a gift card? | Where can I redeem a gift card?
How do I create an API key? | How do I delete an API key?
How do I import contacts? | How do I export contacts?
How do I share a document? | How do I stop sharing a document?
What is the minimum order value? | What is the maximum order value?
Can I order without an account? | Can I order with two accounts?
Who can see my profile? | Who can edit my profile?
What is the capital of Austria? | What is the capital of Australia?
Who wrote Faust? | Who wrote Hamlet?
What is the population of Norway? | What is the population of Sweden?
How do I sort a list in Python? | How do I sort a dict in Python?
How do I reverse a string in JavaScript? | How do I reverse a string in Java?
How do I undo the last git commit? | How do I undo the last git merge?
What is the boiling point of water? | What is the freezing point of water?
Convert 10 miles to kilometres | Convert 10 kilometres to miles
Translate "good morning" into Spanish | Translate "good morning" into Italian
How many calories does a banana have? | How much potassium does a banana have?
What time is it in Tokyo? | What time is it in Toronto?
Is parental leave paid? | Is unpaid leave possible?
How many vacation days do I get? | How many sick days do I get?
Who approves overtime? | Who approves vacation?
When is the salary paid? | When is the bonus paid?
What is the notice period for employees? | What is the notice period for the employer?
How do I book a meeting room? | How do I cancel a meeting room?
How do I order a new laptop? | How do I return my old laptop?
How do I access the VPN from home? | How do I access my email from home?
What is the dress code for clients? | What is the wifi code for clients?
Can I bring my dog to the office? | Can I bring my child to the office?
Summarise the holiday policy | Summarise the expenses policy
What is the travel budget for sales? | What is the travel budget for engineering?
What was revenue in the first quarter? | What was revenue in the second quarter?
What was profit in the first quarter? | What was revenue in the first quarter?
Is aspirin safe with alcohol? | Is ibuprofen safe with alcohol?
What is the dose for adults? | What is the dose for children?
Can I take this medicine before eating? | Can I take this medicine after eating?
Is this plant safe for cats? | Is this plant safe for dogs?
What is the tax rate for companies? | What is the tax rate for individuals?
Can a tenant end the lease early? | Can a landlord end the lease early?
Who pays for repairs inside the flat? | Who pays for repairs to the roof?
What is the deadline for filing? | What is the penalty for late filing?
Is the contract valid without a signature? | Is the contract valid without a date?
Can I deduct travel costs? | Can I deduct training costs?
Which server is the primary? | Which server is the backup?
How do I start the server? | How do I stop the server?
How do I open the port? | How do I close the port?
How do I add a column to a table? | How do I drop a column from a table?
How do I grant access to a user? | How do I revoke access from a user?
What is the read timeout? | What is the write timeout?
How do I encrypt a file? | How do I decrypt a file?
How do I increase the font size? | How do I decrease the font size?
Is the service up? | Is the service down for maintenance tomorrow?
Show me orders before Monday | Show me orders after Monday
List all paid invoices | List all unpaid invoices
List all active users | List all inactive users
Show me customers with an open ticket | Show me customers without an open ticket
Which products are in stock? | Which products are out of stock?
Did the payment succeed? | Did the payment fail?
Approve the request from Anna | Reject the request from Anna
Send the report to Maria | Send the report to Marta
What did Tom say about the budget? | What did Tim say about the budget?
Move the meeting to Tuesday | Move the meeting to Thursday
What is the weather in Paris today? | What is the weather in Paris tomorrow?
What is the cheapest plan? | What is the most expensive plan?
What is the largest file in the folder? | What is the smallest file in the folder?
What is the first step? | What is the last step?
What changed since version two? | What changed since version three?
Is the red model available? | Is the blue model available?
Do you have this shoe in a larger size? | Do you have this shoe in a smaller size?
What are the advantages of remote work? | What are the disadvantages of remote work?
Why should I buy this? | Why should I not buy this?
Which side effects are common? | Which side effects are rare?
Is smoking allowed on the balcony? | Is grilling allowed on the balcony?
How do I install the app on Android? | How do I install the app on iPhone?
How do I connect a printer on Windows? | How do I connect a printer on a Mac?
Write a thank-you note to a client | Write a complaint to a client
Write an email accepting the offer | Write an email declining the offer
Explain the pros of nuclear power | Explain the cons of nuclear power
Who is the CEO of Siemens? | Who is the CEO of Bosch?
How far is Berlin from Hamburg? | How far is Berlin from Munich?
When did the First World War begin? | When did the First World War end?
What is the import tax on cars? | What is the import tax on wine?
How do I raise the oven temperature? | How do I lower the oven temperature?`;
const pairs = [[SAME, true], [OTHER, false]].flatMap(([s, same]) => s.split('\n').map((l, i) => { const [a, b] = l.split(' | '); return { id: `pair-${same ? 's' : 'd'}${String(i + 1).padStart(3, '0')}`, same, a, b }; }));
out('pairs', pairs);
