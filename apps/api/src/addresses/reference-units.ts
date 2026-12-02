/**
 * Minimal administrative reference seed for FEAT-ADR-01 Slice A1 (decision D2 in the Work Item).
 * Province codes follow the national GSO numbering. District and ward codes are seed values that
 * the provenance-checked dataset import (Slice A3) replaces, so A1 never persists any code.
 */
export type UnitLevel = 'PROVINCE' | 'DISTRICT' | 'WARD';

export interface ReferenceUnit {
  code: string;
  level: UnitLevel;
  /** Unit type as written in the official name, e.g. "Thành phố", "Quận", "Phường". */
  type: string;
  /** Name without the unit type, e.g. "Bến Nghé", "1". */
  name: string;
  /** Code of the parent unit. A ward may sit under a district or directly under a province. */
  parent: string | null;
  /** Common informal spellings, compared after folding. */
  aliases?: readonly string[];
}

export const REFERENCE_VERSION = 'A1-SEED-1';

const unit = (
  code: string,
  level: UnitLevel,
  type: string,
  name: string,
  parent: string | null,
  aliases?: readonly string[]
): ReferenceUnit => ({ code, level, type, name, parent, aliases });

export const REFERENCE_UNITS: readonly ReferenceUnit[] = [
  unit('01', 'PROVINCE', 'Thành phố', 'Hà Nội', null, ['hn', 'hanoi']),
  unit('48', 'PROVINCE', 'Thành phố', 'Đà Nẵng', null, ['danang']),
  unit('79', 'PROVINCE', 'Thành phố', 'Hồ Chí Minh', null, [
    'hcm',
    'tphcm',
    'hcmc',
    'sai gon',
    'sg',
  ]),
  unit('001', 'DISTRICT', 'Quận', 'Ba Đình', '01'),
  unit('002', 'DISTRICT', 'Quận', 'Hoàn Kiếm', '01'),
  unit('492', 'DISTRICT', 'Quận', 'Hải Châu', '48'),
  unit('760', 'DISTRICT', 'Quận', '1', '79'),
  unit('770', 'DISTRICT', 'Quận', '3', '79'),
  unit('774', 'DISTRICT', 'Quận', '5', '79'),
  unit('783', 'DISTRICT', 'Huyện', 'Củ Chi', '79'),
  unit('00001', 'WARD', 'Phường', 'Phúc Xá', '001'),
  unit('00004', 'WARD', 'Phường', 'Trúc Bạch', '001'),
  unit('26740', 'WARD', 'Phường', 'Bến Nghé', '760'),
  unit('26743', 'WARD', 'Phường', 'Bến Thành', '760'),
  unit('27142', 'WARD', 'Phường', '2', '770'),
  unit('27310', 'WARD', 'Phường', '2', '774'),
  unit('27496', 'WARD', 'Thị trấn', 'Củ Chi', '783'),
];
