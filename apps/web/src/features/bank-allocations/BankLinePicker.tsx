'use client';

import { useCallback, useState, type Ref } from 'react';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { formatVietnamTime } from '@/features/tracking/timestamp';
import {
  bankChoices,
  businessLabel,
  statementPage,
  usePickerRead,
  type BankChoice,
  type PickerContext,
} from './picker-data';
import {
  ChoiceField,
  INPUT,
  PickerPaging,
  ReadState,
  TechnicalField,
  type PickerFieldProps,
} from './AllocationPickerField';

export type LineSelection = {
  id: string;
  choice?: BankChoice;
  reference?: string | null;
  remaining?: number;
};

function labelOf(row: BankChoice) {
  const ref = row.reference ? businessLabel(row.reference) : 'Giao dịch nhận tiền';
  const posted = row.postedAt ? ` · ${formatVietnamTime(row.postedAt)}` : '';
  return `${ref}${posted} · ${formatVnd(row.amount)} · Còn ${formatVnd(row.remaining)}`;
}

export function BankLinePicker({
  context,
  creation,
  value,
  onChange,
  controlRef,
  revision,
  ...props
}: PickerFieldProps & {
  context: PickerContext;
  creation: boolean;
  value: LineSelection;
  onChange: (value: LineSelection) => void;
  controlRef: Ref<HTMLSelectElement>;
  revision: number;
}) {
  const { token } = context;
  const [importId, setImportId] = useState('');
  const [imports, setImports] = useState<(string | null)[]>([null]);
  const [lines, setLines] = useState<(string | null)[]>([null]);
  const importCursor = imports.at(-1) ?? null;
  const lineCursor = lines.at(-1) ?? null;
  const loadImports = useCallback(
    (s: AbortSignal) => statementPage(token, importCursor, s),
    [token, importCursor]
  );
  const loadLines = useCallback(
    (s: AbortSignal) => bankChoices(token, importId, lineCursor, creation, s),
    [token, importId, lineCursor, creation]
  );
  const importRead = usePickerRead(context, importCursor ?? 'first', loadImports);
  const lineRead = usePickerRead(
    context,
    importId ? JSON.stringify([importId, lineCursor, revision]) : null,
    loadLines
  );
  const imported =
    importRead.answer && 'value' in importRead.answer ? importRead.answer.value : null;
  const page = lineRead.answer && 'value' in lineRead.answer ? lineRead.answer.value : null;
  const options = page?.choices.map((row) => ({ id: row.id, label: labelOf(row) })) ?? [];
  if (value.id && !options.some((row) => row.id === value.id))
    options.push({
      id: value.id,
      label: value.choice
        ? labelOf(value.choice)
        : value.reference
          ? businessLabel(value.reference)
          : 'Giao dịch đã chọn',
    });
  const statementOptions = [...(imported?.options ?? [])];
  if (importId && !statementOptions.some((row) => row.id === importId))
    statementOptions.push({ id: importId, label: 'Sao kê đã chọn' });

  return (
    <div className="grid min-w-0 gap-2">
      <ChoiceField
        id={`${props.id}-statement`}
        label="Tệp sao kê ngân hàng"
        value={importId}
        choices={statementOptions}
        placeholder="Chọn tệp sao kê"
        disabled={props.disabled || !imported}
        onChange={(id) => {
          setImportId(id);
          setLines([null]);
          onChange({ id: '' });
        }}
      />
      <ReadState state={importRead} disabled={props.disabled} />
      <PickerPaging
        disabled={props.disabled}
        previous={imports.length > 1 ? () => setImports(imports.slice(0, -1)) : undefined}
        next={imported?.next ? () => setImports([...imports, imported.next]) : undefined}
      />
      <ChoiceField
        {...props}
        controlRef={controlRef}
        label={creation ? 'Giao dịch nhận tiền' : 'Giao dịch cần xem'}
        value={value.id}
        choices={options}
        placeholder="Chọn giao dịch"
        onChange={(id) => {
          const choice = page?.choices.find((row) => row.id === id);
          onChange(choice ? { id, choice, remaining: choice.remaining } : { id });
        }}
      />
      <ReadState state={lineRead} enabled={!!importId} disabled={props.disabled} />
      {page && !page.choices.length && (
        <p className="text-meta" role="status">
          Trang này không có giao dịch khả dụng.
        </p>
      )}
      {page?.unresolved && (
        <p className="text-meta">
          Giao dịch chưa có liên kết không xuất hiện trong danh sách chọn.
        </p>
      )}
      {page?.truncated && <p className="text-meta">Danh sách khớp tham chiếu chưa đầy đủ.</p>}
      <PickerPaging
        disabled={props.disabled}
        previous={lines.length > 1 ? () => setLines(lines.slice(0, -1)) : undefined}
        next={page?.next ? () => setLines([...lines, page.next]) : undefined}
      />
      <TechnicalField>
        <p>
          Danh sách chỉ hiện giao dịch đã có liên kết xác định dòng sao kê. Nếu không thấy giao
          dịch, liên hệ hỗ trợ hoặc dùng mã dòng do hỗ trợ cung cấp.
        </p>
        <label htmlFor={`${props.id}-technical`}>Mã dòng sao kê</label>
        <input
          id={`${props.id}-technical`}
          className={INPUT}
          autoComplete="off"
          disabled={props.disabled}
          value={value.choice ? '' : value.id}
          onChange={(event) => onChange({ id: event.target.value.trim() })}
        />
      </TechnicalField>
    </div>
  );
}
