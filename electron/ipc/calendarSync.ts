/**
 * Calendar Connector (Proton Calendar + Google Calendar + any RFC 5545 .ics feed).
 *
 * Parses private ICS/iCal feed URLs (stored encrypted in OS keychain via safeStorage),
 * expands recurring DAILY/WEEKLY/MONTHLY/YEARLY RRULEs (with WKST, BYDAY, EXDATE,
 * and TZID timezone handling across DST transitions), extracts meeting links
 * (Zoom, Google Meet, Microsoft Teams), and scaffolds structured Meeting Notes.
 */

import { ipcMain } from "electron";
import { assertAllowedVault } from "./pathRegistry";
import { safeExternalFetch } from "./urlGuard";
import { writeIngestedPayload } from "./webhookServer";

export interface CalendarEvent {
  uid: string;
  calendarName: string;
  summary: string;
  description: string;
  location: string;
  start: string; // ISO string
  end: string; // ISO string
  allDay: boolean;
  attendees: string[];
  meetingUrl?: string;
}

interface ParsedIcsDate {
  date: Date;
  allDay: boolean;
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number;
  minute: number;
  second: number;
  tzid: string | null; // "UTC", IANA zone, or null (floating local)
}

const MAX_ICS_BYTES = 10 * 1024 * 1024; // 10 MiB
const MEETING_URL_RE = /https?:\/\/(?:[\w-]+\.)?(?:zoom\.us\/j\/[\w?=&-]+|meet\.google\.com\/[a-z0-9-]+|teams\.microsoft\.com\/l\/meetup-join\/[^\s<>"]+|meet\.jit\.si\/[^\s<>"]+)/i;

const WINDOWS_TZ_MAP: Record<string, string> = {
  "eastern standard time": "America/New_York",
  "central standard time": "America/Chicago",
  "mountain standard time": "America/Denver",
  "pacific standard time": "America/Los_Angeles",
  "alaskan standard time": "America/Anchorage",
  "hawaiian standard time": "Pacific/Honolulu",
  "gmt standard time": "Europe/London",
  "w. europe standard time": "Europe/Berlin",
  "central europe standard time": "Europe/Budapest",
  "central european standard time": "Europe/Paris",
  "tokyo standard time": "Asia/Tokyo",
  "aus eastern standard time": "Australia/Sydney",
  "india standard time": "Asia/Kolkata",
  utc: "UTC",
};

const ICS_DAY_TO_DOW: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

function unescapeIcsText(val: string): string {
  return val
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();
}

/** Unfold RFC 5545 folded lines (CRLF/LF followed by a single space or tab). */
export function unfoldIcs(raw: string): string[] {
  const unfolded = raw.replace(/\r?\n[ \t]/g, "");
  return unfolded.split(/\r?\n/);
}

function resolveIanaTz(rawTz: string): string | null {
  const cleaned = rawTz.replace(/^"|"$/g, "").trim();
  if (!cleaned) return null;
  const mapped = WINDOWS_TZ_MAP[cleaned.toLowerCase()] ?? cleaned;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: mapped });
    return mapped;
  } catch {
    return null;
  }
}

/**
 * Convert a wall-clock timestamp `(yr, mo, dy, hr, mn, sc)` in an IANA timezone
 * into the exact UTC `Date`. Detects nonexistent local times (spring-forward
 * DST gaps) and applies the pre-gap offset instead of shifting backward.
 */
const tzFormatterCache = new Map<string, Intl.DateTimeFormat>();
function getTzFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = tzFormatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    tzFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

function zonedWallClockToUtc(
  yr: number,
  mo: number,
  dy: number,
  hr: number,
  mn: number,
  sc: number,
  timeZone: string,
): Date {
  const utcGuessMs = Date.UTC(yr, mo - 1, dy, hr, mn, sc);
  const fmt = getTzFormatter(timeZone);
  const wallMsAt = (ms: number): number => {
    const map: Record<string, number> = {};
    for (const p of fmt.formatToParts(new Date(ms))) {
      if (p.type !== "literal") map[p.type] = Number(p.value);
    }
    return Date.UTC(
      map.year ?? yr,
      (map.month ?? mo) - 1,
      map.day ?? dy,
      map.hour ?? hr,
      map.minute ?? mn,
      map.second ?? sc,
    );
  };

  const offset1 = wallMsAt(utcGuessMs) - utcGuessMs;
  const pass1 = utcGuessMs - offset1;
  const offset2 = wallMsAt(pass1) - pass1;
  if (offset1 === offset2) {
    return new Date(utcGuessMs - offset2);
  }

  // Check if pass2 lands on the exact requested wall-clock time.
  // If not, the requested local time falls in a DST spring-forward gap:
  // use the pre-gap offset (`offset1`) per RFC 5545 guidance.
  const pass2 = utcGuessMs - offset2;
  if (wallMsAt(pass2) === utcGuessMs) {
    return new Date(pass2);
  }
  // Probe slightly before the gap to get the pre-gap offset reliably
  const preGapOffset = wallMsAt(utcGuessMs - 3_600_000) - (utcGuessMs - 3_600_000);
  return new Date(utcGuessMs - preGapOffset);
}

function wallClockToDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  tzid: string | null,
  allDay: boolean,
): Date {
  if (allDay || tzid === "UTC") {
    return new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  }
  if (tzid) {
    return zonedWallClockToUtc(year, month, day, hour, minute, second, tzid);
  }
  return new Date(year, month - 1, day, hour, minute, second);
}

function parseIcsDate(rawVal: string, params: string): ParsedIcsDate | null {
  const v = rawVal.trim();
  const isDateOnly = params.toUpperCase().includes("VALUE=DATE") || /^\d{8}$/.test(v);
  if (isDateOnly) {
    const m = v.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    return {
      date: new Date(Date.UTC(year, month - 1, day)),
      allDay: true,
      year,
      month,
      day,
      hour: 0,
      minute: 0,
      second: 0,
      tzid: "UTC",
    };
  }
  const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const z = m[7];

  if (z) {
    return {
      date: new Date(Date.UTC(year, month - 1, day, hour, minute, second)),
      allDay: false,
      year,
      month,
      day,
      hour,
      minute,
      second,
      tzid: "UTC",
    };
  }
  const tzMatch = params.match(/TZID=([^;:]+)/i);
  const iana = tzMatch ? resolveIanaTz(tzMatch[1]) : null;
  return {
    date: wallClockToDate(year, month, day, hour, minute, second, iana, false),
    allDay: false,
    year,
    month,
    day,
    hour,
    minute,
    second,
    tzid: iana,
  };
}

function addCalendarDays(y: number, m: number, d: number, delta: number): { year: number; month: number; day: number } {
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}

function calendarDow(y: number, m: number, d: number): number {
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function daysInCalendarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function expandRrule(
  base: ParsedIcsDate,
  durationMs: number,
  rrule: string,
  windowStartMs: number,
  windowEndMs: number,
): Date[] {
  const parts: Record<string, string> = {};
  for (const kv of rrule.split(";")) {
    const [k, v] = kv.split("=");
    if (k && v) parts[k.toUpperCase()] = v.toUpperCase();
  }
  const freq = parts["FREQ"];
  if (!freq) return [base.date];

  const interval = Math.max(1, parseInt(parts["INTERVAL"] || "1", 10) || 1);
  const hasCount = Boolean(parts["COUNT"]);
  const countLimit = hasCount ? Math.max(1, parseInt(parts["COUNT"], 10)) : Number.POSITIVE_INFINITY;
  let untilMs = windowEndMs;
  if (parts["UNTIL"]) {
    const parsedUntil = parseIcsDate(parts["UNTIL"], "");
    if (parsedUntil) untilMs = Math.min(untilMs, parsedUntil.date.getTime());
  }

  // RFC 5545: default WKST is Monday (MO)
  const wkstDow = ICS_DAY_TO_DOW[parts["WKST"] ?? "MO"] ?? 1;

  const byDayRaw = parts["BYDAY"]
    ? parts["BYDAY"].split(",").map((s) => s.trim()).filter(Boolean)
    : [];

  const baseMs = base.date.getTime();
  const out: Date[] = [];
  const makeOcc = (y: number, m: number, d: number): Date =>
    wallClockToDate(y, m, d, base.hour, base.minute, base.second, base.tzid, base.allDay);

  // WEEKLY with BYDAY (respects WKST, DTSTART timezone wall-clock, and explicit COUNT)
  if (freq === "WEEKLY" && byDayRaw.length > 0) {
    const targetDows = Array.from(
      new Set(
        byDayRaw
          .map((token) => ICS_DAY_TO_DOW[token.slice(-2)])
          .filter((d): d is number => d !== undefined),
      ),
    );
    // Order target weekdays relative to WKST
    const orderedOffsets = targetDows
      .map((dow) => (dow - wkstDow + 7) % 7)
      .sort((a, b) => a - b);

    if (orderedOffsets.length > 0) {
      const baseDow = calendarDow(base.year, base.month, base.day);
      const daysSinceWkst = (baseDow - wkstDow + 7) % 7;
      let weekStart = addCalendarDays(base.year, base.month, base.day, -daysSinceWkst);
      let emitted = 0;

      // Safety upper bound only to prevent pathological infinite loops
      for (let w = 0; w < 100_000 && emitted < countLimit; w++) {
        const weekStartDate = makeOcc(weekStart.year, weekStart.month, weekStart.day);
        if (weekStartDate.getTime() > untilMs + 8 * 86_400_000) break;

        for (const offset of orderedOffsets) {
          const dayCal = addCalendarDays(weekStart.year, weekStart.month, weekStart.day, offset);
          const cand = makeOcc(dayCal.year, dayCal.month, dayCal.day);
          const ms = cand.getTime();
          if (ms < baseMs) continue;
          if (ms > untilMs) {
            emitted = countLimit;
            break;
          }
          emitted++;
          if (ms + durationMs >= windowStartMs && ms <= windowEndMs) {
            out.push(cand);
          }
          if (emitted >= countLimit) break;
        }
        weekStart = addCalendarDays(weekStart.year, weekStart.month, weekStart.day, 7 * interval);
      }
      return out;
    }
  }

  // MONTHLY with BYDAY (supports multiple selectors & optional +/- ordinal, e.g. +2TU,-1FR or MO,WE)
  if (freq === "MONTHLY" && byDayRaw.length > 0) {
    const selectors: Array<{ ord: number | null; dow: number }> = [];
    for (const token of byDayRaw) {
      const m = token.match(/^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/);
      if (!m) continue;
      const ord = m[1] ? parseInt(m[1], 10) : null;
      const dow = ICS_DAY_TO_DOW[m[2]];
      if (dow !== undefined && (ord === null || ord !== 0)) {
        selectors.push({ ord, dow });
      }
    }

    if (selectors.length > 0) {
      let year = base.year;
      let month = base.month; // 1-12
      let emitted = 0;

      for (let step = 0; step < 24_000 && emitted < countLimit; step++) {
        const monthStartDate = makeOcc(year, month, 1);
        if (monthStartDate.getTime() > untilMs + 32 * 86_400_000) break;

        const dim = daysInCalendarMonth(year, month);
        const daySet = new Set<number>();

        for (const sel of selectors) {
          const matchingDays: number[] = [];
          for (let d = 1; d <= dim; d++) {
            if (calendarDow(year, month, d) === sel.dow) matchingDays.push(d);
          }
          if (sel.ord === null) {
            for (const d of matchingDays) daySet.add(d);
          } else {
            const idx = sel.ord > 0 ? sel.ord - 1 : matchingDays.length + sel.ord;
            const picked = matchingDays[idx];
            if (picked !== undefined) daySet.add(picked);
          }
        }

        const sortedDays = Array.from(daySet).sort((a, b) => a - b);
        for (const d of sortedDays) {
          const cand = makeOcc(year, month, d);
          const ms = cand.getTime();
          if (ms < baseMs) continue;
          if (ms > untilMs) {
            emitted = countLimit;
            break;
          }
          emitted++;
          if (ms + durationMs >= windowStartMs && ms <= windowEndMs) {
            out.push(cand);
          }
          if (emitted >= countLimit) break;
        }

        const totalMonths = (year * 12 + (month - 1)) + interval;
        year = Math.floor(totalMonths / 12);
        month = (totalMonths % 12) + 1;
      }
      return out;
    }
  }

  // Standard DAILY / WEEKLY / MONTHLY / YEARLY stepping in DTSTART local calendar
  let curYear = base.year;
  let curMonth = base.month;
  let curDay = base.day;
  let emitted = 0;

  for (let i = 0; i < 100_000 && emitted < countLimit; i++) {
    const dim = daysInCalendarMonth(curYear, curMonth);
    const validDay = curDay <= dim;
    if (validDay) {
      const cand = makeOcc(curYear, curMonth, curDay);
      const ms = cand.getTime();
      if (ms > untilMs) break;
      emitted++;
      if (ms + durationMs >= windowStartMs && ms <= windowEndMs) {
        out.push(cand);
      }
    }

    if (freq === "DAILY") {
      const next = addCalendarDays(curYear, curMonth, curDay, interval);
      curYear = next.year;
      curMonth = next.month;
      curDay = next.day;
    } else if (freq === "WEEKLY") {
      const next = addCalendarDays(curYear, curMonth, curDay, 7 * interval);
      curYear = next.year;
      curMonth = next.month;
      curDay = next.day;
    } else if (freq === "MONTHLY") {
      const totalMonths = (curYear * 12 + (curMonth - 1)) + interval;
      curYear = Math.floor(totalMonths / 12);
      curMonth = (totalMonths % 12) + 1;
    } else if (freq === "YEARLY") {
      curYear += interval;
    } else {
      break;
    }
  }
  return out;
}

export function parseIcsEvents(
  rawIcs: string,
  calendarName: string,
  windowStart: Date,
  windowEnd: Date,
): CalendarEvent[] {
  const lines = unfoldIcs(rawIcs);
  const events: CalendarEvent[] = [];
  const wStart = windowStart.getTime();
  const wEnd = windowEnd.getTime();

  let inEvent = false;
  let uid = "";
  let summary = "";
  let description = "";
  let location = "";
  let rrule = "";
  let startParsed: ParsedIcsDate | null = null;
  let endParsed: ParsedIcsDate | null = null;
  let attendees: string[] = [];
  let exdates: Set<number> = new Set();
  let exdateDays: Set<string> = new Set();

  const flush = () => {
    if (!startParsed) return;
    const durationMs = endParsed
      ? Math.max(0, endParsed.date.getTime() - startParsed.date.getTime())
      : startParsed.allDay
        ? 86_400_000
        : 3_600_000;

    const occurrences = rrule
      ? expandRrule(startParsed, durationMs, rrule, wStart, wEnd)
      : startParsed.date.getTime() + durationMs >= wStart && startParsed.date.getTime() <= wEnd
        ? [startParsed.date]
        : [];

    const combinedText = `${location}\n${description}`;
    const urlMatch = combinedText.match(MEETING_URL_RE);
    const meetingUrl = urlMatch ? urlMatch[0] : undefined;

    for (const occStart of occurrences) {
      const occMs = occStart.getTime();
      const occDay = occStart.toISOString().slice(0, 10);
      if (exdates.has(occMs) || exdateDays.has(occDay)) continue;

      const occEnd = new Date(occMs + durationMs);
      events.push({
        uid: rrule ? `${uid || summary}-${occDay}` : uid || `${summary}-${occStart.toISOString()}`,
        calendarName,
        summary: summary || "(No title)",
        description,
        location,
        start: occStart.toISOString(),
        end: occEnd.toISOString(),
        allDay: startParsed.allDay,
        attendees: [...attendees],
        meetingUrl,
      });
    }
  };

  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      inEvent = true;
      uid = "";
      summary = "";
      description = "";
      location = "";
      rrule = "";
      startParsed = null;
      endParsed = null;
      attendees = [];
      exdates = new Set();
      exdateDays = new Set();
      continue;
    }
    if (line === "END:VEVENT") {
      if (inEvent) flush();
      inEvent = false;
      continue;
    }
    if (!inEvent) continue;

    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const left = line.slice(0, colon);
    const val = line.slice(colon + 1);
    const semi = left.indexOf(";");
    const prop = (semi >= 0 ? left.slice(0, semi) : left).toUpperCase();
    const params = semi >= 0 ? left.slice(semi + 1) : "";

    switch (prop) {
      case "UID":
        uid = val.trim();
        break;
      case "SUMMARY":
        summary = unescapeIcsText(val);
        break;
      case "DESCRIPTION":
        description = unescapeIcsText(val);
        break;
      case "LOCATION":
        location = unescapeIcsText(val);
        break;
      case "RRULE":
        rrule = val.trim();
        break;
      case "DTSTART":
        startParsed = parseIcsDate(val, params);
        break;
      case "DTEND":
        endParsed = parseIcsDate(val, params);
        break;
      case "EXDATE": {
        for (const item of val.split(",")) {
          const parsed = parseIcsDate(item, params);
          if (parsed) {
            exdates.add(parsed.date.getTime());
            if (parsed.allDay) exdateDays.add(parsed.date.toISOString().slice(0, 10));
          }
        }
        break;
      }
      case "ATTENDEE": {
        const cn = params.match(/CN=([^;:]+)/i)?.[1]?.replace(/^"|"$/g, "");
        const email = val.replace(/^mailto:/i, "").trim();
        const label = cn ? `${cn} (${email})` : email;
        if (label) attendees.push(label);
        break;
      }
    }
  }

  events.sort((a, b) => a.start.localeCompare(b.start));
  return events;
}

/**
 * Read a Response body as UTF-8 while enforcing a strict byte ceiling.
 * Cancels the underlying stream immediately if `maxBytes` is exceeded.
 */
async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(res.headers?.get?.("content-length") ?? 0);
  if (contentLength > maxBytes) {
    try {
      await res.body?.cancel?.();
    } catch {
      // ignore cancel errors
    }
    throw new Error("ICS feed exceeds 10 MiB safety limit");
  }

  if (!res.body || typeof res.body.getReader !== "function") {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf-8") > maxBytes) {
      throw new Error("ICS feed exceeds 10 MiB safety limit");
    }
    return text;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => { /* ignore */ });
        throw new Error("ICS feed exceeds 10 MiB safety limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks).toString("utf-8");
}

export async function fetchCalendarFeeds(
  feeds: Array<{ name: string; url: string }>,
  startDateIso: string,
  endDateIso: string,
  fetchFn: typeof fetch = fetch,
  allowLocalHttp = false,
): Promise<{ events: CalendarEvent[]; errors: string[] }> {
  const start = new Date(startDateIso);
  const end = new Date(endDateIso);
  const all: CalendarEvent[] = [];
  const errors: string[] = [];

  for (const feed of feeds) {
    const url = (feed.url || "").trim();
    if (!url) continue;
    try {
      const res = await safeExternalFetch(
        url,
        { signal: AbortSignal.timeout(15_000) },
        { allowLocalHttp, fetchFn },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await readBoundedText(res, MAX_ICS_BYTES);
      all.push(...parseIcsEvents(text, feed.name, start, end));
    } catch (err) {
      errors.push(`${feed.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  all.sort((a, b) => a.start.localeCompare(b.start));
  return { events: all, errors };
}

export function registerCalendarHandlers() {
  ipcMain.handle("calendar:fetch-events", async (_event, args: {
    feeds: Array<{ name: string; url: string }>;
    startDate: string;
    endDate: string;
  }) => {
    return fetchCalendarFeeds(args.feeds ?? [], args.startDate, args.endDate);
  });

  ipcMain.handle("calendar:create-meeting-note", async (_event, args: {
    vault: string;
    event: CalendarEvent;
    targetFolder?: string;
  }) => {
    assertAllowedVault(args.vault);
    const ev = args.event;
    const lines: string[] = [];
    lines.push(`**Calendar:** ${ev.calendarName}`);
    lines.push(`**When:** ${ev.allDay ? ev.start.slice(0, 10) + " (All day)" : `${ev.start} → ${ev.end}`}`);
    if (ev.location) lines.push(`**Location:** ${ev.location}`);
    if (ev.meetingUrl) lines.push(`**Meeting Link:** ${ev.meetingUrl}`);
    if (ev.attendees.length > 0) {
      lines.push("", "## Attendees", "", ...ev.attendees.map((a) => `- ${a}`));
    }
    if (ev.description) {
      lines.push("", "## Agenda / Details", "", ev.description);
    }
    lines.push("", "## Action Items", "", "- [ ] ");

    return writeIngestedPayload(
      args.vault,
      {
        id: `cal-${ev.uid}`,
        title: ev.summary,
        source: "calendar",
        folder: args.targetFolder || "Meetings",
        createdAt: ev.start,
        tags: ["meeting", ev.calendarName.toLowerCase().replace(/\s+/g, "-")],
        speakers: ev.attendees,
        content: lines.join("\n"),
      },
      "calendar",
      args.targetFolder || "Meetings",
    );
  });
}
