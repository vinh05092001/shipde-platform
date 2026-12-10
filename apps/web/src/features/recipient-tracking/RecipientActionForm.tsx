'use client';

import type { RecipientActionRequest, RecipientActionResponse } from '@shipde/contracts';
import { CalendarDays } from 'lucide-react';
import { type FormEvent, useRef, useState } from 'react';
import { SectionCard } from '@/components/ui/SectionCard';

const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const dayMs = 86_400_000;
const vietnamOffsetMs = 25_200_000;

type ActionType = RecipientActionRequest['type'];
type Command = { key: string; body: RecipientActionRequest };

const refusal = {
  UNSUPPORTED: 'Hãng vận chuyển chưa hỗ trợ yêu cầu này.',
  PARTNER_CONFIRMATION_REQUIRED: 'Hãng vận chuyển cần xác nhận. Hãy liên hệ nơi gửi hàng.',
  SHIPMENT_NOT_ACTIONABLE: 'Vận đơn hiện không còn nhận yêu cầu giao hàng.',
  ACTION_LIMIT_REACHED: 'Liên kết này đã đạt giới hạn gửi yêu cầu.',
  OUT_OF_RANGE: 'Chọn ngày từ ngày mai đến 7 ngày tới theo giờ Việt Nam.',
  VALIDATION_ERROR: 'Kiểm tra thông tin giao hàng rồi gửi lại.',
  IDEMPOTENCY_CONFLICT: 'Yêu cầu trùng với một lần gửi trước. Kiểm tra lại trước khi gửi mới.',
} as const;

function dateBound(days: number) {
  return new Date(Date.now() + vietnamOffsetMs + days * dayMs).toISOString().slice(0, 10);
}

export function RecipientActionForm({
  token,
  onExpired,
}: {
  token: string;
  onExpired: () => void;
}) {
  const [type, setType] = useState<ActionType>('RESCHEDULE');
  const [date, setDate] = useState('');
  const [instructions, setInstructions] = useState('');
  const [pending, setPending] = useState<Command | null>(null);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; success?: boolean } | null>(null);
  const inFlight = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;

    let command = pending;
    if (!command) {
      const note = instructions.trim().normalize('NFC');
      if (type === 'RESCHEDULE' && (!date || date < dateBound(1) || date > dateBound(7))) {
        setFeedback({ text: refusal.OUT_OF_RANGE });
        return;
      }
      if (
        type === 'DELIVERY_INSTRUCTIONS' &&
        (!note || Array.from(note).length > 200 || /\p{Cc}/u.test(note))
      ) {
        setFeedback({ text: 'Nhập ghi chú từ 1 đến 200 ký tự.' });
        return;
      }
      const body: RecipientActionRequest =
        type === 'RESCHEDULE' ? { type, delivery_date: date } : { type, instructions: note };
      command = { key: crypto.randomUUID(), body };
      setPending(command);
    }

    inFlight.current = true;
    setSending(true);
    setFeedback(null);
    try {
      const response = await fetch(api + '/api/v1/recipient-tracking/' + token + '/actions', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': command.key },
        body: JSON.stringify(command.body),
      });
      if (response.status === 404) {
        onExpired();
        return;
      }
      if (response.status === 200 || response.status === 201) {
        const { data } = (await response.json()) as RecipientActionResponse;
        if (
          data?.status !== 'RECORDED' ||
          data.type !== command.body.type ||
          (command.body.type === 'RESCHEDULE' && data.delivery_date !== command.body.delivery_date)
        ) {
          throw new Error('Invalid action response');
        }
        setPending(null);
        setDate('');
        setInstructions('');
        setFeedback({ success: true, text: 'Đã ghi nhận yêu cầu. Hãng vận chuyển chưa xác nhận.' });
        return;
      }
      if (response.status === 429) {
        setFeedback({ text: 'Đã gửi quá nhiều lần. Vui lòng đợi rồi thử lại.' });
        return;
      }
      const body: { error?: { code?: unknown } } = await response.json();
      const code = body.error?.code;
      if (typeof code === 'string' && Object.hasOwn(refusal, code)) {
        setPending(null);
        setFeedback({ text: refusal[code as keyof typeof refusal] });
        return;
      }
      throw new Error('Action response unavailable');
    } catch {
      setFeedback({ text: 'Chưa xác nhận được kết quả. Thử gửi lại yêu cầu này.' });
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return (
    <SectionCard title="Yêu cầu giao" icon={CalendarDays}>
      <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
        <fieldset disabled={pending !== null} className="grid min-w-0 gap-4">
          <label className="grid gap-1.5 text-sm font-medium">
            Loại yêu cầu
            <select
              className="modern-input w-full"
              value={type}
              onChange={(event) => {
                setType(event.target.value as ActionType);
                setFeedback(null);
              }}
            >
              <option value="RESCHEDULE">Đổi ngày giao</option>
              <option value="DELIVERY_INSTRUCTIONS">Gửi ghi chú</option>
            </select>
          </label>
          {type === 'RESCHEDULE' ? (
            <label className="grid gap-1.5 text-sm font-medium">
              Ngày giao mới
              <input
                className="modern-input w-full min-w-0"
                type="date"
                min={dateBound(1)}
                max={dateBound(7)}
                required
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </label>
          ) : (
            <label className="grid gap-1.5 text-sm font-medium">
              Lời nhắn
              <input
                className="modern-input w-full min-w-0"
                required
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
              />
            </label>
          )}
        </fieldset>
        {feedback && (
          <p
            role={feedback.success ? 'status' : 'alert'}
            className={
              feedback.success
                ? 'rounded-lg bg-(--status-ok-bg) p-3 text-sm text-(--status-ok-text)'
                : 'rounded-lg bg-(--status-risk-bg) p-3 text-sm text-(--status-risk-text)'
            }
          >
            {feedback.text}
          </p>
        )}
        <div>
          <button className="btn-primary" type="submit" disabled={sending}>
            {sending ? 'Đang gửi…' : pending ? 'Thử gửi lại' : 'Gửi yêu cầu'}
          </button>
        </div>
      </form>
    </SectionCard>
  );
}
