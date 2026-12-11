'use client';

import { useId, useState } from 'react';
import { coordinatePair, parsePastedCoordinates, type CoordinateDraft } from './location';

export function WarehouseLocationFields({
  value,
  onChange,
  disabled,
}: {
  value: CoordinateDraft;
  onChange: (draft: CoordinateDraft) => void;
  disabled: boolean;
}) {
  const id = useId();
  const [paste, setPaste] = useState('');
  const [pasteError, setPasteError] = useState(false);
  const coordinates = coordinatePair(value);
  const mapHref =
    coordinates?.latitude != null
      ? `https://www.google.com/maps?q=${coordinates.latitude},${coordinates.longitude}`
      : null;

  function applyPaste(text: string) {
    const next = parsePastedCoordinates(text);
    setPasteError(next === null);
    if (next) {
      onChange(next);
      setPaste('');
    }
  }

  return (
    <div
      className="space-y-2 border-t border-(--border-subtle) pt-3"
      role="group"
      aria-labelledby={`${id}-heading`}
    >
      <h3 id={`${id}-heading`} className="text-sm font-semibold">
        Vị trí kho
      </h3>
      {!value.latitude && !value.longitude && <p className="text-sm">Chưa ghim</p>}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          Vĩ độ
          <input
            type="number"
            step="any"
            disabled={disabled}
            className="modern-input w-full"
            value={value.latitude}
            onChange={(event) => onChange({ ...value, latitude: event.target.value })}
          />
        </label>
        <label className="space-y-1 text-sm">
          Kinh độ
          <input
            type="number"
            step="any"
            disabled={disabled}
            className="modern-input w-full"
            value={value.longitude}
            onChange={(event) => onChange({ ...value, longitude: event.target.value })}
          />
        </label>
      </div>
      <label htmlFor={`${id}-paste`} className="block text-sm">
        Dán toạ độ từ Google Maps
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={`${id}-paste`}
          type="text"
          disabled={disabled}
          className="modern-input"
          placeholder="10.97, 106.49"
          value={paste}
          onChange={(event) => {
            setPaste(event.target.value);
            setPasteError(false);
          }}
          onPaste={(event) => {
            event.preventDefault();
            const text = event.clipboardData.getData('text');
            setPaste(text);
            applyPaste(text);
          }}
        />
        <button
          type="button"
          className="btn-secondary"
          disabled={disabled || !paste.trim()}
          onClick={() => applyPaste(paste)}
        >
          Dùng toạ độ
        </button>
      </div>
      {pasteError && (
        <p role="alert" className="text-sm">
          Dán cặp vĩ độ, kinh độ trong phạm vi Việt Nam, ví dụ: 10.97, 106.49.
        </p>
      )}
      {mapHref && (
        <a className="btn-secondary" href={mapHref} target="_blank" rel="noreferrer">
          Mở trên bản đồ
        </a>
      )}
    </div>
  );
}
