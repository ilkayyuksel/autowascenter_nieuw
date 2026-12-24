import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, ChevronRight, Clock, RotateCcw } from "lucide-react";
import {
  AVAILABILITY_WINDOW_DAYS,
  availabilityRequest,
  fetchAvailability,
  type AvailabilityResult,
  type AvailabilitySelection,
} from "@/lib/availability";
import { formatDate } from "@/lib/booking-request";

export const AVAILABILITY_DATA = "availability";

/** Calendar date plus `days` (no time zone involved). */
export function plusDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * F4.16: the API's answer for one selection and one window of dates. Never cached for long: a
 * start time can be taken at any moment, so every visit of the step asks again.
 */
export function useAvailability(
  apiOrigin: string,
  selection: AvailabilitySelection | null,
  from: string,
  enabled: boolean,
  /** F4.17: the signed-in visitor (part of the cache key) and their session token. */
  viewer: { userId: string | null; sessionToken?: (fresh: boolean) => Promise<string | null> } = {
    userId: null,
  },
) {
  const to = from ? plusDays(from, AVAILABILITY_WINDOW_DAYS - 1) : "";
  const body = selection && from ? availabilityRequest(selection, from, to) : null;
  return useQuery<AvailabilityResult>({
    queryKey: [AVAILABILITY_DATA, apiOrigin, viewer.userId, body],
    queryFn: async () => {
      const token = viewer.userId && viewer.sessionToken ? await viewer.sessionToken(false) : null;
      return fetchAvailability(apiOrigin, body!, { sessionToken: token });
    },
    enabled: enabled && body !== null,
    staleTime: 0,
    gcTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

type Props = {
  result: AvailabilityResult | undefined;
  loading: boolean;
  /** First date of the window shown; the API clamps it to today … the booking horizon. */
  windowStart: string;
  today: string;
  onWindow: (from: string) => void;
  date: string;
  slotStart: string;
  onDate: (date: string) => void;
  onSlot: (startAt: string, durationMinutes: number | null) => void;
  onRetry: () => void;
  error?: string | undefined;
  notice?: string | null;
};

const timeFmt = (iso: string) =>
  new Intl.DateTimeFormat("nl-BE", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Brussels",
  }).format(new Date(iso));

const shortDate = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("nl-BE", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

/** Available dates and their start times, exactly as the API calculated them. */
export function SlotPicker(props: Props) {
  const { result, loading } = props;
  if (loading && !result) {
    return (
      <p className="aw-bk-note" role="status" data-testid="availability-loading">
        <Clock size={18} aria-hidden="true" /> Beschikbare tijdstippen worden geladen…
      </p>
    );
  }
  if (!result) return null;
  if (result.kind !== "ok") {
    return (
      <div className="aw-handoff aw-handoff--error" role="alert" data-testid="availability-error">
        <strong>Geen tijdstippen beschikbaar om te tonen.</strong>
        <p>{result.message}</p>
        {result.kind === "unavailable" && (
          <button type="button" className="aw-btn aw-btn--outline" onClick={props.onRetry}>
            <RotateCcw size={16} aria-hidden="true" /> Opnieuw proberen
          </button>
        )}
      </div>
    );
  }
  const data = result.data;
  if (data.status !== "available") {
    return (
      <div className="aw-handoff aw-handoff--error" role="alert" data-testid="planning-unavailable">
        <strong>Online een tijdstip kiezen is voor deze keuze nog niet mogelijk.</strong>
        <p>{data.message}</p>
      </div>
    );
  }
  const day = data.dates.find((d) => d.date === props.date);
  const canBack = props.windowStart > props.today;
  const canForward = data.to < data.latestDate;
  return (
    <div className="aw-bk-slots" data-testid="slot-picker">
      {props.notice && (
        <p className="aw-bk-note aw-bk-note--warn" role="alert" data-testid="slot-notice">
          {props.notice}
        </p>
      )}
      <p className="aw-bk-note">
        <CalendarDays size={18} aria-hidden="true" />
        <span>
          Behandelingsduur: <strong>{data.durationMinutes} minuten</strong>. Je ziet alleen
          starturen waarop de volledige behandeling past.
        </span>
      </p>
      <fieldset className="aw-fieldset">
        <legend>
          Beschikbare datums · {formatDate(data.from)} tot {formatDate(data.to)}
        </legend>
        <div className="aw-bk-slots__nav">
          <button
            type="button"
            className="aw-btn aw-btn--outline"
            disabled={!canBack}
            onClick={() => {
              const back = plusDays(props.windowStart, -AVAILABILITY_WINDOW_DAYS);
              props.onWindow(back < props.today ? props.today : back);
            }}
          >
            <ChevronLeft size={16} aria-hidden="true" /> Vorige weken
          </button>
          <button
            type="button"
            className="aw-btn aw-btn--outline"
            disabled={!canForward}
            onClick={() => props.onWindow(plusDays(data.to, 1))}
          >
            Volgende weken <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
        {data.dates.length === 0 ? (
          <p className="aw-bk-note" data-testid="no-slots">
            In deze periode is er geen enkel startuur vrij voor je behandeling. Bekijk de volgende
            weken of neem contact met ons op.
          </p>
        ) : (
          <div className="aw-bk-dates" id="bk-slot">
            {data.dates.map((d) => (
              <button
                key={d.date}
                type="button"
                className={`aw-bk-date${d.date === props.date ? " is-selected" : ""}`}
                aria-pressed={d.date === props.date}
                onClick={() => props.onDate(d.date)}
              >
                <strong>{shortDate(d.date)}</strong>
                <small>
                  {d.slots.length} {d.slots.length === 1 ? "startuur" : "starturen"}
                </small>
              </button>
            ))}
          </div>
        )}
      </fieldset>
      {day && (
        <fieldset className="aw-fieldset">
          <legend>Startuur op {formatDate(day.date)}</legend>
          <div className="aw-bk-times" data-testid="slot-times">
            {day.slots.map((slot) => (
              <button
                key={slot.startAt}
                type="button"
                className={`aw-bk-time${slot.startAt === props.slotStart ? " is-selected" : ""}`}
                aria-pressed={slot.startAt === props.slotStart}
                onClick={() => props.onSlot(slot.startAt, data.durationMinutes)}
              >
                {slot.time}
                {data.durationMinutes !== null && (
                  <small>
                    {" "}
                    tot{" "}
                    {timeFmt(
                      new Date(
                        Date.parse(slot.startAt) + data.durationMinutes * 60_000,
                      ).toISOString(),
                    )}
                  </small>
                )}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      {props.error && (
        <p className="aw-error" role="alert" id="bk-slot-error">
          {props.error}
        </p>
      )}
    </div>
  );
}
