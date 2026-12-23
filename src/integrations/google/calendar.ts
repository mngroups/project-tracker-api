const SCOPES = [
  "https://www.googleapis.com/auth/calendar.freebusy",
  "https://www.googleapis.com/auth/calendar.events",
  "openid",
  "email",
];
const TIMEOUT_MS = 8000;
const TIME_ZONE = "Asia/Jakarta";

export class GoogleCalendarError extends Error {
  constructor(
    message: string,
    readonly kind: "revoked" | "failed"
  ) {
    super(message);
    this.name = "GoogleCalendarError";
  }
}

export type GoogleCalendarConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetch?: typeof fetch;
};

export type NewEvent = {
  summary: string;
  description: string;
  start: Date;
  end: Date;
  attendeeEmail?: string;
  meet: boolean;
  requestId: string;
};

export function createGoogleCalendar(cfg: GoogleCalendarConfig) {
  const doFetch = cfg.fetch ?? fetch;

  async function call(url: string, init: RequestInit): Promise<Response> {
    try {
      return await doFetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new GoogleCalendarError("Google Calendar tidak dapat dihubungi", "failed");
    }
  }

  async function json<T>(res: Response): Promise<T> {
    if (!res.ok) throw new GoogleCalendarError(`Google Calendar error ${res.status}`, "failed");
    try {
      return (await res.json()) as T;
    } catch {
      throw new GoogleCalendarError("Respons Google Calendar tidak valid", "failed");
    }
  }

  async function token(params: Record<string, string>) {
    const res = await call("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        ...params,
      }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (body.error === "invalid_grant") {
        throw new GoogleCalendarError("Akses Google Calendar dicabut", "revoked");
      }
      throw new GoogleCalendarError(`Google token error ${res.status}`, "failed");
    }
    return json<{ access_token: string; refresh_token?: string; id_token?: string }>(res);
  }

  function authHeaders(accessToken: string) {
    return { authorization: `Bearer ${accessToken}`, "content-type": "application/json" };
  }

  return {
    authUrl(state: string): string {
      const q = new URLSearchParams({
        client_id: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        response_type: "code",
        scope: SCOPES.join(" "),
        access_type: "offline",
        prompt: "consent",
        state,
      });
      return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
    },

    async exchangeCode(code: string): Promise<{ refreshToken: string; email: string }> {
      const t = await token({
        code,
        grant_type: "authorization_code",
        redirect_uri: cfg.redirectUri,
      });
      if (!t.refresh_token || !t.id_token) {
        throw new GoogleCalendarError("Respons Google tidak lengkap", "failed");
      }
      try {
        const payload = JSON.parse(
          Buffer.from(t.id_token.split(".")[1] ?? "", "base64url").toString("utf8")
        ) as { email?: string };
        if (!payload.email) throw new Error("no email");
        return { refreshToken: t.refresh_token, email: payload.email };
      } catch {
        throw new GoogleCalendarError("Respons Google tidak lengkap", "failed");
      }
    },

    async accessToken(refreshToken: string): Promise<string> {
      const t = await token({ refresh_token: refreshToken, grant_type: "refresh_token" });
      if (!t.access_token) {
        throw new GoogleCalendarError("Respons Google tidak lengkap", "failed");
      }
      return t.access_token;
    },

    async freeBusy(
      accessToken: string,
      calendarId: string,
      timeMin: Date,
      timeMax: Date
    ): Promise<{ start: Date; end: Date }[]> {
      const res = await call("https://www.googleapis.com/calendar/v3/freeBusy", {
        method: "POST",
        headers: authHeaders(accessToken),
        body: JSON.stringify({
          timeMin: timeMin.toISOString(),
          timeMax: timeMax.toISOString(),
          timeZone: TIME_ZONE,
          items: [{ id: calendarId }],
        }),
      });
      const data = await json<{
        calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }>;
      }>(res);
      const entry = data.calendars?.[calendarId];
      if (!entry || (entry.errors?.length ?? 0) > 0) {
        throw new GoogleCalendarError("Kalender tidak dapat dibaca", "failed");
      }
      return (entry.busy ?? []).map((b) => {
        const start = new Date(b.start);
        const end = new Date(b.end);
        if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
          throw new GoogleCalendarError("Respons Google Calendar tidak valid", "failed");
        }
        return { start, end };
      });
    },

    async insertEvent(
      accessToken: string,
      calendarId: string,
      e: NewEvent
    ): Promise<{ id: string }> {
      const url = new URL(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`
      );
      url.searchParams.set("sendUpdates", "all");
      url.searchParams.set("conferenceDataVersion", "1");
      const body: Record<string, unknown> = {
        summary: e.summary,
        description: e.description,
        start: { dateTime: e.start.toISOString(), timeZone: TIME_ZONE },
        end: { dateTime: e.end.toISOString(), timeZone: TIME_ZONE },
      };
      if (e.attendeeEmail) body.attendees = [{ email: e.attendeeEmail }];
      if (e.meet) {
        body.conferenceData = {
          createRequest: {
            requestId: e.requestId,
            conferenceSolutionKey: { type: "hangoutsMeet" },
          },
        };
      }
      const res = await call(url.toString(), {
        method: "POST",
        headers: authHeaders(accessToken),
        body: JSON.stringify(body),
      });
      const data = await json<{ id?: string }>(res);
      if (!data.id) throw new GoogleCalendarError("Respons Google tidak lengkap", "failed");
      return { id: data.id };
    },
  };
}
