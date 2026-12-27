// The kinds of document an answer or a tool call can become, by file ending.
import { makePdf } from './pdf.js';
import { makeSlides } from './slides.js';

export const MAKERS = { pdf: makePdf, pptx: makeSlides };
