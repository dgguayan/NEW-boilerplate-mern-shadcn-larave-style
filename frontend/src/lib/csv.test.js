import { describe, expect, it } from 'vitest';
import { csvCell, toCsv } from './csv.js';

describe('csvCell', () => {
  it('quotes and escapes quotes', () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(12)).toBe('"12"');
  });

  it('neutralises spreadsheet formulas but keeps negative numbers', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell('+1 555')).toBe('"\'+1 555"');
    expect(csvCell('@SUM(A1)')).toBe('"\'@SUM(A1)"');
    expect(csvCell('-42')).toBe('"-42"');
    expect(csvCell('-3.5')).toBe('"-3.5"');
  });

  it('builds rows', () => {
    expect(toCsv([['a', 'b'], [1, '=x']])).toBe('"a","b"\n"1","\'=x"');
  });
});

describe('parseCsv', async () => {
  const { parseCsv } = await import('./csv.js');
  it('reads quoted cells, escaped quotes and both line ends', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\nlast,')).toEqual([['a', 'b'], ['x, y', 'say "hi"'], ['last', '']]);
  });
  it('keeps line breaks inside quotes and stops at maxRows', () => {
    expect(parseCsv('"one\ntwo",2\n3,4\n5,6', 2)).toEqual([['one\ntwo', '2'], ['3', '4']]);
  });
  it('ignores a final line end', () => {
    expect(parseCsv('a,b\n')).toEqual([['a', 'b']]);
  });
});
