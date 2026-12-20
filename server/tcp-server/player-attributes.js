'use strict';

// 以 talentAttribute 为准。只在这个字段缺失时读取旧档，绝不把两份相加。
function trainingValues(row) {
  const value = row?.talentAttribute === undefined ? row?.trainAttributes : row.talentAttribute;
  if (value === undefined || (value === '' && row?.trainAttributes === undefined)) return Array(8).fill(0);
  const values = typeof value === 'string' ? value.split(',') : value;
  if (!Array.isArray(values) || values.length !== 8) return null;
  const valid = Array.from(values).every(v => (typeof v === 'number' ||
    (typeof v === 'string' && /^-?\d+$/.test(v))) && Number.isSafeInteger(Number(v)));
  return valid ? values.map(Number) : null;
}

module.exports = { trainingValues };
