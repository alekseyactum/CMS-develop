import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { args } from './lib/dependencies.mjs';

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

// Local static evidence viewer. No third-party scripts, remote fonts, analytics,
// requests to CMS, or generated substitutes for the captured UI.
export function renderGallery(report) {
  const rows = (report.captures ?? []).map(capture => {
    const image = (field, title) => {
      const url = capture[field];
      if (typeof url !== 'string' || /^(?:[a-z]+:|\/\/)/i.test(url)) return `<p>${title}: локальный артефакт не указан</p>`;
      const safe = escapeHtml(url.replaceAll('\\', '/'));
      return `<figure><figcaption>${title}</figcaption><a href="${safe}"><img loading="lazy" src="${safe}" alt="${escapeHtml(capture.id)} — ${title}"></a></figure>`;
    };
    return `<section><h2>${escapeHtml(capture.id)}</h2><p>Снимки одного сценария. Совпадение данных и допустимость сравнения проверяются отдельно в отчёте.</p><div class="pair">${image('reference', 'Storybook')}${image('actual', 'Release')}</div></section>`;
  }).join('\n');
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'"><title>Header / Footer — доказательства аудита</title><style>body{font:15px/1.5 system-ui,sans-serif;margin:24px;color:#222;background:#eee}h1{font-size:26px}h2{font-size:17px;overflow-wrap:anywhere}section{background:white;padding:20px;margin:24px 0;border:1px solid #bbb}p{max-width:90ch}.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start}figure{margin:0;min-width:0}figcaption{font-weight:bold;margin-bottom:8px}img{display:block;max-width:100%;height:auto;border:1px solid #ccc}a{color:#134a94}@media(max-width:700px){.pair{grid-template-columns:1fr}body{margin:8px}}</style><h1>Хедер / меню и футер: снимки первого прогона</h1><p>Это просмотр исходных доказательств, не автоматическое утверждение соответствия. Разные тексты и наборы ссылок сами по себе не являются дефектом. Клик открывает исходный PNG.</p><p><a href="report.md">Выводы и ограничения</a> · <a href="report.json">Машиночитаемый отчёт</a></p><p>Эталон: ${escapeHtml(report.provenance?.reference?.commit)}<br>Release: ${escapeHtml(report.provenance?.target?.commit)}</p>${rows}</html>`;
}

async function main() {
  const options = args();
  if (!options.report) throw new Error('Specify --report path/to/report.json');
  const input = path.resolve(options.report);
  const output = path.resolve(options.output ?? path.join(path.dirname(input), 'gallery.html'));
  if (path.dirname(output) !== path.dirname(input)) throw new Error('Gallery must be next to the report so evidence links remain valid');
  const report = JSON.parse(await readFile(input));
  await writeFile(output, renderGallery(report), { flag: 'wx' });
  console.log(output);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(String(error.message).split('\n')[0]); process.exitCode = 2; });
}
