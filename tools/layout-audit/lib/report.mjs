import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { aggregateResults } from './metrics.mjs';
import { validateSelection } from './selection.mjs';

/** Legacy reports have no selection; explicit declarations must validate against the manifest. */
export function reportSelection(report) {
  return report.selection === undefined ? undefined : validateSelection(report.manifest, report.selection);
}

/** Focused success never means complete acceptance, even when every selected check passes. */
export function selectionCoverageGaps(selection, results = []) {
  if (selection?.kind !== 'focused') return [];
  const required = [
    { id: 'coverage-outside-selection', status: 'not_checked', mandatory: true,
      reason: 'Focused selection only: excluded components, states, widths and invariant widths were not checked. Selected-scenario success is not full audit acceptance.', excluded: selection.excluded },
    { id: 'performance', status: 'not_checked', mandatory: true,
      reason: 'Performance is intentionally not checked by this focused visual run. Use the independent full-scope performance run included by suite; focused visual success alone cannot establish performance acceptance.' },
  ];
  return required.filter(gap => {
    const existing = results.filter(item => item.id === gap.id);
    if (existing.some(item => item.status !== 'not_checked' || item.mandatory === false)) throw new Error(`Focused selection requires mandatory not_checked ${gap.id}; collected statuses are not overwritten.`);
    return existing.length === 0;
  });
}

export function selectionMarkdown(selection, { performanceMeasured = false } = {}) {
  if (!selection) return [];
  const focused = selection.kind === 'focused';
  const list = values => values.length ? values.join(', ') : 'нет';
  const states = Object.entries(selection.states).map(([component, values]) => `${component}: ${list(values)}`).join('; ');
  return ['## Охват проверки', '',
    focused
      ? `Режим: **focused — ограниченный выбор**. Это не полная приёмка: исключённые визуальные сценарии остаются обязательными not_checked.${performanceMeasured ? ' Производительность представлена независимым полным Chromium-прогоном; его собственные пробелы остаются обязательными.' : ' Производительность без независимых измерений также остаётся not_checked.'}`
      : 'Режим: **full — полный выбранный набор манифеста**. Это описание охвата, не утверждение, что все проверки выполнены или пройдены.', '',
    `Компоненты: ${list(selection.components)}. Состояния: ${states}.`,
    `Основные ширины: ${list(selection.widths)} CSS px. Ширины инвариантов: ${list(selection.invariantWidths)} CSS px. Локали: ${list(selection.locales)}.`,
    ...(focused ? [`Исключения: компоненты — ${list(selection.excluded.components)}; основные ширины — ${list(selection.excluded.widths)}; ширины инвариантов — ${list(selection.excluded.invariantWidths)}. Полный перечень исключённых состояний сохранён в selection.excluded отчёта JSON.`] : []), ''];
}

export async function writeReport(output, report) {
  const selection = reportSelection(report);
  const gaps = selectionCoverageGaps(selection, report.results);
  if (gaps.length) report.results = [...report.results, ...gaps];
  await mkdir(output, { recursive: true });
  report.summary = aggregateResults(report.results);
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  const lines = ['# Аудит хедера/меню и футера', '', `Дата: ${report.startedAt}`, '',
    `Итог: **${report.summary.status}**. Неполное покрытие: **${report.summary.incomplete}**.`, '',
    `Storybook: ${report.provenance.reference.commit} / ${report.provenance.reference.cloudRevision}.`,
    `Сайт: ${report.provenance.target.environment}, ${report.provenance.target.commit} / ${report.provenance.target.cloudRevision}.`, '',
    'Вёрстка, CMS, IAM и публикации не изменялись. Реальные карты и формы не запускались.', '',
    ...selectionMarkdown(selection),
    '## Результаты', '', '| Проверка | Статус | Основание / артефакт |', '| --- | --- | --- |'];
  for (const item of report.results) lines.push(`| ${item.id ?? item.rule} | ${item.status} | ${String(item.reason ?? item.artifact ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
  lines.push('', '## Ограничения', '', ...report.limitations.map(value => `- ${value}`), '',
    'Подробные измерения, параметры среды, evidence и исходные серии — в report.json и соседних файлах. Отсутствие доступа, несовпадение данных и неподдерживаемые метрики не являются дефектом сайта.');
  await writeFile(path.join(output, 'report.md'), lines.join('\n'));
}
