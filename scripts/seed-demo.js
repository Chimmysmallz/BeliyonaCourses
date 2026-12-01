'use strict';
// Adds sample content so you can click around locally. Safe to skip in production.
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/config');
const { one, run, setSetting } = require('../src/db');

function samplePdf(title, pages) {
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>');
  const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold >>');
  const kids = [];
  for (let i = 1; i <= pages; i++) {
    const text = i === 1
      ? `BT /F2 30 Tf 72 640 Td (${title}) Tj ET BT /F1 14 Tf 72 600 Td (A sample book for Beliyona Learn) Tj ET`
      : `BT /F2 20 Tf 72 700 Td (Chapter ${i - 1}) Tj ET BT /F1 12 Tf 72 670 Td 16 TL (Replace this sample with your real book from the admin panel.) Tj T* (Page ${i} of ${pages}.) Tj ET`;
    const content = add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 432 648] /Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

if (one('SELECT id FROM courses LIMIT 1')) { console.log('Content already exists — skipping demo seed.'); process.exit(0); }
const now = Date.now();
const c = run(`INSERT INTO courses(slug,title,summary,description,level,published,position,created_at) VALUES(?,?,?,?,?,1,0,?)`,
  'build-with-claude', 'Build Real Things with AI', 'Go from idea to a working app, deck or document using Claude — no coding background needed.',
  "## What you'll learn\n- How to brief an AI like a pro\n- Turning ideas into working tools\n- Shipping and sharing what you build\n\nPerfect if you've only used AI for quick questions and want to **actually make things**.", 'Beginner', now).lastInsertRowid;
const lessons = [
  ['Welcome & what we’ll build', 'Getting started', 'https://www.youtube.com/watch?v=aircAruvnKk', 6, 1],
  ['Writing your first great prompt', 'Getting started', 'https://vimeo.com/76979871', 12, 0],
  ['From idea to working prototype', 'Building', '', 18, 0],
  ['Shipping it to the world', 'Building', '', 10, 0],
];
lessons.forEach(([t, s, v, d, p], i) => run(`INSERT INTO lessons(course_id,title,section,video_url,body,duration_min,is_preview,position) VALUES(?,?,?,?,?,?,?,?)`,
  c, t, s, v, `In this lesson we cover **${t.toLowerCase()}**.\n\n1. Watch the video\n2. Try the exercise\n3. Mark the lesson complete\n\n> Tip: pause and try each step yourself.`, d, p, i));
run(`INSERT INTO courses(slug,title,summary,description,level,published,position,created_at) VALUES(?,?,?,?,?,1,1,?)`,
  'content-that-converts', 'Content That Converts', 'Plan, design and schedule carousels that grow an audience.', 'A practical system for social content.', 'Intermediate', now);

const file = 'demo-sample-book.pdf';
const pdf = samplePdf('The Practical AI Playbook', 8);
fs.writeFileSync(path.join(config.dataDir, 'uploads', 'books', file), pdf);
run(`INSERT INTO books(slug,title,author,summary,description,file_name,file_size,pages,published,position,created_at) VALUES(?,?,?,?,?,?,?,?,1,0,?)`,
  'practical-ai-playbook', 'The Practical AI Playbook', 'Beliyona', 'Short, hands-on chapters for getting real work done with AI.', 'Read it in an evening, use it for years.', file, pdf.length, 8, now);
run(`INSERT INTO books(slug,title,author,summary,file_name,published,position,created_at) VALUES(?,?,?,?,?,1,1,?)`,
  'launch-notes', 'Launch Notes', 'Beliyona', 'Lessons from shipping small products fast.', '', now);

if (!Number(require('../src/db').getSettings().price_kobo) && config.devBilling) {
  setSetting('price_kobo', 500000); setSetting('plan_code', 'PLN_dev');
}
console.log('Demo content added.');
