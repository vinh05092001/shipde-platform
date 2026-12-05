import type { ShopEntity } from './status-command';

const headers = {
  branches: 'id,name,code,phone_masked,status,is_default,created_at',
  warehouses:
    'id,name,code,contact_name_masked,contact_phone_masked,district,city,status,is_default,created_at',
};

/** Validate the A4 records without rebuilding the server's escaped and masked CSV. */
export function validExportCsv(csv: unknown, entity: ShopEntity, succeededIds: string[]) {
  const header = headers[entity];
  if (typeof csv !== 'string' || !csv.startsWith(header + '\r\n')) return false;
  const columns = header.split(',');
  const remaining = new Set(succeededIds);
  // A field and its delimiter. A quoted field may contain doubled quotes and embedded CR/LF.
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n)/y;
  field.lastIndex = header.length + 2;
  let column = 0;
  while (field.lastIndex < csv.length) {
    const match = field.exec(csv);
    if (!match) return false;
    const value = match[1] === undefined ? match[2] : match[1].replace(/""/g, '"');
    if (/^[\t\r\n]|^[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]*[=+\-@＝＋－＠]/u.test(value))
      return false;
    // A4 permits absent contacts and prefixes formula-like masked values with an apostrophe.
    if (
      value &&
      columns[column] === 'contact_name_masked' &&
      !/^'?(\S\*{3})( \S\*{3})*$/u.test(value)
    )
      return false;
    if (
      value &&
      columns[column].endsWith('phone_masked') &&
      !/^'?(?:\*{3}|.{3}\*{4}.{3}|.\*{1,4}.?@[^@]+)$/s.test(value)
    )
      return false;
    if (column === 0 && !remaining.delete(value)) return false;
    column++;
    const endOfRecord = match[3] === '\r\n';
    if (endOfRecord !== (column === columns.length)) return false;
    if (endOfRecord) column = 0;
  }
  return column === 0 && remaining.size === 0;
}
