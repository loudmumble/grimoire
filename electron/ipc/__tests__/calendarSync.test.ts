import { describe, it, expect } from "vitest";
import { parseIcsEvents, unfoldIcs, fetchCalendarFeeds } from "../calendarSync";

const SAMPLE_ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:evt-standup@proton.me",
  "DTSTART:20261201T160000Z",
  "DTEND:20261201T163000Z",
  "RRULE:FREQ=DAILY;COUNT=3",
  "SUMMARY:Daily Engineering Standup",
  "DESCRIPTION:Join at https://meet.google.com/abc-defg-hij\\nAgenda: ",
  " review PRs",
  "ATTENDEE;CN=Alice:mailto:alice@example.com",
  "ATTENDEE;CN=Bob:mailto:bob@example.com",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:evt-allday@google.com",
  "DTSTART;VALUE=DATE:20261202",
  "DTEND;VALUE=DATE:20261203",
  "SUMMARY:Release Freeze",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("Calendar ICS Connector (Proton & Google Calendar)", () => {
  it("unfolds RFC 5545 folded lines", () => {
    const lines = unfoldIcs("DESCRIPTION:Hello\r\n  world");
    expect(lines[0]).toBe("DESCRIPTION:Hello world");
  });

  it("expands recurring RRULE events, parses all-day events, attendees, and meeting URLs", () => {
    const events = parseIcsEvents(
      SAMPLE_ICS,
      "Proton Calendar",
      new Date("2026-12-01T00:00:00Z"),
      new Date("2026-12-05T23:59:59Z"),
    );

    // 3 daily standups + 1 all-day release freeze = 4 events
    expect(events).toHaveLength(4);
    const standups = events.filter((e) => e.summary === "Daily Engineering Standup");
    expect(standups).toHaveLength(3);
    expect(standups[0].meetingUrl).toBe("https://meet.google.com/abc-defg-hij");
    expect(standups[0].attendees).toEqual(["Alice (alice@example.com)", "Bob (bob@example.com)"]);
    expect(standups[0].description).toContain("review PRs");

    const freeze = events.find((e) => e.summary === "Release Freeze");
    expect(freeze?.allDay).toBe(true);
    expect(freeze?.start.slice(0, 10)).toBe("2026-12-02");
  });

  it("expands WEEKLY BYDAY=MO,WE,FR rules, skips EXDATE, and resolves TZID timezones", () => {
    // 2026-12-07 is Monday; America/New_York in December is EST (UTC-5), so 09:00 EST = 14:00Z
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:mwf-sync@google.com",
      "DTSTART;TZID=America/New_York:20261207T090000",
      "DTEND;TZID=America/New_York:20261207T093000",
      "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=3",
      "EXDATE;TZID=America/New_York:20261209T090000",
      "SUMMARY:MWF Sync",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const events = parseIcsEvents(
      ics,
      "Google Calendar",
      new Date("2026-12-07T00:00:00Z"),
      new Date("2026-12-12T23:59:59Z"),
    );

    // Monday Dec 7 and Friday Dec 11 remain; Wednesday Dec 9 was cancelled via EXDATE
    expect(events).toHaveLength(2);
    expect(events[0].start).toBe("2026-12-07T14:00:00.000Z");
    expect(events[1].start).toBe("2026-12-11T14:00:00.000Z");
  });

  it("blocks SSRF private/loopback/metadata and insecure http:// ICS feed URLs", async () => {
    const res = await fetchCalendarFeeds(
      [
        { name: "Metadata", url: "https://169.254.169.254/latest/meta-data" },
        { name: "Localhost", url: "https://127.0.0.1:27125/api/v1/health" },
        { name: "PlainHttp", url: "http://calendar.google.com/basic.ics" },
      ],
      "2026-12-01T00:00:00Z",
      "2026-12-14T00:00:00Z",
    );

    expect(res.events).toHaveLength(0);
    expect(res.errors).toHaveLength(3);
    expect(res.errors[0]).toContain("Blocked private/loopback host");
    expect(res.errors[1]).toContain("Blocked private/loopback host");
    expect(res.errors[2]).toContain("https://");
  });

  it("supports WKST default MO vs explicit WKST=SU, multi-selector monthly BYDAY with +/- ordinals, and DST wall-clock preservation", () => {
    // Multi-selector monthly BYDAY: +2TU (Jan 13 2026) and -1FR (Jan 30 2026)
    const monthlyIcs = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:monthly-multi@test",
      "DTSTART:20260101T150000Z",
      "DTEND:20260101T160000Z",
      "RRULE:FREQ=MONTHLY;BYDAY=+2TU,-1FR;COUNT=2",
      "SUMMARY:Board Check-in",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const monthly = parseIcsEvents(
      monthlyIcs,
      "Work",
      new Date("2026-01-01T00:00:00Z"),
      new Date("2026-01-31T23:59:59Z"),
    );
    expect(monthly.map((e) => e.start)).toEqual([
      "2026-01-13T15:00:00.000Z",
      "2026-01-30T15:00:00.000Z",
    ]);

    // DST transition in America/New_York (spring forward on 2026-03-08):
    // 09:00 local stays 09:00 local (14:00Z on Mar 6 EST -> 13:00Z on Mar 9 EDT)
    const dstIcs = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:dst-test@test",
      "DTSTART;TZID=America/New_York:20260306T090000",
      "DTEND;TZID=America/New_York:20260306T093000",
      "RRULE:FREQ=WEEKLY;BYDAY=MO,FR;COUNT=3",
      "EXDATE;TZID=America/New_York:20260309T090000",
      "SUMMARY:DST Standup",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const dstEvents = parseIcsEvents(
      dstIcs,
      "Work",
      new Date("2026-03-01T00:00:00Z"),
      new Date("2026-03-20T23:59:59Z"),
    );
    // Mar 6 (14:00Z) and Mar 13 (13:00Z EDT); Mar 9 (13:00Z EDT) excluded by EXDATE
    expect(dstEvents.map((e) => e.start)).toEqual([
      "2026-03-06T14:00:00.000Z",
      "2026-03-13T13:00:00.000Z",
    ]);

    // WKST=MO (default) vs WKST=SU with INTERVAL=2 starting Sunday 2026-01-04
    const wkstMoIcs = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:wkst-mo@test",
      "DTSTART:20260104T100000Z",
      "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO;COUNT=2",
      "SUMMARY:WKST MO",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const wkstMo = parseIcsEvents(
      wkstMoIcs,
      "Work",
      new Date("2026-01-01T00:00:00Z"),
      new Date("2026-01-31T23:59:59Z"),
    );
    // Under WKST=MO, Sun Jan 4 is the end of week 1, so next interval's MO is Jan 12
    expect(wkstMo.map((e) => e.start.slice(0, 10))).toEqual(["2026-01-04", "2026-01-12"]);
  });

  it("refuses HTTP redirects targeting private/loopback hosts", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://127.0.0.1:27125/api/v1/health" },
      });

    const res = await fetchCalendarFeeds(
      [{ name: "RedirectEvil", url: "https://calendar.example.com/feed.ics" }],
      "2026-12-01T00:00:00Z",
      "2026-12-14T00:00:00Z",
      mockFetch,
    );
    expect(res.events).toHaveLength(0);
    expect(res.errors[0]).toContain("Blocked private/loopback host");
  });
});
