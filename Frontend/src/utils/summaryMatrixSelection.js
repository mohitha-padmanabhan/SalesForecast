import {buildSummaryMatrix} from './summaryMatrix';

export const SUMMARY_COMBINATIONS = ['Actuals + Forecasts', 'Statistical Forecasts Only', 'Budget Only', 'Variance to Budget', 'Variance to Prior Year'];
const total = values => values.reduce((sum, value) => sum + (Number(value) || 0), 0);

export function selectSummaryMatrix(items, year, varianceMode, years, combinations) {
  const matrix = buildSummaryMatrix(items, year, varianceMode);
  const all = combinations.includes('All Combinations');
  const selectedVariances = all ? [varianceMode] : [
    ...(combinations.includes('Variance to Budget') ? ['budget'] : []),
    ...(combinations.includes('Variance to Prior Year') ? ['prior'] : []),
  ];
  const rows = matrix.filter(row => !row.chartOnly && !['variance', 'percent'].includes(row.type) && (all ||
    (combinations.includes('Actuals + Forecasts') && ['actual', 'consensus'].includes(row.type)) ||
    (combinations.includes('Statistical Forecasts Only') && row.type === 'stat') ||
    (combinations.includes('Budget Only') && row.type === 'budget')));
  const varianceRows = selectedVariances.flatMap(mode => {
    const reference = mode === 'budget'
      ? matrix.find(row => row.type === 'budget' && row.year === year).vals
      : matrix.find(row => row.type === 'actual' && row.year === year - 1).vals;
    const consensus = matrix.find(row => row.type === 'consensus' && row.year === year).vals;
    const difference = total(consensus) - total(reference);
    return buildSummaryMatrix(items, year, mode).filter(row => ['variance', 'percent'].includes(row.type))
      .map(row => ({...row, total: row.type === 'percent' ? (total(reference) ? difference / total(reference) * 100 : null) : difference}));
  });
  const position = rows.findIndex(row => row.year === year + 1);
  rows.splice(position < 0 ? rows.length : position, 0, ...varianceRows);
  return rows.filter(row => years.includes('All Years') || years.includes(String(row.year)));
}
