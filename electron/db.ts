import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type {
  FlashcardInput,
  FlashcardRecord,
  PersistedEvent,
  ReportCapturedImage,
  ReportData,
  SegmentRecord,
  SessionRecord,
  SessionSummary,
  TopStuckContext
} from "@shared/types";

export class StudyDatabase {
  private db: Database.Database;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    this.initialize();
  }

  private initialize(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        start_ts INTEGER NOT NULL,
        end_ts INTEGER,
        settings_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        screen_hash TEXT,
        state TEXT NOT NULL,
        face_present INTEGER NOT NULL,
        yaw REAL NOT NULL,
        pitch REAL NOT NULL,
        gaze_centered INTEGER NOT NULL,
        speech_active INTEGER NOT NULL,
        speech_seconds REAL NOT NULL,
        context_text TEXT,
        screenshot_path_optional TEXT,
        ui_action_json TEXT,
        FOREIGN KEY(session_id) REFERENCES sessions(id)
      );

      CREATE TABLE IF NOT EXISTS segments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL,
        type TEXT NOT NULL,
        start_ts INTEGER NOT NULL,
        end_ts INTEGER NOT NULL,
        evidence_json TEXT,
        FOREIGN KEY(session_id) REFERENCES sessions(id)
      );

      CREATE TABLE IF NOT EXISTS flashcards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL,
        created_ts INTEGER NOT NULL,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        source_event_id_optional INTEGER,
        FOREIGN KEY(session_id) REFERENCES sessions(id)
      );
    `);
  }

  startSession(startTs: number, settingsJson: string): number {
    const stmt = this.db.prepare(
      "INSERT INTO sessions (start_ts, settings_json) VALUES (?, ?)"
    );
    const result = stmt.run(startTs, settingsJson);
    return Number(result.lastInsertRowid);
  }

  stopSession(sessionId: number, endTs: number): void {
    const stmt = this.db.prepare("UPDATE sessions SET end_ts = ? WHERE id = ?");
    stmt.run(endTs, sessionId);
  }

  insertEvent(event: PersistedEvent): number {
    const stmt = this.db.prepare(`
      INSERT INTO events (
        session_id, ts, screen_hash, state, face_present, yaw, pitch,
        gaze_centered, speech_active, speech_seconds, context_text,
        screenshot_path_optional, ui_action_json
      ) VALUES (
        @sessionId, @ts, @screenHash, @state, @facePresent, @yaw, @pitch,
        @gazeCentered, @speechActive, @speechSeconds, @contextText,
        @screenshotPathOptional, @uiActionJson
      )
    `);

    const result = stmt.run({
      sessionId: event.sessionId,
      ts: event.ts,
      screenHash: event.screenHash,
      state: event.state,
      facePresent: event.facePresent ? 1 : 0,
      yaw: event.yaw,
      pitch: event.pitch,
      gazeCentered: event.gazeCentered ? 1 : 0,
      speechActive: event.speechActive ? 1 : 0,
      speechSeconds: event.speechSeconds,
      contextText: event.contextText ?? null,
      screenshotPathOptional: event.screenshotPathOptional ?? null,
      uiActionJson: event.uiActionJson ?? null
    });

    return Number(result.lastInsertRowid);
  }

  insertSegment(segment: SegmentRecord): void {
    const stmt = this.db.prepare(`
      INSERT INTO segments (session_id, type, start_ts, end_ts, evidence_json)
      VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(
      segment.sessionId,
      segment.type,
      segment.startTs,
      segment.endTs,
      segment.evidenceJson
    );
  }

  insertFlashcard(flashcard: FlashcardInput): number {
    const stmt = this.db.prepare(`
      INSERT INTO flashcards (
        session_id, created_ts, question, answer, source_event_id_optional
      ) VALUES (?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      flashcard.sessionId,
      Date.now(),
      flashcard.question,
      flashcard.answer,
      flashcard.sourceEventIdOptional ?? null
    );
    return Number(result.lastInsertRowid);
  }

  getSession(sessionId: number): SessionRecord | null {
    const stmt = this.db.prepare(
      "SELECT id, start_ts, end_ts, settings_json FROM sessions WHERE id = ?"
    );
    const row = stmt.get(sessionId) as
      | { id: number; start_ts: number; end_ts: number | null; settings_json: string }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      startTs: row.start_ts,
      endTs: row.end_ts ?? undefined,
      settingsJson: row.settings_json
    };
  }

  getLatestSessionId(): number | null {
    const stmt = this.db.prepare("SELECT id FROM sessions ORDER BY id DESC LIMIT 1");
    const row = stmt.get() as { id: number } | undefined;
    return row ? row.id : null;
  }

  getSessions(limit = 20): SessionRecord[] {
    const stmt = this.db.prepare(
      "SELECT id, start_ts, end_ts, settings_json FROM sessions ORDER BY start_ts DESC LIMIT ?"
    );
    const rows = stmt.all(limit) as Array<{
      id: number;
      start_ts: number;
      end_ts: number | null;
      settings_json: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      startTs: row.start_ts,
      endTs: row.end_ts ?? undefined,
      settingsJson: row.settings_json
    }));
  }

  getSummary(sessionId: number): SessionSummary | null {
    const session = this.getSession(sessionId);
    if (!session) {
      return null;
    }

    const eventsStmt = this.db.prepare(`
      SELECT id, session_id, ts, screen_hash, state, face_present, yaw, pitch,
             gaze_centered, speech_active, speech_seconds, context_text,
             screenshot_path_optional, ui_action_json
      FROM events
      WHERE session_id = ?
      ORDER BY ts ASC
    `);

    const segmentsStmt = this.db.prepare(`
      SELECT id, session_id, type, start_ts, end_ts, evidence_json
      FROM segments
      WHERE session_id = ?
      ORDER BY start_ts ASC
    `);

    const flashcardsStmt = this.db.prepare(`
      SELECT id, session_id, created_ts, question, answer, source_event_id_optional
      FROM flashcards
      WHERE session_id = ?
      ORDER BY created_ts DESC
    `);

    const events = (eventsStmt.all(sessionId) as Array<any>).map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      ts: row.ts,
      screenHash: row.screen_hash,
      state: row.state,
      facePresent: Boolean(row.face_present),
      yaw: row.yaw,
      pitch: row.pitch,
      gazeCentered: Boolean(row.gaze_centered),
      speechActive: Boolean(row.speech_active),
      speechSeconds: row.speech_seconds,
      contextText: row.context_text ?? undefined,
      screenshotPathOptional: row.screenshot_path_optional ?? undefined,
      uiActionJson: row.ui_action_json ?? undefined
    })) as PersistedEvent[];

    const segments = (segmentsStmt.all(sessionId) as Array<any>).map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      type: row.type,
      startTs: row.start_ts,
      endTs: row.end_ts,
      evidenceJson: row.evidence_json ?? "{}"
    })) as SegmentRecord[];

    const flashcards = (flashcardsStmt.all(sessionId) as Array<any>).map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      createdTs: row.created_ts,
      question: row.question,
      answer: row.answer,
      sourceEventIdOptional: row.source_event_id_optional ?? undefined
    })) as FlashcardRecord[];

    return {
      session,
      events,
      segments,
      flashcards
    };
  }

  getReport(sessionId: number): ReportData | null {
    const summary = this.getSummary(sessionId);
    if (!summary || !summary.session.endTs) {
      return null;
    }

    const stuckSegments = summary.segments.filter((segment) => segment.type === "STUCK");
    const distractedSegments = summary.segments.filter(
      (segment) => segment.type === "DISTRACTED"
    );

    const topStuckContexts: TopStuckContext[] = summary.events
      .filter((event) => event.state === "STUCK")
      .slice(-10)
      .reverse()
      .slice(0, 5)
      .map((event) => ({
        eventId: event.id ?? -1,
        ts: event.ts,
        contextText: event.contextText,
        screenshotPathOptional: event.screenshotPathOptional
      }));

    const capturedImages: ReportCapturedImage[] = [];
    const seenPaths = new Set<string>();

    for (let index = summary.events.length - 1; index >= 0; index -= 1) {
      const event = summary.events[index];
      const eventId = event.id ?? -1;

      if (event.screenshotPathOptional && !seenPaths.has(event.screenshotPathOptional)) {
        seenPaths.add(event.screenshotPathOptional);
        capturedImages.push({
          eventId,
          ts: event.ts,
          imagePath: event.screenshotPathOptional,
          source: "trigger_screenshot"
        });
      }

      if (!event.uiActionJson) {
        continue;
      }

      try {
        const payload = JSON.parse(event.uiActionJson) as {
          webcamDistractedPath?: unknown;
        };
        const webcamPath =
          typeof payload.webcamDistractedPath === "string"
            ? payload.webcamDistractedPath
            : undefined;
        if (webcamPath && !seenPaths.has(webcamPath)) {
          seenPaths.add(webcamPath);
          capturedImages.push({
            eventId,
            ts: event.ts,
            imagePath: webcamPath,
            source: "webcam_distracted"
          });
        }
      } catch {
        // Ignore malformed JSON in legacy rows.
      }
    }

    return {
      sessionId,
      startedAt: summary.session.startTs,
      endedAt: summary.session.endTs,
      distractedSegments,
      stuckSegments,
      topStuckContexts,
      capturedImages: capturedImages.slice(0, 12),
      flashcards: summary.flashcards
    };
  }
}
