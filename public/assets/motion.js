// Page motion, measured from the reference and kept to it: no library, only IntersectionObserver and the Web Animations API.
//  - [data-reveal]: a 28px rise and a fade from 0 to 1 over 700ms on a strong expo-out, started per element about 400px
//    before it reaches the viewport, so siblings arrive naturally offset. Once, never again.
//  - [data-count]: a figure counts up once on entering view and lands on its exact text.
//  - .hero h1 .ln[data-from]: the statement's lines slide in horizontally from the given offset, once on load.
// Content is visible without this file: every animation starts hidden only while it runs (fill: backwards).
// Reduced motion: nothing animates. Tables and data are never animated after they have been read.
const still = matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window);
const EXPO = 'cubic-bezier(0.16, 1, 0.3, 1)';
const done = new WeakSet();

const rise = el => el.animate([{ opacity: 0, transform: 'translateY(28px)' }, { opacity: 1, transform: 'none' }], { duration: 700, easing: EXPO, fill: 'backwards' });

function countUp(el) {
  const end = el.textContent, m = /^([^\d]*?)(\d[\d,]*(?:\.(\d+))?)(.*)$/s.exec(end);
  if (!m) return;
  const target = Number(m[2].replaceAll(',', '')), dp = (m[3] ?? '').length, grouped = m[2].includes(','), t0 = performance.now(), D = 900;
  const fmt = n => grouped ? n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp }) : n.toFixed(dp);
  const step = now => {
    const t = Math.min(1, (now - t0) / D), k = 1 - Math.pow(2, -10 * t);
    el.textContent = t < 1 ? m[1] + fmt(target * k) + m[4] : end;
    if (t < 1) requestAnimationFrame(step);
  };
  el.textContent = m[1] + fmt(0) + m[4];
  requestAnimationFrame(step);
}

const early = !still && new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { early.unobserve(e.target); rise(e.target); } }, { rootMargin: '0px 0px 400px 0px' });
const inView = !still && new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { inView.unobserve(e.target); countUp(e.target); } }, { threshold: 0.6 });

// Call again after a page renders new content (the dashboard does, after its data loads). Elements already handled are skipped.
export function scan(root = document) {
  if (still) return;
  for (const el of root.querySelectorAll('[data-reveal]')) if (!done.has(el)) { done.add(el); early.observe(el); }
  for (const el of root.querySelectorAll('[data-count]')) if (!done.has(el)) { done.add(el); inView.observe(el); }
}

if (!still) {
  for (const ln of document.querySelectorAll('.hero h1 .ln[data-from]'))
    ln.animate([{ opacity: 0, transform: `translateX(${ln.dataset.from}px)` }, { opacity: 1, transform: 'none' }], { duration: 900, easing: EXPO, fill: 'backwards' });
  scan();
}
